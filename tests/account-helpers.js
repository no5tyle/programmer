// A stand-in for the API and for Firebase's sign-in, for the account tests. It keeps programs with
// versions, the bin and the free cap, as the real API does (see the programmer-api repository).
const { fontsLoaded } = require('./helpers');

// The real API's address: the page's Content-Security-Policy only lets it talk to that one
const API = 'https://api.qstored.org';
const CORS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,content-type,if-match,if-none-match',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE', 'Access-Control-Expose-Headers': 'ETag',
};
const SIGN_IN_LINK = '/';   // back from the sign-in page, signed in (mockAccount's signedIn sets the shared cookie)
const SESSION = { uid: 'u1', email: 'akela@example.com', idToken: 'token-1', refreshToken: 'refresh-1' };

/** A program as the account holds it. */
function program(id, data, patch = {}) {
  return {
    id, name: 'Cubs Program', groupName: data?.branding?.groupName || '', owner: 'me', version: 1,
    section: data?.branding?.section ?? null, year: data?.term?.year ?? null, term: data?.term?.term ?? null,
    updatedAt: new Date().toISOString(), updatedBy: { id: 'u1', name: 'Akela' }, deletedAt: null, data, ...patch,
  };
}

/**
 * Routes the page's calls to the API and Firebase to a fake account.
 * Options: signedIn (the test then opens SIGN_IN_LINK to arrive signed in), limit (the cap; null for none), programs.
 */
async function mockAccount(page, { signedIn = false, limit = 3, programs = [], microsoft = false, groups = [] } = {}) {
  const server = {
    // Sign in with Microsoft: 'new' (a new account), 'existing' (its email already has an account), 'cancel', 'noemail'
    microsoft: 'new', linked: false,
    programs: new Map(programs.map((p) => [p.id, p])),
    limit, name: '', deleted: false, offline: false, rejectTokens: false, sysadmin: false,
    calls: [],      // 'METHOD /path' for each API call
    scopes: [],     // 'METHOD /path group' for each API call: the group it said it was for, or -
    sent: [],       // the bodies of Firebase calls
    // Premium's history and live links: each program's earlier versions, and its link if turned on
    history: new Map(), links: new Map(), billing: null,
    published: new Map(),   // program id → the version families see
    // A library program's nights at the group's spaces: rowId -> { status, clash }, as the API keeps them
    nights: new Map(),
    nightsOf(p, publishing = false) {
      if (!p.owner || p.owner === 'me') return [];
      const was = server.nights.get(p.id) || new Map();
      const next = new Map();
      for (const r of p.data?.rows || []) {
        if (!r.space || r.noMeeting) continue;
        const old = was.get(r.id);
        const same = old && old.spaceId === r.space && old.time === r.time && old.date === r.date;
        let status = same ? old.status : 'tentative';
        const clash = server.clashes?.[r.id] || null;
        if (publishing && status === 'tentative') status = clash ? 'requested' : 'confirmed';
        next.set(r.id, { rowId: r.id, spaceId: r.space, status, clash, time: r.time, date: r.date });
      }
      server.nights.set(p.id, next);
      return [...next.values()].map(({ time, date, ...b }) => b);
    },
    // Groups the person is in ({ id, name, role, plan }), and each one's library: { units, styling }, set on the account site
    groups, libraries: new Map(), calendars: new Map(),
    // Answers held back (a slow API): calls starting with a held prefix wait until it's let go
    holds: [],
    /** Holds back the answers to calls starting `prefix` ('GET /me', say); answers the function that lets them go. */
    hold(prefix) {
      let go;
      const held = { prefix, until: new Promise((r) => { go = r; }) };
      server.holds.push(held);
      return () => { server.holds = server.holds.filter((h) => h !== held); go(); };
    },
    renewals: [],   // what each renewal of a link asked for
    // Working on a program together: who's here in each, and who saved each version
    here: new Map(), savedBy: new Map(),
    /** Another leader saves the program: `change` changes its data. */
    otherSaves(id, change, by = { id: 'u2', name: 'Baloo', tab: 'baloosTab1' }) {
      const p = server.programs.get(id);
      const data = JSON.parse(JSON.stringify(p.data));
      change(data);
      Object.assign(p, { data, version: p.version + 1, updatedAt: new Date().toISOString(), updatedBy: { id: by.id, name: by.name } });
      server.savedBy.set(id, { version: p.version, by });
    },
    /** Someone else has the program open (in `cell`). */
    otherHere(id, person = { id: 'u2', name: 'Baloo', tab: 'baloosTab1' }, cell = null) {
      server.here.set(id, [...(server.here.get(id) || []).filter((x) => x.tab !== person.tab), { ...person, cell }]);
    },
    /** ...and closes it. */
    otherLeaves(id, tab = 'baloosTab1') {
      server.here.set(id, (server.here.get(id) || []).filter((x) => x.tab !== tab));
    },
    // Invites made out to their email, to groups they aren't in yet: { id, group: { id, name }, role, units, invitedBy, note }
    // (joining one puts them in its group, with the Group plan)
    invites: [],
    // How their own programs work (one, units, group), and their own units with an Individual plan
    mode: 'one', own: { units: [], region: null },
    live() { return [...this.programs.values()].filter((p) => !p.deletedAt && (p.owner || 'me') === 'me'); },
    // Working together's own calls (/live) are left out, unless asked for
    called(prefix) { return this.calls.filter((c) => c.startsWith(prefix) && (!/\/live\b/.test(c) || /\/live\b/.test(prefix))); },
  };

  await page.addInitScript(([api, signedIn, session]) => {
    window.QSTORED_CONFIG = { version: 'abc1234', apiBase: api, firebaseApiKey: 'test-key', supportEmail: 'help@example.com', syncGap: 30, retryGap: 150 };
    // signedIn: the test arrives back from the sign-in page signed in (SIGN_IN_LINK), as a leader would: the shared
    // sign-in cookie is set, once (signing out later stays signed out)
    if (signedIn && !sessionStorage.getItem('qstored.test.arrived')) {
      sessionStorage.setItem('qstored.test.arrived', '1');
      document.cookie = `qstored_session=${encodeURIComponent(JSON.stringify({ uid: session.uid, email: session.email, refreshToken: session.refreshToken }))}; Path=/`;
    }
  }, [API, signedIn, SESSION]);

  const json = (route, status, body, headers = {}) => route.fulfill({
    status, headers: { ...CORS, ...headers }, contentType: 'application/json', body: JSON.stringify(body),
  });
  const error = (route, status, code, extra = {}) => json(route, status, { error: { code, message: `(${code})` }, ...extra });

  await page.route(/identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com/, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const url = req.url();
    server.sent.push({ url, body: req.postData() });
    if (url.includes('sendOobCode')) return json(route, 200, { email: JSON.parse(req.postData()).email });
    // A password: the account has one, 'Baloo-sings-9'
    if (url.includes('signInWithPassword')) {
      const { email, password } = JSON.parse(req.postData());
      if (password !== 'Baloo-sings-9') return json(route, 400, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } });
      return json(route, 200, { localId: SESSION.uid, email, idToken: SESSION.idToken, refreshToken: SESSION.refreshToken, expiresIn: '3600' });
    }
    if (url.includes('signInWithEmailLink')) {
      const { email, oobCode } = JSON.parse(req.postData());
      if (oobCode !== 'good-code') return json(route, 400, { error: { message: 'INVALID_OOB_CODE' } });
      return json(route, 200, { localId: SESSION.uid, email, idToken: SESSION.idToken, refreshToken: SESSION.refreshToken, expiresIn: '3600' });
    }
    // Sign in with Microsoft: createAuthUri gives Microsoft's address; signInWithIdp takes what it sent back
    if (url.includes('createAuthUri')) {
      const { providerId, continueUri } = JSON.parse(req.postData());
      return json(route, 200, {
        providerId, sessionId: 'session-ms',
        authUri: `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?redirect_uri=${encodeURIComponent(continueUri)}&state=st1`,
      });
    }
    if (url.includes('signInWithIdp')) {
      const body = JSON.parse(req.postData());
      const tokens = { localId: SESSION.uid, email: SESSION.email, idToken: SESSION.idToken, refreshToken: SESSION.refreshToken, expiresIn: '3600', providerId: 'microsoft.com' };
      if (body.idToken && (body.pendingToken === 'pending-ms' || body.requestUri.includes('code=ms-code'))) { server.linked = true; return json(route, 200, tokens); }
      if (body.sessionId !== 'session-ms' || !body.requestUri.includes('code=ms-code')) return json(route, 400, { error: { message: 'INVALID_IDP_RESPONSE' } });
      if (server.microsoft === 'existing') return json(route, 200, { needConfirmation: true, email: SESSION.email, providerId: 'microsoft.com', pendingToken: 'pending-ms' });
      if (server.microsoft === 'noemail') return json(route, 200, { ...tokens, email: undefined });
      return json(route, 200, tokens);
    }
    if (server.rejectTokens) return json(route, 400, { error: { message: 'TOKEN_EXPIRED' } });
    return json(route, 200, { id_token: 'token-2', refresh_token: 'refresh-2', expires_in: '3600' });
  });

  // Microsoft's sign-in page: straight back to the app, as if the leader had signed in (or cancelled)
  await page.route('https://login.microsoftonline.com/**', (route) => {
    const back = new URL(new URL(route.request().url()).searchParams.get('redirect_uri'));
    if (server.microsoft === 'cancel') back.search = '?error=access_denied&error_description=cancelled&state=st1';
    else back.search = '?code=ms-code&state=st1';
    return route.fulfill({ status: 302, headers: { Location: back.href } });
  });

  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (server.offline) return route.abort('internetdisconnected');
    const url = new URL(req.url());
    const path = url.pathname.replace('/api/v1', '');
    const method = req.method();
    server.calls.push(`${method} ${path}${url.search}`);
    for (const h of server.holds) if (`${method} ${path}${url.search}`.startsWith(h.prefix)) await h.until;
    if (server.rejectTokens || !/^Bearer token-/.test(req.headers().authorization || '')) return error(route, 401, 'not_signed_in');
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    // The group a call says it's for (X-Qstored-Group), checked as the API does: theirs, and what's asked for is its
    const scope = req.headers()['x-qstored-group'] || null;
    server.scopes.push(`${method} ${path}${url.search} ${scope ?? '-'}`);
    if (scope && !server.groups.some((g) => g.id === scope)) return error(route, 404, 'not_found');
    const progId = /^\/programs\/([^/?]+)/.exec(path)?.[1];
    const progOwner = progId && server.programs.get(progId)?.owner;
    const needs = /^\/groups\/([^/]+)/.exec(path)?.[1]
      ?? [url.searchParams.get('owner'), body?.owner, body?.to].find((v) => typeof v === 'string' && v.startsWith('group:'))?.slice(6)
      ?? body?.groupId ?? (progOwner?.startsWith('group:') ? progOwner.slice(6) : undefined);
    if (needs && !scope) return error(route, 400, 'group_required');
    if (needs && scope !== needs) return error(route, 403, 'wrong_group');
    const summary = ({ data, ...rest }) => ({ ...rest, publishedVersion: server.published.get(rest.id) ?? null });
    const full = () => server.limit !== null && server.live().length >= server.limit;

    const nightsAt = /^\/programs\/([^/]+)\/bookings$/.exec(path);
    if (nightsAt) {
      const p = server.programs.get(nightsAt[1]);
      if (!p) return error(route, 404, 'not_found');
      return json(route, 200, { bookings: server.nights.has(p.id) ? [...server.nights.get(p.id).values()].map(({ time, date, ...b }) => b) : server.nightsOf(p) });
    }
    // Working on it together: a look ("I'm here, in this cell", answered with what's new), and closing it
    const together = /^\/programs\/([^/]+)\/live$/.exec(path);
    if (together) {
      const [, id] = together;
      const p = server.programs.get(id);
      if (!p) return error(route, 404, 'not_found');
      const tab = body?.tab || url.searchParams.get('tab');
      const others = (server.here.get(id) || []).filter((x) => !(x.id === SESSION.uid && x.tab === tab));
      if (method === 'POST') others.push({ id: SESSION.uid, tab, name: server.name, cell: body.cell ?? null });
      server.here.set(id, others);
      if (method === 'DELETE') return route.fulfill({ status: 204, headers: CORS });
      const by = server.savedBy.get(id) || null;
      return json(route, 200, { version: p.version, by: by && by.version === p.version ? by.by : null, people: others });
    }

    if (path === '/me' && method === 'GET') {
      return json(route, 200, {
        user: { id: SESSION.uid, email: SESSION.email, name: server.name, createdAt: '2026-01-01T00:00:00.000Z' },
        premium: { active: server.limit === null, via: server.limit === null ? 'individual' : null, trial: false, until: null },
        programs: { count: server.live().length, limit: server.limit, mode: server.mode }, groups: server.groups,
        ...(server.billing ? { billing: server.billing } : {}),
        roles: server.sysadmin ? ['sysadmin'] : [],
      });
    }
    if (path === '/me' && method === 'PATCH') {
      server.name = body.name;
      return json(route, 200, { user: { id: SESSION.uid, email: SESSION.email, name: server.name } });
    }
    if (path === '/me' && method === 'DELETE') { server.deleted = true; server.programs.clear(); return route.fulfill({ status: 204, headers: CORS }); }
    if (path === '/invites' && method === 'GET') return json(route, 200, { invites: server.invites });
    const inviteAt = /^\/invites\/([^/]+)(\/accept)?$/.exec(path);
    if (inviteAt) {
      const i = server.invites.find((x) => x.id === inviteAt[1]);
      if (!i) return error(route, 410, 'invite_expired');
      server.invites = server.invites.filter((x) => x !== i);
      if (method === 'DELETE') return route.fulfill({ status: 204, headers: CORS });
      const units = Array.isArray(i.units) ? i.units.map((u) => u.id) : 'all';
      server.groups.push({ id: i.group.id, name: i.group.name, role: i.role, gearRole: 'leader', plan: true, units });
      server.mode = 'group';
      return json(route, 200, { id: i.group.id, name: i.group.name, role: i.role });
    }
    if (path === '/me/export') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/zip', body: Buffer.from('PK-test') });

    if (path === '/programs' && method === 'GET') {
      const bin = url.searchParams.get('deleted') === 'true';
      const owner = url.searchParams.get('owner') || 'me';
      if (owner !== 'me' && !server.groups.some((g) => owner === `group:${g.id}`)) return error(route, 404, 'not_found');
      return json(route, 200, { programs: [...server.programs.values()].filter((p) => !!p.deletedAt === bin && (p.owner || 'me') === owner).map(summary) });
    }
    if (path === '/programs' && method === 'POST') {
      if (server.programs.has(body.id)) return error(route, 409, 'program_exists');
      const library = body.owner && body.owner !== 'me';
      if (library && !server.groups.some((g) => body.owner === `group:${g.id}` && g.plan)) return error(route, 402, 'premium_required');
      if (!library && full()) return error(route, 403, 'program_limit', { limit: server.limit });
      // A group library has one program a term for each unit
      const t = body.data?.term || {};
      const taken = library && body.data?.unit && [...server.programs.values()].find((x) => !x.deletedAt && x.owner === body.owner && x.unit === body.data.unit && x.year === t.year && x.term === t.term);
      if (taken) return error(route, 409, 'term_taken', { program: { id: taken.id, name: taken.name } });
      const p = program(body.id, body.data, { name: body.name, owner: body.owner || 'me', unit: body.data?.unit ?? null });
      server.programs.set(p.id, p);
      return json(route, 201, p, { ETag: '"1"' });
    }
    // Version history and the live link (Premium: no cap here means Premium)
    const premium = server.limit === null;
    const vh = /^\/programs\/([^/]+)\/versions(?:\/([^/]+)\/restore)?$/.exec(path);
    if (vh) {
      const p = server.programs.get(vh[1]);
      if (!p) return error(route, 404, 'not_found');
      if (!premium) return error(route, 402, 'premium_required');
      const kept = server.history.get(p.id) || [];
      if (!vh[2]) {
        return json(route, 200, {
          current: { version: p.version, updatedAt: p.updatedAt, updatedBy: p.updatedBy },
          versions: kept.map(({ data, ...v }) => v),
        });
      }
      const v = kept.find((x) => x.id === decodeURIComponent(vh[2]));
      if (!v) return error(route, 404, 'not_found');
      kept.unshift({ id: `${p.id}_${p.version}`, at: new Date().toISOString(), by: { id: 'u1', name: 'Akela' }, name: p.name, version: p.version, data: p.data });
      server.history.set(p.id, kept);
      Object.assign(p, { data: v.data, version: p.version + 1, updatedAt: new Date().toISOString() });
      return json(route, 200, p, { ETag: `"${p.version}"` });
    }
    // Ready for a leader: a Unit Council member tells the unit's leaders
    const ready = /^\/programs\/([^/]+)\/ready$/.exec(path);
    if (ready && method === 'POST') {
      server.ready = [...(server.ready || []), { id: ready[1], note: body?.note ?? '' }];
      return json(route, 200, { at: new Date().toISOString(), leaders: 1, emailed: true });
    }
    const pub = /^\/programs\/([^/]+)\/publish$/.exec(path);
    if (pub) {
      const p = server.programs.get(pub[1]);
      if (!p) return error(route, 404, 'not_found');
      if (!premium) return error(route, 402, 'premium_required');
      server.published.set(p.id, p.version);
      return json(route, 200, { link: null, published: { at: new Date().toISOString(), version: p.version }, bookings: server.nightsOf(p, true) });
    }
    const sh = /^\/programs\/([^/]+)\/share(\/renew|\/show)?$/.exec(path);
    if (sh) {
      const p = server.programs.get(sh[1]);
      if (!p) return error(route, 404, 'not_found');
      const section = p.data?.branding?.section || 'program';
      const linkJson = (l) => {
        const shown = server.programs.get(l.pinned) || [...server.programs.values()].find((x) => (x.data?.branding?.section || 'program') === section && !x.deletedAt);
        return {
          url: `https://api.qstored.org/p/${l.slug}`, calendarUrl: `webcal://api.qstored.org/p/${l.slug}.ics`, calendarFileUrl: `https://api.qstored.org/p/${l.slug}.ics`,
          showPhones: l.showPhones, section, showing: shown ? { id: shown.id, name: shown.name, term: shown.term } : null,
          showingThis: shown?.id === p.id, chosen: !!l.pinned && shown?.id === l.pinned,
          published: server.published.has(p.id) ? { at: new Date().toISOString(), version: server.published.get(p.id) } : null,
          changed: !server.published.has(p.id) || p.version > server.published.get(p.id),
        };
      };
      let link = server.links.get(section);
      if (method === 'GET') return json(route, 200, { link: link ? linkJson(link) : null, premium });
      if (method === 'DELETE') { server.links.delete(section); return route.fulfill({ status: 204, headers: CORS }); }
      if (!premium) return error(route, 402, 'premium_required');
      if (sh[2] === '/renew') { server.renewals.push(body); link = { ...link, slug: `renewed${link.slug}` }; server.links.set(section, link); return json(route, 200, { link: linkJson(link) }); }
      if (sh[2] === '/show') { server.published.set(p.id, p.version); link = { ...link, pinned: p.id }; server.links.set(section, link); return json(route, 200, { link: linkJson(link) }); }
      if (!link && !server.published.has(p.id)) server.published.set(p.id, p.version);   // turning it on publishes this one
      link = { slug: link?.slug || 'abcdefghijklmnopqrstuvwx', showPhones: body?.showPhones ?? link?.showPhones ?? false, pinned: link?.pinned ?? null };
      server.links.set(section, link);
      return json(route, 201, { link: linkJson(link) });
    }
    if (path === '/me/units') {
      if (method === 'PUT') {
        if (server.mode !== 'units') return error(route, 402, 'premium_required');
        server.own = { units: body.units.map((u, i) => ({ id: u.id || `own${i + 1}`, name: u.name, section: u.section })), region: body.region ?? server.own.region };
      }
      return json(route, 200, { mode: server.mode, ...server.own });
    }
    // A group's library: its units and styling (changed on the account site), and moving programs in and out
    const lib = /^\/groups\/([^/]+)\/library$/.exec(path);
    if (lib) {
      const g = server.groups.find((x) => x.id === lib[1]);
      if (!g) return error(route, 404, 'not_found');
      const l = server.libraries.get(g.id) || {};
      return json(route, 200, { plan: !!g.plan, canManage: g.role !== 'leader', units: l.units || [], region: l.region ?? null, styling: l.styling || null, myUnits: l.myUnits ?? 'all', spaces: l.spaces || [] });
    }
    // The group calendar, as the API makes it: every unit's program for the term (its dated rows and key dates
    // only), and the calendar's own events (server.calendars: '{gid}/{year}-{term}' → stored)
    const calm = /^\/groups\/([^/]+)\/calendar\/(\d{4})-([1-4])$/.exec(path);
    if (calm) {
      const g = server.groups.find((x) => x.id === calm[1]);
      if (!g) return error(route, 404, 'not_found');
      const l = server.libraries.get(g.id) || {};
      const key = `${g.id}/${calm[2]}-${calm[3]}`;
      const canEdit = (l.myUnits ?? 'all') === 'all';
      if (method === 'PUT') {
        server.calendarPuts = (server.calendarPuts || 0) + 1;
        if (!canEdit) return error(route, 403, 'not_allowed');
        if (!g.plan) return error(route, 402, 'premium_required');
        const current = server.calendars.get(key) || null;
        if ((current?.updatedAt ?? null) !== (body.base ?? null)) return error(route, 409, 'calendar_changed', { calendar: current });
        const next = { title: body.title || '', showLeaders: body.showLeaders === true, events: body.events.map((e) => ({ id: e.id || Math.random().toString(36).slice(2, 10), end: '', time: '', where: '', units: 'all', ...e })),
          hidden: body.hidden || [], notes: body.notes || '', termEnd: body.termEnd || null, updatedAt: new Date(Date.now() + server.calendars.size).toISOString(), updatedBy: { id: SESSION.uid, name: 'Akela' } };
        server.calendars.set(key, next);
        return json(route, 200, { calendar: next });
      }
      const year = +calm[2], term = +calm[3];
      const programs = [...server.programs.values()].filter((p) => !p.deletedAt && p.owner === `group:${g.id}` && p.unit && (p.year ?? p.data?.term?.year) === year && (p.term ?? p.data?.term?.term) === term)
        .map((p) => ({
          unit: p.unit, id: p.id, name: p.name, version: p.version, opens: (l.myUnits ?? 'all') === 'all' || l.myUnits.includes(p.unit),
          entries: (p.data.rows || []).filter((r) => r.date && !r.emptyWeek).map((r) => ({ id: r.id, date: r.date, end: r.endDate > r.date ? r.endDate : '', time: r.time || '', activity: r.activity || '', where: r.where || '', noMeeting: !!r.noMeeting })),
          dates: (p.data.extras?.dates || []).filter((d) => d.date && d.what).map((d) => ({ id: `date:${d.id}`, date: d.date, end: d.endDate > d.date ? d.endDate : '', time: '', activity: d.what, where: '', noMeeting: false })),
          leaders: p.data.branding?.showLeaders === false ? [] : (p.data.branding?.leaders || []).filter((l) => l.name && l.name !== 'Leader name').map((l) => ({ name: l.name, contact: l.phone === '0400 000 000' ? '' : l.phone || '' })),
        }));
      const stored = server.calendars.get(key) || null;
      const stamp = `s${JSON.stringify([stored?.updatedAt, programs.map((p) => p.version)]).length}-${stored?.updatedAt || ''}-${programs.map((p) => p.version).join('.')}`.replace(/[^A-Za-z0-9.-]/g, '');
      if (req.headers()['if-none-match'] === `"${stamp}"`) return route.fulfill({ status: 304, headers: CORS });
      return json(route, 200, {
        year, term, plan: !!g.plan, canEdit, region: l.region ?? null,
        units: (l.units || []).map((u) => ({ ...u, color: l.styling?.sections?.[u.section]?.color ?? null })),
        programs, calendar: stored, stamp,
      }, { ETag: `"${stamp}"` });
    }
    const mv = /^\/programs\/([^/]+)\/move$/.exec(path);
    if (mv) {
      const p = server.programs.get(mv[1]);
      if (!p) return error(route, 404, 'not_found');
      if (body.to === 'me' && full()) return error(route, 403, 'program_limit', { limit: server.limit });
      // A unit keeps one program a term: refused, or (asked to) the one there goes to the bin, as the API does
      if (body.to !== 'me' && body.unit) {
        const year = p.year ?? p.data?.term?.year, term = p.term ?? p.data?.term?.term;
        const taken = [...server.programs.values()].find((x) => x.id !== p.id && !x.deletedAt && x.owner === body.to && x.unit === body.unit && x.year === year && x.term === term);
        if (taken && !body.replace) return error(route, 409, 'term_taken', { program: { id: taken.id, name: taken.name } });
        if (taken) taken.deletedAt = new Date().toISOString();
      }
      p.owner = body.to;
      // The unit it goes into (a group's), or none, out of a library
      const unit = body.to === 'me' ? null : body.unit;
      if (unit !== undefined) { p.unit = unit; p.data = { ...p.data }; if (unit) p.data.unit = unit; else delete p.data.unit; }
      return json(route, 200, summary(p));
    }
    const [, id, action] = /^\/programs\/([^/]+)(?:\/(restore))?$/.exec(path) || [];
    const p = id && server.programs.get(id);
    if (!p) return error(route, 404, 'not_found');
    if (action === 'restore') {
      if (p.deletedAt && full()) return error(route, 403, 'program_limit', { limit: server.limit });
      p.deletedAt = null;
      return json(route, 200, summary(p));
    }
    if (method === 'DELETE') { p.deletedAt = p.deletedAt || new Date().toISOString(); return route.fulfill({ status: 204, headers: CORS }); }
    if (p.deletedAt) return error(route, 410, 'program_deleted');
    if (method === 'GET') return json(route, 200, p, { ETag: `"${p.version}"` });
    if (method === 'PUT') {
      if (req.headers()['if-match'] !== `"${p.version}"`) return error(route, 412, 'version_conflict', { program: p });
      if (premium) {
        const kept = server.history.get(p.id) || [];
        kept.unshift({ id: `${p.id}_${p.version}`, at: new Date().toISOString(), by: { id: 'u1', name: 'Akela' }, name: p.name, version: p.version, data: p.data });
        server.history.set(p.id, kept);
      }
      Object.assign(p, { name: body.name, data: body.data, version: p.version + 1, updatedAt: new Date().toISOString(), groupName: body.data?.branding?.groupName || '', unit: body.data?.unit ?? null });
      server.savedBy.set(p.id, { version: p.version, by: { id: SESSION.uid, name: server.name, tab: url.searchParams.get('tab') } });
      return json(route, 200, { ...summary(p), bookings: server.nightsOf(p) }, { ETag: `"${p.version}"` });
    }
    return error(route, 404, 'not_found');
  });

  return server;
}

/** Opens the app (at `path`), past the first-visit wizard, and waits until it has rendered. */
async function openAccountApp(page, path = '/') {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A refused or dropped request logs a console error of the browser's own; those are expected here
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => { if (!localStorage.getItem('scoutProgramBuilder.welcome')) localStorage.setItem('scoutProgramBuilder.welcome', 'done'); });
  await page.goto(path);
  await page.waitForFunction(() => typeof state === 'object' && document.querySelector('#fitStatus')?.textContent !== '—');
  await fontsLoaded(page);
  return errors;
}

/** Makes a change the way typing does: into `state`, then the debounced save. */
async function edit(page, activity) {
  await page.evaluate((a) => { state.rows[0].activity = a; renderDoc(); saveSoon(); }, activity);
  await page.waitForFunction(() => !unsavedHere());
}

module.exports = { API, SESSION, SIGN_IN_LINK, program, mockAccount, openAccountApp, edit };
