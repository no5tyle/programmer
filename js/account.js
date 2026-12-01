/*
 * Accounts: signing in by email link, and saving programs to the account through the API
 * (docs/premium-plan.md, sections 3 and 4).
 *
 * The browser's copy stays the working copy. For a signed-in leader it is a cache of the account:
 * each save is sent on to the API in the background, saves made offline wait until the connection
 * is back, and nothing is overwritten without asking when two devices change the same program.
 *
 * Accounts are on only when js/config.js names the API and the Firebase project. Without them the
 * builder works as it always has, with every program kept in this browser.
 *
 * This file only defines things; js/app.js calls accountInit() once the program has loaded.
 */
'use strict';

const ACCOUNT = Object.assign({
  apiBase: '', firebaseApiKey: '', authEmulatorHost: '', supportEmail: '', privacyUrl: '', termsUrl: '',
  microsoftSignIn: false,   // Sign in with Microsoft: on once it's set up in Firebase and Microsoft Entra
  syncGap: 3000,      // send a save to the API at most this often (ms)
  retryGap: 15000,    // while offline, try again this often (ms)
}, window.QSTORED_CONFIG);

const SESSION_KEY = 'qstored.session';              // { uid, email, idToken, refreshToken, expiresAt }
const PENDING_EMAIL_KEY = 'qstored.pendingEmail';   // the address a sign-in link was sent to, from this browser
const METHOD_KEY = 'qstored.method';                // 'password' once someone signs in with one here: offered first
const ME_KEY = 'qstored.me';                        // the last GET /me, for limits while offline
const IDP_KEY = 'qstored.idp';                      // { sessionId, at, link }: a Microsoft sign-in under way
const LINK_KEY = 'qstored.linkMicrosoft';           // { email, pendingToken, at }: Microsoft to link after an email link

/*
 * A signed-in leader's library items carry a few extra fields:
 *   version   the account's version this copy is based on (absent: not in the account yet)
 *   dirty     changed here since it was last sent
 *   cached    false: listed from the account, but not opened on this device yet
 *   stale     the account has a newer version than the copy here
 *   hold      kept on this device only for now: 'asked' (the leader chose not to add it), 'limit'
 *             (the account is full), 'conflict' (changed elsewhere, not yet chosen), 'error'
 * and the library itself: owner (whose account the cache is of) and deleted (ids to delete there).
 */

const stored = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
let session = stored(SESSION_KEY);   // read now, so the page's first save already knows who's signed in
let me = stored(ME_KEY);
let offline = false;
let syncing = false;
let syncAgain = false;
let syncTimer = null;
let lastSync = 0;
let refreshing = null;   // one token refresh at a time
let settingUp = false;   // just signed in: nothing is sent until the leader has said what to add
let loadingPrograms = false;   // the account's programs on their way (arriving, or another group): the list says so, not "none"
/** Whether the programs list is still waiting for the account's programs. */
const dirLoading = () => loadingPrograms;

const accountsOn = () => !!(ACCOUNT.apiBase && ACCOUNT.firebaseApiKey);
const signedIn = () => !!session;
const libItem = (id) => library.items.find((x) => x.id === id);
const onPhone = () => document.body.classList.contains('mobile');

function saveLibrary() {
  try { localStorage.setItem(LIB_KEY, JSON.stringify(library)); } catch { /* the next save reports it */ }
  renderDirectory();
}

const offlineError = () => Object.assign(new Error('offline'), { offline: true });
const authError = () => Object.assign(new Error('signed out'), { auth: true });

/* ---------------------------------------------------------------- Firebase sign-in (its REST API; no script to load) */

function firebaseUrl(service, path) {
  const base = ACCOUNT.authEmulatorHost ? `http://${ACCOUNT.authEmulatorHost}/${service}` : `https://${service}`;
  return `${base}${path}?key=${encodeURIComponent(ACCOUNT.firebaseApiKey)}`;
}

async function firebaseCall(service, path, body, form = false) {
  let res;
  try {
    res = await fetch(firebaseUrl(service, path), {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    });
  } catch { throw offlineError(); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status >= 500) throw offlineError();
    throw Object.assign(new Error(json.error?.message || 'Sign-in failed'), { code: String(json.error?.message || '') });
  }
  return json;
}

/** Emails the sign-in link. It comes back to this page with the code in its address. */
function sendSignInLink(email) {
  return firebaseCall('identitytoolkit.googleapis.com', '/v1/accounts:sendOobCode', {
    requestType: 'EMAIL_SIGNIN', email, continueUrl: location.origin + location.pathname, canHandleCodeInApp: true,
  });
}

async function signInWithLink(email, oobCode) {
  const r = await firebaseCall('identitytoolkit.googleapis.com', '/v1/accounts:signInWithEmailLink', { email, oobCode });
  setSession({
    uid: r.localId, email: r.email || email, idToken: r.idToken, refreshToken: r.refreshToken,
    expiresAt: Date.now() + (+r.expiresIn || 3600) * 1000,
  });
}

/*
 * A password as well as the email link: added on the account site (account.qstored.org) once signed in by link or
 * Microsoft, then usable on any qStored site. Nobody makes an account with one (the API turns unconfirmed ones away).
 */
const ACCOUNT_SITE = 'https://account.qstored.org/';

async function signInWithPassword(email, password) {
  let r;
  try {
    r = await firebaseCall('identitytoolkit.googleapis.com', '/v1/accounts:signInWithPassword', { email, password, returnSecureToken: true });
  } catch (err) {
    if (err.offline) throw err;
    const code = err.code || '';
    const message = /^(INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL|MISSING_PASSWORD)/.test(code)
      ? "That email and password don't match. No password yet? Sign in with an email link, then add one on your account page."
      : code.startsWith('TOO_MANY_ATTEMPTS') ? 'Too many tries. Wait a few minutes, or sign in with an email link.'
        : code.startsWith('USER_DISABLED') ? 'This account has been turned off. Contact us if that seems wrong.'
          : /^(OPERATION_NOT_ALLOWED|PASSWORD_LOGIN_DISABLED)/.test(code) ? "Signing in with a password isn't turned on yet. Use an email link."
            : "You couldn't be signed in. Try again, or use an email link.";
    throw Object.assign(new Error(message), { shown: true, code });
  }
  try { localStorage.setItem(METHOD_KEY, 'password'); } catch { /* offered the link first next time */ }
  setSession({ uid: r.localId, email: r.email || email, idToken: r.idToken, refreshToken: r.refreshToken, expiresAt: Date.now() + (+r.expiresIn || 3600) * 1000 });
}

/** Signs in (or out, with null) here and on every other qStored site. */
function setSession(next) {
  keepSession(next ? { ...next, shared: true } : null);
  if (session) writeShared(session); else clearShared();
}

function keepSession(next) {
  session = next;
  try {
    if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* signed in for this visit only */ }
}

/*
 * One sign-in for every qStored site: signing in on any of them signs you in on all, and signing out on one
 * signs you out of all. Each site's storage is its own, so the sign-in is also kept in a cookie on
 * qstored.org, which every qstored.org site can read: { uid, email, refreshToken }. A site takes it up when
 * it opens, when its tab is shown again, and before it calls the API; each makes its own short-lived token
 * from it. Locally (not on qstored.org) the cookie is this host's only. The same code is in each qStored
 * site; change them together.
 */
const SHARED_COOKIE = 'qstored_session';
const SHARED_DAYS = 90;   // signed out after this long without opening any qStored site

function sharedAttrs() {
  const domain = /(^|\.)qstored\.org$/.test(location.hostname) ? '; Domain=qstored.org' : '';
  return `; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}${domain}`;
}

function readShared() {
  const m = document.cookie.match(/(?:^|;\s*)qstored_session=([^;]*)/);
  if (!m) return null;
  try {
    const v = JSON.parse(decodeURIComponent(m[1]));
    return v && typeof v.uid === 'string' && typeof v.refreshToken === 'string' ? v : null;
  } catch { return null; }
}

function writeShared(s) {
  const value = encodeURIComponent(JSON.stringify({ uid: s.uid, email: s.email, refreshToken: s.refreshToken }));
  document.cookie = `${SHARED_COOKIE}=${value}; Max-Age=${SHARED_DAYS * 86400}${sharedAttrs()}`;
}

function clearShared() { document.cookie = `${SHARED_COOKIE}=; Max-Age=0${sharedAttrs()}`; }

/**
 * Brings this site's sign-in into line with the shared one. Answers 'same', 'out' (signed out on another
 * site) or 'in' (signed in on another site, maybe as someone else).
 */
function syncShared() {
  const shared = readShared();
  if (!shared) {
    if (session?.shared) { keepSession(null); return 'out'; }
    // Signed in here before sign-ins were shared: share it
    if (session) setSession(session);
    return 'same';
  }
  if (session?.uid === shared.uid) {
    if (session.refreshToken !== shared.refreshToken || !session.shared) keepSession({ ...session, refreshToken: shared.refreshToken, shared: true });
    return 'same';
  }
  keepSession({ uid: shared.uid, email: shared.email || '', refreshToken: shared.refreshToken, idToken: '', expiresAt: 0, shared: true });
  return 'in';
}

/** A token the API will accept, renewed when it's about to run out. */
async function idToken(force = false) {
  // Signed in or out on another qStored site since this page looked: start again with that
  if (accountsOn() && syncShared() !== 'same') { accountLeaving = true; location.reload(); throw authError(); }
  if (!session) throw authError();
  if (!force && session.expiresAt - Date.now() > 60000) return session.idToken;
  refreshing ||= (async () => {
    try {
      const r = await firebaseCall('securetoken.googleapis.com', '/v1/token',
        { grant_type: 'refresh_token', refresh_token: session.refreshToken }, true);
      setSession({ ...session, idToken: r.id_token, refreshToken: r.refresh_token, expiresAt: Date.now() + (+r.expires_in || 3600) * 1000 });
    } catch (err) {
      if (err.offline) throw err;
      sessionEnded();
      throw authError();
    } finally { refreshing = null; }
  })();
  await refreshing;
  return session.idToken;
}

/** The sign-in is no longer good (signed out elsewhere, or the account was deleted). The programs here stay. */
function sessionEnded() {
  if (!session) return;
  setSession(null);
  renderAccountButton(); refreshSaveState();
  toast('Please sign in again to keep saving to your account.', 'error');
}

/* ---------------------------------------------------------------- the API */

/** Calls the API. Answers { status, ok, json, res }; throws an `offline` error when it can't be reached. */
/**
 * The group a request is for (the API's X-Qstored-Group header): the group in its path, or named in its query or
 * body (owner or to as group:{id}, a plan's groupId), or the library a program is in; else none (the person's own).
 */
function groupOfRequest(path, body) {
  const inPath = /^\/groups\/([^/?]+)/.exec(path)?.[1];
  if (inPath) return decodeURIComponent(inPath);
  const named = [new URLSearchParams(path.split('?')[1] || '').get('owner'), body?.owner, body?.to]
    .find((v) => typeof v === 'string' && v.startsWith('group:'));
  if (named) return named.slice('group:'.length);
  if (typeof body?.groupId === 'string' && body.groupId) return body.groupId;
  const pid = /^\/programs\/([^/?]+)/.exec(path)?.[1];
  if (pid) {
    const item = libItem(decodeURIComponent(pid));
    if (item) return item.owner?.startsWith('group:') ? item.owner.slice('group:'.length) : null;
    return groupInView || null;   // not one listed here: the group in view's, if any
  }
  return null;
}

async function api(method, path, { body, headers = {}, keepalive = false, signal } = {}) {
  const scope = groupOfRequest(path, body);
  if (scope) headers = { 'X-Qstored-Group': scope, ...headers };
  for (let attempt = 0; ; attempt++) {
    const token = await idToken(attempt > 0);
    let res;
    try {
      res = await fetch(`${ACCOUNT.apiBase.replace(/\/$/, '')}/api/v1${path}`, {
        method, keepalive, signal,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) { if (signal?.aborted) throw err; throw offlineError(); }
    if (res.status === 401 && attempt === 0) continue;
    if (res.status === 401) { sessionEnded(); throw authError(); }
    if (res.status >= 500) throw offlineError();
    const json = (res.headers.get('Content-Type') || '').includes('json') ? await res.json().catch(() => null) : null;
    return { status: res.status, ok: res.ok, json, res };
  }
}

const errorCode = (r) => r.json?.error?.code || '';
const errorText = (r) => r.json?.error?.message || 'Something went wrong. Please try again.';

async function loadMe() {
  const r = await api('GET', '/me');
  if (!r.ok) return me;
  me = r.json;
  try { localStorage.setItem(ME_KEY, JSON.stringify(me)); } catch { /* not needed to carry on */ }
  renderAccountButton();
  pickGroup();
  return me;
}

/* ---------------------------------------------------------------- the save message */

const needsUpload = (x) => !x.hold && x.cached !== false && (x.dirty || x.version == null);
const pendingWork = () => signedIn() && (library.items.some(needsUpload) || (library.deleted || []).length > 0);

/** What the message by Undo says once a change is saved here: where it's saved. Null leaves it as it was. */
function saveStateInfo() {
  if (!accountsOn()) return null;
  const device = 'Your program is saved in this browser. Sign in to save it to your account and use it on any device.';
  if (!signedIn()) return { state: 'saved', text: 'Saved on this device', title: device };
  const cur = libItem(library.current);
  if (cur?.hold) {
    return { state: 'local', text: 'Saved on this device only', title: 'This program isn\'t in your account. Add it from your list of programs.' };
  }
  if (cur && needsUpload(cur)) {
    if (offline) {
      return { state: 'local', text: 'Offline: saved on this device, will upload when you\'re back online', title: '' };
    }
    return { state: 'saving', text: 'Saving…', title: '' };
  }
  return { state: 'saved', text: 'Saved to your account', title: 'Your programs save to your account automatically. Sign in on another device to use them there.' };
}

function refreshSaveState() {
  const el = $('#saveState');
  if (el && accountsOn() && el.dataset.state !== 'failed') setSaveState('saved');
  refreshPublishButton();
}

/** True when the open program is on a live link and has changes families can't see yet. */
function unpublishedChanges() {
  if (!accountsOn() || !signedIn()) return false;
  const item = libItem(library.current);
  if (!item || item.publishedVersion == null) return false;
  return !!item.dirty || (item.version ?? 0) > item.publishedVersion;
}

/** The top bar's Publish button: there only while families see an older version of this program. */
function refreshPublishButton() {
  const b = $('#btnPublish');
  if (b) b.hidden = !unpublishedChanges();
}

/* ---------------------------------------------------------------- nights at the group's spaces */

/*
 * A group library program's nights at the group's spaces (Where, chosen from Quarters Master) are booked on its
 * Facilities calendar: pencilled in as the program's saved, confirmed as it's published (or asked for, if someone
 * else has the space). How each stands is shown in its Where cell: the API says, with each save and publish.
 */
let nightBookings = new Map();   // rowId -> { status, spaceId, clash }
let nightBookingsFor = null;     // the program they're for
let nightBookingsShown = '';    // what the sheet last drew, to redraw only when it changes
let nightBookingsWaiting = false;   // changed while someone was typing: drawn once they stop
function setNightBookings(id, list) {
  if (!Array.isArray(list)) return;
  const was = nightBookingsFor === id ? nightBookingsShown : null;
  nightBookingsFor = id;
  nightBookings = new Map(list.map((b) => [b.rowId, b]));
  // Each save answers with them: redraw only if they've changed, and never under someone's typing (it would close
  // the cell they're in); then, once they stop
  const now = JSON.stringify([...nightBookings.values()].sort((a, b) => String(a.rowId).localeCompare(String(b.rowId))));
  if (id !== library.current || now === was) return;
  nightBookingsShown = now;
  if (busyEditing()) { nightBookingsWaiting = true; return; }
  showNightBookings();
}
function showNightBookings() {
  nightBookingsWaiting = false;
  if (typeof renderSheet === 'function') { renderSheet(); if (typeof fit === 'function') fit(); }
  if (typeof refreshWhereHint === 'function') refreshWhereHint();
}
// Bookings that changed while someone was typing: drawn when they leave the cell (a moment later, so a move from one
// cell to the next doesn't count as stopping)
document.addEventListener('focusout', () => {
  if (!nightBookingsWaiting) return;
  setTimeout(() => { if (nightBookingsWaiting && !busyEditing()) showNightBookings(); }, 300);
});
/** The group's spaces a program's Where can be, for a group library program: [{ id, name, shared }]. */
function spacesFor(item = libItem(library.current)) {
  if (!item?.owner) return [];
  return libraryOf(item.owner)?.spaces || [];
}
/** Called after each render: fetches how the open program's nights stand, once per program opened. */
function followNightBookings() {
  const item = libItem(library.current);
  if (!item?.owner || item.version == null || !signedIn()) { if (nightBookingsFor !== library.current) { nightBookings = new Map(); nightBookingsFor = library.current; } return; }
  if (nightBookingsFor === item.id) return;
  nightBookingsFor = item.id;
  nightBookings = new Map();
  api('GET', `/programs/${item.id}/bookings`).then((r) => { if (r.ok && library.current === item.id) setNightBookings(item.id, r.json.bookings); }).catch(() => {});
}

/** Publishes the open program: families' page and calendar show it as it is now. */
async function publishCurrent() {
  const id = await programInAccount('Publishing');
  if (!id) return;
  const r = await tryApi('POST', `/programs/${id}/publish`);
  if (!r) return;
  if (errorCode(r) === 'premium_required') { premiumBox('A live link for families', 'A page and calendar for families that show the program you publish.'); return; }
  if (!r.ok) { toast(errorText(r), 'error'); return; }
  const item = libItem(id);
  if (item) { item.publishedVersion = r.json.published.version; saveLibrary(); }
  if (r.json.bookings) setNightBookings(id, r.json.bookings);
  refreshPublishButton();
  if (typeof renderMobile === 'function' && onPhone()) renderMobile();
  toast('Published. Families see these changes now.');
  return r.json.link ?? null;
}

/* ---------------------------------------------------------------- sending saves */

/** Called by save() when the program's contents changed. */
function accountChanged(item) {
  if (!signedIn()) return;
  item.dirty = true;
  if (item.hold === 'conflict' || item.hold === 'error') delete item.hold;   // try again, now it has changed
}

/** Called by save() after the library is written: send the change on, but not too often. */
function syncSoon(wait) {
  if (!signedIn() || syncTimer || settingUp) return;
  // While someone else has it open (js/live.js), sooner: they're watching for it
  const every = (typeof liveSendGap === 'function' && liveSendGap()) || ACCOUNT.syncGap;
  const gap = wait ?? Math.max(0, lastSync + every - Date.now());
  syncTimer = setTimeout(() => { syncTimer = null; runSync(); }, gap);
}

async function runSync() {
  if (syncing) { syncAgain = true; return; }
  if (!signedIn() || settingUp) return;
  syncing = true;
  let countChanged = false;
  try {
    for (const id of [...(library.deleted || [])]) {
      await api('DELETE', `/programs/${id}`);   // already gone is as good as deleted
      library.deleted = library.deleted.filter((x) => x !== id);
      saveLibrary();
      countChanged = true;
    }
    for (const id of library.items.filter(needsUpload).map((x) => x.id)) {
      if (await pushProgram(id)) countChanged = true;
    }
    offline = false;
    if (countChanged) await loadMe();
  } catch (err) {
    if (err.offline) offline = true;
    else if (!err.auth) console.warn(err);
  } finally {
    syncing = false;
    lastSync = Date.now();
    refreshSaveState();
    if (signedIn() && (syncAgain || pendingWork())) { syncAgain = false; syncSoon(offline ? ACCOUNT.retryGap : undefined); }
  }
}

/** Sends one program. True if it was added to the account (so the count changed). */
async function pushProgram(id) {
  const key = programKey(id);
  const json = localStorage.getItem(key);
  let item = libItem(id);
  if (!item) return false;
  if (!json) { item.cached = false; delete item.dirty; saveLibrary(); return false; }
  const fresh = item.version == null;
  const body = { name: item.name, data: JSON.parse(json) };
  const r = fresh
    ? await api('POST', '/programs', { body: { id, owner: item.owner || 'me', ...body } })
    : await api('PUT', `/programs/${id}?tab=${LIVE_TAB}`, { body, headers: { 'If-Match': `"${item.version}"` } });
  item = libItem(id);
  if (!item) return false;   // deleted here while it was being sent
  const code = errorCode(r);

  if (r.ok) {
    item.version = r.json.version;
    if (r.json.bookings) setNightBookings(id, r.json.bookings);
    keepBase(id, json);   // what both now have: the starting point for putting changes together
    if (localStorage.getItem(key) === json) delete item.dirty;   // still dirty if it changed while sending
    saveLibrary();
    return fresh;
  }
  if (code === 'version_conflict') {
    // Saved somewhere else first: both sets of changes put together, if this device knows where they started
    if (!(await takeTheirs(id, r.json.program))) await resolveConflict(id, json, r.json.program);
    return false;
  }
  if (code === 'program_exists') {
    // It reached the account before (a save sent as the page closed, say). Compare with what's there.
    const got = await api('GET', `/programs/${id}`);
    if (got.ok) { await resolveConflict(id, json, got.json); return false; }
    item.version = 0;   // in the bin: the next pass restores it
  } else if (code === 'program_deleted') {
    // Deleted on another device, but changed here since: nothing is lost silently, so it comes back.
    const back = await api('POST', `/programs/${id}/restore`);
    if (back.ok) item.version = back.json.version;
    else if (errorCode(back) === 'program_limit') holdForLimit(item);
    else item.version = null;
  } else if (code === 'not_found') {
    delete item.version;   // gone from the account for good: add it again
  } else if (code === 'id_taken') {
    renameProgram(item);
  } else if (code === 'program_limit') {
    holdForLimit(item);
  } else if (code === 'term_taken' && item.owner && fresh) {
    // Another leader started this unit's term first: theirs is the one, so this device opens it instead
    const theirs = r.json?.program?.id;
    library.items = library.items.filter((x) => x.id !== id);
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    saveLibrary();
    toast(errorText(r));
    const wasOpen = library.current === id;
    if (wasOpen && theirs) library.current = theirs;   // so nothing saves the discarded copy back
    await refreshPrograms();
    if (wasOpen && theirs && (await fetchForOpen(theirs))) {
      state = normalise(readJSON(programKey(theirs)));
      undoStack = []; $('#btnUndo').disabled = true;
      renderAll();
    } else renderDirectory();
    return false;
  } else if (code === 'term_over' && item.owner) {
    // The term ended: the program is kept as it was, so the account's copy comes back
    const got = await api('GET', `/programs/${id}`);
    if (got.ok) storeRemote(got.json);
    toast(errorText(r));
    return false;
  } else if (code === 'premium_required' && item.owner) {
    // The group's library, without the Group plan: kept here until the plan's back, or it's moved out
    item.hold = 'error';
    toast(errorText(r), 'error');
  } else {
    item.hold = 'error';
    toast(`This program couldn't be saved to your account. ${errorText(r)}`, 'error');
  }
  saveLibrary();
  return false;
}

function holdForLimit(item) {
  item.hold = 'limit';
  saveLibrary();
  showLimitBox(`<p><strong>${esc(item.name)}</strong> is saved on this device only for now.</p>`);
}

/** Gives a program a new id, when its own turns out to be someone else's. */
function renameProgram(item) {
  const id = uid();
  try {
    localStorage.setItem(programKey(id), localStorage.getItem(programKey(item.id)));
    localStorage.removeItem(programKey(item.id));
  } catch { return; }
  if (library.current === item.id) library.current = id;
  item.id = id;
  delete item.version;
}

/* ---------------------------------------------------------------- when two devices change the same program */

const sameData = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function rowsDiffering(mine, theirs) {
  const a = new Map((mine.rows || []).map((r) => [r.id, r]));
  const b = new Map((theirs.rows || []).map((r) => [r.id, r]));
  let n = 0;
  for (const [id, r] of a) if (!b.has(id) || !sameData(r, b.get(id))) n++;
  for (const id of b.keys()) if (!a.has(id)) n++;
  return n;
}

const activityCount = (data) => (data.rows || []).filter((r) => !r.noMeeting && (r.activity || r.description)).length;

/* ---------------------------------------------------------------- putting changes together */

/*
 * Each program's base: the account's copy as this device last had it (saved from here, or opened). When the account
 * has a newer version, from another leader or another device, the changes made here since the base and those made
 * there are put together (js/merge.js), and only the same cell changed on both is a clash.
 */
const BASE_PREFIX = 'scoutProgramBuilder.base.';
const keepBase = (id, json) => { try { localStorage.setItem(BASE_PREFIX + id, json); } catch { /* the next clash asks instead */ } };
const readBase = (id) => { try { return localStorage.getItem(BASE_PREFIX + id); } catch { return null; } };
/** Drops the bases of programs `gone` says aren't here any more. */
function forgetBases(gone = (id) => !libItem(id)) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(BASE_PREFIX) && gone(k.slice(BASE_PREFIX.length))) localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
}

/** True while someone's typing or choosing in a field: a newer version waits until they're done. */
function busyEditing() {
  const a = document.activeElement;
  return !!a && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
    && !a.closest('.modal, #signInBox');
}

/** "the activity on Mon 2 Feb", for a clash's path. */
function clashText(path, data) {
  if (path[0] === 'rows') {
    const row = (data.rows || []).find((r) => r.id === path[1]);
    const what = { activity: 'activity', description: 'description', date: 'date', time: 'time', uniform: 'uniform' }[path[2]] || 'details';
    return row?.date ? `the ${what} on ${new Date(`${row.date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}` : `a row's ${what}`;
  }
  return { branding: 'the styling', term: 'the term settings', extras: 'the dates and notes', options: 'the layout' }[path[0]] || 'the settings';
}

/**
 * Takes the account's newer copy (`theirs`, as the API answers it) with this device's changes put on top. Answers
 * false when it can't (no base to start from), for the caller to ask instead. While someone's typing in the open
 * program it waits, and answers true: the next save, or the next look, tries again.
 */
async function takeTheirs(id, theirs, by = theirs.updatedBy) {
  const item = libItem(id);
  if (!item) return true;
  const baseJson = readBase(id);
  if (!baseJson) return false;
  const open = id === library.current;
  if (open && busyEditing()) { liveWaiting = true; return true; }
  const theirData = normalise(theirs.data);
  const mine = open ? clone(state) : readJSON(programKey(id));
  const { data, clashes } = mergeProgram(JSON.parse(baseJson), mine, theirData);
  const merged = normalise(data);
  const json = JSON.stringify(merged);
  localStorage.setItem(programKey(id), json);
  keepBase(id, JSON.stringify(theirData));
  item.version = theirs.version;
  item.updated = Date.parse(theirs.updatedAt) || Date.now();
  // Still to save, if anything of mine is in it
  if (sameData(merged, theirData)) delete item.dirty; else { item.dirty = true; delete item.hold; }
  saveLibrary();
  if (open) {
    // Undo still undoes only my own changes: each earlier state, with theirs put in
    undoStack = undoStack.map((s) => JSON.stringify(normalise(mergeProgram(mine, JSON.parse(s), merged).data)));
    state = merged;
    renderAll();
  }
  if (item.dirty) syncSoon();
  const who = by?.id === session?.uid ? 'you, on another device' : by?.name || 'another leader';
  if (clashes.length) {
    const what = [...new Set(clashes.map((c) => clashText(c, merged)))];
    toast(`You and ${who} both changed ${what.slice(0, 2).join(' and ')}${what.length > 2 ? ', and more' : ''}. Yours is kept${me?.premium || item.owner ? "; theirs is in this program's version history" : ''}.`);
  } else if (open) toldOfChanges(id, by?.id || who, `Updated with the changes from ${who}.`);
  return true;
}
/*
 * "Updated with the changes from …" once per person while a program stays open: working on it together, their saves
 * keep arriving, and the leaders shown in the bar (and on the cell they're in) already say who's changing it. A clash
 * is always said, since a change of theirs or mine was set aside.
 */
let toldOf = { program: null, who: new Set() };
function toldOfChanges(programId, who, text) {
  if (toldOf.program !== programId) toldOf = { program: programId, who: new Set() };
  if (toldOf.who.has(who)) return;
  toldOf.who.add(who);
  toast(text);
}
let liveWaiting = false;   // a newer version waits for typing to stop (js/live.js picks it up)

/** Puts the account's copy of a program on this device, and on screen if it's the one that's open. */
function storeRemote(p) {
  let item = libItem(p.id);
  if (!item) { item = { id: p.id }; library.items.push(item); }
  // Kept in the builder's current shape, so that opening an older program doesn't count as changing it
  const data = normalise(p.data);
  localStorage.setItem(programKey(p.id), JSON.stringify(data));
  keepBase(p.id, JSON.stringify(data));
  Object.assign(item, {
    name: p.name, group: p.groupName || '', updated: Date.parse(p.updatedAt) || Date.now(), version: p.version,
    section: data.branding.section, sectionName: data.branding.sectionName, year: data.term.year, term: data.term.term,
  });
  setOwner(item, p.owner);
  item.unit = p.unit ?? null;
  delete item.dirty; delete item.cached; delete item.stale; delete item.hold;
  saveLibrary();
  if (p.id === library.current) {
    state = data;
    undoStack = []; $('#btnUndo').disabled = true;
    renderAll();
  }
}

/**
 * A save was refused because the account has a newer version. Shows both, and the leader picks:
 * keep mine, keep theirs, or keep both (theirs stays; mine becomes a copy).
 */
async function resolveConflict(id, mineJson, theirs) {
  const item = libItem(id);
  if (!item) return;
  const mine = JSON.parse(mineJson);
  if (sameData(mine, theirs.data) || sameData(mine, normalise(theirs.data))) {   // the same change, already there
    item.version = theirs.version;
    if (localStorage.getItem(programKey(id)) === mineJson) delete item.dirty;
    saveLibrary();
    return;
  }
  const differ = rowsDiffering(mine, normalise(theirs.data));   // both in the builder's current shape
  const who = theirs.updatedBy?.id === session?.uid ? 'you, on another device' : (theirs.updatedBy?.name || 'another leader');
  const side = (title, name, when, data) => `
    <div class="conflict-side"><h3>${title}</h3><b>${esc(name)}</b><span>${esc(when)}</span>
      <span>${activityCount(data)} activit${activityCount(data) === 1 ? 'y' : 'ies'}</span></div>`;
  const choice = await modal({
    title: 'This program was changed somewhere else',
    body: `<p>It was saved to your account from another device while you were changing it here. Nothing has been lost. Which do you want to keep?</p>
      <div class="conflict">
        ${side('Mine', item.name, `Changed on this device, ${relTime(item.updated)}`, mine)}
        ${side('Theirs', theirs.name, `Changed by ${who}, ${relTime(Date.parse(theirs.updatedAt))}`, theirs.data)}
      </div>
      <p class="hint">${differ ? `${differ} row${differ === 1 ? ' is' : 's are'} different.` : 'The rows are the same; the settings or styling differ.'} <b>Keep both</b> keeps theirs, and saves mine as a copy.</p>`,
    buttons: [{ label: 'Keep theirs', value: 'theirs', cls: 'btn-outline' }, { label: 'Keep both', value: 'both', cls: 'btn-outline' },
      { label: 'Keep mine', value: 'mine', cls: 'btn-primary' }],
  });
  const now = libItem(id);
  if (!now) return;
  if (choice === 'mine') {
    now.version = theirs.version;   // the next pass saves mine on top of theirs
    keepBase(id, JSON.stringify(normalise(theirs.data)));
    now.dirty = true;
  } else if (choice === 'theirs') {
    storeRemote(theirs);
    toast('Now showing the other version.');
  } else if (choice === 'both') {
    const wasOpen = library.current === id;
    const copy = copyOf(JSON.parse(localStorage.getItem(programKey(id)) || mineJson));
    const copyId = uid();
    localStorage.setItem(programKey(copyId), JSON.stringify(copy));
    library.items.push({ id: copyId, name: `${now.name} (my copy)`, group: now.group, updated: Date.now(), dirty: true });
    if (wasOpen) library.current = copyId;   // carry on in my own version
    storeRemote(theirs);
    if (wasOpen) { state = normalise(copy); undoStack = []; $('#btnUndo').disabled = true; renderAll(); }
    toast('Both kept. Yours is saved as a copy.');
  } else {
    now.hold = 'conflict';   // asked again at the next change
  }
  saveLibrary();
}

/* ---------------------------------------------------------------- the account's programs */

/** A program's owner, as the API says it: 'me' (kept as no `owner`) or 'group:{id}', a group's library. */
function setOwner(item, owner) {
  if (owner && owner !== 'me') item.owner = owner; else delete item.owner;
}

/**
 * Brings the list of programs in step with the account: the person's own, and the library of the group in view.
 * Programs waiting to upload are left alone, and those of their other groups are kept for when they switch back.
 */
async function refreshPrograms() {
  const owners = ['me', ...myGroups().map((g) => `group:${g.id}`)];
  const lists = await Promise.all(owners.map((o) => api('GET', `/programs?owner=${encodeURIComponent(o)}`)));
  if (!lists[0].ok) return;
  // A group they've left (or that's gone) lists nothing, so its programs leave this device too
  const listed = new Set(owners.filter((o, i) => lists[i].ok || lists[i].status === 404));
  const gone = new Set(library.deleted || []);
  const remote = new Map(lists.flatMap((r) => (r.ok ? r.json.programs : [])).filter((p) => !gone.has(p.id)).map((p) => [p.id, p]));
  library.items = library.items.filter((x) => {
    if (x.version == null || x.dirty || x.hold || remote.has(x.id)) return true;
    const left = x.owner && !allGroups().some((g) => x.owner === `group:${g.id}`);   // a group they've left, or that's gone
    if (!left && !listed.has(x.owner || 'me')) return true;   // another group's, or a list that couldn't be read: keep it
    try { localStorage.removeItem(programKey(x.id)); } catch { /* ignore */ }   // deleted on another device
    return false;
  });
  for (const p of remote.values()) {
    const item = libItem(p.id);
    if (item) setOwner(item, p.owner);
    const summary = {
      name: p.name, group: p.groupName || '', updated: Date.parse(p.updatedAt) || Date.now(),
      section: p.section ?? null, unit: p.unit ?? null, year: p.year, term: p.term, publishedVersion: p.publishedVersion ?? null,
    };
    if (!item) { const added = { id: p.id, ...summary, version: p.version, cached: false }; setOwner(added, p.owner); library.items.push(added); }
    else if (item.version == null) item.version = 0;   // it's there after all: the next save compares the two
    else if (!item.dirty && p.version > item.version) Object.assign(item, summary, { stale: true });
    else if (!item.dirty && item.cached === false) Object.assign(item, summary, { version: p.version });
  }
  saveLibrary();
  forgetBases();   // bases of programs no longer here
  await ensureCurrent();
}

/** True when the open program has changes that haven't reached storage yet (typed in the last moment). */
const unsavedHere = () => localStorage.getItem(programKey(library.current)) !== JSON.stringify(state);

/** Before a program is opened: take the account's copy if it's newer. False if it can't be opened. */
async function fetchForOpen(id) {
  const item = libItem(id);
  if (!item || !signedIn() || item.dirty || item.version == null || item.hold) return !!item;
  try {
    const r = await api('GET', `/programs/${id}`);
    if (r.ok) {
      if (item.cached === false || item.stale || r.json.version !== item.version) storeRemote(r.json);
      return true;
    }
    library.items = library.items.filter((x) => x.id !== id);
    try { localStorage.removeItem(programKey(id)); } catch { /* ignore */ }
    saveLibrary();
    toast('That program was deleted on another device.');
    return false;
  } catch (err) {
    if (item.cached !== false && readJSON(programKey(id))) return true;   // offline: use the copy here
    if (!err.auth) toast('You\'re offline, and that program isn\'t on this device yet.', 'error');
    return false;
  }
}

/** If the open program has gone (deleted elsewhere, or left out at sign-in), open the newest; with none, none is open. */
async function ensureCurrent() {
  if (libItem(library.current) && inView(libItem(library.current))) return;
  for (const x of [...library.items].filter(inView).sort((a, b) => b.updated - a.updated)) {
    if (!(await fetchForOpen(x.id))) continue;
    library.current = x.id;
    state = normalise(readJSON(programKey(x.id)));
    undoStack = []; $('#btnUndo').disabled = true;
    save(); renderAll();
    return;
  }
  // None at all: none is open, and the page offers to start one (nothing is made until then)
  library.current = null;
  freshState();
  undoStack = []; $('#btnUndo').disabled = true;
  saveLibrary(); renderAll();
}

/** Takes the newer copy of the open program, unless there are changes here. */
async function checkCurrent() {
  const item = libItem(library.current);
  if (!item || item.dirty || item.version == null || item.hold || unsavedHere()) return;
  const r = await api('GET', `/programs/${item.id}`);
  const now = libItem(item.id);
  if (!r.ok || !now || now.dirty || library.current !== item.id || unsavedHere()) return;
  if (r.json.version === now.version) return;
  // Put together with anything here, and not while someone's typing (it waits, as a live update does)
  if (await takeTheirs(item.id, r.json)) return;
  if (busyEditing()) { liveWaiting = true; return; }
  storeRemote(r.json);
  toldOfChanges(item.id, r.json.updatedBy?.id || 'me', 'Updated with the changes from your other device.');
}

/** Catch up with the account: on arriving, on coming back to the page, and when the connection returns. */
async function catchUp() {
  if (!signedIn()) return;
  // Nothing on this device yet: the list shows it's loading until the account's programs are here
  const waiting = !library.items.length;
  if (waiting) { loadingPrograms = true; renderDirectory(); }
  try {
    await loadMe();
    await loadLibraries();
    await refreshPrograms();
    await checkCurrent();
    offline = false;
  } catch (err) {
    if (err.offline) offline = true;
  } finally {
    if (waiting) { loadingPrograms = false; renderDirectory(); }
  }
  refreshSaveState();
  if (pendingWork()) syncSoon(0);
}

/** Called when a program is deleted here: it goes to the account's bin too. */
function accountDeleted(item) {
  if (!signedIn() || item.version == null) return;
  library.deleted = [...(library.deleted || []), item.id];
  saveLibrary();
  syncSoon(0);
}

/* ---------------------------------------------------------------- one program without an account, three with a free one */

const isBlankProgram = (data) => !data?.branding?.groupName?.trim()
  && !(data?.rows || []).some((r) => !r.autoHoliday && (r.activity || r.description || r.notes));

function atLimit() {
  const limit = me?.programs?.limit;
  // A group library's programs don't count towards the person's cap
  return limit != null && library.items.filter((x) => !x.hold && !x.owner).length >= limit;
}

function showLimitBox(extra = '') {
  const limit = me?.programs?.limit ?? 1;
  const n = limit === 1 ? 'one program' : `${limit} programs`;
  // Once paid plans can be bought (the API has Stripe), Premium is offered beside deleting one
  const billing = me?.billing;
  const canBuy = !!billing?.available;
  const premium = canBuy
    ? `<p>Or get <strong>Premium</strong>: add the sections you run as your units, each with a program ready for every term. A$4 a month or A$36 a year${billing.trialAvailable ? ', with a 14-day free trial' : ''}. It works in every qStored app.</p>`
    : '<p class="hint">Premium, with a program every term for each section you run, is on its way.</p>';
  return modal({
    title: `A free account keeps ${n}`,
    body: `${extra}<p>Your account has ${n} already. To start another, delete the one you have. Deleted programs can be brought back for 30 days, under <strong>Data</strong> in your qStored account.</p>
      ${premium}`,
    buttons: canBuy
      ? [{ label: 'Not now', value: null, cls: 'btn-text' }, { label: 'Delete it', value: 'delete', cls: 'btn-outline' },
        { label: billing.trialAvailable ? 'Try Premium free' : 'Get Premium', value: 'premium', cls: 'btn-primary' }]
      : [{ label: 'Not now', value: null, cls: 'btn-text' }, { label: 'Delete it', value: 'delete', cls: 'btn-primary' }],
  }).then((choice) => {
    if (choice === 'delete') showDirectoryToDelete();
    // Billing, in the account site in a new tab; coming back here picks the new limit up (see start)
    if (choice === 'premium') window.open(`${QSTORED_ACCOUNT_URL}#/billing`, '_blank', 'noopener');
  });
}

/**
 * Asked before another program is started (New, opening a file).
 * Answers 'add', 'replace' (signed out: the one program on this device is replaced) or null.
 */
async function newProgramGate() {
  if (!accountsOn()) return 'add';
  if (signedIn() && ownMode() === 'group') { await groupOnlyBox(); return null; }
  if (signedIn()) {
    if (!atLimit()) return 'add';
    await showLimitBox();
    return null;
  }
  for (;;) {
    const choice = await modal({
      title: 'This device keeps one program',
      body: `<p>Without an account, the builder keeps one program on this device. <strong>Sign in</strong> (it's free) to save it to your account and open it on any device. An Individual plan adds a program every term for each section you run.</p>
        <p>Or replace the program on this device. Use <strong>Save file</strong> first to keep a copy of it.</p>`,
      buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Save file', value: 'file', cls: 'btn-outline' },
        { label: 'Replace it', value: 'replace', cls: 'btn-outline' }, { label: 'Sign in', value: 'signin', cls: 'btn-primary' }],
    });
    if (choice === 'file') { await saveProgramAs(); continue; }
    if (choice === 'signin') openSignIn();
    return choice === 'replace' ? 'replace' : null;
  }
}

/** Adds a program that was being kept on this device only to the account. */
async function addHeldToAccount(id) {
  const item = libItem(id);
  if (!item) return;
  delete item.hold;
  item.dirty = true;
  saveLibrary();
  refreshSaveState();
  await runSync();
  if (!libItem(id)?.hold && !offline) toast('Added to your account.');
}

/* ---------------------------------------------------------------- signing in and out */

const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

function policyLinks() {
  const links = [ACCOUNT.privacyUrl && `<a href="${esc(ACCOUNT.privacyUrl)}" target="_blank" rel="noopener">Privacy</a>`,
    ACCOUNT.termsUrl && `<a href="${esc(ACCOUNT.termsUrl)}" target="_blank" rel="noopener">Terms of use</a>`].filter(Boolean);
  return links.length ? `<p class="hint">${links.join(' · ')}</p>` : '';
}

/** A box with one field. Answers what was typed, or null. Enter presses the main button. */
function askFor({ title, body, label, type = 'text', value = '', button }) {
  const done = modal({
    title,
    body: `${body}<label class="field"><span>${esc(label)}</span><input type="${type}" id="askInput" value="${esc(value)}" autocomplete="${type === 'email' ? 'email' : 'off'}"></label>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: button, value: 'ok', cls: 'btn-primary' }],
  });
  const input = $('#askInput');
  input.focus(); input.select();
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#modal .btn-primary').click(); } };
  return done.then((choice) => (choice === 'ok' ? input.value.trim() : null));
}

const MS_LOGO = '<svg class="ms-logo" viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>';

/**
 * The sign-in box: Sign in with Microsoft (when it's on), an email link, or a password. Answers { email, password }
 * (no password: email a link), 'microsoft' or null.
 */
function askSignIn(email, usePassword) {
  const microsoft = ACCOUNT.microsoftSignIn;
  let withPassword = usePassword;
  const done = modal({
    title: 'Sign in',
    body: `<div data-login><p>Save your programs to your account, to use on any device. ${microsoft
      ? 'Sign in with your Microsoft account, get a link to sign in by email, or use your password if you\'ve added one.'
      : 'Enter your email and we\'ll send you a link to sign in, or use your password if you\'ve added one.'}</p>
      ${microsoft ? `<button class="btn btn-ms" type="button" data-i="2">${MS_LOGO}Sign in with Microsoft</button>
        <div class="or"><span>or with your email</span></div>` : ''}
      <label class="field"><span>Email</span><input type="email" id="askInput" name="username" value="${esc(email)}" autocomplete="username"></label>
      <label class="field" id="askPasswordField"><span>Password</span><input type="password" id="askPassword" autocomplete="current-password"></label>
      <button class="btn btn-text" type="button" id="btnAskPassword"></button>
      <p class="hint" id="askPasswordHint">Forgotten it, or never added one? Use an email link instead, then set a password on your <a href="${ACCOUNT_SITE}" target="_blank" rel="noopener">account page</a>.</p>
      ${policyLinks()}</div>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Email me a link', value: 'ok', cls: 'btn-primary' },
      { label: 'Sign in with Microsoft', value: 'microsoft', inBody: true }],
  });
  const input = $('#askInput'), pw = $('#askPassword');
  const show = () => {
    $('#askPasswordField').hidden = !withPassword;
    $('#askPasswordHint').hidden = !withPassword;
    $('#btnAskPassword').textContent = withPassword ? 'Email me a link instead' : 'Sign in with a password';
    $('#modal .btn-primary').textContent = withPassword ? 'Sign in' : 'Email me a link';
  };
  show();
  $('#btnAskPassword').onclick = () => { withPassword = !withPassword; show(); (withPassword && input.value ? pw : input).focus(); };
  if (!microsoft || email) { (withPassword && email ? pw : input).focus(); }
  const enter = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#modal .btn-primary').click(); } };
  input.onkeydown = enter; pw.onkeydown = enter;
  return done.then((choice) => (choice === 'ok' ? { email: input.value.trim(), password: withPassword ? pw.value : null } : choice));
}

async function openSignIn() {
  closePopover();
  let email = '';
  let usePassword = (() => { try { return localStorage.getItem(METHOD_KEY) === 'password'; } catch { return false; } })();
  for (;;) {
    const asked = await askSignIn(email, usePassword);
    if (asked === null) return;
    if (asked === 'microsoft') { await startMicrosoftSignIn(); return; }
    email = asked.email;
    usePassword = asked.password != null;
    if (!validEmail(email)) { toast('Please enter your email address.', 'error'); continue; }
    if (usePassword) {
      if (!asked.password) { toast('Enter your password.', 'error'); continue; }
      try {
        await signInWithPassword(email, asked.password);
      } catch (err) {
        toast(err.offline ? 'You\'re offline. Connect to the internet to sign in.' : err.message, 'error');
        continue;
      }
      renderAccountButton();
      await afterSignIn();
      return;
    }
    try {
      await sendSignInLink(email);
      break;
    } catch (err) {
      toast(err.offline ? 'You\'re offline. Connect to the internet to sign in.' : 'The link couldn\'t be sent. Check the address and try again.', 'error');
    }
  }
  try { localStorage.setItem(PENDING_EMAIL_KEY, email); } catch { /* they'll be asked for it again */ }
  await modal({
    title: 'We\'ve sent you a link',
    body: `<p>Open the email sent to <strong>${esc(email)}</strong> and tap the link in it. That signs you in, on this device or another.</p>
      <p class="hint">Nothing there after a minute? Look in your spam folder, or try again.</p>`,
    buttons: [{ label: 'OK', value: null, cls: 'btn-primary' }],
  });
}

/** The page was opened from a sign-in link: finish signing in. */
async function completeSignIn(oobCode) {
  history.replaceState(null, '', location.pathname);
  let email = localStorage.getItem(PENDING_EMAIL_KEY) || '';
  if (!email) {
    // Opened on a different device from the one that asked for the link
    email = await askFor({
      title: 'Finish signing in', body: '<p>Enter the email address the link was sent to.</p>',
      label: 'Email', type: 'email', button: 'Sign in',
    });
    if (!email) return;
  }
  try {
    await signInWithLink(email, oobCode);
  } catch (err) {
    toast(err.offline ? 'You\'re offline. Open the link again when you\'re connected.'
      : 'That link has been used or has run out. Press Sign in to get a new one.', 'error');
    return;
  }
  try { localStorage.removeItem(PENDING_EMAIL_KEY); } catch { /* ignore */ }
  renderAccountButton();
  await afterSignIn();
  await linkMicrosoft();
}

/** First sign-in on this device: offer to add what's here to the account, then show the account's programs. */
async function afterSignIn() {
  // A cache left by someone else's account doesn't belong to this one
  if (library.owner && library.owner !== session.uid) {
    library.items = library.items.filter((x) => x.version == null);
    library.deleted = [];
  }
  library.owner = session.uid;
  settingUp = true;
  try { await chooseWhatToAdd(); } finally { settingUp = false; }
  saveLibrary();
  toast(`Signed in as ${session.email}.`);
  await catchUp();   // with nothing of its own here, this opens the newest program in the account
  // Signed in from the setup wizard's first visit, into a group (an invite) or an account with programs: theirs
  // are what to show, not the wizard
  if (typeof welcomeClose === 'function' && accountHasPrograms()) welcomeClose();
}

async function chooseWhatToAdd() {
  if (unsavedHere()) save();
  try { await loadMe(); } catch { /* offline: carry on with what's here */ }

  const locals = library.items.filter((x) => x.version == null && !x.hold);
  const real = locals.filter((x) => !isBlankProgram(readJSON(programKey(x.id))));
  const hasPrograms = (me?.programs?.count || 0) > 0 || (me?.groups || []).length > 0;
  // An untouched starter program isn't worth a place in the account, if the account has programs of its own
  // (or is in a group: an invited leader starts with the group's programs)
  if (hasPrograms) {
    for (const x of locals.filter((l) => !real.includes(l))) {
      library.items = library.items.filter((i) => i !== x);
      try { localStorage.removeItem(programKey(x.id)); } catch { /* ignore */ }
    }
  }
  if (real.length) {
    const names = real.map((x) => `<strong>${esc(x.name)}</strong>`).join(', ');
    const add = await modal({
      title: `Add ${real.length === 1 ? 'this program' : 'these programs'} to your account?`,
      body: `<p>${names} ${real.length === 1 ? 'is' : 'are'} saved on this device. Adding ${real.length === 1 ? 'it' : 'them'} to your account lets you use ${real.length === 1 ? 'it' : 'them'} on any device.</p>`,
      buttons: [{ label: 'Not now', value: false, cls: 'btn-text' }, { label: 'Add to my account', value: true, cls: 'btn-primary' }],
    });
    if (!add) real.forEach((x) => { x.hold = 'asked'; });
  }
}

/* ---------------------------------------------------------------- Sign in with Microsoft */

/*
 * Firebase does the OAuth with Microsoft (its client id and secret are set in the Firebase console), through
 * its REST API, so no script from Google or Microsoft is loaded: createAuthUri gives Microsoft's sign-in
 * address, the leader signs in there and comes back to this page, and signInWithIdp turns what Microsoft
 * sent back into a Firebase sign-in, the same as an email link's.
 */
const idp = (path, body) => firebaseCall('identitytoolkit.googleapis.com', `/v1/accounts:${path}`, body);

/** Off to Microsoft to sign in. `link`: to link Microsoft to the account already signed in. */
async function startMicrosoftSignIn(link = false) {
  let r;
  try {
    r = await idp('createAuthUri', {
      providerId: 'microsoft.com', continueUri: location.origin + location.pathname, customParameter: { prompt: 'select_account' },
    });
    if (!r.authUri) throw new Error('no authUri');
  } catch (err) {
    toast(err.offline ? 'You\'re offline. Connect to the internet to sign in.'
      : 'Sign in with Microsoft isn\'t working just now. Use an email link instead.', 'error');
    return;
  }
  try { localStorage.setItem(IDP_KEY, JSON.stringify({ sessionId: r.sessionId, at: Date.now(), link })); } catch { /* it can't finish without it */ }
  if (state) save();   // the work on screen is kept
  location.assign(r.authUri);
}

/** Microsoft's answer, in this page's address (its query or fragment). */
function idpAnswer() {
  const query = new URLSearchParams(location.search);
  const frag = new URLSearchParams(location.hash.replace(/^#/, ''));
  const get = (k) => query.get(k) ?? frag.get(k);
  return (get('code') || get('id_token') || get('error')) ? { error: get('error'), describe: get('error_description') } : null;
}

/** Back from Microsoft: finish signing in (or linking). */
async function completeMicrosoftSignIn(answer) {
  const pending = readJSON(IDP_KEY);
  const requestUri = location.href;
  try { localStorage.removeItem(IDP_KEY); } catch { /* ignore */ }
  history.replaceState(null, '', location.pathname);
  if (answer.error) {
    toast(answer.error === 'access_denied' ? 'Microsoft sign-in was cancelled.' : 'Microsoft didn\'t sign you in. Try again, or use an email link.', 'error');
    return;
  }
  const linking = pending.link && signedIn();
  let r;
  try {
    r = await idp('signInWithIdp', {
      requestUri, sessionId: pending.sessionId, returnSecureToken: true, returnIdpCredential: true,
      ...(linking ? { idToken: await idToken() } : {}),
    });
  } catch (err) {
    toast(err.offline ? 'You\'re offline. Try again when you\'re connected.'
      : String(err.code || '').startsWith('FEDERATED_USER_ID_ALREADY_LINKED')
        ? 'That Microsoft account is already used by another qStored account.'
        : 'Microsoft sign-in didn\'t finish. Try again, or use an email link.', 'error');
    return;
  }
  if (linking) {
    if (r.idToken) setSession({ ...session, idToken: r.idToken, refreshToken: r.refreshToken || session.refreshToken, expiresAt: Date.now() + (+r.expiresIn || 3600) * 1000 });
    toast('Microsoft is linked. Next time, sign in with Microsoft.');
    catchUp();
    return;
  }
  if (r.needConfirmation || !r.idToken) { await askToLinkMicrosoft(r); return; }
  if (!r.email) { toast('That Microsoft account has no email address, so it can\'t be used here. Use an email link instead.', 'error'); return; }
  setSession({
    uid: r.localId, email: r.email, idToken: r.idToken, refreshToken: r.refreshToken,
    expiresAt: Date.now() + (+r.expiresIn || 3600) * 1000,
  });
  renderAccountButton();
  await afterSignIn();
}

/**
 * The Microsoft account's email already has a qStored account (made with an email link). Firebase keeps one
 * account per email, so this person signs in with an email link once more, and Microsoft is then linked to it.
 */
async function askToLinkMicrosoft(r) {
  const email = r.email || '';
  try { localStorage.setItem(LINK_KEY, JSON.stringify({ email, pendingToken: r.pendingToken || null, at: Date.now() })); } catch { /* ignore */ }
  const choice = await modal({
    title: 'Sign in with your email once',
    body: `<p>There's already a qStored account for <strong>${esc(email || 'this email')}</strong>, from signing in with an email link.
      Sign in that way once more, and Microsoft will be linked to it, so all your programs stay together.</p>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Email me a link', value: 'send', cls: 'btn-primary' }],
  });
  if (choice !== 'send' || !email) return;
  try {
    await sendSignInLink(email);
  } catch (err) {
    toast(err.offline ? 'You\'re offline. Connect to the internet to sign in.' : 'The link couldn\'t be sent. Try again.', 'error');
    return;
  }
  try { localStorage.setItem(PENDING_EMAIL_KEY, email); } catch { /* they'll be asked for it again */ }
  await modal({
    title: 'We\'ve sent you a link',
    body: `<p>Open the email sent to <strong>${esc(email)}</strong> and tap the link in it. Microsoft is linked once you're signed in.</p>`,
    buttons: [{ label: 'OK', value: null, cls: 'btn-primary' }],
  });
}

/** Signed in with an email link after Microsoft found the account: link Microsoft to it now. */
async function linkMicrosoft() {
  const link = readJSON(LINK_KEY);
  if (!link) return;
  try { localStorage.removeItem(LINK_KEY); } catch { /* ignore */ }
  if (Date.now() - link.at > 24 * 3600e3 || !signedIn() || (link.email && link.email.toLowerCase() !== session.email.toLowerCase())) return;
  if (link.pendingToken) {
    try {
      const r = await idp('signInWithIdp', {
        idToken: await idToken(), pendingToken: link.pendingToken, requestUri: location.origin + location.pathname, returnSecureToken: true,
      });
      if (r.idToken) setSession({ ...session, idToken: r.idToken, refreshToken: r.refreshToken || session.refreshToken, expiresAt: Date.now() + (+r.expiresIn || 3600) * 1000 });
      toast('Microsoft is linked. Next time, sign in with Microsoft.');
      return;
    } catch { /* the pending sign-in ran out: go round by Microsoft again */ }
  }
  const go = await modal({
    title: 'Link Microsoft?',
    body: '<p>You\'re signed in. Sign in with Microsoft once more to link it, and use it from then on.</p>',
    buttons: [{ label: 'Not now', value: false, cls: 'btn-text' }, { label: 'Link Microsoft', value: true, cls: 'btn-primary' }],
  });
  if (go) await startMicrosoftSignIn(true);
}

async function signOut() {
  closePopover();
  save();
  const waiting = library.items.filter((x) => x.hold || needsUpload(x));
  if (waiting.length) {
    const ok = await modal({
      title: 'Sign out?',
      body: `<p>${waiting.map((x) => `<strong>${esc(x.name)}</strong>`).join(', ')} ${waiting.length === 1 ? 'isn\'t' : 'aren\'t'} in your account yet, and will be removed from this device. Use <strong>Save file</strong> first to keep a copy.</p>`,
      buttons: [{ label: 'Cancel', value: false, cls: 'btn-text' }, { label: 'Sign out', value: true, cls: 'btn-danger' }],
    });
    if (!ok) return;
  }
  clearDevice();
}

/** Signing out clears this device's copy of the account, and starts again with one blank program. */
function clearDevice() {
  clearTimeout(syncTimer);
  // No group in view, at the site's root
  groupInView = null;
  if (location.pathname !== '/') history.replaceState(null, '', `/${location.hash}`);
  showGroupInView();
  try {
    library.items.forEach((x) => localStorage.removeItem(programKey(x.id)));
    forgetBases(() => true);
    // An empty library, not none: this isn't a first visit, so the welcome wizard stays away
    localStorage.setItem(LIB_KEY, JSON.stringify({ current: null, items: [] }));
    localStorage.removeItem(ME_KEY);
  } catch { /* ignore */ }
  setSession(null);
  accountLeaving = true;
  location.reload();
}
let accountLeaving = false;   // stops the page's last save from writing the program back

/* ---------------------------------------------------------------- the Sign in button and its menu */

function renderAccountButton() {
  // The app switcher lists the internal dashboard for sysadmins (the API is what refuses everyone else)
  const sysadmin = accountsOn() && signedIn() && !!me?.roles?.includes('sysadmin');
  $$('qs-app-switcher').forEach((el) => el.toggleAttribute('sysadmin', sysadmin));
  // The line under the sidebar says where programs are saved
  const where = $('#saveWhere');
  if (where && accountsOn()) {
    where.innerHTML = signedIn()
      ? 'Your programs save to your account as you work, and on this device when you\'re offline.'
      : 'Your program saves on this device. <strong>Sign in</strong> to save your programs to your account and use them on any device.';
  }
  renderDirectory();
  // Version history is for programs in the account
  const history = $('#btnHistory');
  if (history) history.hidden = !(accountsOn() && signedIn());
  const btn = $('#btnAccount');
  if (!btn) return;
  btn.hidden = !accountsOn();
  if (signedIn()) {
    const initial = ((me?.user?.name || session.email || '?').trim()[0] || '?').toUpperCase();
    btn.className = 'btn btn-ghost btn-account';
    btn.innerHTML = `<span class="avatar">${esc(initial)}</span>`;
    btn.title = `Signed in as ${session.email}`;
    btn.setAttribute('aria-label', 'Account');
  } else {
    btn.className = 'btn btn-outline btn-signin';
    btn.textContent = 'Sign in';
    btn.title = 'Save your programs to your account, to use on any device';
    btn.removeAttribute('aria-label');
  }
}

function openAccountMenu(anchor) {
  if (!signedIn()) { openSignIn(); return; }
  if (!pop.hidden && popCtx?.type === 'account') { closePopover(); return; }
  openPopover(anchor, `
    <div class="pop-title">${esc(me?.user?.name || 'Your account')}<div class="pop-sub pop-email">${esc(session.email)}</div></div>
    <div class="menu">
      ${myGroups().map((g) => `<button data-group-site="${esc(g.id)}" title="${esc(g.name)}'s members, units and settings (opens group.qstored.org)"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20a6 6 0 0 1 12 0M14 20a4 4 0 0 1 7-2.6"/></svg><span>${esc(g.name)}<small class="menu-sub">Members, units and settings</small></span></button>`).join('')}
      <button id="pAccount" title="Your name, plan, billing and data, across qStored's apps (opens account.qstored.org)"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>Account</button>
      <button id="pSignOut"><svg viewBox="0 0 24 24"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h9"/></svg>Sign out</button>
    </div>
    ${ACCOUNT.version ? `<div class="pop-version" title="The commit this copy of the Program Builder was built from">Version ${esc(ACCOUNT.version)}</div>` : ''}`, { type: 'account' });
  $('#pAccount').onclick = () => { closePopover(); openQstoredAccount(); };
  pop.querySelectorAll('[data-group-site]').forEach((b) => { b.onclick = () => { closePopover(); openGroupSite(b.dataset.groupSite); }; });
  $('#pSignOut').onclick = signOut;
}

/**
 * The qStored account site, in a new tab: the name, plan and billing, and the data (download, the bin of
 * deleted programs, delete the account). The same for every qStored app, so the builder keeps none of it.
 */
const QSTORED_ACCOUNT_URL = 'https://account.qstored.org/';
function openQstoredAccount() { window.open(QSTORED_ACCOUNT_URL, '_blank', 'noopener'); }

/* ---------------------------------------------------------------- start */

/* ---------------------------------------------------------------- Premium: version history and the family link */

const ACCOUNT_BILLING_URL = 'https://account.qstored.org/#/billing';

/** A Premium feature they don't have yet: what it does, and where to get it. */
async function premiumBox(feature, what) {
  const billing = me?.billing;
  const choice = await modal({
    title: `${feature} is part of Premium`,
    body: `<p>${what}</p>
      <p class="hint">${billing?.available
    ? `Premium is A$4 a month or A$36 a year${billing.trialAvailable ? ', with a 14-day free trial' : ''}, and works in every qStored app. A group's Group plan includes it for every leader.`
    : 'Paid plans are on their way.'}</p>`,
    buttons: billing?.available
      ? [{ label: 'Not now', value: null, cls: 'btn-text' }, { label: billing.trialAvailable ? 'Try Premium free' : 'Get Premium', value: 'premium', cls: 'btn-primary' }]
      : [{ label: 'OK', value: null, cls: 'btn-primary' }],
  });
  if (choice === 'premium') window.open(ACCOUNT_BILLING_URL, '_blank', 'noopener');
}

/** The open program, once it's in the account; null (having said why) if it isn't yet. */
async function programInAccount(why) {
  if (!signedIn()) {
    const go = await modal({
      title: 'Sign in first',
      body: `<p>${why} works with programs saved to your qStored account. Signing in is free.</p>`,
      buttons: [{ label: 'Not now', value: null, cls: 'btn-text' }, { label: 'Sign in', value: 'signin', cls: 'btn-primary' }],
    });
    if (go) openSignIn();
    return null;
  }
  const item = libItem(library.current);
  if (!item || item.hold) { toast("This program isn't in your account, so it can't be shared or have a history.", 'error'); return null; }
  if (item.version == null || item.dirty) {
    // Changes here not in the account yet: send them first
    await runSync();
    if (libItem(library.current)?.version == null) { toast("This program hasn't reached your account yet. Try again when you're online.", 'error'); return null; }
  }
  return library.current;
}

/** Calls the API, saying so if it can't be reached. Null if it couldn't. */
async function tryApi(method, path, options) {
  try {
    return await api(method, path, options);
  } catch (err) {
    if (!err.auth) toast('You\'re offline. Try again when you\'re back online.', 'error');
    return null;
  }
}

async function openHistoryBox() {
  const id = await programInAccount('Version history');
  if (!id) return;
  const r = await tryApi('GET', `/programs/${id}/versions`);
  if (!r) return;
  if (errorCode(r) === 'premium_required') {
    premiumBox('Version history', 'Your program is kept as it changes, for 90 days, and any earlier version can be brought back: for when a week was deleted by mistake, or you liked it better before.');
    return;
  }
  if (!r.ok) { toast(errorText(r), 'error'); return; }
  const { versions, current } = r.json;
  const buttons = [{ label: 'Close', value: null, cls: 'btn-primary' }];
  const rows = versions.map((v) => {
    buttons.push({ label: 'Restore', value: v.id, inBody: true });
    const who = v.by?.id === session?.uid ? 'you' : (v.by?.name || 'another leader');
    return `<li><span><b>${esc(relTime(Date.parse(v.at)))}</b> <span class="hint-inline">· before a change by ${esc(who)}</span></span>
      <button class="btn btn-outline btn-sm" data-i="${buttons.length - 1}">Restore</button></li>`;
  }).join('');
  const choice = await modal({
    title: 'Version history',
    body: `<p>Before this program changes, what it was is kept (at most every 10 minutes) for 90 days. Restore one to bring it back: what the program is now is kept too, so you can change your mind.</p>
      <p class="hint">Now: saved ${esc(relTime(Date.parse(current.updatedAt)))}${current.updatedBy?.name ? ` by ${esc(current.updatedBy.id === session?.uid ? 'you' : current.updatedBy.name)}` : ''}.</p>
      ${rows ? `<ul class="history-list" id="historyList">${rows}</ul>` : '<p class="hint" id="historyEmpty">Nothing kept yet. Earlier versions appear here once the program changes.</p>'}`,
    buttons,
  });
  if (!choice) return;
  const v = versions.find((x) => x.id === choice);
  const sure = await modal({
    title: 'Restore this version?',
    body: `<p>The program goes back to how it was ${esc(relTime(Date.parse(v.at)))}. What it is now is kept in the history.</p>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Restore', value: 'yes', cls: 'btn-primary' }],
  });
  if (!sure) return;
  const back = await tryApi('POST', `/programs/${id}/versions/${encodeURIComponent(choice)}/restore`);
  if (!back) return;
  if (!back.ok) { toast(errorText(back), 'error'); return; }
  storeRemote(back.json);
  toast('Restored. The version you replaced is in the history.');
}

async function openShareBox() {
  const id = await programInAccount('A live link for families');
  if (!id) return;
  const r = await tryApi('GET', `/programs/${id}/share`);
  if (!r) return;
  if (!r.ok) { toast(errorText(r), 'error'); return; }
  let link = r.json.link;
  const groupLink = r.json.group;   // a library program's link is the group's
  if (!link && groupLink && !r.json.premium) {
    toast(`${libraryName(`group:${groupLink.id}`)} is part of the Group plan, which the group's owner starts on the group site.`, 'error');
    return;
  }
  if (!link && groupLink && !groupLink.canManage) {
    await modal({ title: "The group's live link", body: `<p>This program is in ${esc(libraryName(`group:${groupLink.id}`))}, so it goes on the group's live link for its section. The group's owner or an admin turns that on; then anyone in the group can publish to it.</p>`, buttons: [{ label: 'OK', value: null, cls: 'btn-primary' }] });
    return;
  }
  if (!link && !r.json.premium) {
    premiumBox('A live link for families', 'A page families can bookmark that always shows the latest program, and a calendar they add once that updates itself. No more sending a new PDF after every change.');
    return;
  }
  const section = (state.branding.sectionName || 'section').trim();
  for (;;) {
    if (!link) {
      const on = await modal({
        title: 'A live link for families',
        body: `<p>Turn on one link for your ${esc(section)} programs: a page families add to their home screen once, and a calendar they add once. They show the program as you <b>publish</b> it (this one is published as it is now), so small changes don't reach families until you're ready. They move on to each new term's published program by themselves.</p>
          <p class="hint">Anyone with the link can see the program, so share it with families only (the group's Facebook page or newsletter is fine). It isn't listed by search engines, leaders' phone numbers stay hidden unless you choose to show them, and you can turn it off or make a new link at any time.</p>`,
        buttons: [{ label: 'Not now', value: null, cls: 'btn-text' }, { label: 'Turn on the link', value: 'on', cls: 'btn-primary' }],
      });
      if (!on) return;
      const made = await tryApi('PUT', `/programs/${id}/share`, { body: {} });
      if (!made) return;
      if (errorCode(made) === 'premium_required') { premiumBox('A live link for families', 'A page families can bookmark that always shows the latest program.'); return; }
      if (!made.ok) { toast(errorText(made), 'error'); return; }
      link = made.json.link;
    }
    // Keep the list's record of what's published in step with the API's
    const here = libItem(id);
    if (here) { here.publishedVersion = link.published?.version ?? null; saveLibrary(); refreshPublishButton(); }
    const status = !link.published
      ? `<p class="share-status" id="shareStatus">This program isn't published, so families can't see it. <b>Publish</b> it when it's ready.</p>`
      : link.changed
        ? `<p class="share-status changes" id="shareStatus">You've changed this program since it was published ${esc(relTime(Date.parse(link.published.at)))}. Families see those changes when you <b>publish</b> them.</p>`
        : `<p class="share-status" id="shareStatus">Families see this program as published ${esc(relTime(Date.parse(link.published.at)))}. Changes you make reach them when you publish again.</p>`;
    const showing = link.showing
      ? (link.showingThis
        ? `<p class="share-showing" id="shareShowing">Showing <b>this program</b>${link.chosen ? ', by your choice, until its term ends' : ''}.</p>`
        : `<p class="share-showing" id="shareShowing">Showing <b>${esc(link.showing.name)}</b> now. It moves on to this program ${esc(link.showing.term ? `when Term ${link.showing.term} ends` : 'when that term ends')}, or you can show it now.</p>`)
      : '';
    const pending = modal({
      title: `A live link for your ${section}`,
      body: `${status}${showing}
        <label class="share-label" for="shareUrl">The family page</label>
        <div class="share-link"><input id="shareUrl" type="text" readonly value="${esc(link.url)}"><button class="btn btn-outline btn-sm" type="button" data-copy="shareUrl">Copy</button></div>
        <label class="share-label" for="shareCal">A calendar that updates itself</label>
        <div class="share-link"><input id="shareCal" type="text" readonly value="${esc(link.calendarUrl)}"><button class="btn btn-outline btn-sm" type="button" data-copy="shareCal">Copy</button></div>
        <label class="share-check"><input type="checkbox" id="sharePhones"${link.showPhones ? ' checked' : ''}> Show leaders' phone numbers</label>
        <p class="hint">One link for all your ${esc(section)} programs: it shows the published term that's on (or next), and moves on by itself when a term ends. Families add the page to their home screen and the calendar once, and keep them. If the link has gone further than you meant, make a new link: the old one stops working.</p>`,
      buttons: [{ label: 'Turn off', value: 'off', cls: 'btn-text' }, { label: 'Make a new link', value: 'renew', cls: 'btn-outline' },
        ...(link.showingThis ? [] : [{ label: 'Show this program now', value: 'show', cls: 'btn-outline' }]),
        { label: 'Open the page', value: 'open', cls: 'btn-outline' },
        ...(link.changed ? [{ label: link.published ? 'Publish changes' : 'Publish', value: 'publish', cls: 'btn-primary' }, { label: 'Done', value: null, cls: 'btn-outline' }]
          : [{ label: 'Done', value: null, cls: 'btn-primary' }])],
    });
    const box = $('#modal .modal');
    box.querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const input = $(`#${b.dataset.copy}`);
        try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand?.('copy'); }
        b.textContent = 'Copied';
        setTimeout(() => { b.textContent = 'Copy'; }, 1500);
      };
    });
    $('#sharePhones').onchange = async (e) => {
      const want = e.target.checked;
      const changed = await tryApi('PUT', `/programs/${id}/share`, { body: { showPhones: want } });
      if (changed?.ok) { link = changed.json.link; toast(want ? 'Phone numbers now show on the page.' : 'Phone numbers are now hidden.'); } else {
        e.target.checked = !want;
        if (changed) toast(errorText(changed), 'error');
      }
    };
    const choice = await pending;
    if (choice === 'open') { window.open(link.url, '_blank', 'noopener'); return; }
    if (choice === 'publish') {
      if ((await publishCurrent()) !== undefined) {
        const again = await tryApi('GET', `/programs/${id}/share`);
        if (again?.ok && again.json.link) link = again.json.link;
      }
      continue;
    }
    if (choice === 'show') {
      const shown = await tryApi('POST', `/programs/${id}/share/show`);
      if (shown?.ok) { link = shown.json.link; toast('Published, and the link now shows this program.'); } else if (shown) toast(errorText(shown), 'error');
      continue;
    }
    if (choice === 'renew') {
      const sure = await modal({
        title: 'Make a new link?',
        body: `<p>The current link for your ${esc(section)} programs, and the calendar families added with it, stop working straight away. Share the new one with families.</p>
          <p class="hint">Families who put this link together with their other children's (one page for all their programs) keep seeing it there, unless you stop that too: for when the link has been shared too widely.</p>
          <label class="check-line"><input type="checkbox" id="renewCutOff"> Also take it off families' combined pages</label>`,
        buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Make a new link', value: 'yes', cls: 'btn-primary' }],
      });
      if (sure) {
        const cutOff = !!$('#renewCutOff')?.checked;
        const renewed = await tryApi('POST', `/programs/${id}/share/renew`, { body: { cutOff } });
        if (renewed?.ok) { link = renewed.json.link; toast('New link made. The old one no longer works.'); } else if (renewed) toast(errorText(renewed), 'error');
      }
      continue;
    }
    if (choice === 'off') {
      const sure = await modal({
        title: 'Turn the link off?',
        body: '<p>The page and the calendar stop working for families. You can turn on a new link later.</p>',
        buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Turn off', value: 'yes', cls: 'btn-primary' }],
      });
      if (!sure) continue;
      const off = await tryApi('DELETE', `/programs/${id}/share`);
      if (off?.ok) toast('The link is off.');
      else if (off) toast(errorText(off), 'error');
    }
    return;
  }
}


/* ---------------------------------------------------------------- a group's library (the Group plan) */

const GROUP_SITE_URL = 'https://group.qstored.org/';
/** A group's own page on the group site, in a new tab: `page` is members, programs (units and styling) or settings. */
function openGroupSite(gid, page = 'members') {
  window.open(`${GROUP_SITE_URL}g/${encodeURIComponent(gid)}/#/${page}`, '_blank', 'noopener');
}
const LIBRARIES_KEY = 'qstored.libraries';   // each group's units and styling, for offline
/*
 * The group in view, chosen with the group switcher in the bar: its library is listed beside the person's own
 * programs, and the address says which it is (/g/{gid}/). '' is none (their own programs only), and null is not
 * chosen yet. It's shared with qStored's other apps (window.qsGroup, in qstored-switcher.js); an address with a
 * group in it wins. Programs of their other groups stay on this device, out of view until it's switched to.
 */
let groupInView = null;
const MINE_ONLY_KEY = 'qstored.mineOnly';   // chose "My programs": no group, on this device
/** Every group the person is in (from /me), each with `plan`: the Group plan, which opens its library. */
const allGroups = () => (signedIn() && me?.groups) || [];
/** The groups whose libraries are shown: the group in view (none, or one). */
const myGroups = () => allGroups().filter((g) => g.id === groupInView);
/** Whether a program is shown: the person's own, or the group in view's. */
const inView = (x) => !x?.owner || x.owner === `group:${groupInView}`;
/** The group in the address: /g/{gid}/, or ?g={gid} as 404.html passes it on. */
const groupInAddress = () => /^\/g\/([A-Za-z0-9_-]+)/.exec(location.pathname)?.[1] || new URLSearchParams(location.search).get('g');

/** Chooses the group in view once /me is in: the address's, the one shared across qStored's apps, or the first. */
function pickGroup() {
  const groups = allGroups();
  const has = (id) => !!id && groups.some((g) => g.id === id);
  if (signedIn() && (groupInView === null || (groupInView && !has(groupInView)))) {
    const asked = groupInAddress();
    const shared = window.qsGroup?.get(me.user.id);
    let mineOnly = false;
    try { mineOnly = localStorage.getItem(MINE_ONLY_KEY) === '1'; } catch { /* no */ }
    groupInView = has(asked) ? asked : has(shared) ? shared : mineOnly ? '' : groups[0]?.id || '';
    if (asked && !has(asked)) toast("You're not in that group, or it's gone.", 'error');
  }
  showGroupInView();
}

/** The address, the bar's switchers and the shared choice, for the group in view. */
function showGroupInView() {
  const shown = signedIn() && allGroups().length > 0;
  if (groupInView === null || !signedIn()) {   // not chosen yet: the address is left as it came
    for (const el of document.querySelectorAll('qs-group-switcher')) el.hidden = true;
    document.body.classList.remove('has-groups');
    return;
  }
  const path = groupInView ? `/g/${encodeURIComponent(groupInView)}/` : '/';
  const search = new URLSearchParams(location.search);
  search.delete('g');
  const q = search.toString();
  if (location.pathname !== path || location.search !== (q ? `?${q}` : '')) history.replaceState(null, '', path + (q ? `?${q}` : '') + location.hash);
  for (const el of document.querySelectorAll('qs-group-switcher')) {
    el.hidden = !shown;
    el.groups = allGroups();
    el.current = groupInView || '';
  }
  document.body.classList.toggle('has-groups', shown);
}

/** Switches the group in view (the bar's switcher): its library, and a program that's in view. */
async function changeGroup(gid) {
  groupInView = gid || '';
  if (me) window.qsGroup?.set(me.user.id, groupInView || null);
  try { if (groupInView) localStorage.removeItem(MINE_ONLY_KEY); else localStorage.setItem(MINE_ONLY_KEY, '1'); } catch { /* this visit only */ }
  showGroupInView();
  if (!inView(libItem(library.current))) { save(); library.current = null; }
  loadingPrograms = true;
  renderDirectory();
  await loadLibraries().catch(() => null);
  await refreshPrograms().catch(() => null);
  loadingPrograms = false;
  if (!library.current) await ensureCurrent();
  renderAll();
}
document.addEventListener('qs-group-change', (e) => { void changeGroup(e.detail.id); });
const groupFor = (owner) => myGroups().find((g) => owner === `group:${g.id}`) || null;
const managesGroup = (g) => !!g && (g.role === 'owner' || g.role === 'admin');
/** "1st Example's library", for a library program's owner. */
const libraryName = (owner) => `${groupFor(owner)?.name || 'The group'}'s library`;

/**
 * Each group's library, from the group site's Programs page: { plan, canManage, units: [{ id, name, section }], styling }.
 * Units are the sections as the group runs them (two Cubs packs, say); the styling is on every library program, and
 * can't be changed here (the API puts it on too, so it's the same everywhere).
 */
let libraries = new Map(Object.entries(stored(LIBRARIES_KEY) || {}));

/*
 * The person's own programs, by their plan (/me's programs.mode, and /me/units):
 *   one    no plan: one program of their own
 *   units  their own Individual plan: their own units (added here), each with a program a term, as a group's are
 *   group  only a group's Group plan: they work in its library; their own programs are read only, to move in
 * Their own units are kept as a library with the key 'me', so the term tabs work the same for both.
 */
const OWN_KEY = 'qstored.ownUnits';
let ownSpace = stored(OWN_KEY) || { mode: 'one', units: [], region: null };
const ownMode = () => (signedIn() ? me?.programs?.mode || ownSpace.mode || 'one' : 'one');
async function loadOwnUnits() {
  const r = await api('GET', '/me/units').catch(() => null);
  if (!r?.ok) return;
  ownSpace = r.json;
  try { localStorage.setItem(OWN_KEY, JSON.stringify(ownSpace)); } catch { /* not needed to carry on */ }
}

/** A library by its owner: a group's ('group:{id}'), or the person's own units ('me'). */
const libraryOf = (owner) => {
  if (!owner || owner === 'me') return ownMode() === 'units' ? { units: ownSpace.units, region: ownSpace.region, styling: null, myUnits: 'all', plan: true } : null;
  const g = groupFor(owner);
  return g ? libraries.get(g.id) || null : null;
};
/** A group's units, in the Scouts order of their sections, then by name. */
function unitsOf(gid) {
  const order = Object.keys(SECTIONS);
  const units = gid === 'me' ? (ownMode() === 'units' ? ownSpace.units : []) : libraries.get(gid)?.units;
  return [...(units || [])].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || a.name.localeCompare(b.name));
}

async function loadLibraries() {
  await loadOwnUnits();
  const groups = myGroups();
  const got = await Promise.all(groups.map((g) => api('GET', `/groups/${g.id}/library`).catch(() => null)));
  groups.forEach((g, i) => { if (got[i]?.ok) libraries.set(g.id, got[i].json); });
  for (const gid of [...libraries.keys()]) if (!groups.some((g) => g.id === gid)) libraries.delete(gid);
  try { localStorage.setItem(LIBRARIES_KEY, JSON.stringify(Object.fromEntries(libraries))); } catch { /* not needed to carry on */ }
  applyLibrary();
  renderDirectory();
}

/** The branding the group sets for a library program (so it's locked here), with its values. */
function libraryBranding(s, owner) {
  const lib = libraryOf(owner);
  if (!lib) return {};
  const out = {};
  const unit = lib.units?.find((u) => u.id === s.unit);
  if (unit) { out.section = unit.section; out.sectionName = unit.name; }
  const st = lib.styling;
  if (st) {
    Object.assign(out, st.shared || {});
    Object.assign(out, st.sections?.[out.section || s.branding.section] || {});
  }
  return out;
}

/**
 * Puts the group's styling, and its unit's section, on a program in a library (the open one, unless `s` and its
 * `owner` are given). True if it changed anything.
 */
function applyLibrary(s = state, owner = libItem(library.current)?.owner, rerender = true) {
  if (!s) return false;
  const set = owner ? libraryBranding(s, owner) : s.unit ? libraryBranding(s, 'me') : {};
  let changed = false;
  for (const [k, v] of Object.entries(set)) {
    if (JSON.stringify(s.branding[k]) !== JSON.stringify(v)) { s.branding[k] = v; changed = true; }
  }
  if (s === state) {
    lockStyling(Object.keys(set));
    if (changed && rerender) renderAll();
  }
  return changed;
}

/**
 * Locks the Styling settings the group sets. Nothing is written on the page about it: hovering a locked setting says
 * whose it is and where it's changed (a tooltip on its label, since a disabled control shows none in every browser).
 */
function lockStyling(keys) {
  const locked = new Set(keys);
  const g = groupFor(libItem(library.current)?.owner);
  const why = g
    ? `Set by ${g.name}'s styling. ${managesGroup(g) ? 'Change it on the group site (Programs).' : "The group's owner and admins change it on the group site."}`
    : '';
  const tip = (el, on) => { if (on && why) el.title = why; else el.removeAttribute('title'); };
  document.querySelectorAll('[data-bind^="branding."]').forEach((el) => {
    const on = locked.has(el.dataset.bind.slice('branding.'.length));
    el.disabled = on;
    const field = el.closest('.field');
    field?.classList.toggle('locked', on);
    if (field) tip(field, on);
  });
  const logo = locked.has('logo');
  for (const id of ['#btnLogo', '#btnLogoClear']) { const b = $(id); if (b) b.disabled = logo; }
  const logoField = $('#btnLogo')?.closest('.field');
  logoField?.classList.toggle('locked', logo);
  if (logoField) tip(logoField, logo);
}

/** The units of a group whose programs this person looks after: all of them, or the ones they're given. */
function myUnitsOf(gid) {
  const mine = gid === 'me' ? 'all' : libraries.get(gid)?.myUnits ?? 'all';
  return unitsOf(gid).filter((u) => mine === 'all' || mine.includes(u.id));
}

/**
 * Where a new program can be kept: the person's own, or one of their units in a group's library (with the Group
 * plan). A group with no units yet takes programs with no unit, from those who look after every unit.
 */
function placesForPrograms() {
  const places = [{ value: 'me', label: 'My programs' }];
  for (const g of myGroups().filter((x) => x.plan)) {
    const units = myUnitsOf(g.id);
    if (units.length) for (const u of units) places.push({ value: `group:${g.id}|${u.id}`, label: `${g.name} · ${u.name}` });
    else if (!unitsOf(g.id).length && (libraries.get(g.id)?.myUnits ?? 'all') === 'all') places.push({ value: `group:${g.id}|`, label: `${g.name}'s library` });
  }
  return places;
}
function splitPlace(v) {
  const [owner, unit] = (v || 'me').split('|');
  return { owner: owner === 'me' ? undefined : owner, unit: unit || null };
}

/** Moves a program into a group's library ('group:{id}', for a unit) or out to the person's own ('me'). */
async function moveProgram(id, to, unit = null, replace = false) {
  const item = libItem(id);
  if (!item) return false;
  if (item.dirty || item.version == null) await runSync();
  // Into a group's unit: the unit goes with the move (and, asked first, in place of the unit's program for the term)
  const r = await tryApi('POST', `/programs/${id}/move`, { body: to === 'me' ? { to } : { to, unit, ...(replace ? { replace: true } : {}) } });
  if (!r) return false;
  if (errorCode(r) === 'program_limit') { showLimitBox(); return false; }
  if (!r.ok) { toast(errorText(r), 'error'); return false; }
  const now = libItem(id);
  if (now) { setOwner(now, r.json.owner); now.version = r.json.version; now.unit = r.json.unit ?? null; saveLibrary(); }
  // The account's copy has the unit (or none): take it, so this device matches
  const got = await tryApi('GET', `/programs/${id}`);
  if (got?.ok) storeRemote(got.json);
  if (id === library.current) applyLibrary();
  renderDirectory(); refreshSaveState();
  await loadMe();
  if (replace) await refreshPrograms().catch(() => null);   // the one it replaced is in the bin now
  return true;
}

/** The program a unit already has for the open program's term (a place's `group:{gid}|{unit}`), other than `id`. */
function takenFor(place, id) {
  const { owner, unit } = splitPlace(place);
  if (!owner || !unit || !state.term?.year || !state.term?.term) return null;
  return library.items.find((x) => x.id !== id && x.owner === owner && x.unit === unit && x.year === state.term.year && x.term === state.term.term) || null;
}

/** The Group library box: where the open program is kept, moving it into a unit of a group's library, or out. */
async function openLibraryBox() {
  if (!signedIn()) { await programInAccount("A group's library"); return; }
  await loadMe().catch(() => null);
  const groups = myGroups();
  const site = `<a href="${GROUP_SITE_URL}#/programs" target="_blank" rel="noopener">group site</a>`;
  if (!groups.length) {
    const go = await modal({
      title: "A group's library",
      body: `<p>With the <b>Group plan</b>, a Scout group keeps its programs in a library every leader can open and change, under its units, so they stay with the group when a leader moves on. Every program has the group's styling.</p>
        <p class="hint">You're not in a group yet. A group is set up, and leaders invited, on the group site.</p>`,
      buttons: [{ label: 'Close', value: null, cls: 'btn-text' }, { label: 'Open the group site', value: 'go', cls: 'btn-primary' }],
    });
    if (go) window.open(GROUP_SITE_URL, '_blank', 'noopener');
    return;
  }
  const id = await programInAccount("A group's library");
  if (!id) return;
  await loadLibraries().catch(() => null);
  const item = libItem(id);
  const here = groupFor(item?.owner);
  const buttons = [{ label: 'Close', value: null, cls: 'btn-text' }];
  let body;
  if (here) {
    const unit = unitsOf(here.id).find((u) => u.id === state.unit);
    body = `<p>This program is in <b>${esc(libraryName(item.owner))}</b>${unit ? `, for <b>${esc(unit.name)}</b>` : ''}. Every leader in ${esc(here.name)} can open and change it, and it stays with the group when a leader moves on. Its styling is the group's, set on the ${site}.</p>
      ${here.plan ? '' : `<p class="hint">${esc(here.name)} doesn't have the Group plan now, so the library's programs can be opened and printed, but not changed.</p>`}`;
    if (managesGroup(here)) buttons.push({ label: 'Move to my programs', value: 'out', cls: 'btn-outline' });
  } else {
    const places = placesForPrograms().filter((p) => p.value !== 'me');
    // Each unit keeps one program a term: one already there for this term is said so (moving there replaces it)
    const termWords = state.term?.term && state.term?.year ? `Term ${state.term.term} ${state.term.year}` : '';
    const label = (p) => { const t = takenFor(p.value, id); return t ? `${p.label}: already has ${termWords}` : p.label; };
    body = `<p>This program is <b>yours</b>. Moving it to a group's library lets every leader in the group open and change it, and it stays with the group if you move on. It takes the group's styling, and no longer counts towards your own programs.</p>
      ${places.length ? `<label class="field"><span>Move it to</span><select id="moveTo"><option value="" selected disabled>Choose a unit…</option>${places.map((p) => `<option value="${esc(p.value)}"${takenFor(p.value, id) ? ' class="taken"' : ''}>${esc(label(p))}</option>`).join('')}</select></label>
        ${termWords && places.some((p) => takenFor(p.value, id)) ? `<p class="hint">A unit marked <i>already has ${esc(termWords)}</i> keeps one program a term: moving there replaces it (you're asked first).</p>` : ''}` : ''}
      ${groups.filter((g) => !g.plan).map((g) => `<p class="hint">${esc(g.name)}'s library is part of the Group plan, which the group's owner starts on the ${site}.</p>`).join('')}
      ${groups.some((g) => g.plan && !unitsOf(g.id).length) ? `<p class="hint">The group's units, such as two Cubs packs, are set on the ${site}'s Programs page.</p>` : ''}`;
    if (places.length) buttons.push({ label: 'Move', value: 'in', cls: 'btn-primary' });
  }
  const choice = await modal({ title: "The group's library", body, buttons });
  if (choice === 'in') {
    const place = $('#moveTo')?.value;
    if (!place) { toast('Choose the unit to move it to.', 'error'); return openLibraryBox(); }
    const { owner, unit } = splitPlace(place);
    // That unit has a program for this term already: replacing it is asked, plainly
    const taken = takenFor(place, id);
    let replace = false;
    if (taken) {
      const unitName = unitsOf(owner.slice('group:'.length)).find((u) => u.id === unit)?.name || 'That unit';
      const ok = await modal({
        title: `Replace ${esc(unitName)}'s Term ${state.term.term} ${state.term.year} program?`,
        body: `<p><b>${esc(unitName)}</b> already has a program for Term ${state.term.term} ${state.term.year}: <b>${esc(taken.name)}</b>. A unit keeps one program a term, so moving yours there <b>replaces it</b>.</p>
          <p>Theirs goes to the bin, and can be brought back for 30 days (if yours is moved out first). Every leader in the unit then sees yours.</p>`,
        buttons: [{ label: 'Cancel', value: false, cls: 'btn-text' }, { label: 'Replace it', value: true, cls: 'btn-danger' }],
      });
      if (!ok) return;
      replace = true;
    }
    if (owner && await moveProgram(id, owner, unit, replace)) toast(replace ? `Moved to ${libraryName(owner)}, in place of ${taken.name}.` : `Moved to ${libraryName(owner)}.`);
  } else if (choice === 'out') {
    if (await moveProgram(id, 'me')) toast('Moved to your programs.');
  }
}

/* ---------------------------------------------------------------- a group's terms: one program a term for each unit */

/** Today, as the program's dates are written (2026-11-18), on this device's clock. */
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The state a group's terms follow: the group's, else the open program's, else South Australia. */
const regionOf = (gid) => (gid === 'me' ? ownSpace.region : libraries.get(gid)?.region) || state?.term?.region || 'SA';

/**
 * Every term the builder knows for a state, in order: { year, term, start, end }. Past the years it knows the
 * dates of, terms carry on without dates (the leader enters them), so there are always terms ahead.
 */
function termsFor(region) {
  const known = TERM_DATES[region] || {};
  const out = Object.keys(known).map(Number).sort((a, b) => a - b)
    .flatMap((year) => known[year].map(([start, end], i) => ({ year, term: i + 1, start, end })));
  const last = out.at(-1) || { year: new Date().getFullYear() - 1, term: 4 };
  for (let year = last.year + 1; year <= last.year + 2; year++) {
    for (let term = 1; term <= 4; term++) out.push({ year, term, start: '', end: '' });
  }
  return out;
}

/** A term is over once its last day has passed. A term with no dates isn't. */
const termOver = (t) => !!t?.end && t.end < todayISO();

/** The terms a unit's tabs show: the four from the one that's on (or next), and what's before and after them. */
function termTabs(region) {
  const all = termsFor(region);
  let from = all.findIndex((t) => !termOver(t));
  if (from < 0) from = all.length;
  return { past: all.slice(0, from), shown: all.slice(from, from + 4), later: all.slice(from + 4, from + 8) };
}

/** The open program, if it's a group library's and its term has ended: kept as it was. */
function libraryReadOnly() {
  const item = typeof libItem === 'function' ? libItem(library.current) : null;
  if (!item) return false;
  if (!item.owner && signedIn() && ownMode() === 'group') return 'group';   // their own, while a Group plan covers them
  return (item.owner || state?.unit) && termOver(state?.term) ? 'past' : false;
}

/** A unit's program for a term, from the programs list. */
const programFor = (owner, unit, year, term) =>
  library.items.find((x) => (x.owner || 'me') === owner && x.unit === unit && +x.year === year && +x.term === term && !x.hold);

/**
 * The programs list's part for a group's library: each of the person's units, with a tab for each of its next four
 * terms (a program, or one to start), and More for earlier and later terms. Programs outside those (no unit, or no
 * term) are listed after, as before.
 */
function libraryTermsHTML(g, items, itemHTML) {
  const owner = g.id === 'me' ? 'me' : `group:${g.id}`;
  const units = myUnitsOf(g.id);
  const { shown } = termTabs(regionOf(g.id));
  const label = (t) => `T${t.term} ${String(t.year).slice(2)}`;
  const tab = (u, t) => {
    const p = programFor(owner, u.id, t.year, t.term);
    const open = p && p.id === library.current;
    return p
      ? `<button type="button" class="term-tab has" data-open="${esc(p.id)}"${open ? ' aria-current="true"' : ''} title="${esc(`${u.name}, Term ${t.term} ${t.year}`)}">${label(t)}</button>`
      : `<button type="button" class="term-tab" data-term="${esc(`${owner}|${u.id}|${t.year}|${t.term}`)}"${g.plan ? '' : ' disabled'} title="${esc(`Start ${u.name}'s Term ${t.term} ${t.year} program`)}">${label(t)}</button>`;
  };
  const unitHTML = units.map((u) => `
    <div class="dir-unit" data-unit="${esc(u.id)}">
      <div class="dir-unit-head"><span class="dir-dot" style="background:${esc(SECTIONS[u.section]?.color || '#999')}"></span>${esc(u.name)}</div>
      <div class="term-tabs" role="group" aria-label="${esc(u.name)}'s terms">${shown.map((t) => tab(u, t)).join('')}
        <button type="button" class="term-tab more" data-terms-more="${esc(`${g.id}|${u.id}`)}" aria-label="${esc(u.name)}: earlier and later terms" title="Earlier and later terms">…</button>
      </div>
    </div>`).join('');
  const inTabs = (x) => units.some((u) => u.id === x.unit) && x.year && x.term;
  const others = items.filter((x) => !inTabs(x));
  return unitHTML + (others.length ? `<div class="dir-unit"><div class="dir-unit-head">${units.length ? 'Other programs' : ''}</div>${others.map(itemHTML).join('')}</div>` : '')
    + (units.length ? '' : `<p class="dir-empty">${esc(g.name)}'s units are set on the group site.</p>`);
}

/** More, for a unit: its earlier terms' programs (kept as they were) and the terms after the four shown. */
function openTermsMenu(anchor, gid, unitId) {
  const owner = gid === 'me' ? 'me' : `group:${gid}`;
  const u = unitsOf(gid).find((x) => x.id === unitId);
  if (!u) return;
  const { past, later } = termTabs(regionOf(gid));
  const plan = owner === 'me' || !!groupFor(owner)?.plan;
  const row = (t, pastTerm) => {
    const p = programFor(owner, unitId, t.year, t.term);
    if (p) return `<button class="prog-open" data-open="${esc(p.id)}"><b>Term ${t.term} ${t.year}</b><span>${pastTerm ? 'Ended: read only' : 'Started'}</span></button>`;
    if (pastTerm) return '';
    return `<button class="prog-open" data-term="${esc(`${owner}|${unitId}|${t.year}|${t.term}`)}"${plan ? '' : ' disabled'}><b>Term ${t.term} ${t.year}</b><span>Start this term's program</span></button>`;
  };
  const earlier = past.slice().reverse().map((t) => row(t, true)).filter(Boolean);
  openPopover(anchor, `
    <div class="pop-title">${esc(u.name)}</div>
    <div class="prog-list">
      <div class="pop-sub">Later terms</div>${later.map((t) => row(t, false)).join('')}
      <div class="pop-sub">Earlier terms</div>${earlier.join('') || '<p class="hint">No earlier programs.</p>'}
    </div>`, { type: 'terms' });
  pop.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => { closePopover(); openProgram(b.dataset.open); }; });
  pop.querySelectorAll('[data-term]').forEach((b) => { b.onclick = () => { closePopover(); startTermProgram(b.dataset.term); }; });
}

/**
 * Starts a unit's program for a term (a tab with none yet), ready to fill in: the unit's last program carried on
 * (its leaders, columns, patrols and lists), with this term's dates and meeting nights, and the group's styling.
 */
async function startTermProgram(key) {
  const [owner, unitId, y, t] = key.split('|');
  const year = +y, term = +t;
  const gid = owner === 'me' ? 'me' : owner.slice('group:'.length);
  const unit = unitsOf(gid).find((u) => u.id === unitId);
  if (!unit) return;
  const existing = programFor(owner, unitId, year, term);
  if (existing) { openProgram(existing.id); return; }
  // The unit's latest program to carry on from: the one before this term, or any of its others
  const mine = library.items.filter((x) => (x.owner || 'me') === owner && x.unit === unitId && x.year && x.term)
    .sort((a, b) => (b.year * 10 + b.term) - (a.year * 10 + a.term));
  const before = mine.find((x) => x.year * 10 + x.term < year * 10 + term) || mine[0];
  let base = null;
  if (before && (await fetchForOpen(before.id))) base = readJSON(programKey(before.id));
  const c = base ? copyOf(normalise(base)) : defaultState();
  c.branding.versionText = '';
  c.rows = [];
  c.extras = { ...c.extras, dates: [], notes: [] };
  c.unit = unitId;
  if (!base) { c.branding.section = unit.section; c.branding.sectionName = unit.name; c.branding.color = SECTIONS[unit.section]?.color || c.branding.color; }
  Object.assign(c.term, { region: regionOf(gid), year, term });
  applyLibrary(c, owner);
  save();
  const prev = state;
  state = c;
  if (!applyTermPreset()) { state.term.start = ''; state.term.end = ''; }
  state.rows = generateRows();
  state = prev;
  addProgram(c, { ...(owner !== 'me' ? { owner } : {}), unit: unitId, year, term, updated: Date.now() });
  applyLibrary();
  renderAll();
  toast(c.rows.length ? `${unit.name}'s Term ${term} ${year} program is ready to fill in.` : 'Enter the term dates, then use Generate meeting dates.');
}

/* ---------------------------------------------------------------- opening a program file */

/** A row's own content: what an opened file's row brings to a night of the term it's opened into. */
const ROW_CONTENT = ['activity', 'description', 'uniform', 'forms', 'where', 'space', 'patrol', 'leader', 'cost', 'challenge', 'notes', 'category', 'rich', 'cellStyle'];

/**
 * Opens a program file (Open, then a saved program) into a program the person chooses: the open one (its contents
 * replaced), a unit's term (a group library's or their own units', started if there's none yet), or a new program
 * of their own. The program keeps what's its own: its unit, its term and, in a group's library, the group's styling
 * (the file's group name, logo, colours and so on are left out). From another term, the file's activities go onto
 * this term's meeting nights in order.
 */
async function openProgramFile(raw) {
  const file = normalise(raw);
  const fileUnit = typeof file.unit === 'string' ? file.unit : null;
  // A plan (their own Individual plan, or a group's Group plan): a file goes into a unit's term, its program
  // replaced or started. Without one: it replaces the one program they keep (or, with none yet, becomes it).
  const planned = signedIn() && (ownMode() !== 'one' || myGroups().some((g) => g.plan));
  if (!planned) {
    if (!library.current) {
      const how = await addProgramChecked(() => { const c = copyOf(file); delete c.unit; c.rows.forEach((r) => { r.space = ''; }); return c; });
      if (how) toast('Program opened.');
      return;
    }
    const ok = await modal({
      title: 'Replace your program?',
      body: `<p>${signedIn() ? 'A free account keeps one program' : 'This device keeps one program'}, so the program in the file replaces what's in <b>${esc(titleText() || libItem(library.current)?.name || 'yours')}</b>. Use <strong>Save file</strong> first to keep a copy of it.</p>
        ${signedIn() ? '<p class="hint">An Individual plan keeps a program every term for each section you run.</p>' : ''}`,
      buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Save file', value: 'file', cls: 'btn-outline' }, { label: 'Replace it', value: 'replace', cls: 'btn-primary' }],
    });
    if (ok === 'file') { await saveProgramAs(); return openProgramFile(raw); }
    if (ok !== 'replace') return;
    fileIntoOpenProgram(file);
    toast('Opened into your program.');
    return;
  }
  const options = [];   // [optgroup label, [{ value, label }]]
  let preferred = null;
  const spaces = [...(ownMode() === 'units' ? [{ id: 'me', name: 'Your units', plan: true }] : []), ...myGroups().filter((g) => g.plan)];
  for (const g of spaces) {
    const owner = g.id === 'me' ? 'me' : `group:${g.id}`;
    const units = g.id === 'me' ? unitsOf('me') : myUnitsOf(g.id);
    const { shown } = termTabs(regionOf(g.id));
    for (const u of units) {
      options.push([g.id === 'me' ? `Your units · ${u.name}` : `${g.name} · ${u.name}`, shown.map((t) => {
        const value = `${owner}|${u.id}|${t.year}|${t.term}`;
        const p = programFor(owner, u.id, t.year, t.term);
        if (!preferred && p && p.id === library.current) preferred = value;
        if (!preferred && u.id === fileUnit && t.year === file.term.year && t.term === file.term.term) preferred = value;
        return { value, label: `Term ${t.term} ${t.year}${p ? ' (replaces its program)' : ' (starts it)'}` };
      })]);
    }
  }
  if (!options.length) { toast(ownMode() === 'units' ? 'Add your units first: a file opens into one of their terms.' : "Your group's units come first: a file opens into one of their terms.", 'error'); return; }
  const first = preferred || options[0][1][0].value;
  const choice = await modal({
    title: 'Open this program into',
    body: `<p>Choose the unit and term it's for. That term's program takes its activities, and keeps its own unit and term${myGroups().some((g) => g.plan) ? ", and in a group's library, the group's styling" : ''}.</p>
      <label class="field"><span>Open it into</span><select id="openInto">${options.map(([label, opts]) => `<optgroup label="${esc(label)}">${opts.map((o) => `<option value="${esc(o.value)}"${o.value === first ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</optgroup>`).join('')}</select></label>
      <p class="hint">From another term, its activities go onto that term's meeting nights, in order.</p>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Open', value: 'open', cls: 'btn-primary' }],
  });
  if (choice !== 'open') return;
  const into = $('#openInto')?.value || first;
  const [owner, unitId, y, t] = into.split('|');
  const existing = programFor(owner, unitId, +y, +t);
  if (existing) { await openProgram(existing.id); if (library.current !== existing.id) return; }
  else { await startTermProgram(into); if (libItem(library.current)?.unit !== unitId) return; }
  if (libraryReadOnly()) { toast("That term's program is kept as it was, so nothing was changed.", 'error'); return; }
  const left = fileIntoOpenProgram(file);
  toast(left ? `Opened. ${left} activit${left === 1 ? 'y' : 'ies'} didn't fit this term's meeting nights, so ${left === 1 ? "it's" : "they're"} at the end, with no date.` : 'Opened into this program.');
}

/** Puts a file's program into the open one, keeping the open one's unit, term and (in a group's library) styling. */
function fileIntoOpenProgram(file) {
  pushHistory();
  const owner = libItem(library.current)?.owner;
  const keepTerm = { ...state.term };
  const ids = new Set(spacesFor().map((x) => x.id));
  const next = copyOf(file);
  if (state.unit) next.unit = state.unit; else delete next.unit;
  // Places linked to another group's spaces stay as places, by name
  next.rows.forEach((r) => { if (r.space && !ids.has(r.space)) r.space = ''; });
  const sameTerm = file.term.year === keepTerm.year && file.term.term === keepTerm.term;
  const termFields = ['region', 'year', 'term', 'start', 'end', ...(owner || state.unit ? ['meetingDay', 'startTime', 'endTime'] : [])];
  next.term = { ...next.term, ...Object.fromEntries(termFields.map((k) => [k, keepTerm[k]])) };
  let left = 0;
  if (!sameTerm) {
    // This term's nights, with the file's activities on them in order; dates for families from another term go
    const prev = state;
    state = next;
    const nights = generateRows();
    state = prev;
    const from = next.rows.filter((r) => !r.noMeeting && !r.autoHoliday && !r.emptyWeek);
    const slots = nights.filter((r) => !r.noMeeting && !r.autoHoliday);
    from.forEach((r, i) => {
      const n = slots[i];
      if (n) ROW_CONTENT.forEach((k) => { if (r[k] !== undefined) n[k] = clone(r[k]); });
    });
    left = Math.max(0, from.length - slots.length);
    next.rows = [...nights, ...from.slice(slots.length).map((r) => ({ ...r, date: '', endDate: '', dateLabel: '' }))];
    next.extras = { ...next.extras, dates: [] };
  }
  // A group library's styling, or the person's own unit's section and name, over the file's
  applyLibrary(next, owner, false);
  state = next;
  save(); renderAll();
  return left;
}

/* ---------------------------------------------------------------- the person's own units (an Individual plan) */

const STATES = [['SA', 'South Australia'], ['NSW', 'New South Wales'], ['VIC', 'Victoria'], ['QLD', 'Queensland'],
  ['WA', 'Western Australia'], ['TAS', 'Tasmania'], ['ACT', 'Australian Capital Territory'], ['NT', 'Northern Territory']];
const UNIT_SECTIONS = ['joeys', 'cubs', 'scouts', 'venturers', 'rovers'];

/**
 * Your units: the sections you run (your Cubs, your Scouts), each with a program a term. Add one, rename or remove
 * them, and choose the state whose school terms they follow. A unit removed keeps its programs, with no unit.
 */
async function openUnitsBox() {
  if (ownMode() !== 'units') { premiumBox('Units of your own', 'With an Individual plan, add the sections you run as units, and each has a program ready for every term.'); return; }
  let units = ownSpace.units.map((u) => ({ ...u }));
  const rows = () => units.map((u, i) => `
    <div class="unit-line" data-i="${i}">
      <input type="text" data-name value="${esc(u.name)}" maxlength="60" placeholder="e.g. Banksia Cubs" aria-label="Unit name">
      <select data-section aria-label="Section">${UNIT_SECTIONS.map((s) => `<option value="${s}"${s === u.section ? ' selected' : ''}>${esc(SECTIONS[s].name)}</option>`).join('')}</select>
      <button type="button" class="icon-btn" data-remove-unit aria-label="Remove ${esc(u.name || 'this unit')}" title="Remove"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button>
    </div>`).join('') || '<p class="hint">No units yet.</p>';
  const read = () => {
    $$('.modal .unit-line').forEach((row) => {
      const u = units[+row.dataset.i];
      u.name = $('[data-name]', row).value.trim();
      u.section = $('[data-section]', row).value;
    });
  };
  const choice = await new Promise((resolve) => {
    modal({
      title: 'Your units',
      body: `<p>The sections you run, such as your Cubs and your Scouts. Each has a program ready for every term, in the list on the left; the unit's name is its programs' section name.</p>
        <label class="field"><span>State, for the school terms</span><select id="unitsState"><option value="">Choose…</option>${STATES.map(([v, n]) => `<option value="${v}"${(ownSpace.region || state.term.region) === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <div id="unitLines">${rows()}</div>
        <button type="button" class="btn btn-outline btn-sm" id="btnAddUnit">Add a unit</button>
        <p class="hint">Removing a unit keeps its programs, with no unit.</p>`,
      buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Save', value: 'save', cls: 'btn-primary' }],
    }).then((v) => { box.removeEventListener('click', onClick); resolve(v); });
    const box = $('#modal .modal');
    const onClick = (e) => {
      if (e.target.closest('#btnAddUnit')) {
        read();
        units.push({ name: '', section: state.branding.section in SECTIONS && UNIT_SECTIONS.includes(state.branding.section) ? state.branding.section : 'cubs' });
        $('#unitLines').innerHTML = rows();
        $$('.modal [data-name]').at(-1)?.focus();
      }
      const remove = e.target.closest('[data-remove-unit]');
      if (remove) { read(); units.splice(+remove.closest('.unit-line').dataset.i, 1); $('#unitLines').innerHTML = rows(); }
    };
    box.addEventListener('click', onClick);
  });
  if (choice !== 'save') return;
  read();
  units = units.filter((u) => u.name);
  const region = $('#unitsState')?.value || null;
  const r = await tryApi('PUT', '/me/units', { body: { units, region } });
  if (!r) return;
  if (!r.ok) { toast(errorText(r), 'error'); return; }
  ownSpace = r.json;
  try { localStorage.setItem(OWN_KEY, JSON.stringify(ownSpace)); } catch { /* not needed to carry on */ }
  renderDirectory();
  toast('Your units are saved. Each has a program ready for every term, on the left.');
}

/** Why there's no new program of their own to start, when a Group plan alone covers them. */
function groupOnlyBox() {
  const g = myGroups().find((x) => x.plan);
  return modal({
    title: "Your programs are in your group's library",
    body: `<p>${esc(g?.name || 'Your group')}'s Group plan covers your programs: they're in its library, under your units there, with a program ready for every term on the left.</p>
      <p class="hint">Programs of your own are kept as they were, to open, print or export. Move one into one of your units in the group to carry on with it.</p>`,
    buttons: [{ label: 'OK', value: null, cls: 'btn-primary' }],
  });
}

/** As the page closes: send the open program's last changes without waiting for the timer. */
function flushOnLeave() {
  if (accountLeaving || !signedIn()) return;
  if (unsavedHere()) save();
  const item = libItem(library.current);
  if (!item || !needsUpload(item) || item.version == null || syncing) return;
  if (session.expiresAt - Date.now() < 5000) return;   // no time to renew the token; it goes next time
  const json = localStorage.getItem(programKey(item.id));
  if (!json || json.length > 60000) return;   // browsers only send small requests from a closing page
  fetch(`${ACCOUNT.apiBase.replace(/\/$/, '')}/api/v1/programs/${item.id}`, {
    method: 'PUT', keepalive: true,
    headers: { Authorization: `Bearer ${session.idToken}`, 'Content-Type': 'application/json', 'If-Match': `"${item.version}"` },
    body: JSON.stringify({ name: item.name, data: JSON.parse(json) }),
  }).catch(() => {});
}

function accountInit() {
  renderAccountButton();
  if (!accountsOn()) { session = null; return; }
  refreshSaveState();
  $('#btnAccount').onclick = (e) => openAccountMenu(e.currentTarget);

  // Signed in or out in another tab (the sign-in link opens one): follow it
  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY && !!e.newValue !== signedIn()) { accountLeaving = true; location.reload(); }
  });
  window.addEventListener('online', catchUp);
  window.addEventListener('pagehide', flushOnLeave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Signed in or out on another qStored site: start again with that
    if (syncShared() !== 'same') { accountLeaving = true; location.reload(); return; }
    // A free account may have got Premium in another tab (the account site's Billing): look again
    if (signedIn() && me?.programs?.limit != null) loadMe().catch(() => { /* offline: keep what's here */ });
    catchUp();
  });

  // Signed in or out on another qStored site since this device last looked. Signed out elsewhere, the
  // programs here stay (as when a sign-in runs out); signed in elsewhere, it's a first sign-in here.
  const shared = syncShared();
  renderAccountButton(); refreshSaveState();

  const params = new URLSearchParams(location.search);
  const answer = readJSON(IDP_KEY) ? idpAnswer() : null;
  if (answer) accountReady = completeMicrosoftSignIn(answer);
  else if (params.get('mode') === 'signIn' && params.get('oobCode')) accountReady = completeSignIn(params.get('oobCode'));
  else if (signedIn() && (shared === 'in' || (library.owner && library.owner !== session.uid))) accountReady = afterSignIn();
  else if (signedIn()) accountReady = catchUp();
}

/** The first look at the account as the page opens (js/welcome.js waits for it before offering the wizard). */
let accountReady = Promise.resolve();

/** True once the account has programs to show, or groups whose library has them: no need for the setup wizard. */
const accountHasPrograms = () => signedIn() && (library.items.some((x) => x.version != null) || (me?.groups || []).length > 0);
