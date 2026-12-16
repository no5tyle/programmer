/* Scout Program Builder — all state lives in `state` and is saved to localStorage. */
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const STORE_KEY = 'scoutProgramBuilder.v1';            // single-program storage (before the library)
const LIB_KEY = 'scoutProgramBuilder.library.v1';      // { current, items: [{ id, name, group, updated }] }
const programKey = (id) => `scoutProgramBuilder.program.${id}`;

let state;
let library = { current: null, items: [] };
let undoStack = [];
let zoom = 'fit';
let fullScreen = false;   // full screen: no app frame, the program as large as fits (setFullScreen)
let firstVisit = false;   // nothing saved in this browser yet: js/welcome.js shows the setup wizard

// Shown under the program, and in the phone editor (in line with Scouts Australia's child safety and privacy guidance)
const PRIVACY_NOTE = 'Please keep young people\'s names, contact details and other personal information out of programs. Families see the program, and it\'s saved to your account when you\'re signed in.';

/* ---------------------------------------------------------------- utils */

const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function parseDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function dayDiff(a, b) { return Math.round((b - a) / 864e5); }

function formatDate(iso) {
  const d = parseDate(iso);
  if (!d) return '';
  const f = state.options.dateFormat;
  // Non-breaking space between day and month: a date may only wrap after the weekday.
  if (f === 'long') return `${DAY_LONG[d.getDay()]} ${d.getDate()}\u00a0${MONTH_LONG[d.getMonth()]}`;
  if (f === 'numeric') return `${DAY_SHORT[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
  return `${DAY_SHORT[d.getDay()]} ${d.getDate()}\u00a0${MONTH_SHORT[d.getMonth()]}`;
}

function formatTime(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  if (state.term.timeFormat === '12') {
    const ap = h >= 12 ? 'PM' : 'AM';
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap}`;
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** A start and finish ("HH:MM", the finish optional) as cell text, in the chosen time format and layout. */
function timeTextFor(start, end) {
  const s = formatTime(start), e = formatTime(end);
  if (!s) return '';
  if (!e) return s;
  return state.term.timeLayout === 'stacked' ? `${s}\n${e}` : `${s}–${e}`;
}

function defaultTimeText() { return timeTextFor(state.term.startTime, state.term.endTime); }

/** Minutes after midnight as "HH:MM" (for a time input), or '' */
function hhmm(min) {
  if (min == null) return '';
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "1 h 30 min" between two "HH:MM" times (past midnight counts as the next day), or '' */
function durationText(start, end) {
  if (!start || !end) return '';
  const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  let d = toMin(end) - toMin(start);
  const nextDay = d <= 0;
  if (nextDay) d += 1440;
  const h = Math.floor(d / 60), m = d % 60;
  return `${[h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ')}${nextDay ? ', finishing the next day' : ''}`;
}

function luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
const readableOn = (hex) => (luminance(hex) > 0.4 ? '#1d1d1f' : '#ffffff');

/** `hex` at `amount` (0–1) over white, as #rrggbb. */
function mixWithWhite(hex, amount) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#eeeeee';
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * amount + 255 * (1 - amount)));
  return `#${ch.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
function setPath(obj, path, val) {
  const keys = path.split('.'); const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = val;
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4200);
}

/** A box with buttons: answers the value of the one pressed (null if closed), or with `read`, what it reads then. */
function modal({ title, body, buttons, read }) {
  return new Promise((resolve) => {
    const back = $('#modal'); const box = $('.modal', back);
    box.innerHTML = `<h2>${esc(title)}</h2><div class="modal-body">${body}</div>
      <div class="modal-actions">${buttons.map((b, i) => (b.inBody ? '' : `<button class="btn ${b.cls || 'btn-outline'}" data-i="${i}">${esc(b.label)}</button>`)).join('')}</div>`;
    back.hidden = false;
    const done = (v) => { back.hidden = true; document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    box.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; const v = buttons[+b.dataset.i].value; done(v != null && read ? read() : v); };
    back.onclick = (e) => { if (e.target === back) done(null); };
    $('.btn-primary, .btn-danger', box)?.focus();
  });
}

function readImage(file, max = 400) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const w = img.naturalWidth || max, h = img.naturalHeight || max;
        const sc = Math.min(1, max / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.round(w * sc); c.height = Math.round(h * sc);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/png'));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
function pickImage() {
  return new Promise((resolve) => {
    const input = $('#fileImage');
    input.value = '';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return resolve(null);
      try { resolve(await readImage(f)); } catch { toast('That image could not be read.', 'error'); resolve(null); }
    };
    input.click();
  });
}

/* ---------------------------------------------------------------- state */

function newRow(date = '', patch = {}) {
  return {
    id: uid(), date, endDate: '', dateLabel: '', time: defaultTimeText(),
    activity: '', description: '', uniform: 'Yes', forms: '', where: '', patrol: '',
    leader: '', cost: '', challenge: '', notes: '', category: '', noMeeting: false, ...patch,
  };
}

function defaultState() {
  const s = {
    v: 1,
    branding: {
      groupName: '', section: 'cubs', sectionName: 'Cubs', color: SECTIONS.cubs.color,
      titleTemplate: '{section} Program – Term {term} {year}', titleColor: 'dark', headerStyle: 'tint', tableStyle: 'classic', striped: false,
      font: 'Nunito', logo: null, logoStyle: 'named', versionText: '', footerText: '', headerNote: '', leadersLabel: 'Leaders:', showLeaders: true,
      leaders: [{ name: 'Leader name', phone: '0400 000 000' }, { name: 'Leader name', phone: '0400 000 000' }],
    },
    term: {
      region: 'SA', year: 2026, term: 4, start: '2026-10-12', end: '2026-12-11',
      meetingDay: 2, startTime: '18:15', endTime: '19:45', timeFormat: '24', timeLayout: 'inline',
    },
    columns: clone(DEFAULT_COLUMNS),
    categories: clone(DEFAULT_CATEGORIES),
    challenges: clone(DEFAULT_CHALLENGES),
    patrols: clone(DEFAULT_PATROLS),
    options: {
      highlight: 'date-activity', challengeDisplay: 'icon', weekPrefix: 'Week ', holidayLabel: 'Hols', dateFormat: 'short',
      paper: 'A4', orientation: 'landscape', margin: 8, autoFit: true, maxFont: 11, minFont: 6.5,
      stretch: true, showLegend: true, rotatePatrols: true, fitDescription: true, weekStart: 1, publicHolidays: true,
    },
    // Under the table: other dates for families' calendars (fundraisers, camps) and notes.
    extras: { datesTitle: 'Dates for your calendar', dates: [], notesTitle: '', notes: [] },
    // Bold, italic and colour for whole sidebar fields that print (see "whole-field styles")
    styles: {},
    weekStyles: {},
    rows: [],
  };
  return s;
}

/** Merge a loaded/imported object over defaults so older files keep working. */
/**
 * A picture a program carries (its logo, a challenge's own icon), if it's one: an image as a base64 data: address,
 * as the builder makes them. Anything else (from a file or another copy of the program) is dropped, never put on the page.
 */
const IMAGE_SRC = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/;
const imageSrc = (v) => (typeof v === 'string' && IMAGE_SRC.test(v) ? v : null);
const safeHex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : fallback);
const safeAlign = (v, fallback = 'center') => (v === 'left' || v === 'center' || v === 'right' ? v : fallback);

function normalise(raw) {
  const d = defaultState();
  if (!raw || typeof raw !== 'object') return d;
  const s = { ...d, ...raw };
  s.branding = { ...d.branding, ...(raw.branding || {}) };
  if (!['named', 'emblem'].includes(s.branding.logoStyle)) s.branding.logoStyle = 'named';
  s.branding.logo = imageSrc(s.branding.logo);
  s.branding.color = safeHex(s.branding.color, d.branding.color);
  // A style that's gone (Rounded, Cards) is the grid
  if (!TABLE_STYLES.includes(s.branding.tableStyle)) s.branding.tableStyle = 'classic';
  s.term = { ...d.term, ...(raw.term || {}) };
  s.options = { ...d.options, ...(raw.options || {}) };
  s.options.orientation = s.options.orientation === 'portrait' ? 'portrait' : 'landscape';
  s.extras = { ...d.extras, ...(raw.extras || {}) };
  if (!Array.isArray(s.extras.dates)) s.extras.dates = [];
  s.extras.dates.forEach((d) => { d.id = d.id || uid(); d.date = d.date || ''; d.endDate = d.endDate || ''; });
  if (!Array.isArray(s.extras.notes)) s.extras.notes = [];
  ['categories', 'challenges', 'patrols'].forEach((k) => { if (!Array.isArray(s[k])) s[k] = d[k]; });
  if (!Array.isArray(s.branding.leaders)) s.branding.leaders = [];
  // Columns: keep saved order/labels, add any new built-in columns.
  const saved = Array.isArray(raw.columns) ? raw.columns.filter((c) => DEFAULT_COLUMNS.some((dc) => dc.key === c.key)) : [];
  s.columns = saved.map((c) => {
    const def = DEFAULT_COLUMNS.find((dc) => dc.key === c.key);
    return { ...def, ...c, align: safeAlign(c.align, def.align) };
  });
  DEFAULT_COLUMNS.forEach((dc) => { if (!s.columns.some((c) => c.key === dc.key)) s.columns.push(clone(dc)); });
  // The old default heading 'Duty Patrol' is now 'Patrol' (a heading someone changed is kept)
  s.columns.forEach((c) => { if (c.key === 'patrol' && c.label === 'Duty Patrol') c.label = 'Patrol'; });
  if (OLD_SECTION_COLORS[s.branding.section] && s.branding.color?.toUpperCase() === OLD_SECTION_COLORS[s.branding.section]) {
    s.branding.color = SECTIONS[s.branding.section].color;
  }
  s.categories.forEach((c) => { if (c && typeof c === 'object') c.color = safeHex(c.color, '#eeeeee'); });
  s.challenges.forEach((c) => { if (c && typeof c === 'object') { if (c.icon !== undefined) c.icon = imageSrc(c.icon); c.color = safeHex(c.color, '#444444'); } });
  s.challenges.forEach((c) => { if (OLD_CHALLENGE_COLORS[c.id] && c.color?.toUpperCase() === OLD_CHALLENGE_COLORS[c.id]) c.color = DEFAULT_CHALLENGES.find((d) => d.id === c.id).color; });
  s.patrols.forEach((p) => { if (p && typeof p === 'object') p.color = safeHex(p.color, '#444444'); });
  s.rows = Array.isArray(raw.rows) ? raw.rows.map((r) => ({ ...newRowShape(), ...r, id: r.id || uid(), rich: normaliseRich(r.rich) })) : [];
  s.rows.forEach((r) => { migrateRed(r); normaliseCellStyle(r); });
  s.styles = normaliseStyles(raw.styles);
  s.weekStyles = normaliseWeekStyles(raw.weekStyles);
  s.branding.leaders.forEach((l) => normaliseItemStyle(l, STYLED_LISTS.leaders));
  s.extras.dates.forEach((d) => normaliseItemStyle(d, STYLED_LISTS.dates));
  s.extras.notes.forEach((n) => normaliseItemStyle(n, STYLED_LISTS.notes));
  return s;
}
function newRowShape() {
  return { id: '', date: '', endDate: '', dateLabel: '', time: '', activity: '', description: '', uniform: '', forms: '',
    where: '', space: '', patrol: '', leader: '', cost: '', challenge: '', notes: '', category: '', noMeeting: false, autoHoliday: false,
    emptyWeek: false,
    // The Notes pane's (never printed): planning for the leaders only, and longer details on the family page and calendar
    leaderNotes: '', details: '' };
}

/* ---------------------------------------------------------------- saved programs */

function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }

/** The 'All changes saved' message by Undo: saving, saved, or not saved. */
function setSaveState(kind) {
  if (typeof refreshPublishButton === 'function') refreshPublishButton();
  const el = $('#saveState');
  if (!el) return;
  // With accounts on, a saved change says where it's saved: on this device, or in the account (js/account.js)
  const info = kind === 'saved' ? saveStateInfo() : null;
  el.dataset.state = info ? info.state : kind;
  $('span', el).textContent = info ? info.text : kind === 'saving' ? 'Saving…' : kind === 'failed' ? 'Not saved' : 'All changes saved';
  if (info) el.title = info.title;
}

function save() {
  // No program open (the last was deleted, or there are none yet): there's nothing to save
  if (!library.current) { setSaveState('saved'); renderDirectory(); return; }
  // A group library's program whose term has ended is kept as it was: a change is put back, not saved
  if (typeof libraryReadOnly === 'function' && libraryReadOnly()) {
    const kept = readJSON(programKey(library.current));
    if (kept && JSON.stringify(kept) !== JSON.stringify(state)) {
      state = normalise(kept);
      renderAll();
      toast(libraryReadOnly() === 'group'
        ? "This program of your own is kept as it was: your group's plan covers your programs in its library. Move it into one of your units there to carry on."
        : "This term has ended, so its program is kept as it was. You can still print or export it.");
    }
    setSaveState('saved');
    return;
  }
  try {
    const key = programKey(library.current);
    const json = JSON.stringify(state);
    const changed = localStorage.getItem(key) !== json;
    localStorage.setItem(key, json);
    let item = library.items.find((x) => x.id === library.current);
    if (!item) { item = { id: library.current }; library.items.push(item); }
    Object.assign(item, {
      name: titleText() || 'Untitled program', group: state.branding.groupName.trim(),
      // For the programs directory: grouped by section, then by term
      section: state.branding.section, sectionName: state.branding.sectionName, year: state.term.year, term: state.term.term,
      unit: state.unit || null,
    });
    if (changed || !item.updated) item.updated = Date.now();
    if (changed) accountChanged(item);   // signed in: it's sent on to the account
    localStorage.setItem(LIB_KEY, JSON.stringify(library));
    setSaveState('saved');
    renderDirectory();
    syncSoon();
  } catch {
    setSaveState('failed');
    toast('Could not save in this browser (storage full?). Use File, then Save file, to keep a copy.', 'error');
  }
}
const saveLater = debounce(save, 400);
function saveSoon() { setSaveState('saving'); saveLater(); }

function freshState() {
  state = defaultState();
  state.rows = generateRows();
  return state;
}

/** Load the current program, moving an older single saved program into the library. */
function load() {
  const lib = readJSON(LIB_KEY);
  if (lib && Array.isArray(lib.items)) {
    library = { ...lib, items: lib.items.filter((x) => x && x.id) };
    const raw = library.current && readJSON(programKey(library.current));
    if (raw) return normalise(raw);
    const other = library.items.find((x) => readJSON(programKey(x.id)));
    if (other) { library.current = other.id; return normalise(readJSON(programKey(other.id))); }
    // Been here before, and none left: none is open, and the page offers to start one
    library.current = null;
    return freshState();
  }
  library = { current: uid(), items: [] };
  const old = readJSON(STORE_KEY);
  firstVisit = !lib && !old;
  state = old ? normalise(old) : freshState();
  save();
  if (old) { try { localStorage.removeItem(STORE_KEY); } catch { /* keep it */ } }
  return state;
}

/** Make `next` the open program (a new entry in the library), keeping the current one saved. */
function addProgram(next, meta = null) {
  save();
  library.current = uid();
  // Whose it is (a group library's, its unit and term) from the start, so it's never shown as one of the person's own
  if (meta) library.items.push({ id: library.current, ...meta });
  state = next;
  undoStack = []; $('#btnUndo').disabled = true;
  save(); renderAll();
}

/** Signed out with accounts on, the browser keeps one program: `next` takes the place of the open one. */
function replaceProgram(next) {
  try { localStorage.removeItem(programKey(library.current)); } catch { /* ignore */ }
  library.items = library.items.filter((x) => x.id !== library.current);
  library.current = uid();
  state = next;
  undoStack = []; $('#btnUndo').disabled = true;
  save(); renderAll();
}

/**
 * Add a program, after checking there's room for it (js/account.js): signed out it replaces the one
 * on this device, after asking, and a full free account is told so. Answers 'add', 'replace' or null.
 */
async function addProgramChecked(makeNext) {
  const how = await newProgramGate();
  if (!how) return null;
  const next = await makeNext(how);
  if (!next) return null;
  if (how === 'replace') replaceProgram(next); else addProgram(next);
  return how;
}

async function openProgram(id) {
  if (id === library.current) return;
  // Signed in: take the account's copy if it's newer than the one here
  if (signedIn() && !(await fetchForOpen(id))) return;
  const raw = readJSON(programKey(id));
  if (!raw) { toast('That program could not be found.', 'error'); return; }
  save();
  library.current = id;
  state = normalise(raw);
  undoStack = []; $('#btnUndo').disabled = true;
  save(); renderAll();
}

async function deleteProgram(id) {
  const item = library.items.find((x) => x.id === id);
  if (!item) return;
  const ok = await modal({
    title: 'Delete this program?',
    body: signedIn() && item.version != null
      ? `<p><strong>${esc(item.name)}</strong>${item.group ? ` (${esc(item.group)})` : ''} will be deleted from your account, on every device. It can be brought back for 30 days, under <strong>Data</strong> in your qStored account.</p>`
      : `<p><strong>${esc(item.name)}</strong>${item.group ? ` (${esc(item.group)})` : ''} will be removed from this browser. This can't be undone, so use <strong>File</strong>, then <strong>Save file</strong>, first if you might want it again.</p>`,
    buttons: [{ label: 'Cancel', value: false, cls: 'btn-text' }, { label: 'Delete', value: true, cls: 'btn-danger' }],
  });
  if (!ok) return;
  try { localStorage.removeItem(programKey(id)); } catch { /* ignore */ }
  library.items = library.items.filter((x) => x.id !== id);
  accountDeleted(item);   // signed in: it goes to the account's bin too
  if (id === library.current) {
    if (signedIn()) { await ensureCurrent(); toast('Program deleted.'); return; }
    const next = [...library.items].sort((a, b) => b.updated - a.updated)[0];
    if (next) { library.current = next.id; state = normalise(readJSON(programKey(next.id))); }
    else { library.current = null; freshState(); }   // none: the page offers to start one
    undoStack = []; $('#btnUndo').disabled = true;
  }
  save(); renderAll();
  toast('Program deleted.');
}

/** A copy with new row ids, so two programs never share calendar event ids. */
function copyOf(s) {
  const c = clone(s);
  c.rows.forEach((r) => { r.id = uid(); });
  return c;
}

function relTime(ms) {
  const d = new Date(ms), now = new Date();
  const time = `${((d.getHours() + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() >= 12 ? 'pm' : 'am'}`;
  if (d.toDateString() === now.toDateString()) return `today ${time}`;
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''}`;
}

function openProgramsMenu(anchor) {
  save();
  const account = signedIn();
  // A group library's programs are under its units' term tabs, after the person's own
  const libGroups = account && typeof myGroups === 'function' ? myGroups().filter((g) => myUnitsOf(g.id).length || library.items.some((x) => x.owner === `group:${g.id}`) || libraryPending(g.id)) : [];
  const shownHere = (x) => (typeof inView === 'function' ? inView(x) : true);   // their own, or the group in view's
  const items = [...library.items].filter((x) => shownHere(x) && (!x.owner || !libGroups.some((g) => x.owner === `group:${g.id}`))).sort((a, b) => b.updated - a.updated);
  const where = !accountsOn() ? 'saved in this browser' : account ? 'in your account' : 'on this device';
  const sub = (x) => {
    const held = x.hold === 'conflict' ? 'changed somewhere else' : x.hold ? 'on this device only' : '';
    return `${esc([x.owner ? libraryName(x.owner) : x.group, `edited ${relTime(x.updated)}`, held].filter(Boolean).join(' · '))}${x.id === library.current ? ' · <em>open</em>' : ''}`;
  };
  openPopover(anchor, `
    <div class="pop-title">${account ? 'My programs' : 'Programs'} <span class="pop-sub">${where}</span></div>
    <div class="prog-list">
      ${!items.length && account && typeof dirLoading === 'function' && dirLoading() ? '<qs-loading class="prog-loading" layout="lines" rows="3" bare label="Loading your programs…"></qs-loading>' : ''}
      ${items.map((x) => `
        <div class="prog-item ${x.id === library.current ? 'on' : ''}">
          <button class="prog-open" data-open="${esc(x.id)}" ${x.id === library.current ? 'aria-current="true"' : ''}>
            <b>${esc(x.name)}</b>
            <span>${sub(x)}</span>
          </button>
          ${account && x.hold && x.hold !== 'conflict' ? `<button class="icon-btn" data-addprog="${esc(x.id)}" title="Add to my account" aria-label="Add ${esc(x.name)} to my account"><svg viewBox="0 0 24 24"><path d="M12 16V5M7 10l5-5 5 5M5 19h14"/></svg></button>` : ''}
          <button class="icon-btn" data-delprog="${esc(x.id)}" title="Delete" aria-label="Delete ${esc(x.name)}"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button>
        </div>`).join('')}
    </div>
    ${libGroups.map((g) => `<div class="pop-library"><div class="pop-title">${esc(libraryName(`group:${g.id}`))}</div>
      ${libraryTermsHTML(g, library.items.filter((x) => x.owner === `group:${g.id}`), (x) => `<div class="prog-item"><button class="prog-open" data-open="${esc(x.id)}"><b>${esc(x.name)}</b><span>${esc(termLabel(x))}</span></button></div>`)}</div>`).join('')}
    ${accountsOn() && !account ? `<div class="prog-signin"><span>Sign in to save it to your account, and open it on any device.</span><button class="btn btn-outline btn-sm" id="pSignIn">Sign in</button></div>` : ''}
    <div class="pop-actions">
      <button class="btn btn-primary btn-sm" id="pNewProg" title="Start another program for this term or the next, keeping your branding, leaders, columns and lists">New program</button>
    </div>`, { type: 'programs' });
  pop.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => { closePopover(); closeCalendar(); openProgram(b.dataset.open); }; });
  pop.querySelectorAll('[data-delprog]').forEach((b) => { b.onclick = () => { closePopover(); deleteProgram(b.dataset.delprog); }; });
  pop.querySelectorAll('[data-addprog]').forEach((b) => { b.onclick = () => { closePopover(); addHeldToAccount(b.dataset.addprog); }; });
  pop.querySelectorAll('[data-term]').forEach((b) => { b.onclick = () => { closePopover(); startTermProgram(b.dataset.term); }; });
  pop.querySelectorAll('[data-calendar]').forEach((b) => { b.onclick = () => { closePopover(); openCalendar(b.dataset.calendar); }; });
  pop.querySelectorAll('[data-terms-more]').forEach((b) => { b.onclick = () => { const [gid, u] = b.dataset.termsMore.split('|'); openTermsMenu(anchor, gid, u); }; });
  if ($('#pSignIn')) $('#pSignIn').onclick = openSignIn;
  $('#pNewProg').onclick = () => { closePopover(); newProgram(); };
  // Signed in: the list comes from the account, so bring it up to date while it's open
  if (account && !anchor.dataset.fresh) {
    const before = JSON.stringify(library.items);
    const again = () => {
      if (pop.hidden || popCtx?.type !== 'programs' || !anchor.isConnected) return;
      // Still showing the programs on their way: draw it again once they're here, even if there are none
      const waiting = !!pop.querySelector('.prog-loading');
      if (waiting && dirLoading()) { setTimeout(again, 300); return; }
      if (!waiting && JSON.stringify(library.items) === before) return;
      anchor.dataset.fresh = '1';
      openProgramsMenu(anchor);
      delete anchor.dataset.fresh;
    };
    refreshPrograms().then(again).catch(() => {});
  }
}

/* ---------------------------------------------------------------- programs directory */

/** A program's section and term, from its library entry, or from the copy on this device for an older entry. */
function dirInfo(x) {
  if (x.section !== undefined || x.cached === false) return x;
  const data = readJSON(programKey(x.id));
  return { ...x, section: data?.branding?.section ?? null, sectionName: data?.branding?.sectionName, year: data?.term?.year, term: data?.term?.term };
}

const termLabel = (x) => (x.term ? `Term ${x.term}${x.year ? ` ${x.year}` : ''}` : (x.year ? String(x.year) : 'No term set'));

/** Newest term first; within a term, the most recently changed first. */
const byTerm = (a, b) => (+b.year || 0) - (+a.year || 0) || (+b.term || 0) - (+a.term || 0) || (b.updated || 0) - (a.updated || 0);

/**
 * The directory on the left: the account's programs (or this browser's), grouped by section in the
 * Scouts order (Joeys to Rovers, then any others), each section sorted by term.
 */
function renderDirectory() {
  const box = $('#dirList');
  if (!box) return;
  const account = typeof signedIn === 'function' && accountsOn() && signedIn();
  const items = library.items.map(dirInfo);
  const shown = account ? items.filter((x) => !x.hold) : items;
  const onDevice = account ? items.filter((x) => x.hold) : [];
  $('#dirWhere').textContent = !accountsOn() ? 'In this browser' : account ? 'In your account' : 'On this device';

  // A group library's programs are listed under the group, after the person's own
  const inLibraries = new Map();
  for (const x of shown.filter((x) => x.owner)) {
    if (!inLibraries.has(x.owner)) inLibraries.set(x.owner, []);
    inLibraries.get(x.owner).push(x);
  }
  const groups = new Map();
  // An Individual plan: their own units, with term tabs, like a group's; then any of their own in no unit's term
  const mode = account && typeof ownMode === 'function' ? ownMode() : 'one';
  const ownTabs = mode === 'units';
  for (const x of shown.filter((x) => !x.owner && !ownTabs)) {
    const key = SECTIONS[x.section] ? x.section : `other:${(x.sectionName || '').trim().toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { name: SECTIONS[x.section]?.name || (x.sectionName || '').trim() || 'Other', color: SECTIONS[x.section]?.color, items: [] });
    groups.get(key).items.push(x);
  }
  const order = (k) => { const i = Object.keys(SECTIONS).indexOf(k); return i < 0 ? 99 : i; };
  const keys = [...groups.keys()].sort((a, b) => order(a) - order(b) || groups.get(a).name.localeCompare(groups.get(b).name));
  if (ownTabs) {
    groups.set('me', { name: 'Your units', own: true, group: { id: 'me', name: 'Your units', plan: true }, items: shown.filter((x) => !x.owner) });
    keys.unshift('me');
  } else if (mode === 'group' && keys.length) {
    // Covered by a Group plan alone: their own programs are kept, read only
    for (const k of keys) groups.get(k).name = `${groups.get(k).name} · read only`;
  }
  // Each group's library: its units (those the person looks after), each with a tab for each of its coming terms
  const libGroups = account && typeof myGroups === 'function' ? myGroups().filter((g) => inLibraries.has(`group:${g.id}`) || myUnitsOf(g.id).length || libraryPending(g.id)) : [];
  for (const g of libGroups.sort((a, b) => a.name.localeCompare(b.name))) {
    const owner = `group:${g.id}`;
    groups.set(owner, { name: libraryName(owner), library: true, group: g, items: inLibraries.get(owner) || [] });
    keys.push(owner);
  }
  if (onDevice.length) groups.set('held', { name: 'On this device only', items: onDevice }), keys.push('held');

  const held = (x) => (x.hold === 'conflict' ? 'changed somewhere else' : x.hold ? 'on this device only' : '');
  const item = (x) => `
    <div class="dir-row">
      <button class="dir-item" type="button" data-open="${esc(x.id)}" ${x.id === library.current ? 'aria-current="true"' : ''}>
        <b>${esc(x.name)}</b>
        <span>${esc([termLabel(x), x.owner ? (SECTIONS[x.section]?.name || x.sectionName) : x.group, held(x)].filter(Boolean).join(' · '))}</span>
      </button>
      <span class="dir-actions">
        ${account && x.hold && x.hold !== 'conflict' ? `<button class="icon-btn" type="button" data-addprog="${esc(x.id)}" title="Add to my account" aria-label="Add ${esc(x.name)} to my account"><svg viewBox="0 0 24 24"><path d="M12 16V5M7 10l5-5 5 5M5 19h14"/></svg></button>` : ''}
        ${typeof councilOf === 'function' && councilOf(x.owner) ? '' : `<button class="icon-btn" type="button" data-delprog="${esc(x.id)}" title="Delete" aria-label="Delete ${esc(x.name)}"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button>`}
      </span>
    </div>`;
  const head = (g) => {
    // Changing your units is the Units button at the top of the list: not repeated here
    if (g.own) return `<div class="dir-head dir-own">${esc(g.name)}</div>`;
    const mark = g.library ? '<svg class="dir-lib-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5M8 19V5M12 19l3-14 4 1-3 14z"/></svg>'
      : `<span class="dir-dot"${g.color ? ` style="background:${esc(g.color)}"` : ''}></span>`;
    // The group's owner and admins: its units and styling, on the account site
    const settings = g.group && g.group.id !== 'me' && typeof managesGroup === 'function' && managesGroup(g.group)
      ? `<button type="button" class="btn-link dir-units" data-group-site="${esc(g.group.id)}" title="The group's units and the styling on its programs (opens account.qstored.org)">Settings</button>` : '';
    return `<div class="dir-head${g.library ? ' dir-library' : ''}">${mark}${esc(g.name)}${settings || `<span class="dir-count">${g.items.length}</span>`}</div>`;
  };
  // The open program: into a group's library (their own, when they're in a group), or out of one (its owner and admins,
  // with a plan of their own)
  const moveBtn = $('#btnDirMove');
  if (moveBtn) {
    const x = libItem(library.current);
    const out = !!x?.owner && managesGroup(groupFor(x.owner)) && ownMode() !== 'group';
    const into = !!x && !x.owner && myGroups().length > 0;
    moveBtn.hidden = !(account && x && x.version != null && !x.hold && (out || into));
    moveBtn.textContent = out ? 'Move to my programs' : 'Move to my group';
  }
  box.innerHTML = keys.map((k) => {
    const g = groups.get(k);
    if (g.group) return `<div class="dir-group">${head(g)}${libraryTermsHTML(g.group, g.items.sort(byTerm), item)}</div>`;
    return `<div class="dir-group">
      <div class="dir-head${g.library ? ' dir-library' : ''}">${g.library ? '<svg class="dir-lib-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5M8 19V5M12 19l3-14 4 1-3 14z"/></svg>' : `<span class="dir-dot"${g.color ? ` style="background:${esc(g.color)}"` : ''}></span>`}${esc(g.name)}<span class="dir-count">${g.items.length}</span></div>
      ${g.items.sort(byTerm).map(item).join('')}
    </div>`;
  }).join('') || (typeof dirLoading === 'function' && dirLoading()
    ? '<p class="dir-loading" role="status"><span class="spinner" aria-hidden="true"></span>Loading your programs…</p>'
    : '<p class="dir-empty">No programs yet.</p>');
  // What a dashed term means: said once, under the first units that have one
  box.querySelectorAll('.dir-hint').forEach((el, i) => { if (i) el.remove(); });
  // Invited to a group, and not joined yet: offered here too, after "Not now" (js/account.js: askToJoin)
  const invite = account && typeof invitesWaiting !== 'undefined' ? invitesWaiting[0] : null;
  if (invite) {
    box.insertAdjacentHTML('afterbegin', `<div class="dir-signin dir-invite"><span><strong>${esc(invite.group?.name || 'A group')}</strong> has invited you to join it and plan its programs.</span>
      <button class="btn btn-primary btn-sm" type="button" data-dir-join>Join ${esc(invite.group?.name || 'the group')}</button></div>`);
  }
  if (accountsOn() && !account) {
    box.insertAdjacentHTML('beforeend', `<div class="dir-signin"><span>Sign in to save your program to your account, and open it on any device.</span>
      <button class="btn btn-outline btn-sm" type="button" data-dir-signin>Sign in</button></div>`);
  }
}

/** What's shown when no program is open: by the person's plan, how to start one. */
function emptyStateHTML() {
  const account = typeof signedIn === 'function' && accountsOn() && signedIn();
  // Signed in, with the account's programs still on their way: said so, not "no program yet"
  if (account && typeof dirLoading === 'function' && dirLoading()) {
    return '<p class="dir-loading empty-loading" role="status"><span class="spinner" aria-hidden="true"></span>Loading your programs…</p>';
  }
  const mode = account && typeof ownMode === 'function' ? ownMode() : 'one';
  const group = account && typeof myGroups === 'function' ? myGroups().find((g) => g.plan && myUnitsOf(g.id).length) : null;
  const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';
  if (mode === 'group') {
    return `${icon}<h2>Your programs are with ${esc(group?.name || "your group")}</h2>
      <p>Each of your units there has a program ready for every term. Choose a term on the left to open or start it.</p>`;
  }
  if (mode === 'units') {
    const has = typeof unitsOf === 'function' && unitsOf('me').length;
    return `${icon}<h2>${has ? 'Choose a term to start' : 'Add your units'}</h2>
      <p>${has ? 'Each of your units has a program ready for every term: choose one on the left to start it, with its dates and meeting nights filled in.' : 'Add the sections you run, such as your Cubs and your Scouts. Each then has a program ready for every term.'}</p>
      <div class="empty-actions"><button class="btn btn-primary" type="button" data-empty="units">${has ? 'Your units' : 'Add a unit'}</button>
      <button class="btn btn-outline" type="button" data-empty="open">Open a file</button></div>`;
  }
  const invite = account && typeof invitesWaiting !== 'undefined' ? invitesWaiting[0] : null;
  if (invite) {
    return `${icon}<h2>You're invited to ${esc(invite.group?.name || 'a group')}</h2>
      <p>Join it to plan your unit's programs with its other leaders.</p>
      <div class="empty-actions"><button class="btn btn-primary" type="button" data-empty="join">Join ${esc(invite.group?.name || 'the group')}</button>
      <button class="btn btn-outline" type="button" data-empty="start">Start a program of my own</button></div>`;
  }
  return `${icon}<h2>No program yet</h2>
    <p>Start a term's program: a few questions, and every meeting night of the term is filled in for you.</p>
    <div class="empty-actions"><button class="btn btn-primary" type="button" data-empty="start">Start a program</button>
    <button class="btn btn-outline" type="button" data-empty="open">Open a file</button></div>
    ${accountsOn() && !account ? '<p class="hint">Or <button class="btn-link" type="button" data-empty="signin">sign in</button> to open the programs in your account.</p>' : ''}`;
}

/** Starts a program from nothing: a fresh one, and the few set-up questions (js/welcome.js). */
async function startFirstProgram() {
  if (accountsOn() && !(await newProgramGate())) return;
  library.current = uid();
  state = freshState();
  undoStack = []; $('#btnUndo').disabled = true;
  save(); renderAll();
  if (typeof openWelcome === 'function') openWelcome();
}

/** A copy of the open program, to change without touching this one. */
/** Points at the directory, to delete a program from it (a phone opens its programs list instead). */
function showDirectoryToDelete() {
  if (document.body.classList.contains('mobile')) { openProgramsMenu($('#mTitle')); return; }
  setDirectoryOpen(true);
  const dir = $('#directory');
  dir.classList.remove('attention'); void dir.offsetWidth; dir.classList.add('attention');
  $('#dirList [data-delprog]')?.focus();
  toast('Delete one with the bin beside it, in the list on the left.');
}

/**
 * Collapses the programs list to a thin strip, or opens it again (qStored's side panel, js/qs-sidenav.js, which
 * keeps the choice in this browser). The program grows into the room.
 */
function setDirectoryOpen(open, remember = true) { $('#directory').setCollapsed(!open, remember); }
const directoryOpen = () => !$('#directory').collapsed;

/* ---------------------------------------------------------------- settings pane */

const PANE_KEY = 'scoutProgramBuilder.settingsPane';   // 'open' or 'closed'

/** Shows or hides the settings pane. While it's open, the program makes room for it. */
function setSettingsOpen(open, remember = true) {
  if (open && notesRowId) closeNotes(false);   // the two share the place
  $('#sidebar').hidden = !open;
  $('#wsBody').classList.toggle('settings-open', open || !!notesRowId);
  $('#btnSettings').setAttribute('aria-pressed', String(open));
  if (remember) { try { localStorage.setItem(PANE_KEY, open ? 'open' : 'closed'); } catch { /* this visit only */ } }
  if (state) applyZoom();
}
const settingsOpen = () => !$('#sidebar').hidden;

/**
 * Opens Settings at a field (a selector inside it): its card unfolded, scrolled to, the cursor in it, and the field
 * lit for a moment. For an Edit button on the page.
 */
function editInSettings(selector) {
  if (typeof fullScreen !== 'undefined' && fullScreen) setFullScreen(false);
  setSettingsOpen(true);
  const field = $(`#sidebar ${selector}`);
  if (!field) return;
  for (let d = field.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  const box = field.closest('.field, .list-row, .check') || field;
  box.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  field.focus({ preventScroll: true });
  if (field.select && field.matches('input[type="text"], textarea')) field.select();
  box.classList.remove('edit-flash'); void box.offsetWidth; box.classList.add('edit-flash');
  setTimeout(() => box.classList.remove('edit-flash'), 1600);
}

/** The Edit button over a part of the page that's set in Settings, while the pointer's on it. */
function initEditChips() {
  const sheet = $('#sheet');
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.id = 'editChip';
  chip.className = 'edit-chip';
  chip.hidden = true;
  chip.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m14 6 4 4"/></svg><span>Edit</span>';
  document.body.appendChild(chip);
  let target = null, hideTimer = null;
  const hide = () => { chip.hidden = true; target?.classList.remove('edit-hover'); target = null; };
  const place = (el) => {
    clearTimeout(hideTimer);
    if (target !== el) { target?.classList.remove('edit-hover'); target = el; el.classList.add('edit-hover'); }
    const r = el.getBoundingClientRect();
    chip.hidden = false;
    chip.setAttribute('aria-label', `Edit ${el.dataset.editWhat} in Settings`);
    chip.title = `Edit ${el.dataset.editWhat} in Settings`;
    chip.style.left = `${Math.max(4, Math.min(window.innerWidth - chip.offsetWidth - 4, r.right - chip.offsetWidth))}px`;
    chip.style.top = `${Math.max(4, r.top - chip.offsetHeight - 4)}px`;
  };
  sheet.addEventListener('mouseover', (e) => {
    // Not on a phone, a program kept as it was, or in full screen (for looking at the program, not changing it)
    if (document.body.classList.contains('mobile') || document.body.classList.contains('read-only') || (typeof fullScreen !== 'undefined' && fullScreen)) return;
    const el = e.target.closest('[data-edit]');
    if (el && document.body.classList.contains('council') && !/^#(dates|notes)List/.test(el.dataset.edit)) return;
    if (!el || !sheet.contains(el)) return;
    // Nothing to edit where the group's styling sets it (locked in Settings: changed on the account site)
    const field = $(`#sidebar ${el.dataset.edit}`);
    if (!field || field.disabled || field.closest('.locked')) { if (target) hide(); return; }
    place(el);
  });
  const later = () => { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 250); };
  sheet.addEventListener('mouseout', (e) => { if (!e.relatedTarget?.closest?.('[data-edit], #editChip')) later(); });
  chip.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  chip.addEventListener('mouseleave', later);
  chip.addEventListener('click', () => { const sel = target?.dataset.edit; hide(); if (sel) editInSettings(sel); });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
}

/* ---------------------------------------------------------------- notes for a row */

/*
 * The Notes pane, in the Settings pane's place: for one row, its leaders' notes (planning among the leaders: never
 * printed or published) and its details for families (longer, on the family page and in the calendar, not printed).
 * It follows the row being worked on: moving into another row's cell shows that row's notes.
 */
let notesRowId = null;
let lastRowId = null;   // the last row worked on, for Notes in the toolbar
let notesSettingsWas = false;   // Settings was open when Notes took its place: it comes back when Notes closes
const hasNotes = (r) => !!(r?.leaderNotes?.trim() || r?.details?.trim());
/** The rows notes can be for, in order: not an empty week's placeholder. */
const notesRows = () => state.rows.filter((r) => !r.emptyWeek);

function openNotes(rowId) {
  // A row's leaders' notes and details for families are the leaders' (js/account.js)
  if (typeof councilHere === 'function' && councilHere()) return;
  const r = rowById(rowId) || notesRows()[0];
  if (!r) { toast('Add an activity first: notes are for a row.'); return; }
  if (!notesRowId) notesSettingsWas = settingsOpen();
  notesRowId = r.id;
  $('#sidebar').hidden = true;
  $('#btnSettings').setAttribute('aria-pressed', 'false');
  $('#notesPane').hidden = false;
  $('#wsBody').classList.add('settings-open');
  $('#btnNotes').setAttribute('aria-pressed', 'true');
  $('#btnFsNotes').setAttribute('aria-pressed', 'true');
  renderNotes();
  applyZoom();
}
function closeNotes(restore = true) {
  if (!notesRowId) return;
  notesRowId = null;
  $('#notesPane').hidden = true;
  $('#btnNotes').setAttribute('aria-pressed', 'false');
  $('#btnFsNotes').setAttribute('aria-pressed', 'false');
  document.querySelectorAll('#sheet tr.notes-on').forEach((tr) => tr.classList.remove('notes-on'));
  if (restore && notesSettingsWas) setSettingsOpen(true, false);
  else { $('#wsBody').classList.toggle('settings-open', settingsOpen()); applyZoom(); }
}
/** Shows the open row's notes (and marks its row on the sheet). Typing in a box isn't redrawn under. */
function renderNotes() {
  if (!notesRowId) return;
  const r = rowById(notesRowId);
  if (!r) { const first = notesRows()[0]; if (first) notesRowId = first.id; else { closeNotes(); return; } }
  const row = rowById(notesRowId);
  const when = [row.date ? parseDate(row.date)?.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }) : '', row.time?.split('\n')[0]].filter(Boolean).join(' · ');
  const what = row.activity?.trim() || (row.noMeeting ? 'No meeting' : 'An activity with no name yet');
  $('#notesRow').innerHTML = `<b>${esc(what)}</b>${when ? `<span>${esc(when)}</span>` : ''}`;
  for (const [id, key] of [['#notesLeaders', 'leaderNotes'], ['#notesDetails', 'details']]) {
    const box = $(id);
    if (document.activeElement !== box) box.value = row[key] || '';
  }
  const list = notesRows();
  const at = list.findIndex((x) => x.id === notesRowId);
  $('#btnNotesPrev').disabled = at <= 0;
  $('#btnNotesNext').disabled = at < 0 || at >= list.length - 1;
  $('#notesPrivacy').textContent = typeof PRIVACY_NOTE === 'string' ? PRIVACY_NOTE : '';
  document.querySelectorAll('#sheet tr.notes-on').forEach((tr) => tr.classList.toggle('notes-on', tr.dataset.id === notesRowId));
  document.querySelector(`#sheet tr[data-id="${CSS.escape(notesRowId)}"]`)?.classList.add('notes-on');
}
/** A small mark on each row with notes, on screen only: it opens them. */
function markNoteRows() {
  for (const r of state.rows) {
    if (!hasNotes(r)) continue;
    const tr = document.querySelector(`#sheet tr[data-id="${CSS.escape(r.id)}"]`);
    const td = tr && [...tr.children].filter((x) => !x.classList.contains('c-week')).at(-1);
    if (!td) continue;
    td.insertAdjacentHTML('beforeend', `<button type="button" class="ph note-mark" data-notes="${esc(r.id)}" title="Notes for this row" aria-label="Notes for ${esc(r.activity || 'this row')}"><svg viewBox="0 0 24 24"><path d="M5 4h10l4 4v12H5z"/><path d="M14 4v5h5M8 13h8M8 17h5"/></svg></button>`);
  }
  if (notesRowId) document.querySelector(`#sheet tr[data-id="${CSS.escape(notesRowId)}"]`)?.classList.add('notes-on');
}

function pushHistory() {
  undoStack.push(JSON.stringify(state));
  if (undoStack.length > 60) undoStack.shift();
  $('#btnUndo').disabled = false;
}
function undo() {
  const prev = undoStack.pop();
  if (!prev) return;
  state = JSON.parse(prev);
  $('#btnUndo').disabled = undoStack.length === 0;
  save(); renderAll();
}

/* ---------------------------------------------------------------- dates */

function meetingDates() {
  const s = parseDate(state.term.start), e = parseDate(state.term.end);
  if (!s || !e || e < s) return [];
  const out = [];
  let d = addDays(s, (state.term.meetingDay - s.getDay() + 7) % 7);
  while (d <= e) { out.push(toISO(d)); d = addDays(d, 7); }
  return out;
}

/** Public holiday name on a date for the selected region (if enabled), else ''. */
function publicHoliday(iso) {
  const src = state.options.publicHolidays && PUBLIC_HOLIDAYS[state.term.region];
  const year = iso ? +iso.slice(0, 4) : 0;
  if (!src || !iso || year > src.to) return '';
  return src.fn(year)[iso] || '';
}

function weekOffText(reason) { return `No ${state.branding.sectionName || 'meeting'} – ${reason}`; }

/** A row nobody has typed into yet (as made by Generate dates). */
function isBlankRow(r) {
  return !r.noMeeting && !r.emptyWeek && !['activity', 'description', 'notes', 'leader', 'cost', 'where'].some((k) => (r[k] || '').trim())
    && !r.challenge && !r.category;
}

/**
 * One row per meeting night. Nights on a public holiday become weeks off and don't use up a
 * duty patrol turn. With `existing` rows, only missing dates are returned (and blank existing
 * rows on a public holiday are turned into weeks off).
 */
function generateRows(existing = []) {
  const usedDates = new Set(existing.filter((r) => !r.emptyWeek).map((r) => r.date));
  const patrols = state.patrols.filter((p) => p.name);
  let turn = 0;
  // A term that starts partway through a week, after the meeting night: that week is still Week 1,
  // shown with its meeting night as a week off, like a public holiday
  const before = [];
  const night = firstWeekNightBeforeTerm();
  if (night && !usedDates.has(night)) {
    before.push(newRow(night, { noMeeting: true, autoHoliday: true, activity: weekOffText(`Term starts ${termStartText()}`), time: '', uniform: '' }));
  }
  return before.concat(meetingDates().map((date) => {
    const holiday = publicHoliday(date);
    if (holiday) {
      const blank = existing.find((r) => r.date === date && isBlankRow(r));
      if (blank) Object.assign(blank, { noMeeting: true, autoHoliday: true, activity: weekOffText(holiday) });
      if (usedDates.has(date)) return null;
      return newRow(date, { noMeeting: true, autoHoliday: true, activity: weekOffText(holiday), time: '', uniform: '' });
    }
    const patrol = state.options.rotatePatrols && patrols.length ? patrols[turn % patrols.length].name : '';
    turn++;
    if (usedDates.has(date)) return null;
    return newRow(date, { patrol });
  }).filter(Boolean), after());

  // A term that ends partway through a week, before the meeting night: that night is a week off too
  function after() {
    const n = lastWeekNightAfterTerm();
    if (!n || usedDates.has(n) || n === night) return [];
    return [newRow(n, { noMeeting: true, autoHoliday: true, activity: weekOffText(`Term ends ${termDayText(state.term.end)}`), time: '', uniform: '' })];
  }
}

/** "Fri 11 Dec": a date as plain text for a week-off row. */
function termDayText(iso) {
  const d = parseDate(iso);
  return d ? `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}` : '';
}

/** The meeting night of the term's last week when it falls after the term ends, else ''. */
function lastWeekNightAfterTerm() {
  const e = parseDate(state.term.end);
  if (!e) return '';
  const night = addDays(startOfWeek(e), (state.term.meetingDay - weekStartDay() + 7) % 7);
  return night > e ? toISO(night) : '';
}

/** "Thu 28 Jan": the term's first day, as plain text for a week-off row. */
function termStartText() {
  const d = parseDate(state.term.start);
  return d ? `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}` : '';
}

/** The meeting night of the term's first week when it falls before the term starts, else ''. */
function firstWeekNightBeforeTerm() {
  const s = parseDate(state.term.start);
  if (!s) return '';
  const night = addDays(startOfWeek(s), (state.term.meetingDay - weekStartDay() + 7) % 7);
  return night < s ? toISO(night) : '';
}

/** First day of the week: 1 = weeks run Monday–Sunday, 0 = Sunday–Saturday. */
function weekStartDay() { return state.options.weekStart === 0 ? 0 : 1; }
function startOfWeek(d) { return addDays(d, -((d.getDay() - weekStartDay() + 7) % 7)); }

/** The term week number of a date, or null outside the term. The whole of the first and last weeks
 * count, even the days before a term that starts partway through a week, or after one that ends so. */
function weekOf(iso) {
  const d = parseDate(iso), s = parseDate(state.term.start), e = parseDate(state.term.end);
  if (!d || !s) return null;
  if (d < startOfWeek(s) || (e && d > addDays(startOfWeek(e), 6))) return null;
  return Math.floor(dayDiff(startOfWeek(s), d) / 7) + 1;
}

/** The first day of the week a row belongs to: its own date's week, else the week it sits in. */
function rowWeekStart(row) {
  const d = parseDate(row.date);
  if (d) return startOfWeek(d);
  const g = weekGroups().find((x) => x.rows.includes(row));
  const s = parseDate(state.term.start);
  if (g && typeof g.key === 'number' && s) return addDays(startOfWeek(s), (g.key - 1) * 7);
  const dated = g?.rows.find((r) => r.date);
  if (dated) return startOfWeek(parseDate(dated.date));
  return s ? startOfWeek(s) : null;
}

/* ---------------------------------------------------------------- whole weeks */

/*
 * A week can be added before or after the program before anything is planned for it. It's kept as
 * a placeholder row ({ emptyWeek: true, date: the week's first day }) that shows the week and an
 * "Add activity" prompt, and goes away as soon as anything else is dated in that week.
 */

/** The term week number of the week starting on `ws` (if any of its days are in the term), else null. */
function weekNumberFrom(ws) {
  for (let i = 0; i < 7; i++) { const n = weekOf(toISO(addDays(ws, i))); if (n) return n; }
  return null;
}

/** "5–11 Oct" or "28 Sep – 4 Oct" for the week starting on `ws`. */
function weekRangeText(ws) {
  const e = addDays(ws, 6);
  return ws.getMonth() === e.getMonth()
    ? `${ws.getDate()}–${e.getDate()} ${MONTH_SHORT[e.getMonth()]}`
    : `${ws.getDate()} ${MONTH_SHORT[ws.getMonth()]} – ${e.getDate()} ${MONTH_SHORT[e.getMonth()]}`;
}

/** "Week 3", or the holidays label for a week outside the term. */
function weekName(ws) {
  const n = weekNumberFrom(ws);
  return n ? groupLabel({ key: n }) : (state.options.holidayLabel || 'Holidays');
}

/** Drop placeholder weeks that now have something in them (or are duplicates), and keep each on its week's first day. */
function tidyEmptyWeeks() {
  if (!state.rows.some((r) => r.emptyWeek)) return;
  const weekKey = (iso) => { const d = parseDate(iso); return d ? toISO(startOfWeek(d)) : ''; };
  const busy = new Set(state.rows.filter((r) => !r.emptyWeek).map((r) => weekKey(r.date)).filter(Boolean));
  const seen = new Set();
  state.rows = state.rows.filter((r) => {
    if (!r.emptyWeek) return true;
    const k = weekKey(r.date);
    if (!k || busy.has(k) || seen.has(k)) return false;
    seen.add(k);
    r.date = k;
    return true;
  });
}

/** The first days of the program's first and last weeks (from the dated rows), or the term's first week if there are none. */
function programWeekBounds() {
  const days = state.rows.flatMap((r) => [r.date, r.endDate]).map(parseDate).filter(Boolean);
  if (!days.length) {
    const s = parseDate(state.term.start);
    return s ? { first: startOfWeek(s), last: startOfWeek(s), none: true } : null;
  }
  const t = days.map((d) => d.getTime());
  return { first: startOfWeek(new Date(Math.min(...t))), last: startOfWeek(new Date(Math.max(...t))), none: false };
}

/** The first day of the week that "Add week before/after" would add, or null. */
function newWeekStart(where) {
  const b = programWeekBounds();
  if (!b) return null;
  if (b.none) return b.first;
  return where === 'before' ? addDays(b.first, -7) : addDays(b.last, 7);
}

/** Minutes after midnight of the first time in a cell ("18:15", "6:30 PM", "9 AM"), or null. */
function startMinutes(text) {
  const m = /(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/i.exec(text || '');
  if (!m || (!m[2] && !m[3])) return null;
  let h = +m[1];
  const min = +(m[2] || 0);
  if (m[3]) { const pm = m[3].toLowerCase() === 'pm'; h = (h % 12) + (pm ? 12 : 0); }
  return h > 23 || min > 59 ? null : h * 60 + min;
}

/**
 * Keep rows in order: by date, then start time (rows without a time go last on their day).
 * Undated rows travel with the row above them. Ties keep their current order.
 */
function sortRows() {
  tidyEmptyWeeks();
  let last = '';
  const keyed = state.rows.map((r, i) => {
    if (r.date) last = r.date;
    const t = startMinutes(r.time);
    return { r, k: r.date || last, t: t ?? 24 * 60, i };
  });
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.t - b.t || a.i - b.i));
  state.rows = keyed.map((x) => x.r);
}

function applyTermPreset() {
  const t = state.term;
  const preset = TERM_DATES[t.region]?.[t.year]?.[t.term - 1];
  if (preset) { t.start = preset[0]; t.end = preset[1]; }
  return !!preset;
}

/** True once someone has entered anything (automatic public holiday rows don't count). */
function rowsHaveContent() {
  return state.rows.some((r) => !r.autoHoliday && !isBlankRow(r));
}

/* ---------------------------------------------------------------- sheet rendering */

/** Consecutive rows in the same term week (undated rows join the group above). */
function weekGroups() {
  const groups = [];
  let prevKey = Symbol('start');
  state.rows.forEach((r, i) => {
    const key = r.emptyWeek && parseDate(r.date)
      ? (weekNumberFrom(startOfWeek(parseDate(r.date))) ?? `out-${toISO(startOfWeek(parseDate(r.date)))}`)
      : r.date ? (weekOf(r.date) ?? `out-${toISO(startOfWeek(parseDate(r.date)))}`) : prevKey;
    if (groups.length && key === prevKey) groups[groups.length - 1].rows.push(r);
    else groups.push({ key, start: i, rows: [r] });
    prevKey = key;
  });
  return groups;
}

function groupLabel(g) {
  return typeof g.key === 'number' ? `${state.options.weekPrefix || ''}${g.key}`.trim() : 'the next group';
}

/**
 * Where moving a row a week up (-1) or down (+1) would take it: the target week's first day, its
 * term week number (null outside the term) and its name. Weeks outside the term are allowed: the
 * row then shows as a holidays ("Hols") week, which appears in the program as it lands there.
 */
function movePlan(rowId, dir) {
  const row = rowById(rowId);
  const ws = row && rowWeekStart(row);
  if (!ws) return null;
  const target = addDays(ws, dir * 7);
  const wk = weekNumberFrom(target);
  // Outside the term, the dates tell one holidays week from another
  return { target, wk, name: wk ? weekName(target) : `${weekName(target)} (${weekRangeText(target)})` };
}

/** Move a row a whole week, keeping its weekday (an undated row lands on the meeting night). */
function moveRow(rowId, dir) {
  const plan = movePlan(rowId, dir);
  if (!plan) return;
  const row = rowById(rowId);
  if (row.date) {
    row.date = toISO(addDays(parseDate(row.date), dir * 7));
    if (row.endDate) row.endDate = toISO(addDays(parseDate(row.endDate), dir * 7));
  } else {
    row.date = toISO(addDays(plan.target, (state.term.meetingDay - weekStartDay() + 7) % 7));
  }
}

function visibleColumns() { return state.columns.filter((c) => c.visible); }

function titleText() {
  const b = state.branding, t = state.term;
  return (b.titleTemplate || '')
    .replace(/\{section\}/gi, b.sectionName || '')
    .replace(/\{term\}/gi, t.term)
    .replace(/\{year\}/gi, t.year)
    .replace(/\{group\}/gi, b.groupName || '')
    .trim();
}

/* ---------------------------------------------------------------- whole-field styles */

/*
 * The sidebar's text fields that print (group name, title, notes, list lines, ...) take a smaller set
 * of formatting than the program's cells: bold, italic and a colour, for the whole field. Picked from
 * the toolbar that hovers above the field (js/rich.js). Stored as { b, i, c } in state.styles by the
 * field's data-bind path, or on a list item (leader, date, note) by its field name.
 */
const STYLED_FIELDS = ['branding.groupName', 'branding.titleTemplate', 'branding.versionText', 'branding.headerNote',
  'branding.footerText', 'branding.leadersLabel', 'extras.datesTitle', 'extras.notesTitle'];
const STYLED_LISTS = { leaders: ['name', 'phone'], dates: ['what', 'when'], notes: ['heading', 'text'] };
const FIELD_COLOURS = TEXT_COLOURS.map((c) => [c.hex, c.name]);   // the same colours as formatted text (js/rich.js)
/*
 * How a field prints when it has no style of its own (from css/app.css): the toolbar shows these as
 * on, and turning one off is saved as false. List fields are keyed "list:<list>:<field>".
 */
const FIELD_DEFAULTS = {
  'branding.groupName': { b: true }, 'branding.titleTemplate': { b: true }, 'branding.leadersLabel': { b: true },
  'extras.datesTitle': { b: true }, 'extras.notesTitle': { b: true, i: true },
  'list:leaders:name': { b: true }, 'list:dates:what': { b: true },
  'list:notes:heading': { b: true, i: true }, 'list:notes:text': { i: true },
};

/**
 * A style as saved, checked: { b, i, c: '#rrggbb' }, with anything else dropped. b and i are true (on)
 * or false (off, for a field that's bold or italic by default).
 */
function cleanStyle(st) {
  if (!st || typeof st !== 'object') return null;
  const out = {};
  if (typeof st.b === 'boolean') out.b = st.b;
  if (typeof st.i === 'boolean') out.i = st.i;
  if (typeof st.c === 'string' && /^#[0-9a-f]{6}$/i.test(st.c)) out.c = st.c;
  if (['left', 'center', 'right'].includes(st.a)) out.a = st.a;   // a cell's alignment (program cells only)
  return Object.keys(out).length ? out : null;
}

/** The style of a field by its data-fs key ("branding.headerNote", "list:notes:2:text"), with a setter. */
function fieldStyleRef(key) {
  const m = /^list:(\w+):(\d+):(\w+)$/.exec(key || '');
  if (m) {
    const item = STYLED_LISTS[m[1]]?.includes(m[3]) ? listArray(m[1])?.[+m[2]] : null;
    if (!item) return null;
    return {
      defaults: FIELD_DEFAULTS[`list:${m[1]}:${m[3]}`] || {},
      get: () => item.style?.[m[3]] || {},
      set: (st) => {
        const next = { ...(item.style || {}) };
        if (cleanStyle(st)) next[m[3]] = cleanStyle(st); else delete next[m[3]];
        if (Object.keys(next).length) item.style = next; else delete item.style;
      },
    };
  }
  if (!STYLED_FIELDS.includes(key)) return null;
  return {
    defaults: FIELD_DEFAULTS[key] || {},
    get: () => state.styles?.[key] || {},
    set: (st) => {
      const next = { ...(state.styles || {}) };
      if (cleanStyle(st)) next[key] = cleanStyle(st); else delete next[key];
      state.styles = next;
    },
  };
}

/** CSS for a style ('' for none). */
function styleCss(st) {
  const c = cleanStyle(st);
  if (!c) return '';
  return [c.c && `color:${c.c}`, c.b === true && 'font-weight:800', c.b === false && 'font-weight:400',
    c.i === true && 'font-style:italic', c.i === false && 'font-style:normal'].filter(Boolean).join(';');
}
/** A style="" attribute for a field's style, by key, or for a list item's field. */
const fs = (key) => { const c = styleCss(state.styles?.[key]); return c ? ` style="${c}"` : ''; };
const fsItem = (item, field) => { const c = styleCss(item?.style?.[field]); return c ? ` style="${c}"` : ''; };

/** Show each styled field's look (its own style, else how it prints by default) on the field itself. */
function previewFieldStyles() {
  $$('[data-fs]').forEach((el) => {
    const ref = fieldStyleRef(el.dataset.fs);
    const st = cleanStyle(ref?.get()) || {};
    const d = ref?.defaults || {};
    el.style.color = st.c || '';
    el.style.fontWeight = (st.b ?? d.b) ? '700' : '';
    el.style.fontStyle = (st.i ?? d.i) ? 'italic' : '';
  });
}

/*
 * The program's cells you pick rather than type (date, time, duty patrol, leader, uniform) take the
 * same whole-cell style, from the same toolbar, shown while the cell's picker is open. Stored per row
 * in row.cellStyle[key]. (They replace the row menu's old "Red text", which is moved over on loading.)
 */
const CELL_STYLE_KEYS = ['date', 'time', 'patrol', 'leader', 'uniform', 'where'];
const CELL_DEFAULTS = { patrol: { b: true } };
const FREE_TEXT_KEYS = ['activity', 'description', 'forms', 'cost', 'notes'];

/** A column's own alignment. */
function colAlign(key) { return state.columns.find((c) => c.key === key)?.align || 'center'; }

/**
 * A program cell's style, with a setter. Picked cells take bold, italic, colour and alignment; typed
 * cells (which have their own formatting) take alignment only. Its default alignment is the column's.
 */
function cellStyleRef(rowId, key) {
  if (!CELL_STYLE_KEYS.includes(key) && !FREE_TEXT_KEYS.includes(key)) return null;
  return {
    defaults: { ...(CELL_DEFAULTS[key] || {}), a: colAlign(key) },
    get: () => rowById(rowId)?.cellStyle?.[key] || {},
    set: (st) => {
      const r = rowById(rowId); if (!r) return;
      const next = { ...(r.cellStyle || {}) };
      if (cleanStyle(st)) next[key] = cleanStyle(st); else delete next[key];
      if (Object.keys(next).length) r.cellStyle = next; else delete r.cellStyle;
    },
  };
}

/*
 * A Week cell (shared by the week's rows) takes the same style, kept in state.weekStyles by the week's
 * first day, so it stays with the week whatever happens to its activities. It prints bold by default.
 */
const WEEK_DEFAULTS = { b: true };

/** The saved style of the week starting on ws (found by any day of that week, should the weeks' first day change). */
function weekStyleKey(ws) {
  const iso = toISO(ws);
  return Object.keys(state.weekStyles || {}).find((k) => { const d = parseDate(k); return d && toISO(startOfWeek(d)) === iso; }) || iso;
}

function weekStyleRef(ws) {
  if (!ws) return null;
  return {
    defaults: { ...WEEK_DEFAULTS, a: colAlign('week') },
    get: () => state.weekStyles?.[weekStyleKey(ws)] || {},
    set: (st) => {
      const next = { ...(state.weekStyles || {}) };
      delete next[weekStyleKey(ws)];
      if (cleanStyle(st)) next[toISO(ws)] = cleanStyle(st);
      state.weekStyles = next;
    },
  };
}

function normaliseWeekStyles(raw) {
  const out = {};
  if (raw && typeof raw === 'object') Object.entries(raw).forEach(([k, v]) => { const st = cleanStyle(v); if (st && /^\d{4}-\d{2}-\d{2}$/.test(k)) out[k] = st; });
  return out;
}

/** Classes and a colour variable for a cell with a style (see the .fs-* rules in css/app.css). */
function styleClasses(st) {
  return [st.c && 'fs-c', st.b === true && 'fs-b', st.b === false && 'fs-nb', st.i === true && 'fs-i', st.i === false && 'fs-ni'].filter(Boolean).join(' ');
}

/**
 * Align a typed cell from its formatting toolbar while it's being edited. The page isn't drawn again (that
 * would take the cursor out of the cell): the cell (and the phone editor's field) are updated in place.
 */
function alignTypedCell(rowId, key, value) {
  const ref = cellStyleRef(rowId, key);
  if (!ref) return null;
  pushHistory();
  ref.set({ ...ref.get(), a: value === ref.defaults.a ? undefined : value });
  const a = ref.get().a || ref.defaults.a;
  const td = $(`#sheet tr[data-id="${CSS.escape(rowId)}"] .ed[data-key="${CSS.escape(key)}"]`)?.closest('td');
  if (td) td.dataset.align = a;
  $$(`.m-rich[data-row="${CSS.escape(rowId)}"][data-f="${CSS.escape(key)}"]`).forEach((el) => { el.style.textAlign = a; });
  save(); fitSoon();
  return a;
}

/** A typed cell's alignment now (its own, else its column's). */
function typedCellAlign(rowId, key) {
  const ref = cellStyleRef(rowId, key);
  return ref ? ref.get().a || ref.defaults.a : null;
}

/** The style toolbar over a Week cell, until a click somewhere else (desktop). */
function styleWeek(iso) {
  if (typeof setStyleTarget !== 'function') return;
  setStyleTarget({ getEl: () => $(`#sheet td.c-week[data-week="${CSS.escape(iso)}"]`), ref: weekStyleRef(parseDate(iso)), outside: true });
}

/** The style toolbar over a cell while its picker is open (desktop). */
function styleCellWhilePicking(rowId, key) {
  const ref = cellStyleRef(rowId, key);
  if (!ref || typeof setStyleTarget !== 'function') return;
  setStyleTarget({
    getEl: () => $(`#sheet tr[data-id="${CSS.escape(rowId)}"] td.c-${CSS.escape(key)}`),
    avoid: () => (pop.hidden ? null : pop),
    ref,
  });
}

/**
 * Older programs marked whole cells "Red text" (red and bold): typed cells become red, bold formatting,
 * picked cells a red, bold style.
 */
function migrateRed(r) {
  const keys = Array.isArray(r.red) ? r.red : [];
  delete r.red;
  keys.forEach((k) => {
    if (FREE_TEXT_KEYS.includes(k)) {
      if (!r[k]) return;
      const inner = r.rich?.[k] && richToText(r.rich[k]) === r[k] ? r.rich[k] : richEsc(r[k]);
      r.rich = { ...(r.rich || {}), [k]: `<span class="r"><b>${inner}</b></span>` };
    } else if (CELL_STYLE_KEYS.includes(k)) {
      r.cellStyle = { ...(r.cellStyle || {}), [k]: { ...(cleanStyle(r.cellStyle?.[k]) || {}), c: '#d0021b', b: true } };
    }
  });
}

function normaliseCellStyle(r) {
  const out = {};
  CELL_STYLE_KEYS.forEach((k) => { const st = cleanStyle(r.cellStyle?.[k]); if (st) out[k] = st; });
  // Typed cells: alignment only (their other formatting is in row.rich)
  FREE_TEXT_KEYS.forEach((k) => { const a = cleanStyle(r.cellStyle?.[k])?.a; if (a) out[k] = { a }; });
  if (Object.keys(out).length) r.cellStyle = out; else delete r.cellStyle;
}

/** Saved styles from a file, checked. */
function normaliseStyles(raw) {
  const out = {};
  if (raw && typeof raw === 'object') STYLED_FIELDS.forEach((k) => { const st = cleanStyle(raw[k]); if (st) out[k] = st; });
  return out;
}
function normaliseItemStyle(item, fields) {
  if (!item || typeof item !== 'object') return;
  const st = {};
  fields.forEach((f) => { const c = cleanStyle(item.style?.[f]); if (c) st[f] = c; });
  if (Object.keys(st).length) item.style = st; else delete item.style;
}

function groupNameHTML() {
  return esc(state.branding.groupName).replace(/\b(\d+)(st|nd|rd|th)\b/gi, '$1<sup>$2</sup>');
}

function logoHTML() {
  const b = state.branding;
  if (imageSrc(b.logo)) return `<img src="${esc(b.logo)}" alt="">`;
  // The section's logo with its name under it, or the emblem alone (Styling → Section logo)
  const official = SECTIONS[b.section]?.[b.logoStyle === 'emblem' ? 'emblem' : 'logo'];
  if (official) return `<img src="${official}" alt="${esc(SECTIONS[b.section].name)} logo">`;
  return `<span class="logo-glyph" style="color:${esc(safeHex(b.color, '#444444'))}">⚜</span>`;
}

function challengeHTML(id) {
  const c = state.challenges.find((x) => x.id === id);
  if (!c) return '';
  const mode = state.options.challengeDisplay;
  const official = CHALLENGE_ASSETS[c.id];
  const color = safeHex(c.color, '#444444');
  let icon = '';
  let named = false;
  if (mode !== 'text') {
    if (imageSrc(c.icon)) icon = `<img class="ch-icon" src="${esc(c.icon)}" alt="${esc(c.label)}">`;
    else if (official) {
      // The official "named" artwork already carries the name; only use it if the label is unchanged.
      named = mode === 'both' && c.label === official.label;
      icon = `<img class="ch-icon${named ? ' ch-named' : ''}" src="${named ? official.named : official.icon}" alt="${esc(c.label)}">`;
    } else {
      icon = `<svg class="ch-icon" viewBox="0 0 24 24" style="fill:none;stroke:${esc(color)};stroke-width:1.5" role="img" aria-label="${esc(c.label)}"><circle cx="12" cy="12" r="10.6"/>`
        + `<text x="12" y="15.6" text-anchor="middle" font-size="9" font-weight="700" style="fill:${esc(color)};stroke:none">${esc((c.label || '?')[0])}</text></svg>`;
    }
  }
  // A lone image ("fill") sizes itself to the row instead of making the row taller.
  if (named || mode === 'icon') return `<span class="ch fill">${icon}</span>`;
  const label = `<span class="ch-label" style="color:${esc(color)}">${esc(c.label)}</span>`;
  return `<span class="ch">${icon}${label}</span>`;
}

function patrolHTML(name) {
  if (!name) return '';
  const p = state.patrols.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return `<span class="patrol" style="${p ? `color:${esc(safeHex(p.color, '#444444'))}` : ''}">${esc(name)}</span>`;
}

function dateText(r, includeTime) {
  let txt;
  if (r.dateLabel) txt = r.dateLabel;
  else {
    txt = formatDate(r.date);
    if (r.endDate && r.endDate !== r.date) txt += `\n${formatDate(r.endDate)}`;
  }
  if (includeTime && r.time) txt += (txt ? '\n' : '') + r.time;
  return txt;
}

const HL_KEYS = { 'date-activity': ['date', 'time', 'activity'], activity: ['activity'] };

/** A cell, with its style (bold, italic, colour) if it has one: see CELL_STYLE_KEYS. */
function cellHTML(col, r) {
  let html = cellInner(col, r);
  const st = cleanStyle(r.cellStyle?.[col.key]);
  if (!st) return html;
  // Its own alignment, in place of the column's
  if (st.a) html = html.replace(/^(<td[^>]*?) data-align="[^"]*"/, `$1 data-align="${st.a}"`);
  if (!CELL_STYLE_KEYS.includes(col.key)) return html;
  const cls = styleClasses(st);
  let out = html.replace('<td class="', `<td class="${cls} `);
  if (st.c) {
    const tagEnd = out.indexOf('>');
    const at = out.indexOf(' style="');
    out = at > -1 && at < tagEnd ? out.replace(' style="', ` style="--fsc:${st.c};`) : out.replace('<td ', `<td style="--fsc:${st.c}" `);
  }
  return out;
}

function cellInner(col, r) {
  const k = col.key;
  const cat = state.categories.find((c) => c.id === r.category);
  const hl = state.options.highlight;
  const tint = cat && !r.noMeeting && (hl === 'row' || (HL_KEYS[hl] || []).includes(k)) ? ` style="background:${esc(safeHex(cat.color, '#eeeeee'))}"` : '';
  const align = ` data-align="${safeAlign(col.align)}"`;
  const timeHidden = !state.columns.find((c) => c.key === 'time')?.visible;

  if (k === 'date') {
    const txt = dateText(r, timeHidden && !r.noMeeting);
    return `<td class="c-date clickable" data-pop="date"${align}${tint}><div class="dt">${txt ? esc(txt) : '<span class="ph">Set date</span>'}</div></td>`;
  }
  if (k === 'time') {
    // Not typed into in place: clicking opens the time picker, which also takes free text
    return `<td class="c-time clickable" data-pop="time"${align}${tint}><div class="ed" data-key="time" data-ph="Time">${esc(r.time)}</div></td>`;
  }
  if (k === 'challenge') return `<td class="c-challenge clickable" data-pop="challenge"${align}${tint}>${challengeHTML(r.challenge)}</td>`;
  if (k === 'patrol') return `<td class="c-patrol clickable" data-pop="patrol"${align}${tint}>${patrolHTML(r.patrol)}</td>`;
  if (k === 'where') {
    // How a night at one of the group's spaces stands: a tinted border, explained on hover (screen only)
    const st = nightStatus(r);
    const cls = st ? ` night-${st.status}${st.warn ? ' night-warn' : ''}` : '';
    return `<td class="c-where clickable${cls}" data-pop="where"${st ? ` title="${esc(`${st.label}. ${st.title}`)}"` : ''}${align}${tint}>${whereCellHTML(r)}</td>`;
  }
  if (k === 'leader' || k === 'uniform') {
    const prompt = k === 'leader' ? 'Leader' : 'Uniform';
    return `<td class="c-${k} clickable" data-pop="${k}"${align}${tint}>${r[k] ? `<span class="pick">${esc(r[k])}</span>` : `<span class="ph">${prompt}</span>`}</td>`;
  }
  const ph = { activity: 'Activity', description: 'Add a description' }[k] || '';
  // Formattable (js/rich.js): the toolbar hovers above it while it's being edited
  return `<td class="c-${k}"${align}${tint}><div class="ed" contenteditable="true" data-rich spellcheck="true" data-key="${k}"${ph ? ` data-ph="${ph}"` : ''}>${richHTML(r, k)}</div></td>`;
}

/** "Friday 6 November", "23–25 October" or "30 October – 1 November". */
function rangeText(a, b) {
  const s = parseDate(a), e = parseDate(b);
  if (!s) return '';
  if (!e || e <= s) return `${DAY_LONG[s.getDay()]} ${s.getDate()} ${MONTH_LONG[s.getMonth()]}`;
  if (s.getMonth() === e.getMonth()) return `${s.getDate()}–${e.getDate()} ${MONTH_LONG[s.getMonth()]}`;
  return `${s.getDate()} ${MONTH_LONG[s.getMonth()]} – ${e.getDate()} ${MONTH_LONG[e.getMonth()]}`;
}

/** Under the table: "Dates for your calendar" on the left and a box of notes on the right. */
/** Marks a part of the page that's set in Settings: the field there (a selector in #sidebar), and what it's called. */
const editAt = (field, what) => ` data-edit="${esc(field)}" data-edit-what="${esc(what)}"`;

/** A footer longer than this goes under the dates and notes, across the page, rather than beside them. */
const FOOTER_BESIDE_MAX = 120;

/**
 * Under the table: the dates and notes, and the footer, at the right beside them (or across the page under them,
 * if it's long).
 */
function extrasHTML(footer = '', footerUnder = false) {
  const x = state.extras;
  const dates = x.dates.filter((d) => (d.what || '').trim() || (d.when || '').trim() || d.date)
    .map((d) => ({ ...d, when: (d.when || '').trim() || rangeText(d.date, d.endDate) }));
  const notes = x.notes.filter((n) => (n.heading || '').trim() || (n.text || '').trim());
  if (!dates.length && !notes.length) return footer ? `<div class="doc-extras footer-only">${footer}</div>` : '';
  const datesHTML = dates.length ? `
    <div class="doc-dates"${editAt('#datesList [data-field="what"]', 'the dates')}>
      ${x.datesTitle ? `<div class="doc-extras-title"${fs('extras.datesTitle')}>${esc(x.datesTitle)}</div>` : ''}
      ${dates.map((d) => `<div class="doc-date"><b${fsItem(d, 'what')}>${esc(d.what)}</b>${d.what && d.when ? ' – ' : ''}<span${fsItem(d, 'when')}>${esc(d.when)}</span></div>`).join('')}
    </div>` : '';
  const notesHTML = notes.length ? `
    <div class="doc-notes"${editAt('#notesList [data-field="heading"]', 'the notes')}>
      ${x.notesTitle ? `<div class="doc-extras-title"${fs('extras.notesTitle')}>${esc(x.notesTitle)}</div>` : ''}
      ${notes.map((n) => `<p>${n.heading ? `<b${fsItem(n, 'heading')}>${esc(n.heading)}</b> ` : ''}<span${fsItem(n, 'text')}>${esc(n.text)}</span></p>`).join('')}
    </div>` : '';
  const cls = [dates.length && notes.length ? '' : 'single', footer && !footerUnder ? 'with-footer' : ''].filter(Boolean).join(' ');
  return `<div class="doc-extras ${cls}">${datesHTML}${notesHTML}${footer && !footerUnder ? footer : ''}</div>${footer && footerUnder ? footer : ''}`;
}

function renderSheet() {
  const b = state.branding, o = state.options;
  const sheet = $('#sheet');
  const cols = visibleColumns();
  const totalW = cols.reduce((a, c) => a + (+c.width || 1), 0) || 1;

  const accent = b.color || '#4f2d7f';
  const headBg = b.headerStyle === 'solid' ? accent
    : b.headerStyle === 'grey' ? '#e6e6e6'
      : mixWithWhite(accent, 0.42);
  const headFg = b.headerStyle === 'solid' ? readableOn(accent) : '#1d1d1f';
  const titleColor = b.titleColor === 'auto' && luminance(accent) < 0.45 ? accent : '#1d1d1f';
  sheet.style.setProperty('--accent', accent);
  sheet.style.setProperty('--head-bg', headBg);
  sheet.style.setProperty('--head-fg', headFg);
  sheet.style.setProperty('--title', titleColor);
  // The table's look: the grid (classic), or open (no column lines)
  sheet.dataset.table = TABLE_STYLES.includes(b.tableStyle) ? b.tableStyle : 'classic';
  // Every other week lightly shaded, under the rows' own highlights
  sheet.classList.toggle('striped', b.striped === true);
  sheet.style.setProperty('--doc-font', b.font === 'Arial' ? 'Arial, Helvetica, sans-serif' : `'${b.font}', Arial, sans-serif`);
  sheet.style.setProperty('--hfs', `${Math.max(9, o.maxFont)}pt`);

  // The leaders can be listed at the top, or kept only for picking each activity's leader
  const leaders = b.showLeaders === false ? [] : b.leaders.filter((l) => l.name || l.phone);
  const lCols = leaders.length > 8 ? 3 : leaders.length > 4 ? 2 : 1;
  const leadersHTML = leaders.length ? `
    <div class="doc-leaders"${editAt('#leadersList [data-field="name"]', 'the leaders')}>
      ${b.leadersLabel ? `<div class="doc-leaders-label"${fs('branding.leadersLabel')}>${esc(b.leadersLabel)}</div>` : ''}
      <div class="doc-leaders-grid" style="grid-template-columns:repeat(${lCols}, auto auto);">
        ${leaders.map((l) => `<span class="l-name"${fsItem(l, 'name')}>${esc(l.name)}</span><span class="l-phone"${fsItem(l, 'phone')}>${esc(l.phone)}</span>`).join('')}
      </div>
    </div>` : '';

  const usedCats = state.categories.filter((c) => c.label);
  const legendHTML = o.showLegend && usedCats.length
    ? `<div class="doc-legend"${editAt('#categoriesList input[type="text"]', 'the highlights')}>${usedCats.map((c) => `<span style="background:${esc(c.color)}">${esc(c.label)}</span>`).join('')}</div>` : '';

  const groups = weekGroups();

  const body = groups.map((g, gi) => g.rows.map((r, i) => {
    const cat = state.categories.find((c) => c.id === r.category);
    const spanCols = cols.filter((c) => c.key !== 'week' && c.key !== 'date').length;
    const ws = i === 0 ? rowWeekStart(r) : null;
    let spanned = false;
    const cells = cols.map((c) => {
      if (r.emptyWeek && c.key === 'date') return `<td class="c-date"${c.align ? ` data-align="${safeAlign(c.align)}"` : ''}><div class="dt">${esc(weekRangeText(parseDate(r.date)))}</div></td>`;
      if (r.emptyWeek && c.key !== 'week') {
        if (spanned) return '';
        spanned = true;
        // Screen only (.ph): printed, the week is an empty row
        return `<td class="c-empty-week" colspan="${spanCols}"><button type="button" class="ph wk-empty-add" data-add-week="${esc(r.date)}">+ Add an activity to this week</button></td>`;
      }
      if (r.noMeeting && c.key !== 'week' && c.key !== 'date') {
        if (spanned) return '';
        spanned = true;
        return `<td class="c-break" colspan="${spanCols}" data-align="${cleanStyle(r.cellStyle?.activity)?.a || 'center'}"><div class="ed" contenteditable="true" data-rich spellcheck="true" data-key="activity" data-ph="No meeting">${richHTML(r, 'activity')}</div></td>`;
      }
      if (c.key !== 'week') return cellHTML(c, r);
      if (i > 0) return '';
      const label = typeof g.key === 'number' ? `${o.weekPrefix || ''}${g.key}` : (o.holidayLabel || '–');
      const tint = cat && !r.noMeeting && o.highlight === 'row' && g.rows.length === 1 ? ` style="background:${esc(safeHex(cat.color, '#eeeeee'))}"` : '';
      // Screen only (.ph): add an activity on any day of this week
      const add = ws && !r.emptyWeek ? `<button type="button" class="ph wk-add" data-add-week="${toISO(ws)}" title="Add an activity to this week" aria-label="Add an activity to ${esc(label)}"><svg viewBox="0 0 24 24"><path d="M12 4v16M4 12h16"/></svg></button>` : '';
      // Its style, if it has one (clicking the cell brings up the style toolbar)
      const wst = ws ? cleanStyle(state.weekStyles?.[weekStyleKey(ws)]) : null;
      const wcls = wst ? ` ${styleClasses(wst)}` : '';
      let wstyle = tint;
      if (wst?.c) wstyle = tint ? tint.replace(' style="', ` style="--fsc:${wst.c};`) : ` style="--fsc:${wst.c}"`;
      return `<td class="c-week${wcls}" rowspan="${g.rows.length}" data-align="${wst?.a || safeAlign(c.align)}"${ws ? ` data-week="${toISO(ws)}"` : ''}${wstyle}><span class="wk">${esc(label)}</span>${add}</td>`;
    }).join('');
    const cls = [r.noMeeting && 'no-meeting', r.emptyWeek && 'empty-week', i > 0 && cols[0]?.key === 'week' && 'cont'].filter(Boolean).join(' ');
    // Every other week (shaded, if the program's striped)
    const wk = gi % 2 ? ' data-stripe' : '';
    return `<tr data-id="${esc(r.id)}"${cls ? ` class="${cls}"` : ''}${wk}>${cells}</tr>`;
  }).join('')).join('');

  sheet.innerHTML = `
    <div class="doc-header">
      <div class="doc-logo"${editAt('#btnLogo', 'the logo')}>${logoHTML()}</div>
      <div class="doc-titles">
        <div class="doc-group"${fs('branding.groupName')}${editAt('[data-bind="branding.groupName"]', 'the group name')}>${state.branding.groupName.trim() ? groupNameHTML() : '<span class="ph">Your Scout Group</span>'}</div>
        <div class="doc-title"${fs('branding.titleTemplate')}${editAt('[data-bind="branding.titleTemplate"]', 'the title')}>${esc(titleText())}</div>
      </div>
      <div class="doc-side">
        <div class="doc-side-row">${leadersHTML}${b.headerNote ? `<div class="doc-note"${fs('branding.headerNote')}${editAt('[data-bind="branding.headerNote"]', 'the heading note')}>${esc(b.headerNote)}</div>` : ''}</div>
        ${b.versionText ? `<div class="doc-version"${fs('branding.versionText')}${editAt('[data-bind="branding.versionText"]', 'the version note')}>${esc(b.versionText)}</div>` : ''}
      </div>
    </div>
    <div class="doc-strip"></div>
    ${legendHTML}
    <table class="prog">
      <colgroup>${cols.map((c) => `<col data-key="${c.key}" data-pct="${((+c.width || 1) / totalW) * 100}" style="width:${((+c.width || 1) / totalW) * 100}%">`).join('')}</colgroup>
      <thead><tr>${cols.map((c, i) => `<th class="c-${c.key}"><span class="th-l">${esc(c.label)}</span>${i < cols.length - 1 ? `<span class="col-grip" data-col="${i}" title="Drag to resize"></span>` : ''}</th>`).join('')}</tr></thead>
      <tbody>${body || `<tr class="empty-row"><td colspan="${cols.length}">No activities yet — use <b>Generate meeting dates</b> (under <i>Term &amp; meeting night</i>) or <b>Add activity</b>, or <button type="button" class="link-btn ph" data-example>fill in example activities</button> to start from.</td></tr>`}</tbody>
    </table>
    ${extrasHTML(b.footerText ? `<div class="doc-footer"${fs('branding.footerText')}${editAt('[data-bind="branding.footerText"]', 'the footer')}>${esc(b.footerText)}</div>` : '', (b.footerText || '').length > FOOTER_BESIDE_MAX)}`;
  markTableEdges($('.prog', sheet));
  // Where others working on it are (js/live.js)
  if (typeof liveMarkCells === 'function') liveMarkCells();
  markNoteRows();
  renderNotes();
}


/**
 * Marks each cell on the table's outer edge (e-l, e-r, e-t, e-b), counting the cells that span rows (a week's) and
 * columns (a week off), whatever the columns' order: the Open style rounds the heading's ends on these cells.
 */
function markTableEdges(table) {
  if (!table) return;
  const width = table.querySelectorAll('col').length;
  const rows = [...table.rows];
  const taken = rows.map(() => []);
  rows.forEach((tr, ri) => {
    let ci = 0;
    for (const cell of tr.cells) {
      while (taken[ri][ci]) ci++;
      const rs = Math.min(cell.rowSpan || 1, rows.length - ri), cs = cell.colSpan || 1;
      for (let r = ri; r < ri + rs; r++) for (let c = ci; c < ci + cs; c++) taken[r][c] = true;
      cell.classList.toggle('e-l', ci === 0);
      cell.classList.toggle('e-r', ci + cs >= width);
      cell.classList.toggle('e-t', ri === 0);
      cell.classList.toggle('e-b', ri + rs >= rows.length);
      ci += cs;
    }
  });
}

/* ---------------------------------------------------------------- page size / fit */

function paperDims() {
  const [w, h] = PAPER_MM[state.options.paper] || PAPER_MM.A4;
  return state.options.orientation === 'portrait' ? [Math.min(w, h), Math.max(w, h)] : [Math.max(w, h), Math.min(w, h)];
}

function applyPageSize() {
  const [w, h] = paperDims();
  const m = Math.min(25, Math.max(4, +state.options.margin || 8));
  const paper = $('#paper');
  paper.style.setProperty('--paper-w', `${w}mm`);
  paper.style.setProperty('--paper-h', `${h}mm`);
  paper.style.setProperty('--margin', `${m}mm`);
  paper.classList.toggle('is-landscape', w > h);
  const orient = state.options.orientation === 'portrait' ? 'portrait' : 'landscape';
  $('#pageStyle').textContent =
    `@page { size: ${state.options.paper === 'Letter' ? 'letter' : 'A4'} ${orient}; margin: ${m}mm; }`;
}

/**
 * Each column's narrowest possible width (its longest unbreakable piece, plus padding), by key.
 * With 'measure-oneline', week labels and dates are kept on one line, unless that column has been
 * dragged narrower: then they wrap ("Week / 1", "Tuesday / 13 October").
 */
function measureColumnNeeds(sheet, cls) {
  // A Week or Date column that has been dragged keeps its width and wraps instead.
  sheet.classList.toggle('dates-oneline', !state.columns.find((c) => c.key === 'date')?.sized);
  sheet.classList.toggle('weeks-oneline', !state.columns.find((c) => c.key === 'week')?.sized);
  sheet.classList.add('measuring', ...(cls ? [cls] : []));
  const need = {};
  $$('.prog th, .prog td', sheet).forEach((cell) => {
    const key = [...cell.classList].find((c) => c.startsWith('c-'))?.slice(2);
    const content = cell.firstElementChild;
    if (!key || !content || content.classList.contains('ph')) return;   // screen-only prompts
    const cs = getComputedStyle(cell);
    // Its padding, and any border a style draws on the cell
    const w = content.offsetWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) + 1.5;
    need[key] = Math.max(need[key] || 0, w);
  });
  sheet.classList.remove('measuring', ...(cls ? [cls] : []));
  return need;
}

/**
 * Widen columns whose longest word (or heading, week label, icon) doesn't fit, taking the room
 * from columns with space to spare in proportion to it. The widths set in the sidebar are the
 * starting point; text is only shrunk later if borrowing isn't enough.
 */
function fitColumns(sheet) {
  const table = $('.prog', sheet);
  if (!table) return;
  const cols = $$('col', table);
  cols.forEach((c) => { c.style.width = `${c.dataset.pct}%`; });
  $$('.prog .ed, .prog .dt, .prog .patrol, .prog .pick, .prog th, .prog .c-week', sheet).forEach((el) => { el.style.fontSize = ''; });

  // Measure every column's narrowest possible content (its longest unbreakable piece). The
  // "preferred" pass also keeps week labels and date lines on one line.
  const measure = (cls) => measureColumnNeeds(sheet, cls);
  const total = table.clientWidth;
  const base = cols.map((c) => ({ c, cur: (parseFloat(c.dataset.pct) / 100) * total }));

  // Give each column at least `need`, taking the room from columns with spare, in proportion.
  const solve = (need) => {
    const items = base.map((b) => ({ ...b, min: need[b.c.dataset.key] || 0 }));
    const deficit = items.reduce((a, it) => a + Math.max(0, it.min - it.cur), 0);
    const slack = items.reduce((a, it) => a + Math.max(0, it.cur - it.min), 0);
    const take = Math.min(1, slack > 0 ? deficit / slack : 0);
    items.forEach((it) => { it.w = it.cur < it.min ? it.min : it.cur - (it.cur - it.min) * take; });
    return { items, deficit, fits: deficit <= slack };
  };

  // Prefer week labels and dates on one line; let them wrap ("Week / 1", "Tue / 2 Feb") only if needed.
  let plan = solve(measure('measure-oneline'));
  if (!plan.fits) plan = solve(measure());
  if (plan.deficit < 0.5) return;
  // If there wasn't enough spare room, scale everything back to the table width (text shrinks after).
  const sum = plan.items.reduce((a, it) => a + it.w, 0);
  plan.items.forEach((it) => { it.c.style.width = `${(it.w / sum) * 100}%`; });
}

/** True when a block's text fits its width without any word sticking out. */
function widthOk(el) {
  if (el.classList.contains('patrol') || el.classList.contains('pick')) return overflowsNot(el);
  // Allow a pixel of rounding: scrollWidth rounds up, clientWidth down, and a fraction of a pixel never shows.
  return el.scrollWidth <= el.clientWidth + 1;
}

/**
 * Size each body cell's text on its own, never smaller than 70% of the table text (or 6pt):
 *  - no cell may break a word, so a cell whose longest word doesn't fit is shrunk;
 *  - each Description is also shrunk to stay within two lines, or the tallest other cell in its row.
 * Cells are sized together in a few rounds so the table is laid out once per round.
 * Returns false if some word still doesn't fit at the smallest size (the table must shrink).
 */
function fitCells(sheet, fs) {
  const all = $$('.prog tbody .ed, .prog tbody .dt, .prog tbody .patrol, .prog tbody .pick', sheet);
  all.forEach((el) => { el.style.fontSize = ''; });
  if (!all.length) return true;
  const minPt = Math.min(fs, Math.max(6, fs * 0.7));
  const shrinkDesc = state.options.fitDescription;
  const isDesc = (el) => el.dataset.key === 'description';

  const size = (items) => {
    const ok = (it) => widthOk(it.el) && (!it.target || it.el.offsetHeight <= it.target);
    const need = items.filter((it) => !ok(it));
    need.forEach((it) => { it.lo = minPt; it.hi = fs; it.best = null; });
    for (let round = 0; round < 6 && need.length; round++) {
      need.forEach((it) => { it.mid = (it.lo + it.hi) / 2; it.el.style.fontSize = `${it.mid}pt`; });
      need.forEach((it) => { if (ok(it)) { it.best = it.mid; it.lo = it.mid; } else it.hi = it.mid; });
    }
    need.forEach((it) => { it.el.style.fontSize = `${Math.floor((it.best ?? minPt) * 10) / 10}pt`; });
    return need.every((it) => it.best !== null || widthOk(it.el));
  };

  // Everything except descriptions first, so descriptions can match the settled row heights.
  const okOthers = size(all.filter((el) => !isDesc(el)).map((el) => ({ el })));
  const descs = all.filter(isDesc);
  let twoLines = 0;
  if (descs.length) twoLines = 2 * parseFloat(getComputedStyle(descs[0]).lineHeight) + 1;
  const okDescs = size(descs.map((el) => {
    if (!shrinkDesc) return { el };
    let target = twoLines;
    el.closest('tr').querySelectorAll('td:not(.c-description):not(.c-week)').forEach((td) => {
      const c = td.firstElementChild;
      // A lone challenge icon fills whatever height the row has, so it doesn't count here.
      if (c && !c.classList.contains('fill')) target = Math.max(target, c.offsetHeight + 1);
    });
    return { el, target };
  }));
  return okOthers && okDescs;
}

/** True when an inline-block label fits inside its cell's content box. */
function overflowsNot(el) {
  const td = el.parentElement, cs = getComputedStyle(td);
  return el.offsetWidth <= td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 1;
}

/**
 * Shrink a set of cells together (headings, or week labels) on their own, down to `minScale`,
 * until every label inside fits its cell's width. Keeps them one consistent size.
 */
function fitLabels(cells, labelSel, minScale) {
  if (!cells.length) return;
  cells.forEach((c) => { c.style.fontSize = ''; });
  const labels = cells.map((c) => c.querySelector(labelSel)).filter(Boolean);
  if (labels.every(overflowsNot)) return;
  const setScale = (s) => cells.forEach((c) => { c.style.fontSize = `${s}em`; });
  let lo = minScale, hi = 1, best = minScale;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    setScale(mid);
    if (labels.every(overflowsNot)) { best = mid; lo = mid; } else hi = mid;
  }
  setScale(Math.floor(best * 100) / 100);
}

/**
 * Put the legend in a two-column grid beside the leaders when the heading has room for it (the
 * group name and title each stay on one line); otherwise in its own row under the heading.
 */
function placeLegend(sheet) {
  const legend = $('.doc-legend', sheet), row = $('.doc-side-row', sheet), header = $('.doc-header', sheet);
  const note = $('.doc-note', sheet), strip = $('.doc-strip', sheet);
  if (!row || !header) return;
  const oneLine = (el) => {
    if (!el || !el.textContent.trim()) return true;
    const cs = getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
    return el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < lh * 1.5;
  };
  const titlesOk = () => oneLine($('.doc-group', sheet)) && oneLine($('.doc-title', sheet));
  // A heading note goes beside the leaders, or in the strip under the heading if it won't fit.
  if (note) {
    row.appendChild(note);
    note.classList.remove('below');
    if (!titlesOk()) { note.classList.add('below'); strip.appendChild(note); }
  }
  if (!legend) return;
  row.prepend(legend);
  legend.classList.add('beside');
  // It must really sit to the left of the leaders (not stacked above them), with the titles unwrapped.
  const leaders = $('.doc-leaders', sheet);
  const sideBySide = !leaders || legend.getBoundingClientRect().right <= leaders.getBoundingClientRect().left + 1;
  if (!(sideBySide && titlesOk())) {
    legend.classList.remove('beside');
    if (note && note.parentElement === strip) strip.appendChild(legend);   // note left, legend right
    else header.after(legend);
  }
}

function fit() {
  const sheet = $('#sheet');
  const o = state.options;
  const table = $('.prog', sheet);
  const status = $('#fitStatus');
  sheet.classList.remove('multi');
  if (table) table.style.height = '';
  placeLegend(sheet);
  let cellsOk = true;
  const setFs = (pt) => {
    sheet.style.setProperty('--fs', `${pt}pt`);
    fitColumns(sheet);
    fitLabels($$('.prog thead th', sheet), '.th-l', 0.7);
    fitLabels($$('.prog tbody .c-week', sheet), '.wk', 0.75);
    cellsOk = fitCells(sheet, pt);
  };
  // No word may ever break: labels and cells must fit their column's width at the current size.
  const widthsOk = () => cellsOk && $$('.c-week .wk, thead .th-l', sheet).every(overflowsNot);
  // Printed, the sheet is 1mm shorter (css/app.css) and browsers' print text can run a touch taller than on screen,
  // so a fit leaves a little room at the bottom: otherwise the last thing on the page (the notes box) loses its edge
  const MM = 96 / 25.4;
  const room = Math.round(2 * MM);
  /** Where the sheet's content ends, from the sheet's top (its scrollHeight is never less than its height) */
  const contentEnd = () => { const last = sheet.lastElementChild; return last ? last.offsetTop + last.offsetHeight - sheet.offsetTop : 0; };
  const fits = (r = room) => sheet.scrollHeight <= sheet.clientHeight + 1 && contentEnd() <= sheet.clientHeight - r && widthsOk();

  const max = Math.max(5, +o.maxFont || 11);
  const min = Math.min(max, Math.max(4, +o.minFont || 6.5));
  let fs = max;
  setFs(max);
  if (!fits() && o.autoFit) {
    setFs(min);
    // Only fits without the room, at the smallest size: still one page, as it was
    const tight = !fits() && fits(-1);
    if (tight) fs = min;
    else if (fits()) {
      let lo = min, hi = max;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        setFs(mid);
        if (fits()) lo = mid; else hi = mid;
      }
      fs = Math.floor(lo * 10) / 10;
      setFs(fs);
    } else {
      // Won't fit one page even at the smallest size: keep it readable over several pages.
      fs = max; setFs(max);
      if (!widthsOk()) {
        let lo = min, hi = max;
        for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; setFs(mid); if (widthsOk()) lo = mid; else hi = mid; }
        fs = Math.floor(lo * 10) / 10; setFs(fs);
      }
    }
  }

  const one = sheet.scrollHeight <= sheet.clientHeight + 1;   // over one page only when it really is (the room above is for printing)
  if (one && o.stretch && table && state.rows.length) {
    const last = sheet.lastElementChild;
    const spare = (sheet.offsetTop + sheet.clientHeight) - (last.offsetTop + last.offsetHeight);
    const grow = Math.min(spare - Math.round(3 * MM), table.offsetHeight * 0.6);
    if (grow > 4) table.style.height = `${table.offsetHeight + grow}px`;
  }

  const guides = $('#pageGuides');
  guides.innerHTML = '';
  if (!one) {
    const pageH = sheet.clientHeight;
    sheet.classList.add('multi');
    const pages = Math.max(2, Math.ceil(sheet.scrollHeight / pageH));
    for (let p = 1; p < pages; p++) {
      const g = document.createElement('div');
      g.className = 'page-guide';
      g.style.top = `calc(var(--margin) + ${p * pageH}px)`;
      g.innerHTML = `<span>Page ${p + 1} (approx.)</span>`;
      guides.appendChild(g);
    }
    status.className = 'chip warn';
    status.textContent = `Runs to ${pages} pages`;
    status.dataset.pt = fs;
    status.title = o.autoFit ? `Too much to fit on one page, even with the text at its smallest (${fs}pt). Shorten some text, hide a column, or lower the smallest text size under More settings, Page & layout.` : 'Turn on "Shrink text to fit on one page" under More settings, Page & layout.';
  } else {
    status.className = 'chip ok';
    status.textContent = 'Fits on one page';
    status.dataset.pt = fs;
    status.title = `Fits on one printed page, with text at ${fs}pt${o.autoFit ? ' (shrunk to fit as needed)' : ''}`;
  }
  applyZoom();
}
const fitSoon = debounce(fit, 120);

/* ---------------------------------------------------------------- dragging column widths */

/**
 * Drag the line between two headings, like a spreadsheet: the column on the left grows and the
 * one on the right shrinks, so the table keeps the page width. On release the widths are saved
 * (they're the same numbers as under Columns) and the page refits.
 */
function startColumnResize(e) {
  const grip = e.target.closest('.col-grip');
  if (!grip || e.button !== 0) return;
  e.preventDefault();
  closePopover(); hideHandle();
  const table = $('.prog'), paper = $('#paper');
  const cols = $$('col', table), ths = $$('thead th', table);
  const i = +grip.dataset.col;
  const scale = paper.getBoundingClientRect().width / paper.offsetWidth || 1;
  const total = table.clientWidth;
  const start = ths.map((th) => th.getBoundingClientRect().width / scale);
  // No column may go narrower than its longest word (the page fit would only widen it back).
  const keys = visibleColumns().map((c) => c.key);
  const need = measureColumnNeeds($('#sheet'));
  const mins = keys.map((k, j) => Math.min(start[j], Math.max(14, need[k] || 0)));
  const startX = e.clientX;
  let widths = start.slice();
  grip.setPointerCapture?.(e.pointerId);
  document.body.classList.add('col-resizing');
  grip.classList.add('active');

  /**
   * Move the border after column i by d px. The column that gets smaller gives up room down to
   * its minimum, then the next one along does, like a spreadsheet pushing its neighbours.
   */
  const layout = (d) => {
    const w = start.slice();
    const takeFrom = d > 0 ? [...Array(w.length - i - 1).keys()].map((k) => i + 1 + k) : [...Array(i + 1).keys()].map((k) => i - k);
    let left = Math.abs(d);
    for (const j of takeFrom) {
      const give = Math.min(left, Math.max(0, w[j] - mins[j]));
      w[j] -= give; left -= give;
      if (left <= 0) break;
    }
    const moved = Math.abs(d) - left;
    if (d > 0) w[i] += moved; else w[i + 1] += moved;
    return w;
  };
  const move = (ev) => {
    widths = layout((ev.clientX - startX) / scale);
    widths.forEach((w, j) => { cols[j].style.width = `${(w / total) * 100}%`; });
  };
  const end = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', end);
    grip.removeEventListener('pointercancel', end);
    document.body.classList.remove('col-resizing');
    grip.classList.remove('active');
    if (widths.every((w, j) => Math.abs(w - start[j]) < 1)) { fit(); return; }
    // Save as the same relative widths the Columns settings use.
    pushHistory();
    const visible = state.columns.filter((c) => c.visible);
    const sum = visible.reduce((acc, c) => acc + (+c.width || 1), 0);
    const pxSum = widths.reduce((acc, w) => acc + w, 0);
    visible.forEach((c, k) => {
      c.width = Math.max(1, Math.round((widths[k] / pxSum) * sum * 10) / 10);
      if (Math.abs(widths[k] - start[k]) >= 1) c.sized = true;   // dragged: keep its width even if dates must wrap
    });
    save(); renderAll();
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

/** The page's scale on screen, as last fitted. Below READABLE_SCALE its text is too small to read comfortably. */
let lastScale = 1;
const READABLE_SCALE = 0.7;
const paperScale = () => lastScale;

function applyZoom() {
  const paper = $('#paper'), wrap = $('#paperWrap'), canvas = $('#canvas');
  const w = paper.offsetWidth, h = paper.offsetHeight;
  const cs = getComputedStyle(canvas);
  const avail = canvas.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const availH = canvas.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  // Full screen: the whole program, as large as fits the screen both ways (the zoom choice is for the normal view)
  const s = fullScreen ? Math.max(0.15, Math.min(avail / w, availH / h))
    : zoom === 'fit' ? Math.max(0.15, Math.min(1.5, avail / w)) : +zoom;
  paper.style.transform = `scale(${s})`;
  lastScale = s;
  wrap.style.width = `${w * s}px`;
  wrap.style.height = `${h * s}px`;
}

/* ---------------------------------------------------------------- full screen */

/*
 * Full screen hides the app's frame (the bar, the programs list, the toolbar and the settings) and the browser's,
 * where it allows, leaving the program as large as the screen allows. Notes open over the program. Esc leaves; with
 * the browser's full screen, Chrome is asked to let Esc through (so it can close a cell first): holding Esc still
 * leaves its full screen, which leaves this too.
 */
function setFullScreen(on) {
  on = !!on;
  if (on === fullScreen) return;
  fullScreen = on;
  closePopover(); hideHandle();
  document.body.classList.toggle('full-screen', on);
  $('#fsBar').hidden = !on;
  $('#btnFull').setAttribute('aria-pressed', String(on));
  if (on) {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen({ navigationUI: 'hide' }).then(() => navigator.keyboard?.lock?.(['Escape'])).catch(() => {});
    }
  } else {
    try { navigator.keyboard?.unlock?.(); } catch { /* not locked */ }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  applyZoom();
  (on ? $('#btnFsExit') : $('#btnFull')).focus({ preventScroll: true });
}

/* ---------------------------------------------------------------- sidebar */

function ensureYearOption() {
  const ys = $('#yearSelect');
  if (![...ys.options].some((o) => +o.value === state.term.year)) {
    const opt = new Option(state.term.year, state.term.year);
    const after = [...ys.options].find((o) => +o.value > state.term.year);
    ys.insertBefore(opt, after || null);
  }
}

function syncInputs() {
  ensureYearOption();
  $$('[data-bind]').forEach((el) => {
    const v = getPath(state, el.dataset.bind);
    if (el === document.activeElement) return;
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v ?? '';
  });
  const t = state.term;
  const hasPreset = !!TERM_DATES[t.region]?.[t.year]?.[t.term - 1];
  const n = meetingDates().length;
  const hols = meetingDates().map((d) => [d, publicHoliday(d)]).filter(([, h]) => h);
  const holText = hols.length ? ` ${hols.map(([d, h]) => `${h} (${formatDate(d)})`).join(', ')} ${hols.length === 1 ? 'is a public holiday' : 'are public holidays'}.` : '';
  const src = PUBLIC_HOLIDAYS[t.region];
  const noHols = state.options.publicHolidays && t.region !== 'custom' && (!src || t.year > src.to) ? ' Public holidays aren’t built in for this year, so add any as weeks off.' : '';
  $('#termHint').textContent = `${t.region === 'custom' || !hasPreset ? 'Enter term dates above. ' : ''}${n} ${DAY_LONG[t.meetingDay]} meeting${n === 1 ? '' : 's'} this term.${holText}${noHols}`;
  $('#logoPreview').innerHTML = logoHTML();
  // The name-or-emblem choice is for the official section logos only
  $('#logoStyleField').hidden = !!state.branding.logo || !SECTIONS[state.branding.section];
}

function colorInput(list, i, field, value) {
  return `<input type="color" value="${esc(value)}" data-list="${list}" data-i="${i}" data-field="${field}" title="Colour">`;
}
const delBtn = (list, i) => `<button class="icon-btn" data-del="${list}" data-i="${i}" title="Remove" aria-label="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;

function renderLists() {
  const b = state.branding;
  $('#datesList').innerHTML = state.extras.dates.map((x, i) => `
    <div class="list-row note-row">
      <input type="text" placeholder="What, e.g. ROONKA (Family Camp)" value="${esc(x.what)}" data-list="dates" data-i="${i}" data-field="what" data-fs="list:dates:${i}:what">
      ${delBtn('dates', i)}
      <span class="date-pair" title="Dates for the families' calendar file">
        <input type="date" value="${esc(x.date)}" data-list="dates" data-i="${i}" data-field="date" aria-label="From">
        <span>to</span>
        <input type="date" value="${esc(x.endDate)}" data-list="dates" data-i="${i}" data-field="endDate" aria-label="To (optional)">
      </span>
      <input type="text" placeholder="Text shown (blank: from the dates)" value="${esc(x.when)}" data-list="dates" data-i="${i}" data-field="when" data-fs="list:dates:${i}:when" class="w-full">
    </div>`).join('') || '<p class="hint">No other dates yet.</p>';
  $('#notesList').innerHTML = state.extras.notes.map((x, i) => `
    <div class="list-row note-row">
      <input type="text" placeholder="Heading, e.g. Friday 6 Nov – Bunnings BBQ" value="${esc(x.heading)}" data-list="notes" data-i="${i}" data-field="heading" data-fs="list:notes:${i}:heading">
      ${delBtn('notes', i)}
      <textarea rows="2" placeholder="Details" data-list="notes" data-i="${i}" data-field="text" data-fs="list:notes:${i}:text">${esc(x.text)}</textarea>
    </div>`).join('') || '<p class="hint">No notes yet.</p>';
  $('#leadersList').innerHTML = b.leaders.map((l, i) => `
    <div class="list-row">
      <input type="text" placeholder="Name" value="${esc(l.name)}" data-list="leaders" data-i="${i}" data-field="name" data-fs="list:leaders:${i}:name">
      <input type="text" placeholder="Contact" aria-label="Contact (phone or email)" value="${esc(l.phone)}" data-list="leaders" data-i="${i}" data-field="phone" data-fs="list:leaders:${i}:phone">
      ${delBtn('leaders', i)}
    </div>`).join('') || '<p class="hint">No leaders listed.</p>';

  $('#columnsList').innerHTML = state.columns.map((c, i) => `
    <div class="list-row col-row ${c.visible ? '' : 'off'}">
      <input type="checkbox" ${c.visible ? 'checked' : ''} data-list="columns" data-i="${i}" data-field="visible" title="Show column">
      <input type="text" value="${esc(c.label)}" data-list="columns" data-i="${i}" data-field="label">
      <button class="icon-btn" data-align="${i}" title="Text alignment: ${esc(safeAlign(c.align))}" aria-label="Toggle alignment">
        <svg viewBox="0 0 24 24">${c.align === 'left' ? '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>' : '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>'}</svg></button>
      <span class="move">
        <button class="icon-btn" data-move-col="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up" title="Move this column left on the page"><svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg></button>
        <button class="icon-btn" data-move-col="${i}" data-dir="1" ${i === state.columns.length - 1 ? 'disabled' : ''} aria-label="Move down" title="Move this column right on the page"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button>
      </span>
    </div>`).join('');

  $('#challengesList').innerHTML = state.challenges.map((c, i) => `
    <div class="list-row">
      ${colorInput('challenges', i, 'color', c.color)}
      <span class="ch-preview">${challengeIconOnly(c)}</span>
      <input type="text" value="${esc(c.label)}" data-list="challenges" data-i="${i}" data-field="label">
      <button class="btn btn-text btn-xs" data-icon="${i}" title="${c.icon ? 'Go back to the default icon' : 'Upload your own icon'}">${c.icon ? 'Reset icon' : 'Icon…'}</button>
      ${delBtn('challenges', i)}
    </div>`).join('');

  $('#patrolsList').innerHTML = state.patrols.map((p, i) => `
    <div class="list-row">
      ${colorInput('patrols', i, 'color', p.color)}
      <input type="text" value="${esc(p.name)}" placeholder="Patrol name" data-list="patrols" data-i="${i}" data-field="name">
      ${delBtn('patrols', i)}
    </div>`).join('') || '<p class="hint">No patrols.</p>';

  $('#categoriesList').innerHTML = state.categories.map((c, i) => `
    <div class="list-row">
      ${colorInput('categories', i, 'color', c.color)}
      <input type="text" value="${esc(c.label)}" data-list="categories" data-i="${i}" data-field="label">
      ${delBtn('categories', i)}
    </div>`).join('') || '<p class="hint">No highlight colours.</p>';
}

function challengeIconOnly(c) {
  const saved = state.options.challengeDisplay;
  state.options.challengeDisplay = 'icon';
  const html = challengeHTML(c.id);
  state.options.challengeDisplay = saved;
  return html;
}

function renderAll() {
  // A group member's first program open: the tour (js/welcome.js)
  if (typeof firstTourWhenOpen === 'function') setTimeout(firstTourWhenOpen, 0);
  // A program in a group's library has the group's styling, locked (js/account.js)
  if (typeof applyLibrary === 'function') applyLibrary(state, undefined, false);
  // Its term, for the group calendar to open at (js/calendar.js)
  if (typeof noteCalendarTerm === 'function') noteCalendarTerm();
  // ...and once its term has ended, it's kept as it was
  const readOnly = typeof libraryReadOnly === 'function' && libraryReadOnly();
  document.body.classList.toggle('read-only', readOnly);
  // A Unit Council member's program: the leaders' parts left out
  if (typeof refreshCouncil === 'function') refreshCouncil();
  const note = $('#readOnlyNote');
  if (note) {
    note.hidden = !readOnly;
    if (readOnly === 'group') {
      note.innerHTML = `Your group's Group plan covers your programs with the group, so this one of your own is kept as it was. Move it into one of your units there to carry on with it. <button type="button" class="btn btn-outline btn-sm" data-move-current>Move to the group</button>`;
      note.querySelector('[data-move-current]').onclick = () => openLibraryBox();
    }
    else if (readOnly) note.textContent = `Term ${state.term.term} ${state.term.year} has ended, so this program is kept as it was. You can still print it, save a PDF or export it.`;
  }
  // No program open: a way to start one, in place of the program
  const none = !library.current;
  document.body.classList.toggle('no-program', none);
  const empty = $('#emptyState');
  if (empty) { empty.hidden = !none; if (none) empty.innerHTML = emptyStateHTML(); }
  const dirNew = $('#btnDirNew');
  if (dirNew) {
    const mode = typeof ownMode === 'function' && signedIn() ? ownMode() : 'one';
    dirNew.hidden = mode === 'group';
    dirNew.lastChild.textContent = mode === 'units' ? ' Units' : ' New';
    dirNew.title = mode === 'units' ? 'Your units: add the sections you run, each with a program a term' : dirNew.dataset.title || dirNew.title;
  }
  renderDirectory();
  sortRows();
  applyPageSize();
  syncInputs();
  renderLists();
  previewFieldStyles();
  renderSheet();
  fit();
  if (typeof renderMobile === 'function') renderMobile();
  // Working on it together: follow the program that's open (js/live.js)
  if (typeof liveFollow === 'function') liveFollow();
  // Its nights at the group's spaces, as they stand on the Facilities calendar (js/account.js)
  if (typeof followNightBookings === 'function') followNightBookings();
}
function renderDoc() {
  sortRows(); applyPageSize(); renderSheet(); fit();
  if (typeof renderMobile === 'function') renderMobile();
}

/* ---------------------------------------------------------------- popovers */

const pop = $('#popover');
let popCtx = null;

function openPopover(anchor, html, ctx) {
  pop.onclick = null;
  pop.innerHTML = html;
  pop.hidden = false;
  popCtx = ctx;
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - pw - 12);
  let top = r.bottom + 6;
  if (top + ph > window.innerHeight - 12) {
    if (r.top - ph - 6 >= 12) top = r.top - ph - 6;          // no room below: above
    else {
      // No room above or below either: beside it, so it never covers the button that opened it
      top = Math.max(12, Math.min(r.top, window.innerHeight - ph - 12));
      left = r.right + 6 + pw <= window.innerWidth - 12 ? r.right + 6 : r.left - pw - 6;
    }
  }
  pop.style.left = `${Math.max(12, left)}px`;
  pop.style.top = `${top}px`;
  $('input, button', pop)?.focus();
}
function closePopover() {
  pop.hidden = true; pop.onclick = null; popCtx = null;
  if (typeof setStyleTarget === 'function') setStyleTarget(null);
}

function rowById(id) { return state.rows.find((r) => r.id === id); }

/** True when the Time column is hidden, so a row's time is shown (and set) with its date. */
function timeShownInDate(row) { return !row.noMeeting && !state.columns.find((c) => c.key === 'time')?.visible; }

/*
 * A date typed day first (DD/MM/YYYY), whatever the browser's own date field would show, with a calendar button that
 * opens the browser's calendar to pick from. Its `data-iso` holds the date as it's kept (2026-11-28), or ''.
 */
const dmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
function isoFromDmy(text) {
  const m = /^\s*(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{2}|\d{4})\s*$/.exec(text || '');
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[1])) return null;   // 31/02 isn't a date
  return d.toISOString().slice(0, 10);
}
function dmyFieldHTML(id, iso, label) {
  return `<label class="field"><span>${label}</span><span class="dmy">
    <input type="text" id="${id}" inputmode="numeric" autocomplete="off" placeholder="DD/MM/YYYY" value="${esc(dmy(iso))}" data-iso="${esc(iso || '')}">
    <button type="button" class="icon-btn dmy-cal" data-for="${id}" title="Choose from a calendar" aria-label="Choose ${label.toLowerCase()} from a calendar"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg></button>
    <input type="date" class="dmy-native" data-qs-date="native" tabindex="-1" aria-hidden="true" value="${esc(iso || '')}">
  </span></label>`;
}
/** Wires a DD/MM/YYYY field: `onChange()` after each change that's a date (or cleared); a typed non-date says so. */
function bindDmyField(id, onChange) {
  const input = $(`#${id}`);
  const wrap = input.closest('.dmy');
  const native = wrap.querySelector('.dmy-native');
  const set = (iso) => { input.dataset.iso = iso; native.value = iso; input.classList.remove('bad'); onChange(); };
  input.addEventListener('input', () => {
    if (!input.value.trim()) { set(''); return; }
    const iso = isoFromDmy(input.value);
    if (iso) set(iso); else input.classList.add('bad');
  });
  input.addEventListener('blur', () => { if (input.dataset.iso) { input.value = dmy(input.dataset.iso); input.classList.remove('bad'); } });
  native.addEventListener('change', () => { input.value = dmy(native.value); set(native.value); });
  wrap.querySelector('.dmy-cal').addEventListener('click', () => {
    try { native.showPicker(); } catch { native.focus(); native.click(); }
  });
}

function openDatePopover(td, row) {
  const ws = rowWeekStart(row);
  const days = ws ? Array.from({ length: 7 }, (_, i) => addDays(ws, i)) : [];
  const wk = ws ? weekOf(toISO(ws)) ?? weekOf(toISO(addDays(ws, 6))) : null;
  const range = days.length ? `${days[0].getDate()} ${MONTH_SHORT[days[0].getMonth()]} – ${days[6].getDate()} ${MONTH_SHORT[days[6].getMonth()]}` : '';
  openPopover(td, `
    <div class="pop-title">Date${days.length ? ` <span class="pop-sub">${wk ? `${esc(groupLabel({ key: wk }))} · ` : ''}${range}</span>` : ''}</div>
    ${days.length ? `<div class="days">${days.map((d) => {
      const iso = toISO(d);
      return `<button class="day ${iso === row.date ? 'on' : ''}" data-date="${iso}" title="${DAY_LONG[d.getDay()]} ${d.getDate()} ${MONTH_LONG[d.getMonth()]}"><b>${DAY_SHORT[d.getDay()]}</b><span>${d.getDate()}</span></button>`;
    }).join('')}</div>` : ''}
    ${dmyFieldHTML('pDate', row.date, 'Date')}
    ${dmyFieldHTML('pEnd', row.endDate, 'Ends (multi-day, optional)')}
    <label class="field"><span>Custom text (replaces date)</span><input type="text" id="pLabel" value="${esc(row.dateLabel)}" placeholder="e.g. Sat or Sun 7 or 8 Nov"></label>
    ${timeShownInDate(row) ? `<div class="field"><span>Time <em class="muted">— shown with the date, as the Time column is hidden</em></span>
      <button type="button" class="btn btn-outline btn-sm" id="pTime">${esc((row.time || '').replace('\n', ' – ')) || 'Set a time'}</button></div>` : ''}
    <div class="pop-actions"><button class="btn btn-text btn-sm" id="pClear" title="Take the date off (and any end date or date text)">Clear</button><button class="btn btn-primary btn-sm" id="pDone">Done</button></div>`,
  { type: 'date', id: row.id });
  pushHistory();
  const apply = () => {
    const r = rowById(row.id); if (!r) return;
    r.date = $('#pDate').dataset.iso; r.endDate = $('#pEnd').dataset.iso; r.dateLabel = $('#pLabel').value;
    saveSoon(); renderDoc();
  };
  bindDmyField('pDate', apply);
  bindDmyField('pEnd', apply);
  $('#pLabel').addEventListener('input', apply);
  $('#pLabel').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#pDone').click(); });
  $('#pClear').onclick = () => {
    for (const id of ['pDate', 'pEnd']) { const f = $(`#${id}`); f.value = ''; f.dataset.iso = ''; f.closest('.dmy').querySelector('.dmy-native').value = ''; }
    $('#pLabel').value = ''; apply();
  };
  $('#pDone').onclick = () => { closePopover(); sortRows(); save(); renderDoc(); };
  // The time picker, in place of the date's (the cell is drawn again, so find it afresh)
  $('#pTime')?.addEventListener('click', () => {
    sortRows(); save(); renderDoc();
    const cell = $(`#sheet tr[data-id="${CSS.escape(row.id)}"] td.c-date`);
    const r = rowById(row.id);
    if (cell && r) openTimePopover(cell, r);
  });
  pop.querySelectorAll('.day').forEach((b) => {
    b.onclick = () => {
      const r = rowById(row.id); if (!r) return;
      const old = parseDate(r.date), next = b.dataset.date;
      // A multi-day activity keeps its length.
      if (r.endDate && old) r.endDate = toISO(addDays(parseDate(r.endDate), dayDiff(old, parseDate(next))));
      r.date = next;
      r.dateLabel = '';
      closePopover(); sortRows(); save(); renderDoc();
    };
  });
}

/**
 * The time picker: start and finish boxes, quick choices, and the text shown in the cell, which can
 * be typed over with anything ("Pick up 9 AM", "Sat 9 AM – Sun 2 PM"). Picking times writes the text;
 * typing text fills the boxes from any times in it. The text is what's stored, printed and read for
 * the calendar file.
 */
function openTimePopover(td, row) {
  const meet = defaultTimeText();
  const day = row.date ? formatDate(row.date) : '';
  openPopover(td, `
    <div class="pop-title">Time${day ? ` <span class="pop-sub">${esc(day)}</span>` : ''}</div>
    <div class="reason-chips">
      ${meet ? `<button class="swatch none" data-time="meet"><span>Meeting night · ${esc(meet.replace('\n', '–'))}</span></button>` : ''}
      <button class="swatch none" data-time="TBA"><span>TBA</span></button>
      <button class="swatch none" data-time=""><span>No time</span></button>
    </div>
    <div class="grid-2">
      <label class="field"><span>Starts</span><input type="time" id="tStart" step="300"></label>
      <label class="field"><span>Finishes</span><input type="time" id="tEnd" step="300"></label>
    </div>
    <p class="hint" id="tLen"></p>
    <label class="field"><span>Shown as <em class="muted">— or type anything</em></span>
      <textarea id="tText" rows="2" class="bound-textarea" placeholder="e.g. Pick up 9 AM">${esc(row.time)}</textarea></label>
    <div class="pop-actions"><button class="btn btn-text btn-sm" id="tClear" title="Take the time off">Clear</button><button class="btn btn-primary btn-sm" id="tDone">Done</button></div>`,
  { type: 'time', id: row.id });
  pushHistory();
  const start = $('#tStart'), end = $('#tEnd'), text = $('#tText'), len = $('#tLen');
  let lastStart = '';
  const showLength = () => { len.textContent = durationText(start.value, end.value); len.hidden = !len.textContent; };
  // The boxes follow whatever times the text has
  const fillBoxes = () => {
    const [s, e] = timesIn(text.value);
    start.value = hhmm(s); end.value = hhmm(e);
    lastStart = start.value;
    showLength();
  };
  const apply = (value) => {
    const r = rowById(row.id); if (!r) return;
    r.time = value;
    saveSoon(); renderDoc();
  };
  const fromBoxes = () => { text.value = timeTextFor(start.value, end.value); apply(text.value); showLength(); };
  fillBoxes();

  start.addEventListener('input', () => {
    // A later or earlier start keeps the length the same
    if (lastStart && start.value && end.value) {
      const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
      end.value = hhmm(toMin(end.value) + toMin(start.value) - toMin(lastStart));
    }
    if (!start.value) end.value = '';
    lastStart = start.value;
    fromBoxes();
  });
  end.addEventListener('input', fromBoxes);
  text.addEventListener('input', () => { apply(text.value); fillBoxes(); });
  const done = () => { closePopover(); sortRows(); save(); renderDoc(); };
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(); } });
  [start, end].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } }));
  pop.querySelectorAll('[data-time]').forEach((b) => {
    b.onclick = () => {
      text.value = b.dataset.time === 'meet' ? meet : b.dataset.time;
      apply(text.value); fillBoxes();
    };
  });
  $('#tClear').onclick = () => { text.value = ''; apply(''); fillBoxes(); };
  $('#tDone').onclick = done;
  start.focus();
}

/** The section's leaders (from the Leaders list), then other leaders already used in this program. */
function leaderChoices() {
  const section = [...new Set(state.branding.leaders.map((l) => l.name.trim()).filter(Boolean))];
  const others = [...new Set(state.rows.map((r) => (r.leader || '').trim()).filter((n) => n && !section.includes(n)))].sort();
  return { section, others };
}

/** Uniform: Yes or No, then any other values already used in this program (e.g. Camp). */
function uniformChoices() {
  const section = ['Yes', 'No'];
  const others = [...new Set(state.rows.map((r) => (r.uniform || '').trim()).filter((v) => v && !section.includes(v)))].sort();
  return { section, others };
}

const PICKERS = {
  leader: { title: 'Leader', choices: leaderChoices, othersLabel: 'Other leaders in this program', otherLabel: 'Other leader',
    placeholder: 'e.g. Roo (Joeys)', empty: 'Add your section\'s leaders under <strong>Leaders</strong> in Settings.', dot: 'person' },
  uniform: { title: 'Uniform', choices: uniformChoices, othersLabel: 'Also used in this program', otherLabel: 'Other',
    placeholder: 'e.g. Camp, Full uniform', empty: '', dot: 'person' },
};

/* ---------------------------------------------------------------- Where: the group's spaces, or anywhere */

/** How a night at one of the group's spaces stands on its Facilities calendar (js/account.js: nightBookings). */
const NIGHT_STATUS = {
  tentative: ['Pencilled in', 'Pencilled in on the Facilities calendar. Publishing books it.'],
  confirmed: ['Booked', 'Booked on the Facilities calendar.'],
  requested: ['Awaiting approval', 'Someone else has the space then: a quartermaster confirms or declines it.'],
  rejected: ['Declined', 'A quartermaster declined it on the Facilities calendar. Choose another space or time.'],
};
function nightStatus(r) {
  if (!r.space || typeof nightBookings === 'undefined' || nightBookingsFor !== library.current) return null;
  const b = nightBookings.get(r.id);
  if (!b || b.spaceId !== r.space || !NIGHT_STATUS[b.status]) return null;
  const [label, why] = NIGHT_STATUS[b.status];
  const clash = b.clash ? ` ${b.clash.title} has it ${b.clash.startAt.slice(11)}–${b.clash.endAt.slice(11)}.` : '';
  return { status: b.status, label, title: why + clash, warn: !!b.clash || b.status === 'rejected' || b.status === 'requested' };
}

/** A row's Where: the group space's name, or the place typed. */
function whereName(r) {
  const spaces = typeof spacesFor === 'function' ? spacesFor() : [];
  return (r.space && spaces.find((x) => x.id === r.space)?.name) || r.where || '';
}
/** Whether the program shows Where (its column's visible). */
const whereShown = () => !!state.columns.find((c) => c.key === 'where')?.visible;

/** The Where cell: the space's (or place's) name. */
function whereCellHTML(r) {
  const name = whereName(r);
  if (!name) return '<span class="ph">Where</span>';
  return `<span class="pick">${esc(name)}</span>`;
}

/** Places typed into this program's Where (not the group's spaces), for picking again. */
function wherePlaces(spaces) {
  const names = new Set(spaces.map((x) => x.name));
  return [...new Set(state.rows.filter((r) => !r.space).map((r) => (r.where || '').trim()).filter((v) => v && !names.has(v)))].sort();
}

/** Where: one of the group's spaces in Quarters Master (booked for the night), a place used before, or anything. */
function openWherePopover(td, row) {
  const item = libItem(library.current);
  const spaces = spacesFor(item);
  const places = wherePlaces(spaces);
  const curSpace = row.space && spaces.some((x) => x.id === row.space) ? row.space : '';
  const cur = curSpace ? '' : row.where || '';
  const group = item?.owner ? groupFor(item.owner) : null;
  const st = nightStatus(row);
  const spaceBtn = (x) => `<button class="choice ${curSpace === x.id ? 'on' : ''}" data-space="${esc(x.id)}"><span class="dot place"></span><span>${esc(x.name)}</span>${curSpace === x.id && st ? `<span class="night ${st.status}${st.warn ? ' warn' : ''}">${esc(st.label)}</span>` : ''}</button>`;
  const placeBtn = (v) => `<button class="choice ${cur === v ? 'on' : ''}" data-v="${esc(v)}"><span class="dot person"></span><span>${esc(v)}</span></button>`;
  openPopover(td, `
    <div class="pop-title">Where</div>
    <div class="choice-list">
      ${spaces.length ? `<div class="menu-label">${esc(group?.name || "The group")}'s spaces</div>${spaces.map(spaceBtn).join('')}` : ''}
      ${places.length ? `<div class="menu-label">${spaces.length ? 'Other places in this program' : 'Used in this program'}</div>${places.map(placeBtn).join('')}` : ''}
      <button class="choice ${curSpace || cur ? '' : 'on'}" data-v=""><span class="dot none"></span><span>None</span></button>
    </div>
    ${spaces.length ? `<p class="hint">${st ? esc(st.title) : "A night at one of the group's spaces is pencilled in on its Facilities calendar as the program's saved, and booked when it's published."}</p>` : ''}
    ${whereShown() ? '' : `<p class="hint where-hidden">The Where column is hidden, so it isn't printed. It's still on the family page and in families' calendars${item?.owner ? ', and on the group calendar' : ''}.</p>`}
    <label class="field"><span>Somewhere else</span>
      <span class="inline-add"><input type="text" id="pPick" placeholder="e.g. The oval, Belair National Park" value="${esc(cur && !places.includes(cur) ? cur : '')}"><button class="btn btn-primary btn-sm" id="pPickSet">Set</button></span>
    </label>`, { type: 'where', id: row.id });
  const set = (space, where) => {
    pushHistory();
    const r = rowById(row.id);
    if (r) { r.space = space; r.where = where; }
    closePopover(); save(); renderDoc();
  };
  pop.querySelectorAll('[data-space]').forEach((b) => { b.onclick = () => set(b.dataset.space, spaces.find((x) => x.id === b.dataset.space)?.name || ''); });
  pop.querySelectorAll('.choice[data-v]').forEach((b) => { b.onclick = () => set('', b.dataset.v); });
  const input = $('#pPick');
  $('#pPickSet').onclick = () => { if (input.value.trim()) set('', input.value.trim()); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) set('', input.value.trim()); });
}

/** A single-choice list (leader, uniform) with an "Other" box for anything not listed. */
function openPickPopover(td, row, key) {
  const cfg = PICKERS[key];
  const { section, others } = cfg.choices();
  const cur = row[key] || '';
  const btn = (v) => `<button class="choice ${cur === v ? 'on' : ''}" data-v="${esc(v)}"><span class="dot ${cfg.dot}"></span><span>${esc(v)}</span></button>`;
  openPopover(td, `
    <div class="pop-title">${cfg.title}</div>
    <div class="choice-list">
      ${section.length ? section.map(btn).join('') : `<p class="hint">${cfg.empty}</p>`}
      ${others.length ? `<div class="menu-label">${cfg.othersLabel}</div>${others.map(btn).join('')}` : ''}
      <button class="choice ${cur ? '' : 'on'}" data-v=""><span class="dot none"></span><span>None</span></button>
    </div>
    <label class="field"><span>${cfg.otherLabel}</span>
      <span class="inline-add"><input type="text" id="pPick" placeholder="${esc(cfg.placeholder)}" value="${esc(section.includes(cur) || others.includes(cur) ? '' : cur)}"><button class="btn btn-primary btn-sm" id="pPickSet">Set</button></span>
    </label>`, { type: key, id: row.id });
  const set = (v) => { pushHistory(); const r = rowById(row.id); if (r) r[key] = v; closePopover(); save(); renderDoc(); };
  pop.querySelectorAll('.choice').forEach((b) => { b.onclick = () => set(b.dataset.v); });
  const input = $('#pPick');
  $('#pPickSet').onclick = () => { if (input.value.trim()) set(input.value.trim()); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) set(input.value.trim()); });
}

function openChoicePopover(td, row, key) {
  const items = key === 'challenge'
    ? state.challenges.map((c) => ({ value: c.id, html: `${challengeIconOnly(c)}<span>${esc(c.label)}</span>` }))
    : state.patrols.map((p) => ({ value: p.name, html: `<span class="dot" style="background:${esc(safeHex(p.color, '#444444'))}"></span><span>${esc(p.name)}</span>` }));
  openPopover(td, `
    <div class="pop-title">${key === 'challenge' ? 'Challenge area' : 'Patrol'}</div>
    <div class="choice-list">
      ${items.map((it) => `<button class="choice ${row[key] === it.value ? 'on' : ''}" data-v="${esc(it.value)}">${it.html}</button>`).join('')}
      <button class="choice ${row[key] ? '' : 'on'}" data-v=""><span class="dot none"></span><span>None</span></button>
    </div>
    ${key === 'patrol' ? `<label class="field"><span>Or type</span><input type="text" id="pText" value="${esc(row.patrol)}" placeholder="e.g. All, Leaders"></label>` : ''}`,
  { type: key, id: row.id });
  const set = (v) => { pushHistory(); const r = rowById(row.id); if (r) r[key] = v; save(); renderDoc(); };
  pop.querySelectorAll('.choice').forEach((b) => { b.onclick = () => { set(b.dataset.v); closePopover(); }; });
  const t = $('#pText');
  if (t) t.addEventListener('keydown', (e) => { if (e.key === 'Enter') { set(t.value.trim()); closePopover(); } });
}

function openRowMenu(anchor, rowId) {
  const r = rowById(rowId); if (!r) return;
  if (r.emptyWeek) { openEmptyWeekMenu(anchor, r); return; }
  const up = movePlan(rowId, -1), down = movePlan(rowId, 1);
  const moveLabel = (plan, word) => (plan ? `Move to ${esc(plan.name)}` : `Move ${word} a week`);
  const icon = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
  openPopover(anchor, `
    <div class="menu">
      ${typeof councilHere === 'function' && councilHere() ? '' : `<button data-act="notes">${icon('<path d="M5 4h10l4 4v12H5z"/><path d="M14 4v5h5M8 13h8M8 17h5"/>')}Notes${hasNotes(r) ? ' <small>has notes</small>' : ''}</button>`}
      ${r.noMeeting ? '' : `<button data-act="where">${icon('<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>')}${whereName(r) ? `Where: ${esc(whereName(r))}` : 'Where'}${whereShown() ? '' : ' <small>not printed</small>'}</button>`}
      <div class="menu-sep"></div>
      <button data-act="below">${icon('<path d="M12 5v14M5 12h14"/>')}Add activity below <small>same date</small></button>
      <button data-act="above">${icon('<path d="M12 5v14M5 12h14"/>')}Add activity above</button>
      <button data-act="break">${icon(r.noMeeting ? '<path d="M3 12h4l3-8 4 16 3-8h4"/>' : '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M9 14l6 5M15 14l-6 5"/>')}${r.noMeeting ? 'Turn back into an activity' : 'Mark as no meeting'}</button>
      <button data-act="dup">${icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>')}Duplicate</button>
      <button data-act="up" ${up ? '' : 'disabled'}>${icon('<path d="m6 15 6-6 6 6"/>')}${moveLabel(up, 'up')}</button>
      <button data-act="down" ${down ? '' : 'disabled'}>${icon('<path d="m6 9 6 6 6-6"/>')}${moveLabel(down, 'down')}</button>
      <div class="menu-sep"></div>
      <div class="menu-label">Highlight</div>
      <div class="swatches">
        ${state.categories.map((c) => `<button class="swatch ${r.category === c.id ? 'on' : ''}" data-cat="${esc(c.id)}" style="background:${esc(safeHex(c.color, '#eeeeee'))}" title="${esc(c.label)}"><span>${esc(c.label)}</span></button>`).join('')}
        <button class="swatch none ${r.category ? '' : 'on'}" data-cat="" title="No highlight"><span>None</span></button>
      </div>
      <div class="menu-sep"></div>
      <button data-act="del" class="danger">${icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>')}Delete</button>
    </div>`, { type: 'row', id: rowId });

  pop.onclick = (e) => {
    const btn = e.target.closest('[data-act],[data-cat]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.act === 'notes') { pop.onclick = null; closePopover(); hideHandle(); openNotes(rowId); return; }
    // Where, whether or not the program shows it: for the group calendar, the family page and the Facilities calendar
    if (btn.dataset.act === 'where') { pop.onclick = null; closePopover(); openWherePopover(anchor, r); return; }
    pushHistory();
    const i = state.rows.findIndex((x) => x.id === rowId);
    const row = state.rows[i];
    if (btn.dataset.cat !== undefined) row.category = btn.dataset.cat;
    else {
      switch (btn.dataset.act) {
        case 'below': state.rows.splice(i + 1, 0, newRow(row.date, { uniform: row.uniform })); break;
        case 'above': state.rows.splice(i, 0, newRow(row.date, { uniform: row.uniform })); break;
        case 'dup': state.rows.splice(i + 1, 0, { ...clone(row), id: uid() }); break;
        case 'break':
          row.noMeeting = !row.noMeeting;
          row.autoHoliday = false;
          if (row.noMeeting && !row.activity.trim()) row.activity = `No ${state.branding.sectionName || 'meeting'} this week`;
          break;
        case 'up': moveRow(rowId, -1); break;
        case 'down': moveRow(rowId, 1); break;
        case 'del': state.rows.splice(i, 1); toast('Row deleted — Undo to restore.'); break;
        default: break;
      }
    }
    pop.onclick = null;
    closePopover(); hideHandle();
    save(); renderDoc();
  };
}

/** The row menu of an empty week: add an activity, make it a week off, or remove it. */
function openEmptyWeekMenu(anchor, r) {
  const ws = parseDate(r.date);
  const icon = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
  const section = state.branding.sectionName || 'meeting';
  // Move the empty week itself, but not onto a week that already has something in it
  const busy = (d) => state.rows.some((x) => x !== r && parseDate(x.date) && toISO(startOfWeek(parseDate(x.date))) === toISO(d));
  const earlier = addDays(ws, -7), later = addDays(ws, 7);
  const moveTo = (d) => `${esc(weekName(d))} (${esc(weekRangeText(d))})`;
  openPopover(anchor, `
    <div class="menu">
      <div class="menu-label">${esc(weekName(ws))} · ${esc(weekRangeText(ws))}</div>
      <button data-act="add">${icon('<path d="M12 5v14M5 12h14"/>')}Add an activity… <small>pick the day</small></button>
      <button data-act="off">${icon('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M9 14l6 5M15 14l-6 5"/>')}Make it a week off</button>
      <button data-act="up" ${busy(earlier) ? 'disabled' : ''}>${icon('<path d="m6 15 6-6 6 6"/>')}Move to ${moveTo(earlier)}</button>
      <button data-act="down" ${busy(later) ? 'disabled' : ''}>${icon('<path d="m6 9 6 6 6-6"/>')}Move to ${moveTo(later)}</button>
      <div class="menu-sep"></div>
      <button data-act="del" class="danger">${icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>')}Remove this week</button>
    </div>`, { type: 'row', id: r.id });
  pop.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    if (act === 'add') { openAddToWeekPopover(anchor, ws); return; }
    pushHistory();
    if (act === 'up' || act === 'down') r.date = toISO(act === 'up' ? earlier : later);
    if (act === 'off') {
      // On the meeting night of that week
      const night = addDays(ws, (state.term.meetingDay - ws.getDay() + 7) % 7);
      Object.assign(r, { emptyWeek: false, noMeeting: true, date: toISO(night), activity: `No ${section} this week` });
    }
    if (act === 'del') state.rows = state.rows.filter((x) => x !== r);
    closePopover(); hideHandle();
    sortRows(); save(); renderDoc();
  };
}

/** True when a press is on the button that opened the menu that's open (⋮ or a week's +): its click closes it. */
function onOpenersButton(target) {
  if (pop.hidden || !popCtx) return false;
  if (target.closest('#rowHandle')) return popCtx.type === 'row' && popCtx.id === handleRow;
  if (target.closest('#btnExport')) return popCtx.type === 'export';
  if (target.closest('#btnFile')) return popCtx.type === 'file';
  const cell = target.closest('#sheet td.clickable');
  if (cell) return popCtx.type === cell.dataset.pop && popCtx.id === cell.closest('tr')?.dataset.id;
  const add = target.closest('[data-add-week]');
  return !!add && popCtx.type === 'addweek' && popCtx.week === add.dataset.addWeek && popCtx.anchor === add;
}

document.addEventListener('mousedown', (e) => {
  if (!pop.hidden && !pop.contains(e.target) && !onOpenersButton(e.target) && !e.target.closest('.fs-bar, .tour-layer')) {
    if (popCtx?.type === 'date' || popCtx?.type === 'time') { sortRows(); save(); renderDoc(); }
    pop.onclick = null;
    closePopover();
  }
});

/* ---------------------------------------------------------------- row handle */

const handle = $('#rowHandle');
let handleRow = null;
function showHandle(tr) {
  handleRow = tr.dataset.id;
  // Centred on the row's right-hand border, level with the row, so the mouse reaches it by moving
  // straight along the row (never across another row's cells). The row's own box is its height
  // even when a merged Week cell spans several rows.
  // Zoomed in, the row can run past the visible area: then it sits at that area's right-hand edge.
  const r = tr.getBoundingClientRect();
  const view = $('#canvas').getBoundingClientRect();
  handle.hidden = false;
  handle.style.top = `${r.top + r.height / 2 - handle.offsetHeight / 2}px`;
  handle.style.left = `${Math.min(r.right - handle.offsetWidth / 2, view.right - handle.offsetWidth - 6)}px`;
}
function hideHandle() {
  if (document.body.classList.contains('tour-handle')) return;   // the tour is pointing at it (js/welcome.js)
  handle.hidden = true; handleRow = null;
}

/* ---------------------------------------------------------------- actions */

async function generateDates() {
  const dates = meetingDates();
  if (!dates.length) { toast('Check the term start/end dates first.', 'error'); return; }
  let mode = 'replace';
  if (state.rows.length && rowsHaveContent()) {
    mode = await modal({
      title: 'Generate meeting dates',
      body: `<p>Your program already has activities. Add rows for any ${esc(DAY_LONG[state.term.meetingDay])} meeting dates that are missing, or start again with ${dates.length} empty weeks?</p>`,
      buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Replace everything', value: 'replace', cls: 'btn-outline danger' }, { label: 'Add missing dates', value: 'merge', cls: 'btn-primary' }],
    });
    if (!mode) return;
  }
  pushHistory();
  if (mode === 'replace') state.rows = generateRows();
  else { state.rows = state.rows.concat(generateRows(state.rows)); sortRows(); }
  save(); renderDoc();
  toast(mode === 'replace' ? `Created ${state.rows.length} meeting rows.` : 'Missing dates added.');
}

function addActivity() {
  pushHistory();
  const dates = meetingDates();
  const last = [...state.rows].reverse().find((r) => r.date)?.date || '';
  const next = dates.find((d) => d > last) || last;
  state.rows.push(newRow(next));
  save(); renderDoc();
  const tr = $(`tr[data-id="${state.rows[state.rows.length - 1].id}"] .ed[data-key="activity"]`);
  tr?.focus();
}

/**
 * Fill this program's meeting nights with the example program's activities (examples/example-program.json),
 * in order, keeping everything else: the group, section, term and dates, leaders and weeks off. The
 * example's leaders become this program's (in turn), and "Cubs" becomes the section's name. Returns true
 * if it filled them in.
 */
async function fillExampleActivities() {
  let ex;
  try {
    const res = await fetch('/examples/example-program.json');
    ex = await res.json();
  } catch {
    toast('The example couldn\'t be loaded. Check you\'re online and try again.', 'error');
    return false;
  }
  const acts = (ex.rows || []).filter((r) => !r.noMeeting && (r.activity || '').trim());
  pushHistory();
  if (!state.rows.some((r) => !r.noMeeting && !r.emptyWeek)) state.rows = generateRows();
  const nights = state.rows.filter((r) => !r.noMeeting && !r.emptyWeek);
  const mine = state.branding.leaders.map((l) => l.name.trim()).filter(Boolean);
  const leaderFor = new Map();
  const section = state.branding.sectionName || 'Cubs';
  const one = section.replace(/s$/, '');
  const swap = (t) => String(t || '').replace(/\bCubs\b/g, section).replace(/\bCub\b/g, one);
  nights.forEach((r, i) => {
    const a = acts[i];
    if (!a) return;
    if (a.leader && !leaderFor.has(a.leader)) leaderFor.set(a.leader, mine.length ? mine[leaderFor.size % mine.length] : '');
    Object.assign(r, {
      activity: swap(a.activity), description: swap(a.description), notes: swap(a.notes),
      uniform: a.uniform || r.uniform, forms: a.forms || '', cost: a.cost || '', where: a.where || '',
      leader: a.leader ? leaderFor.get(a.leader) : '',
      challenge: state.challenges.some((c) => c.id === a.challenge) ? a.challenge : '',
      category: state.categories.some((c) => c.id === a.category) ? a.category : '',
      autoHoliday: false,
    });
    delete r.rich; delete r.cellStyle;
  });
  save(); renderAll();
  toast('Example activities filled in. Change them to your own (Undo takes them out again).');
  return true;
}

/** Add an activity on a date (the default time only on the meeting night), then start editing it. */
function addActivityOn(iso) {
  const d = parseDate(iso);
  if (!d) return null;
  pushHistory();
  const n = newRow(iso, d.getDay() === state.term.meetingDay ? {} : { time: '' });
  state.rows.push(n);
  sortRows(); save(); renderDoc();
  if (document.body.classList.contains('mobile')) {
    if (typeof openEditor === 'function') openEditor(n.id);
  } else {
    const ed = $(`tr[data-id="${n.id}"] .ed[data-key="activity"]`);
    ed?.scrollIntoView({ block: 'nearest' });
    ed?.focus();
  }
  return n;
}

/** The seven days of the week starting on `ws`, as day buttons; the meeting night is marked. */
function weekDaysHTML(ws) {
  return `<div class="days">${Array.from({ length: 7 }, (_, i) => addDays(ws, i)).map((d) => {
    const meet = d.getDay() === state.term.meetingDay;
    return `<button type="button" class="day ${meet ? 'meet' : ''}" data-day="${toISO(d)}" title="${DAY_LONG[d.getDay()]} ${d.getDate()} ${MONTH_LONG[d.getMonth()]}${meet ? ' (meeting night)' : ''}"><b>${DAY_SHORT[d.getDay()]}</b><span>${d.getDate()}</span></button>`;
  }).join('')}</div>`;
}

/** Ask which day of a week, then add an activity on it. */
function openAddToWeekPopover(anchor, ws) {
  if (!ws) return;
  openPopover(anchor, `
    <div class="pop-title">Add an activity <span class="pop-sub">${esc(weekName(ws))} · ${esc(weekRangeText(ws))}</span></div>
    <p class="hint">Which day? Your meeting night is underlined.</p>
    ${weekDaysHTML(ws)}`, { type: 'addweek', week: toISO(ws), anchor });
  ($('.day.meet', pop) || $('.day', pop))?.focus();
  pop.onclick = (e) => {
    const b = e.target.closest('[data-day]');
    if (!b) return;
    closePopover(); hideHandle();
    addActivityOn(b.dataset.day);
  };
}

/** Add an empty week before or after the program's weeks. */
function addEmptyWeek(where) {
  const ws = newWeekStart(where);
  if (!ws) { toast('Check the term start date first.', 'error'); return null; }
  pushHistory();
  const n = newRow(toISO(ws), { emptyWeek: true, time: '', uniform: '' });
  state.rows.push(n);
  sortRows(); save(); renderDoc();
  if (!document.body.classList.contains('mobile')) $(`tr[data-id="${n.id}"]`)?.scrollIntoView({ block: 'nearest' });
  toast(`${weekName(ws)} (${weekRangeText(ws)}) added. Add an activity to it when you're ready.`);
  return n;
}

/** Toolbar: add a week before the first week or after the last. */
function openAddWeekPopover(anchor) {
  const before = newWeekStart('before'), after = newWeekStart('after');
  if (!before) { toast('Check the term start date first.', 'error'); return; }
  const icon = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
  const option = (where, ws, label, path) => `<button data-where="${where}">${icon(path)}${label}<small>${esc(weekName(ws))} · ${esc(weekRangeText(ws))}</small></button>`;
  openPopover(anchor, `
    <div class="pop-title">Add a week</div>
    <p class="hint">It starts empty. Add activities to it from its Week cell.</p>
    <div class="menu">
      ${option('before', before, 'Before the first week', '<path d="M12 19V5M5 12l7-7 7 7"/>')}
      ${programWeekBounds()?.none ? '' : option('after', after, 'After the last week', '<path d="M12 5v14M5 12l7 7 7-7"/>')}
    </div>`, { type: 'addweek' });
  pop.onclick = (e) => {
    const b = e.target.closest('[data-where]');
    if (!b) return;
    closePopover();
    addEmptyWeek(b.dataset.where);
  };
}

/** Add a week off on a date, reusing an untouched generated row on that date if there is one. */
function addWeekOff(date, text) {
  pushHistory();
  const blank = state.rows.find((r) => r.date === date && isBlankRow(r));
  if (blank) Object.assign(blank, { noMeeting: true, activity: text });
  else state.rows.push(newRow(date, { noMeeting: true, activity: text, time: '', uniform: '' }));
  save(); renderDoc();
  toast(blank ? 'Meeting night marked as a week off.' : 'Week off added.');
}

/** A file-name-safe program name, e.g. "Cubs Program - Term 4 2026". */
function programFileName() {
  return (titleText() || `${state.branding.sectionName || 'Program'} Term ${state.term.term} ${state.term.year}`)
    // Plain ASCII only: some browsers drop a download's name if it has e.g. an en dash.
    .replace(/[\u2012-\u2015]/g, '-').normalize('NFKD').replace(/[^\x20-\x7e]/g, '')
    .replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

let shareFiles = false;   // set by the mobile Share menu for the duration of one export

function downloadFile(name, text, type) {
  if (shareFiles && navigator.canShare) {
    const file = new File([text], name, { type });
    if (navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: name }).catch((e) => {
        if (e.name !== 'AbortError') toast('Sharing didn’t work here, so the file was downloaded instead.', 'error');
        if (e.name !== 'AbortError') { shareFiles = false; downloadFile(name, text, type); }
      });
      return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
  a.download = name;
  a.hidden = true;
  document.body.appendChild(a);   // some browsers ignore the file name on a detached link
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function exportJson() {
  downloadFile(`${programFileName()}.json`, JSON.stringify(state, null, 2), 'application/json');
}

/**
 * Save file: the browser's own Save as box where it has one (Chrome and Edge on a computer), to choose
 * the file's name and folder. Elsewhere it's a download, which asks where to save it if the browser is
 * set to.
 */
async function saveProgramAs() {
  const name = `${programFileName()}.json`;
  const text = JSON.stringify(state, null, 2);
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: 'Program file', accept: { 'application/json': ['.json'] } }],
      });
      const out = await handle.createWritable();
      await out.write(text);
      await out.close();
      toast(`Saved as ${handle.name}.`);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;   // the box was closed without saving
      // Not allowed here (e.g. in a frame): download it instead
    }
  }
  downloadFile(name, text, 'application/json');
}

/* ---------------------------------------------------------------- calendar (.ics) export */

/**
 * Start and finish times (minutes after midnight) in a Time cell: "18:15–19:45",
 * "6:30 PM\n8:30 PM", "6:15–7:45 PM", "9 AM Sat\n4 PM Sun". Missing ones are null.
 */
function timesIn(text) {
  const found = [];
  const re = /(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/gi;
  let m;
  while ((m = re.exec(text || '')) && found.length < 2) {
    if (!m[2] && !m[3]) continue;
    const h = +m[1], min = +(m[2] || 0);
    if (h > 23 || min > 59) continue;
    found.push({ h, min, ap: m[3] && m[3].toLowerCase() });
  }
  // "6:15–7:45 PM": the start takes the finish's AM/PM.
  if (found.length === 2 && !found[0].ap && found[1].ap && found[0].h <= 12) found[0].ap = found[1].ap;
  const toMin = (t) => {
    if (!t) return null;
    let h = t.h;
    if (t.ap) h = (h % 12) + (t.ap === 'pm' ? 12 : 0);
    return h * 60 + t.min;
  };
  return [toMin(found[0]), toMin(found[1])];
}

function icsText(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Fold a content line to 75 octets, as iCalendar requires. */
function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function exportCalendar() {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const at = (d, mins) => `${ymd(d)}T${pad(Math.floor(mins / 60) % 24)}${pad(mins % 60)}00`;
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const [ds, de] = [state.term.startTime, state.term.endTime].map((t) => (t ? timesIn(t)[0] : null));
  const defaultLength = ds != null && de != null && de > ds ? de - ds : 120;
  const section = state.branding.sectionName || 'Scouts';
  const group = state.branding.groupName.trim();

  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Scout Program Builder//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText([group, titleText()].filter(Boolean).join(' – '))}`];
  const cleanUid = (v) => String(v ?? '').replace(/[\r\n]+/g, '');
  let count = 0;
  state.rows.forEach((r) => {
    const start = parseDate(r.date);
    if (!start || r.emptyWeek) return;
    const end = parseDate(r.endDate) && parseDate(r.endDate) >= start ? parseDate(r.endDate) : start;
    const [s, e] = r.noMeeting ? [null, null] : timesIn(r.time);
    const ev = ['BEGIN:VEVENT', `UID:${cleanUid(r.id)}@scout-program-builder`, `DTSTAMP:${stamp}`];
    if (s != null) {
      // Times are local ("floating"), so they show as written wherever the family is.
      let finishDay = end, finish = e;
      if (finish == null) finish = s + defaultLength;
      if (finishDay === start && finish <= s) finish = s + defaultLength;
      if (finish >= 24 * 60) { finishDay = addDays(finishDay, Math.floor(finish / (24 * 60))); finish %= 24 * 60; }
      ev.push(`DTSTART:${at(start, s)}`, `DTEND:${at(finishDay, finish)}`);
    } else {
      ev.push(`DTSTART;VALUE=DATE:${ymd(start)}`, `DTEND;VALUE=DATE:${ymd(addDays(end, 1))}`);
    }
    const title = r.noMeeting ? (r.activity || `No ${section} this week`) : `${section}: ${r.activity || 'Meeting'}`;
    ev.push(`SUMMARY:${icsText(title)}`);
    if (r.noMeeting) ev.push('TRANSP:TRANSPARENT');
    else {
      // "-" (as typed for "nothing") is left out like an empty cell
      const real = (v) => !!v && !!v.trim() && v.trim() !== '-';
      if (real(r.where)) ev.push(`LOCATION:${icsText(r.where)}`);
      const details = [real(r.description) && r.description, real(r.uniform) && `Uniform: ${r.uniform}`, real(r.forms) && `Forms: ${r.forms}`,
        real(r.cost) && `Cost: ${r.cost}`, real(r.leader) && `Leader: ${r.leader}`, real(r.patrol) && `Patrol: ${r.patrol}`,
        real(r.notes) && r.notes, real(r.details) && r.details].filter(Boolean);
      if (details.length) ev.push(`DESCRIPTION:${icsText(details.join('\n'))}`);
    }
    ev.push('END:VEVENT');
    lines.push(...ev);
    count++;
  });
  // Other dates under the program (fundraisers, camps) with a real date: all-day events.
  state.extras.dates.forEach((x) => {
    const start = parseDate(x.date);
    if (!start) return;
    const end = parseDate(x.endDate) && parseDate(x.endDate) >= start ? parseDate(x.endDate) : start;
    lines.push('BEGIN:VEVENT', `UID:extra-${cleanUid(x.id)}@scout-program-builder`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(start)}`, `DTEND;VALUE=DATE:${ymd(addDays(end, 1))}`,
      `SUMMARY:${icsText(x.what || group || 'Scout event')}`);
    if ((x.when || '').trim()) lines.push(`DESCRIPTION:${icsText(x.when)}`);
    lines.push('END:VEVENT');
    count++;
  });
  lines.push('END:VCALENDAR');
  if (!count) { toast('Add some dated activities first.', 'error'); return; }
  downloadFile(`${programFileName()}.ics`, lines.map(icsFold).join('\r\n') + '\r\n', 'text/calendar');
  toast(`Calendar file with ${count} event${count === 1 ? '' : 's'} saved. Families can open it to add the program to their calendar.`);
}

/* ---------------------------------------------------------------- spreadsheet (.csv) */

/* Columns of the activities spreadsheet, in order. Week is written for reference only. */
const CSV_FIELDS = [
  ['week', 'Week'], ['date', 'Date'], ['endDate', 'End date'], ['dateLabel', 'Date text'], ['time', 'Time'],
  ['activity', 'Activity'], ['description', 'Description'], ['uniform', 'Uniform'], ['forms', 'Forms'],
  ['where', 'Where'], ['patrol', 'Patrol'], ['leader', 'Leader'], ['cost', 'Cost'],
  ['challenge', 'Challenge Area'], ['notes', 'Notes'], ['category', 'Highlight'], ['noMeeting', 'No meeting'],
];
const CSV_ALIASES = {
  week: 'week', date: 'date', enddate: 'endDate', ends: 'endDate', finishdate: 'endDate', datetext: 'dateLabel',
  time: 'time', times: 'time', startfinish: 'time', startfinishtime: 'time', activity: 'activity',
  description: 'description', uniform: 'uniform', forms: 'forms', where: 'where', location: 'where',
  dutypatrol: 'patrol', patrol: 'patrol', leader: 'leader', leaders: 'leader', cost: 'cost',
  challengearea: 'challenge', challenge: 'challenge', notes: 'notes', highlight: 'category', category: 'category',
  nomeeting: 'noMeeting', weekoff: 'noMeeting', redtext: 'red', red: 'red',
};
const headerKey = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function csvCell(v) {
  let s = String(v ?? '');
  // Guard spreadsheets against formula injection while leaving a lone "-" ("none") untouched
  if (/^[\t\r ]*[=+@\t\r]/.test(s) || (/^[\t\r ]*-/.test(s) && s.trim() !== '-')) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A date spreadsheets leave alone (a weekday prefix stops Excel turning it into a number). */
function csvDate(iso) {
  const d = parseDate(iso);
  return d ? `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}` : '';
}

function exportCsv() {
  const weekLabel = new Map();
  weekGroups().forEach((g) => g.rows.forEach((r) => {
    weekLabel.set(r.id, typeof g.key === 'number' ? `${state.options.weekPrefix || ''}${g.key}`.trim() : (r.date ? state.options.holidayLabel || '' : ''));
  }));
  const value = (r, k) => {
    if (k === 'week') return weekLabel.get(r.id) || '';
    if (k === 'date' || k === 'endDate') return csvDate(r[k]);
    if (k === 'challenge') return state.challenges.find((c) => c.id === r.challenge)?.label || '';
    if (k === 'category') return state.categories.find((c) => c.id === r.category)?.label || '';
    if (k === 'noMeeting') return r.noMeeting ? 'Yes' : '';
    return r[k] ?? '';
  };
  const lines = [CSV_FIELDS.map(([, h]) => h), ...state.rows.filter((r) => !r.emptyWeek).map((r) => CSV_FIELDS.map(([k]) => value(r, k)))];
  // A byte-order mark so Excel reads it as UTF-8 (en dashes, apostrophes, emoji).
  downloadFile(`${programFileName()} - activities.csv`, '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv');
  toast('Spreadsheet saved. Edit it in Excel, Google Sheets or Numbers, save as CSV, then use Open.');
}

/** RFC 4180 parsing, with the delimiter (comma, semicolon or tab) taken from the header row. */
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const head = text.split(/\r?\n/, 1)[0];
  const delim = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Read a date as typed or as a spreadsheet saved it: "Tue 13 Oct 2026", "13/10/2026", "2026-10-13", "13 Oct". */
function parseLooseDate(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  const iso = (y, mo, d) => {
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? toISO(dt) : '';
  };
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);                 // Australian day/month/year
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = /(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,})\.?,?(?:\s+(\d{4}))?/i.exec(t.replace(/^[a-z]+,?\s+/i, (w) => (/^\d/.test(w) ? w : '')));
  if (m) {
    const mo = MONTH_SHORT.findIndex((x) => m[2].toLowerCase().startsWith(x.toLowerCase())) + 1;
    if (mo) return iso(m[3] ? +m[3] : state.term.year, mo, +m[1]);
  }
  return '';
}

/** Turn a spreadsheet into rows. Returns { rows, unread } or throws if there's no usable header. */
function rowsFromCsv(text) {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (table.length < 1) throw new Error('empty');
  const byLabel = {};
  state.columns.forEach((c) => { byLabel[headerKey(c.label)] = c.key; });
  const keys = table[0].map((h) => CSV_ALIASES[headerKey(h)] || byLabel[headerKey(h)] || null);
  if (!keys.includes('activity') && !keys.includes('date')) throw new Error('no header');
  const find = (list, v) => list.find((x) => [x.id, x.label].some((y) => headerKey(y) === headerKey(v)))?.id || '';
  let unread = 0;
  const rows = table.slice(1).map((cells) => {
    const r = newRow('');
    keys.forEach((k, i) => {
      const v = (cells[i] ?? '').trim();
      if (!k || k === 'week') return;
      if (k === 'date' || k === 'endDate') {
        const d = parseLooseDate(v);
        if (v && !d && k === 'date') { r.dateLabel = r.dateLabel || v; unread++; }
        // Wording beyond a plain date ("Sat or Sun 7 or 8 Nov") is kept as the date's text.
        const plain = /^(?:[a-z]+,?\s+)?\d{1,2}(?:st|nd|rd|th)?\s+[a-z]+\.?(?:\s+\d{4})?$|^\d{4}-\d{1,2}-\d{1,2}|^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/i;
        if (v && d && k === 'date' && !plain.test(v)) r.dateLabel = r.dateLabel || v;
        r[k] = d;
      } else if (k === 'challenge') r.challenge = v ? find(state.challenges, v) : '';
      else if (k === 'category') r.category = v ? find(state.categories, v) : '';
      else if (k === 'noMeeting') r.noMeeting = /^(y|yes|true|1|x|✓)$/i.test(v);
      else if (k === 'red') {
        r.red = v.split(/[,;]/).map((x) => headerKey(x)).filter(Boolean)
          .map((h) => state.columns.find((c) => headerKey(c.label) === h || headerKey(c.key) === h)?.key || CSV_ALIASES[h])
          .filter((key) => key && state.columns.some((c) => c.key === key));
      }
      else if (k === 'dateLabel') { if (v) r.dateLabel = v; }
      else r[k] = v;
    });
    if (r.noMeeting && !keys.includes('time')) r.time = '';
    migrateRed(r);   // a "Red text" column from an older spreadsheet
    return r;
  });
  return { rows, unread };
}

async function importCsv(text, fileName) {
  let parsed;
  try { parsed = rowsFromCsv(text); } catch {
    toast('That spreadsheet needs a header row with at least Date or Activity.', 'error');
    return;
  }
  const { rows, unread } = parsed;
  if (!rows.length) { toast('That spreadsheet has no activities.', 'error'); return; }
  const choice = await modal({
    title: 'Open spreadsheet',
    body: `<p><strong>${rows.length}</strong> activit${rows.length === 1 ? 'y' : 'ies'} found in <strong>${esc(fileName)}</strong>. Branding, leaders and settings stay as they are in this program.</p>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' },
      { label: 'As a new program', value: 'new', cls: 'btn-outline' },
      { label: 'Replace these activities', value: 'replace', cls: 'btn-primary' }],
  });
  if (!choice) return;
  if (choice === 'new') {
    const how = await addProgramChecked(() => {
      const c = copyOf(state);
      c.rows = rows;
      c.branding.versionText = '';
      return c;
    });
    if (!how) return;
  } else {
    pushHistory();
    state.rows = rows;
    save(); renderDoc();
  }
  toast(`${rows.length} activit${rows.length === 1 ? 'y' : 'ies'} imported.${unread ? ` ${unread} date${unread === 1 ? '' : 's'} couldn't be read and ${unread === 1 ? 'is' : 'are'} shown as text — click to set ${unread === 1 ? 'it' : 'them'}.` : ''}`);
}

/* ---------------------------------------------------------------- PDF made in the app */

/*
 * Some browsers (notably iPhone and iPad Safari) ignore the page size and orientation a page
 * asks for when printing. So the app can also make the PDF itself: the sheet is drawn to an
 * image at print resolution and placed on pages of the right size and orientation. A landscape
 * PDF then prints correctly from the share menu (AirPrint rotates it to fit the paper).
 */
const PDF_LIBS = [
  // This site's copy, changed so text is drawn where it sits in its cell in every browser (see its first lines)
  '/js/vendor/html2canvas-1.4.1.min.js',
  // jsPDF 4.2.1 (fixes the advisories against 2.5.x), kept here rather than loaded from cdnjs
  '/js/vendor/jspdf-4.2.1.umd.min.js',
];

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const url = new URL(src, location.href).href;
    if ([...document.scripts].some((s) => s.src === url && s.dataset.loaded)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { s.dataset.loaded = '1'; resolve(); };
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(s);
  });
}

/**
 * The page's styles, put in the PDF's copy of the page. html2canvas copies the page into a blank frame, and some
 * browsers (Safari) read the copy's stylesheet links against that frame rather than this site, so none would load
 * and the PDF would come out unstyled, over many pages. The copy needs nothing fetched this way: each stylesheet of
 * this site's is written into it; any other (the fonts) is linked by its full address.
 */
function inlineStyles(doc) {
  const sheets = new Map();
  for (const sheet of document.styleSheets) {
    const node = sheet.ownerNode;
    if (node?.tagName !== 'LINK') continue;
    let css = null;
    try { css = [...sheet.cssRules].map((r) => r.cssText).join('\n'); } catch { /* another site's: linked instead */ }
    sheets.set(node.getAttribute('href'), { css, href: sheet.href });
  }
  doc.querySelectorAll('link[rel~="stylesheet"]').forEach((link) => {
    const found = sheets.get(link.getAttribute('href'));
    if (!found) return;
    if (found.css != null) {
      const style = doc.createElement('style');
      style.textContent = found.css;
      link.replaceWith(style);
    } else if (found.href) link.href = found.href;
  });
}

/** Build the program as a PDF Blob, split over pages at row boundaries if it doesn't fit one. */
async function buildPdf() {
  for (const src of PDF_LIBS) await loadScript(src);
  closePopover(); hideHandle();
  document.activeElement?.blur?.();
  fit();
  if (document.fonts?.ready) await document.fonts.ready;
  const sheet = $('#sheet'), paper = $('#paper');
  const scale = 3;   // about 290 dpi on A4
  const canvas = await window.html2canvas(sheet, {
    scale, backgroundColor: '#ffffff', logging: false, useCORS: true, windowWidth: 1600, windowHeight: 1200,
    async onclone(doc) {
      inlineStyles(doc);
      doc.body.classList.remove('mobile', 'm-preview');
      const p = doc.querySelector('#paper');
      p.style.transform = 'none';
      doc.querySelector('#sheet').classList.add('capture');
      // The copy's fonts loaded before it's measured: html2canvas places each line of text by the font's measurements
      // in the copy, and with the web font still loading there, by the fallback font's, which sits it lower in its cell
      await Promise.all([...document.fonts].filter((f) => f.status === 'loaded')
        .map((f) => doc.fonts.load(`${f.style} ${f.weight} 16px "${f.family.replace(/"/g, '')}"`).catch(() => null)));
      await doc.fonts.ready;
    },
  });

  const [pw, ph] = paperDims();
  const m = Math.min(25, Math.max(4, +state.options.margin || 8));
  const innerW = pw - 2 * m, innerH = ph - 2 * m;
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ orientation: pw > ph ? 'landscape' : 'portrait', unit: 'mm', format: state.options.paper === 'Letter' ? 'letter' : 'a4', compress: true });
  pdf.setProperties({ title: titleText() || 'Program', creator: 'Scout Program Builder' });
  const pxPerMm = canvas.width / innerW;
  const pageH = Math.floor(innerH * pxPerMm);

  if (canvas.height <= pageH + 4) {
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', m, m, innerW, canvas.height / pxPerMm);
  } else {
    // Row bottoms and the heading, in canvas pixels, from the live layout.
    const k = paper.getBoundingClientRect().width / paper.offsetWidth || 1;
    const top = sheet.getBoundingClientRect().top;
    const toPx = (y) => Math.round(((y - top) / k) * scale);
    const bottoms = $$('.prog tbody tr', sheet).map((tr) => toPx(tr.getBoundingClientRect().bottom));
    const head = $('.prog thead', sheet).getBoundingClientRect();
    const headTop = toPx(head.top), headH = toPx(head.bottom) - headTop;
    let start = 0, first = true;
    while (start < canvas.height - 2) {
      const room = first ? pageH : pageH - headH;
      let end = Math.min(canvas.height, start + room);
      const fitRows = bottoms.filter((b) => b > start + 10 && b <= end);
      if (end < canvas.height && fitRows.length) end = fitRows[fitRows.length - 1] + 2;
      const slice = document.createElement('canvas');
      const extra = first ? 0 : headH;
      slice.width = canvas.width;
      slice.height = end - start + extra;
      const ctx = slice.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, slice.width, slice.height);
      if (!first) ctx.drawImage(canvas, 0, headTop, canvas.width, headH, 0, 0, canvas.width, headH);   // repeat heading
      ctx.drawImage(canvas, 0, start, canvas.width, end - start, 0, extra, canvas.width, end - start);
      if (!first) pdf.addPage();
      pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', m, m, innerW, slice.height / pxPerMm);
      start = end; first = false;
    }
  }
  return pdf.output('blob');
}

async function downloadPdf() {
  toast('Making the PDF…');
  try {
    const blob = await buildPdf();
    downloadFile(`${programFileName()}.pdf`, blob, 'application/pdf');
  } catch (err) {
    console.warn(err);
    toast('The PDF couldn’t be made (are you offline?). Use Print instead.', 'error');
  }
}

/** Help: short answers to everyday questions, and the tour. */
async function openHelp() {
  const qa = [
    ['How do I change the term or meeting night?', 'Open <b>Term &amp; meeting night</b> (in <b>Settings</b>, above the program, or the menu on a phone), choose the term and night, then press <b>Generate meeting dates</b>.'],
    ['How do I add an activity?', 'Click any cell on the program and type. <b>Add activity</b> adds one on the next meeting night; the <b>+</b> by a week\'s name adds one on any day of that week.'],
    ['How do I mark a week off, like a public holiday?', 'Click the <b>⋮</b> at the right-hand end of the row and choose <b>Mark as no meeting</b>. On a phone, tap the week and turn on <b>No meeting this week</b>.'],
    ['How do I print it or send it to families?', `<b>Share</b>, then <b>Print</b> or <b>Save as PDF</b>. ${accountsOn() ? '<b>Link for families</b> gives them a page and a calendar that keep up with your changes.' : '<b>Calendar for families</b> gives a file that adds every meeting to their phone\'s calendar.'} On a phone, use <b>Share</b>.`],
    ['How do I give it to another leader?', 'Press <b>File</b>, then <b>Save file</b>, and send them the file (by email or message). They open it with <b>File</b>, then <b>Open a file</b>. On a phone: <b>Share</b>, then <b>Full program file</b>.'],
    accountsOn()
      ? ['How do I use it on another computer or phone?', '<b>Sign in</b> on both, with the same email address. Your programs save to your account, so they\'re there on any device you sign in on. There\'s no password: we email you a link.']
      : ['How do I use it on another computer or phone?', 'Your programs are saved in this browser. Save a file here (<b>File</b>, then <b>Save file</b>), then use <b>Open a file</b> on the other one.'],
    ...(accountsOn() ? [
      ['Where are my programs saved?', 'Signed in, they\'re saved to your account as you work, and the message by <b>Undo</b> says so. A free account keeps one; an Individual plan keeps a program a term for each of your units. Without signing in, one program is kept on this device. With no connection, changes are kept on the device and sent when you\'re back online.'],
      ['What if I change a program on two devices?', 'Nothing is lost. If both were changed, you\'re shown the two versions and choose which to keep, or keep both.'],
    ] : []),
    ['I made a mistake', '<b>Undo</b> (at the top; in the menu on a phone) takes back the last change, and the one before that.'],
  ];
  const choice = await modal({
    title: 'Help',
    body: `<div class="help-list">${qa.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
      ${ACCOUNT.supportEmail ? `<p class="hint help-support">Still stuck? Email <a href="mailto:${esc(ACCOUNT.supportEmail)}">${esc(ACCOUNT.supportEmail)}</a>.</p>` : ''}`,
    buttons: [{ label: 'Take the tour', value: 'tour', cls: 'btn-outline' }, { label: 'Close', value: null, cls: 'btn-primary' }],
  });
  if (choice === 'tour' && typeof startTour === 'function') startTour();
}

/** Share: the live link, print, or save the PDF, the activities spreadsheet or the calendar for families. */
function openExportPopover(anchor) {
  // Pressed again while its menu is open: close it
  if (!pop.hidden && popCtx?.type === 'export') { closePopover(); return; }
  // Changes families can't see yet: said at the top, with the way to publish them (js/account.js)
  const pending = typeof unpublishedChanges === 'function' && unpublishedChanges() && !(typeof councilHere === 'function' && councilHere());
  openPopover(anchor, `
    ${pending ? '<p class="share-pending">Families still see the version before your latest changes. <button type="button" class="btn btn-primary btn-sm" data-export="publish">Publish changes</button></p>' : ''}
    <div class="pop-sub">For families</div>
    <div class="menu">
      ${accountsOn() ? '<button data-export="live"><svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>Link for families</button>' : ''}
      <button data-export="print"><svg viewBox="0 0 24 24"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/></svg>Print</button>
      <button data-export="pdf"><svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>Save as PDF</button>
      <button data-export="ics"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/></svg>${accountsOn() ? 'Calendar file' : 'Calendar for families'}</button>
    </div>
    <div class="pop-sub">For leaders</div>
    <div class="menu">
      <button data-export="csv"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/></svg>Activities spreadsheet</button>
    </div>
    <p class="hint">${accountsOn() ? 'The link is a page and a calendar that families add once, and they keep up with your changes. A calendar file is a one-off copy. ' : 'The calendar file adds every meeting to Google, Apple or Outlook. '}The spreadsheet opens in Excel or Google Sheets.</p>`, { type: 'export' });
  pop.querySelectorAll('[data-export]').forEach((b) => {
    b.onclick = () => {
      closePopover();
      const k = b.dataset.export;
      if (k === 'print') printProgram();
      else if (k === 'live') openShareBox();
      else if (k === 'publish') publishCurrent();
      else if (k === 'pdf') downloadPdf();
      else if (k === 'csv') exportCsv();
      else exportCalendar();
    };
  });
}

/** File: open a program file (or a spreadsheet of activities), or save this one as a file. */
function openFileMenu(anchor) {
  if (!pop.hidden && popCtx?.type === 'file') { closePopover(); return; }
  openPopover(anchor, `
    <div class="menu">
      <button id="btnImport" data-file="open"><svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>Open a file</button>
      <button id="btnSave" data-file="save"><svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>Save file</button>
    </div>
    <p class="hint">Save file keeps the whole program as a file: a copy to keep, to move to another device, or to give another leader. Open brings one back, or adds activities from a spreadsheet.</p>`, { type: 'file' });
  pop.querySelectorAll('[data-file]').forEach((b) => {
    b.onclick = () => { closePopover(); if (b.dataset.file === 'open') importJson(); else saveProgramAs(); };
  });
}

function importJson() {
  const input = $('#fileJson');
  input.value = '';
  input.onchange = () => {
    const f = input.files[0]; if (!f) return;
    const fr = new FileReader();
    fr.onload = async () => {
      const text = String(fr.result);
      if (/\.(csv|tsv|txt)$/i.test(f.name) || !/^\s*[\[{]/.test(text.replace(/^\ufeff/, ''))) { importCsv(text, f.name); return; }
      try {
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || !data.branding) throw new Error('bad');
        if (accountsOn()) { await openProgramFile(data); return; }   // into a program they choose (js/account.js)
        const how = await addProgramChecked(() => copyOf(normalise(data)));
        if (how) toast(how === 'replace' ? 'Program opened.' : 'Program opened. It is saved alongside your others.');
      } catch (err) { console.warn(err); toast('That file is not a saved program or spreadsheet.', 'error'); }
    };
    fr.readAsText(f);
  };
  input.click();
}

async function newProgram() {
  if (signedIn() && typeof ownMode === 'function' && ownMode() === 'units') { openUnitsBox(); return; }
  if (!library.current) { startFirstProgram(); return; }
  // Signed in to a group with the Group plan, it can be kept in one of the group's units, with the group's styling
  // A group's programs are started from its units' term tabs, one a term; New program is the person's own
  const places = [];
  const choosing = false;
  const owner = libItem(library.current)?.owner;
  const here = owner ? places.find((x) => x.value === `${owner}|${state.unit || ''}`)?.value : 'me';
  let how = choosing ? 'add' : await newProgramGate();
  if (!how) return;
  const t = state.term;
  const next = t.term >= 4 ? { year: t.year + 1, term: 1 } : { year: t.year, term: t.term + 1 };
  // One short step: the term (next term to start with), the meeting night and its times
  const chosen = await askNewTerm({ ...t, ...next, start: '', end: '' }, {
    title: 'Start a new program',
    intro: how === 'replace'
      ? "The new program takes this one's place on this device. It keeps your branding, leaders, columns and lists."
      : 'It keeps your branding, leaders, columns and lists. Choose its term and meeting night: the meeting dates are filled in for you.',
    start: 'Start program',
  });
  if (!chosen) return;
  const place = choosing ? splitPlace($('#newPlace').value) : { owner: undefined, unit: null };
  // The person's own counts towards their cap; a group's library doesn't
  if (choosing && !place.owner) { how = await newProgramGate(); if (!how) return; }
  const c = copyOf(state);
  c.branding.versionText = '';
  c.rows = [];
  c.extras = { ...c.extras, dates: [], notes: [] };
  if (place.unit) c.unit = place.unit; else delete c.unit;
  if (place.owner) applyLibrary(c, place.owner);
  save();
  const prev = state;
  state = c;
  Object.assign(state.term, chosen);
  state.rows = generateRows();
  state = prev;
  if (how === 'replace') replaceProgram(c); else addProgram(c);
  if (place.owner) {
    const item = libItem(library.current);
    if (item) { item.owner = place.owner; item.unit = place.unit; }
    save();
    applyLibrary();
  }
  if (!c.rows.length) toast('Enter the term dates, then use Generate meeting dates.');
  else if (place.owner) toast(`Started in ${libraryName(place.owner)}, with the group's styling.`);
}

async function resetAll() {
  const ok = await modal({
    title: 'Reset everything?',
    body: '<p>This clears branding, leaders, lists and activities back to the defaults. You can Undo straight afterwards.</p>',
    buttons: [{ label: 'Cancel', value: false, cls: 'btn-text' }, { label: 'Reset', value: true, cls: 'btn-danger' }],
  });
  if (!ok) return;
  pushHistory();
  state = defaultState();
  state.rows = generateRows();
  save(); renderAll();
}

/** iPhone and iPad (including iPads that report themselves as a Mac). */
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function printProgram() {
  closePopover(); hideHandle();
  document.activeElement?.blur();
  fit();
  // iOS ignores the page size and orientation and adds its own margins, so a landscape program
  // prints portrait and spills onto a second page. Open the app-made PDF instead: iOS's PDF
  // viewer prints it on the right page, and can share or save it too.
  if (isIOS) { openPdfForPrinting(); return; }
  window.print();
}

function openPdfForPrinting() {
  const win = window.open('', '_blank');   // opened now, while the tap still counts, filled in once ready
  if (win) win.document.write('<p style="font:16px system-ui;padding:24px;color:#555">Making the PDF…</p>');
  buildPdf().then((blob) => {
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url;
    else downloadFile(`${programFileName()}.pdf`, blob, 'application/pdf');
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  }).catch((err) => {
    console.warn(err);
    if (win) win.close();
    toast('The PDF couldn’t be made (are you offline?).', 'error');
  });
}

/* ---------------------------------------------------------------- events */

function onBoundInput(e) {
  const el = e.target.closest('[data-bind]');
  if (!el) return;
  const path = el.dataset.bind;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.dataset.type === 'number') { v = parseFloat(v); if (Number.isNaN(v)) return; }
  if (path === 'branding.color' && !/^#[0-9a-f]{6}$/i.test(v)) return;

  const prevDefaultTime = defaultTimeText();
  setPath(state, path, v);

  if (path === 'branding.section' && SECTIONS[v]) {
    state.branding.sectionName = SECTIONS[v].name;
    state.branding.color = SECTIONS[v].color;
    state.branding.titleColor = luminance(SECTIONS[v].color) < 0.45 ? 'auto' : 'dark';
  }
  if (['term.region', 'term.year', 'term.term'].includes(path)) applyTermPreset();
  const datesChanged = ['term.region', 'term.year', 'term.term', 'term.start', 'term.end', 'term.meetingDay', 'options.publicHolidays', 'options.weekStart'].includes(path);

  // Rows still showing the old default time follow the new default.
  const nextDefaultTime = defaultTimeText();
  if (nextDefaultTime !== prevDefaultTime) {
    state.rows.forEach((r) => { if (!r.emptyWeek && (!r.time || r.time === prevDefaultTime)) r.time = nextDefaultTime; });
  }

  if (datesChanged && e.type === 'change') {
    if (!rowsHaveContent()) state.rows = generateRows();
    else toast('Term changed — use "Generate meeting dates" to add the new meeting dates.');
  }
  saveSoon();
  syncInputs();
  renderDoc();
}

function listArray(name) {
  return { leaders: state.branding.leaders, dates: state.extras.dates, notes: state.extras.notes }[name] || state[name];
}

function onListInput(e) {
  const el = e.target.closest('[data-list]');
  if (!el) return;
  const list = el.dataset.list, i = +el.dataset.i, field = el.dataset.field;
  const arr = listArray(list);
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (field === 'width') { v = parseFloat(v); if (!(v > 0)) return; }
  if (list === 'leaders' && field === 'name') {
    const old = arr[i].name.trim();
    if (old) state.rows.forEach((r) => { if (r.leader === old) r.leader = v.trim(); });
  }
  if (list === 'patrols' && field === 'name') {
    const old = arr[i].name;
    state.rows.forEach((r) => { if (r.patrol && r.patrol === old) r.patrol = v; });
  }
  arr[i][field] = v;
  if (list === 'columns' && field === 'visible') el.closest('.list-row').classList.toggle('off', !v);
  if (list === 'challenges' && field === 'color') el.parentElement.querySelector('.ch-preview').innerHTML = challengeIconOnly(arr[i]);
  saveSoon();
  renderDoc();
}

function bindEvents() {
  const side = {
    addEventListener: (type, fn) => document.addEventListener(type, (e) => {
      if (e.target.closest && e.target.closest('#sidebar, .m-settings')) fn(e);
    }),
  };
  side.addEventListener('focusin', (e) => { if (e.target.matches('input, select, textarea')) pushHistory(); });
  side.addEventListener('input', (e) => { onBoundInput(e); onListInput(e); });
  side.addEventListener('change', (e) => { if (e.target.closest('[data-bind]')) onBoundInput(e); });

  side.addEventListener('click', async (e) => {
    const add = e.target.closest('[data-add]');
    const del = e.target.closest('[data-del]');
    const mv = e.target.closest('[data-move-col]');
    const al = e.target.closest('[data-align]');
    const ic = e.target.closest('[data-icon]');
    if (add) {
      pushHistory();
      const k = add.dataset.add;
      if (k === 'leaders') state.branding.leaders.push({ name: '', phone: '' });
      if (k === 'dates') state.extras.dates.push({ id: uid(), what: '', when: '', date: '', endDate: '' });
      if (k === 'notes') state.extras.notes.push({ heading: '', text: '' });
      if (k === 'patrols') state.patrols.push({ name: '', color: '#555555' });
      if (k === 'categories') state.categories.push({ id: uid(), label: 'New highlight', color: '#FFE0B2' });
      if (k === 'challenges') state.challenges.push({ id: uid(), label: 'New area', color: '#555555', icon: null });
      save(); renderAll();
      const rows = $$('.list-row', add.previousElementSibling);
      $('input[type=text]', rows[rows.length - 1])?.focus();
    } else if (del) {
      pushHistory();
      const k = del.dataset.del, i = +del.dataset.i;
      listArray(k).splice(i, 1);
      save(); renderAll();
    } else if (mv) {
      pushHistory();
      const i = +mv.dataset.moveCol, j = i + +mv.dataset.dir;
      [state.columns[i], state.columns[j]] = [state.columns[j], state.columns[i]];
      save(); renderAll();
    } else if (al) {
      pushHistory();
      const c = state.columns[+al.dataset.align];
      c.align = c.align === 'left' ? 'center' : 'left';
      save(); renderAll();
    } else if (ic) {
      const c = state.challenges[+ic.dataset.icon];
      if (c.icon) { pushHistory(); c.icon = null; }
      else {
        const img = await pickImage(); if (!img) return;
        pushHistory(); c.icon = img;
      }
      save(); renderAll();
    }
  });

  $('#btnLogo').onclick = async () => {
    const img = await pickImage(); if (!img) return;
    pushHistory(); state.branding.logo = img; save(); renderAll();
  };
  $('#btnLogoClear').onclick = () => { pushHistory(); state.branding.logo = null; save(); renderAll(); };

  // Inline editing in the sheet.
  const sheet = $('#sheet');
  sheet.addEventListener('focusin', (e) => {
    if (!e.target.matches('.ed')) return;
    // The row being worked on: Notes follows it, while it's open
    const tr = e.target.closest('tr[data-id]');
    if (tr) { lastRowId = tr.dataset.id; if (notesRowId && notesRowId !== tr.dataset.id) { notesRowId = tr.dataset.id; renderNotes(); } }
    pushHistory();
    e.target.closest('tr')?.classList.add('editing');
    // An empty cell has no line for the cursor, so the browser shows it at the left edge: give it an
    // empty line, which is centred (or aligned) like the text (not saved: it's cleared on leaving)
    if (e.target.isContentEditable && !e.target.textContent && !e.target.querySelector('br')) {
      e.target.innerHTML = '<br>';
      const range = document.createRange();
      range.setStart(e.target, 0); range.collapse(true);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    }
  });
  sheet.addEventListener('focusout', (e) => {
    if (!e.target.matches('.ed')) return;
    e.target.closest('tr')?.classList.remove('editing');
    if (!e.target.textContent.trim()) e.target.textContent = '';
    if (e.target.dataset.key === 'time') {
      const before = state.rows.map((r) => r.id).join();
      sortRows();
      if (state.rows.map((r) => r.id).join() !== before) { save(); setTimeout(renderDoc, 0); }
    }
  });
  // Escape leaves the cell, keeping what's typed: it's saved as it's typed (and seen live by anyone else here), so
  // Undo, straight after, is how to take it back (the cell's start is the undo point: focusin above)
  sheet.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !e.target.matches('.ed[contenteditable="true"]')) return;
    e.preventDefault();
    e.target.blur();
    getSelection()?.removeAllRanges();
  });
  sheet.addEventListener('input', (e) => {
    const ed = e.target.closest('.ed'); if (!ed) return;
    const r = rowById(ed.closest('tr').dataset.id); if (!r) return;
    readRichField(r, ed.dataset.key, ed);
    r.autoHoliday = false;
    saveSoon(); fitSoon();
  });
  // (Pasting into a cell brings plain text: js/rich.js)
  // A typed cell's text is only as tall as its lines, in the middle of the cell: a press anywhere else in
  // the cell puts the cursor in it too, at the nearest point to where it was pressed
  sheet.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('.ed, button, .col-grip')) return;
    const ed = e.target.closest('td')?.querySelector(':scope > .ed[contenteditable="true"]');
    if (!ed) return;
    e.preventDefault();
    ed.focus({ preventScroll: true });
    const r = ed.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX, r.left + 1), r.right - 1);
    const y = Math.min(Math.max(e.clientY, r.top + 1), r.bottom - 1);
    let range = document.caretRangeFromPoint?.(x, y);
    if (!range && document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); }
    }
    if (!range || !ed.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(ed); range.collapse(false); }
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(range);
  });
  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-example]')) { fillExampleActivities(); return; }
    const mark = e.target.closest('[data-notes]');
    if (mark) { e.stopPropagation(); openNotes(mark.dataset.notes); return; }
    const addIn = e.target.closest('[data-add-week]');
    if (addIn) {
      // A week's + (or an empty week's Add) opens the day picker, or closes it if it's already open from there
      if (!pop.hidden && popCtx?.type === 'addweek' && popCtx.anchor === addIn) { closePopover(); return; }
      openAddToWeekPopover(addIn, parseDate(addIn.dataset.addWeek));
      return;
    }
    const wk = e.target.closest('td.c-week[data-week]');
    if (wk) { styleWeek(wk.dataset.week); return; }
    const td = e.target.closest('td.clickable'); if (!td) return;
    const r = rowById(td.closest('tr').dataset.id); if (!r) return;
    // The cell's picker is already open: close it (finishing a date or time as clicking away does)
    if (!pop.hidden && popCtx?.type === td.dataset.pop && popCtx.id === r.id) {
      const finish = popCtx.type === 'date' || popCtx.type === 'time';
      closePopover();
      if (finish) { sortRows(); save(); renderDoc(); }
      return;
    }
    if (td.dataset.pop === 'date') openDatePopover(td, r);
    else if (td.dataset.pop === 'time') openTimePopover(td, r);
    else if (td.dataset.pop === 'where') openWherePopover(td, r);
    else if (PICKERS[td.dataset.pop]) openPickPopover(td, r, td.dataset.pop);
    else openChoicePopover(td, r, td.dataset.pop);
    // The style toolbar for the cell, above it and its picker
    styleCellWhilePicking(r.id, td.dataset.pop);
  });
  sheet.addEventListener('pointerdown', startColumnResize);
  sheet.addEventListener('mouseover', (e) => {
    const tr = e.target.closest('tbody tr[data-id]');
    if (tr) showHandle(tr);
  });
  // A tablet has no hover: tapping a row shows its ⋮ too
  sheet.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const tr = e.target.closest('tbody tr[data-id]');
    if (tr) showHandle(tr);
  });
  $('#canvas').addEventListener('mouseleave', (e) => { if (!handle.contains(e.relatedTarget) && pop.hidden) hideHandle(); });
  $('#canvas').addEventListener('scroll', () => {
    if (document.body.classList.contains('tour-handle')) return;   // the tour has the ⋮ and its menu open
    hideHandle(); closePopover();
  });
  // The ⋮ opens the row's menu, or closes it if it's already open
  handle.addEventListener('click', () => {
    if (!pop.hidden && popCtx?.type === 'row' && popCtx.id === handleRow) { closePopover(); return; }
    if (handleRow) openRowMenu(handle, handleRow);
  });

  $('#btnGenerate2').onclick = generateDates;
  $('#btnAddRow').onclick = addActivity;
  $('#btnAddWeek').onclick = (e) => openAddWeekPopover(e.currentTarget);
  $('#btnUndo').onclick = undo;
  $('#btnHistory').onclick = () => openHistoryBox();
  $('#btnReady').onclick = () => readyForLeader();
  $('#btnPublish').onclick = () => publishCurrent();
  $('#btnFile').onclick = (e) => openFileMenu(e.currentTarget);
  $('#btnSettings').onclick = () => setSettingsOpen(!settingsOpen());
  // Notes: for the row being worked on (or the first), in Settings' place
  $('#btnNotes').onclick = $('#btnFsNotes').onclick = () => {
    if (notesRowId) { closeNotes(); return; }
    openNotes(document.activeElement?.closest?.('#sheet tr[data-id]')?.dataset.id || lastRowId);
  };
  $('#btnNotesClose').onclick = () => { closeNotes(); (fullScreen ? $('#btnFsNotes') : $('#btnNotes')).focus(); };
  $('#btnFull').onclick = () => setFullScreen(true);
  $('#btnFsExit').onclick = () => setFullScreen(false);
  // Leaving the browser's full screen (its own Esc or button) leaves this too
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && fullScreen) setFullScreen(false); else applyZoom(); });
  const stepNotes = (by) => {
    const list = notesRows();
    const next = list[list.findIndex((x) => x.id === notesRowId) + by];
    if (next) { notesRowId = next.id; renderNotes(); document.querySelector(`#sheet tr[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' }); }
  };
  $('#btnNotesPrev').onclick = () => stepNotes(-1);
  $('#btnNotesNext').onclick = () => stepNotes(1);
  for (const [id, key] of [['#notesLeaders', 'leaderNotes'], ['#notesDetails', 'details']]) {
    $(id).addEventListener('focus', () => pushHistory());
    $(id).addEventListener('input', (e) => {
      const r = rowById(notesRowId); if (!r) return;
      const had = hasNotes(r);
      r[key] = e.target.value;
      saveSoon();
      // The row's mark comes or goes with its first or last note
      if (had !== hasNotes(r)) { const tr = document.querySelector(`#sheet tr[data-id="${CSS.escape(r.id)}"]`); tr?.querySelector('.note-mark')?.remove(); if (hasNotes(r)) markNoteRows(); }
    });
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.target.blur(); } });
  }
  $('#btnSettingsClose').onclick = () => { setSettingsOpen(false); $('#btnSettings').focus(); };
  $('#btnDirNew').onclick = () => newProgram();
  $('#btnDirNew').dataset.title = $('#btnDirNew').title;
  $('#emptyState').addEventListener('click', (e) => {
    const b = e.target.closest('[data-empty]');
    if (!b) return;
    if (b.dataset.empty === 'start') startFirstProgram();
    if (b.dataset.empty === 'units') openUnitsBox();
    if (b.dataset.empty === 'open') importJson();
    if (b.dataset.empty === 'signin') openSignIn();
    if (b.dataset.empty === 'join' && invitesWaiting[0]) askToJoin(invitesWaiting[0]);
  });
  $('#directory').addEventListener('qs-side-collapse', () => { if (state) applyZoom(); });
  $('#btnDirMove').onclick = () => openLibraryBox();
  $('#dirList').onclick = (e) => {
    if (e.target.closest('[data-dir-signin]')) { openSignIn(); return; }
    if (e.target.closest('[data-dir-join]') && invitesWaiting[0]) { askToJoin(invitesWaiting[0]); return; }
    const calendar = e.target.closest('[data-calendar]');
    if (calendar) { openCalendar(calendar.dataset.calendar); return; }
    const term = e.target.closest('[data-term]');
    if (term) { closeCalendar(); startTermProgram(term.dataset.term); return; }
    if (e.target.closest('[data-own-units]')) { openUnitsBox(); return; }
    const site = e.target.closest('[data-group-site]');
    if (site) { openGroupSite(site.dataset.groupSite, 'programs'); return; }
    const more = e.target.closest('[data-terms-more]');
    if (more) { const [gid, unit] = more.dataset.termsMore.split('|'); openTermsMenu(more, gid, unit); return; }
    const del = e.target.closest('[data-delprog]');
    if (del) { deleteProgram(del.dataset.delprog); return; }
    const add = e.target.closest('[data-addprog]');
    if (add) { addHeldToAccount(add.dataset.addprog); return; }
    const b = e.target.closest('[data-open]');
    if (b) { closeCalendar(); openProgram(b.dataset.open); }
  };
  initCalendar();
  initEditChips();
  $('#btnExport').onclick = (e) => openExportPopover(e.currentTarget);
  $('#btnReset').onclick = resetAll;
  $('#zoomSelect').onchange = (e) => { zoom = e.target.value; applyZoom(); };

  document.addEventListener('keydown', (e) => {
    // Esc closes what's open first (a menu, a box, a cell being typed in), then leaves full screen
    if (e.key === 'Escape' && fullScreen && !e.defaultPrevented && $('#popover').hidden && $('#modal').hidden
      && !e.target.closest('input, textarea, select, [contenteditable], .notes-pane')) { e.preventDefault(); setFullScreen(false); return; }
    if (e.key === 'Escape') { closePopover(); }
    const inField = e.target.closest('input, textarea, select, [contenteditable]');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !inField) { e.preventDefault(); undo(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') { e.preventDefault(); printProgram(); }
  });
  window.addEventListener('resize', debounce(() => { applyZoom(); hideHandle(); }, 100));
  // Browsers name a saved PDF after the page title, so use the program's title while printing.
  const appTitle = document.title;
  window.addEventListener('beforeprint', () => {
    closePopover(); hideHandle();
    document.title = programFileName() || appTitle;
  });
  window.addEventListener('afterprint', () => { document.title = appTitle; });
}

/* ---------------------------------------------------------------- no autofill */

/*
 * Password managers and the browser's autofill guess what a field is from its label: "Title" looks
 * like Mr/Mrs/Ms, "Group name" like a company, a leader's name and contact like a person's details.
 * Nothing here is personal details or a login (but the sign-in box), so every text field is marked to be left alone:
 * LastPass (data-lpignore), 1Password (data-1p-ignore), Bitwarden (data-bwignore), Dashlane
 * (data-form-type) and the browser (autocomplete). Fields added later (popovers, phone panels, the
 * setup wizard) are marked as they appear.
 */
const TEXT_FIELDS = 'input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]):not([type=hidden]):not([type=range]), textarea';

function markNoAutofill(root) {
  const fields = root.matches?.(TEXT_FIELDS) ? [root] : [...root.querySelectorAll?.(TEXT_FIELDS) || []];
  fields.forEach((el) => {
    if (el.dataset.lpignore || el.closest('[data-login]')) return;   // signing in is a login: password managers fill it
    el.setAttribute('autocomplete', 'off');
    el.setAttribute('data-lpignore', 'true');
    el.setAttribute('data-1p-ignore', '');
    el.setAttribute('data-bwignore', '');
    el.setAttribute('data-form-type', 'other');
  });
}

function watchNoAutofill() {
  markNoAutofill(document.body);
  new MutationObserver((changes) => {
    changes.forEach((c) => c.addedNodes.forEach((n) => { if (n.nodeType === 1) markNoAutofill(n); }));
  }).observe(document.body, { childList: true, subtree: true });
}

/* ---------------------------------------------------------------- init */

function init() {
  watchNoAutofill();
  $('#privacyNote').textContent = PRIVACY_NOTE;
  STYLED_FIELDS.forEach((k) => { const el = $(`[data-bind="${k}"]`); if (el) el.dataset.fs = k; });
  $('[data-bind="term.region"]').innerHTML = REGIONS.map(([v, label]) => `<option value="${v}">${esc(label)}</option>`).join('');
  const ys = $('#yearSelect');
  const thisYear = new Date().getFullYear();
  for (let y = thisYear - 1; y <= thisYear + 3; y++) ys.insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
  state = load();
  bindEvents();
  renderAll();
  // The settings pane as it was left. The first time it's open, unless the screen is too narrow for it and a
  // program that can still be read beside it: then the program has the room, and Settings brings the pane back
  let pane = null;
  try { pane = localStorage.getItem(PANE_KEY); } catch { /* not kept */ }
  setSettingsOpen(pane !== 'closed', false);
  if (!pane && zoom === 'fit' && paperScale() < READABLE_SCALE) setSettingsOpen(false, false);
  accountInit();   // Sign in, and saving to the account (js/account.js)
  // Fonts change text metrics — refit once they're ready.
  if (document.fonts?.ready) document.fonts.ready.then(() => fit());
  // Bold and italic styles can arrive later and change text widths, so refit whenever one loads.
  document.fonts?.addEventListener?.('loadingdone', () => fitSoon());
}

init();
