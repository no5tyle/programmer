/*
 * The group calendar (the Group plan): a term for the whole group, laid out as a calendar, Monday to Sunday. It fills
 * itself from the term's programs in the group's library (every unit's dated rows and key dates, in the unit's colour)
 * and shows the group's own events, set by those who look after every unit (the owner, admins, and leaders given all
 * the units); everyone else reads it. A program's entries are changed in the program: the calendar follows it.
 *
 * It prints on one A3 sheet (portrait) or two A4 pages (landscape): the A3 sheet is the two A4 halves one above the
 * other, split at the middle week, so it's one layout either way. The API: GET and PUT /groups/{gid}/calendar/{year}-{term}.
 */
'use strict';

const CAL_PAPER_KEY = 'scoutProgramBuilder.calendarPaper';   // 'a4' (two pages) or 'a3' (one sheet)
const CAL_LOOK_MS = 60_000;
const CAL_LAST_KEY = 'scoutProgramBuilder.calendarTerm';   // { gid: { year, term } }: each group's term last opened   // how often an open calendar looks for changes (an ETag: a 304 while there are none)

const cal = {
  gid: null, year: 0, term: 0, data: null, stamp: null, timer: null, busy: false, failed: false,
  paper: (() => { try { return localStorage.getItem(CAL_PAPER_KEY) === 'a3' ? 'a3' : 'a4'; } catch { return 'a4'; } })(),
};
const calOpen = () => document.body.classList.contains('cal-open');
const calKey = () => `${cal.year}-${cal.term}`;
const calIcon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const CAL_ICON = '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M7 14h2M11 14h2M15 14h2M7 17h2M11 17h2"/>';

/** The Programs list's way in: under a group's name, above its units. */
function calendarEntryHTML(g) {
  if (!g || g.id === 'me') return '';
  const on = calOpen() && cal.gid === g.id;
  return `<button type="button" class="dir-cal" data-calendar="${esc(g.id)}"${on ? ' aria-current="true"' : ''}
    title="Every unit's term on one calendar, with the group's own events">${calIcon(CAL_ICON)}<span>Group calendar</span></button>`;
}

/* ------------------------------------------------------------ opening and closing */

/** The group's program open now (one in its library), or null. */
function calOpenProgram(gid) {
  const item = typeof libItem === 'function' ? libItem(library.current) : null;
  if (!item || item.owner !== `group:${gid}`) return null;
  const year = +(item.year ?? state?.term?.year), term = +(item.term ?? state?.term?.term);
  return year && term >= 1 && term <= 4 ? { year, term } : null;
}

/** Called as a program's shown: remembers the term of a group's program, for its calendar to open at. */
function noteCalendarTerm() {
  const item = typeof libItem === 'function' ? libItem(library.current) : null;
  const gid = item?.owner?.startsWith('group:') ? item.owner.slice('group:'.length) : null;
  const t = gid && calOpenProgram(gid);
  if (!t) return;
  let all = {};
  try { all = JSON.parse(localStorage.getItem(CAL_LAST_KEY) || '{}') || {}; } catch { /* none yet */ }
  if (all[gid]?.year === t.year && all[gid]?.term === t.term) return;
  all[gid] = t;
  try { localStorage.setItem(CAL_LAST_KEY, JSON.stringify(all)); } catch { /* this visit only */ }
}

/** The term a group's calendar opens at: that of the group's program opened most recently, else the one that's on. */
function calStartTerm(gid) {
  const open = calOpenProgram(gid);
  if (open) return open;
  try {
    const last = JSON.parse(localStorage.getItem(CAL_LAST_KEY) || '{}')?.[gid];
    if (last && +last.year && +last.term >= 1 && +last.term <= 4) return { year: +last.year, term: +last.term };
  } catch { /* none */ }
  const { shown } = termTabs(regionOf(gid));
  return shown[0] || { year: new Date().getFullYear(), term: 1 };
}

/** Opens the group's calendar, at a term (by default that of the group's program opened most recently). */
async function openCalendar(gid, year, term) {
  const g = myGroups().find((x) => x.id === gid);
  if (!g) return;
  if (!year) ({ year, term } = calStartTerm(gid));
  closePopover();
  if (typeof setFullScreen === 'function' && typeof fullScreen !== 'undefined' && fullScreen) setFullScreen(false);
  Object.assign(cal, { gid, year, term, data: null, stamp: null, failed: false });
  document.body.classList.add('cal-open');
  renderCalendar();
  renderDirectory();
  await loadCalendar();
  clearInterval(cal.timer);
  cal.timer = setInterval(() => { if (!document.hidden && calOpen()) loadCalendar(true); }, CAL_LOOK_MS);
}

function closeCalendar() {
  if (!calOpen()) return;
  clearInterval(cal.timer);
  document.body.classList.remove('cal-open');
  $('#mCal')?.setAttribute('hidden', '');
  renderDirectory();
  if (typeof applyZoom === 'function' && state) applyZoom();
}

/** The calendar from the API (again, after a change elsewhere: `quiet`, and only if it changed). */
async function loadCalendar(quiet = false) {
  const want = calKey(), gid = cal.gid;
  let r;
  try {
    r = await api('GET', `/groups/${encodeURIComponent(gid)}/calendar/${want}`, { headers: quiet && cal.stamp ? { 'If-None-Match': `"${cal.stamp}"` } : {} });
  } catch {
    if (!quiet) { cal.failed = true; renderCalendar(); }
    return;
  }
  if (!calOpen() || cal.gid !== gid || calKey() !== want) return;
  if (r.status === 304) return;
  if (!r.ok) { if (!quiet) { cal.failed = true; renderCalendar(); toast(errorText(r), 'error'); } return; }
  // Changed elsewhere while a box is open here: shown once it's closed
  if (quiet && !$('#modal').hidden) return;
  cal.data = r.json;
  cal.stamp = r.json.stamp;
  cal.failed = false;
  renderCalendar();
}

/* ------------------------------------------------------------ what's on it */

/** The term's dates: the builder's (by the group's state), else from what's on it. */
function calTermDates() {
  const t = termsFor(regionOf(cal.gid)).find((x) => x.year === cal.year && x.term === cal.term);
  if (t?.start && t?.end) return { start: t.start, end: t.end, known: true };
  const days = calItems().flatMap((i) => [i.start, i.end || i.start]).sort();
  return days.length ? { start: days[0], end: days.at(-1), known: false } : null;
}

const calUnits = () => {
  const order = (s) => { const i = Object.keys(SECTIONS).indexOf(s); return i < 0 ? 99 : i; };
  return (cal.data?.units || []).slice().sort((a, b) => order(a.section) - order(b.section) || a.name.localeCompare(b.name));
};
const calUnitColor = (u) => safeHex(u?.color, SECTIONS[u?.section]?.color || '#8e8e93');
const calCalendar = () => cal.data?.calendar || { title: '', showLeaders: false, events: [], hidden: [], notes: '', updatedAt: null };

/**
 * Each unit's leaders and their contacts, for the printout's foot, if it lists them (Title and notes): as each
 * unit's program lists them (none for a unit whose program keeps them off its own printout).
 */
function calLeadersHTML() {
  if (!calCalendar().showLeaders || !cal.data) return '';
  const byUnit = new Map((cal.data.programs || []).map((p) => [p.unit, p.leaders || []]));
  const units = calUnits().filter((u) => byUnit.get(u.id)?.length);
  if (!units.length) return '';
  return `<div class="cal-leaders">${units.map((u) => `<div class="cal-leaders-unit">
    <span class="cal-swatch" style="--c:${esc(calUnitColor(u))}"></span><b>${esc(u.name)}</b>
    ${byUnit.get(u.id).map((l) => `<span class="cal-leader">${esc(l.name)}${l.contact ? ` <span class="cal-contact">${esc(l.contact)}</span>` : ''}</span>`).join('<span class="cal-sep"> · </span>')}
  </div>`).join('')}</div>`;
}
const calCanEdit = () => !!cal.data?.canEdit;
const calTermOver = () => { const t = calTermDates(); return !!(t?.known && t.end < todayISO()); };
const calWritable = () => calCanEdit() && !!cal.data?.plan && !calTermOver();
const calGroupName = () => myGroups().find((g) => g.id === cal.gid)?.name || '';
const calTitle = () => calCalendar().title || `${calGroupName() || 'Group'} calendar`;

/** Everything on it: the programs' entries (less those hidden), and the group's events, each with its days. */
function calItems({ withHidden = false } = {}) {
  if (!cal.data) return [];
  const units = new Map((cal.data.units || []).map((u) => [u.id, u]));
  const hidden = new Set(calCalendar().hidden || []);
  const out = [];
  for (const p of cal.data.programs || []) {
    const u = units.get(p.unit);
    for (const e of [...(p.entries || []), ...(p.dates || [])]) {
      const key = `${p.id}:${e.id}`;
      if (hidden.has(key) && !withHidden) continue;
      out.push({
        kind: e.id.startsWith('date:') ? 'date' : 'entry', key, hidden: hidden.has(key), programId: p.id, opens: p.opens, unit: u,
        start: e.date, end: e.end || '', title: e.activity || (e.noMeeting ? 'No meeting' : 'Meeting'), time: e.time || '', where: e.where || '',
        noMeeting: !!e.noMeeting, color: calUnitColor(u),
      });
    }
  }
  for (const ev of calCalendar().events || []) {
    const forUnits = ev.units === 'all' ? null : ev.units.map((id) => units.get(id)).filter(Boolean);
    out.push({ kind: 'event', key: `event:${ev.id}`, event: ev, start: ev.start, end: ev.end || '', title: ev.title, time: ev.time || '', where: ev.where || '',
      units: forUnits, color: forUnits?.length === 1 ? calUnitColor(forUnits[0]) : null });
  }
  // Longer first (they make the bars along the top), then by time of day, then unit
  const len = (i) => (i.end ? dayDiff(parseDate(i.start), parseDate(i.end)) : 0);
  const mins = (i) => (typeof timesIn === 'function' ? timesIn(i.time)[0] : null) ?? -1;
  const rank = (i) => (i.kind === 'event' ? 0 : 1);
  return out.filter((i) => parseDate(i.start))
    .sort((a, b) => len(b) - len(a) || rank(a) - rank(b) || mins(a) - mins(b) || (a.unit?.name || '').localeCompare(b.unit?.name || '') || a.title.localeCompare(b.title));
}

/** The weeks it covers (Monday to Sunday), each 7 ISO days, with its term week number (or null in the holidays). */
function calWeeks(t) {
  const start = parseDate(t.start), end = parseDate(t.end);
  const first = addDays(start, -((start.getDay() + 6) % 7));
  const out = [];
  for (let d = first, n = 1; d <= end && out.length < 20; d = addDays(d, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => toISO(addDays(d, i)));
    out.push({ days, number: n++ });
  }
  return out;
}

/** A week's number in the term (the week the term starts in is week 1), or null before it starts. */
function calTermWeek(t, monday) {
  if (!t.known) return null;
  const s = parseDate(t.start);
  const first = addDays(s, -((s.getDay() + 6) % 7));
  return Math.round(dayDiff(first, parseDate(monday)) / 7) + 1;
}

/** Public holidays on these days, by the group's state: { iso: name }. */
function calHolidays(weeks) {
  const src = PUBLIC_HOLIDAYS[regionOf(cal.gid)];
  if (!src || !weeks.length) return {};
  const years = new Set(weeks.flatMap((w) => [w.days[0], w.days[6]]).map((d) => +d.slice(0, 4)));
  return Object.assign({}, ...[...years].filter((y) => y <= src.to).map((y) => src.fn(y)));
}

/* ------------------------------------------------------------ the calendar's pages */

const calDayNum = (iso, first) => {
  const d = parseDate(iso);
  return first || d.getDate() === 1 ? `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}` : String(d.getDate());
};

/** One item: a bar across its days in this week, in its unit's colour (a group event in the group's). */
function calItemHTML(i, week, col0) {
  const last = week.days[6];
  const from = i.start < week.days[0] ? week.days[0] : i.start;
  const to = (i.end || i.start) > last ? last : (i.end || i.start);
  const a = week.days.indexOf(from), b = week.days.indexOf(to);
  const cont = i.start < week.days[0], more = (i.end || i.start) > last;
  // A unit's entry starts with the unit; a group event with the units it's for (none for the whole group)
  const who = i.kind === 'event' ? (i.units ? i.units.map((u) => u.name).join(', ') : '') : i.unit?.name || '';
  const cls = ['cal-item', `cal-${i.kind}`, i.noMeeting && 'cal-off', a !== b && 'cal-span', cont && 'cal-cont', more && 'cal-more', i.hidden && 'cal-hidden'].filter(Boolean).join(' ');
  // Its colour, and a light tint of it behind the text (worked out here: the PDF maker can't mix colours)
  const style = `grid-column:${col0 + a} / ${col0 + b + 1}${i.color ? `;--c:${esc(i.color)};--t:${mixWithWhite(i.color, 0.22)}` : ''}`;
  const text = `${who ? `<span class="cal-who">${esc(who)}</span> ` : ''}${i.time && !i.noMeeting ? ` <span class="cal-time">${esc(i.time.replace(/\s*\n\s*/g, '–'))}</span>` : ''}
    <span class="cal-what">${esc(i.title)}</span>${i.where && !i.noMeeting ? `<span class="cal-where"> · ${esc(i.where)}</span>` : ''}`;
  return `<button type="button" class="${cls}" style="${style}" data-cal-item="${esc(i.key)}" title="${esc([who, i.title, i.time, i.where].filter(Boolean).join(' · '))}">${text}</button>`;
}

function calWeekHTML(w, ctx) {
  const { items, holidays, t } = ctx;
  const inWeek = items.filter((i) => i.start <= w.days[6] && (i.end || i.start) >= w.days[0]);
  const bg = w.days.map((d, k) => {
    const cls = ['cal-day', k >= 5 && 'cal-weekend', t.known && (d < t.start || d > t.end) && 'cal-hols', holidays[d] && 'cal-ph'].filter(Boolean).join(' ');
    return `<div class="${cls}"></div>`;
  }).join('');
  const nums = w.days.map((d, k) => `<div class="cal-num" style="grid-column:${k + 1}">${esc(calDayNum(d, k === 0 && w === ctx.firstWeek))}${holidays[d] ? ` <span class="cal-phname">${esc(holidays[d])}</span>` : ''}</div>`).join('');
  const inTerm = !t.known || (w.days[6] >= t.start && w.days[0] <= t.end);
  const label = !inTerm ? 'Hols' : `Wk ${calTermWeek(t, w.days[0]) ?? w.number}`;
  return `<div class="cal-week">
    <div class="cal-wk">${label}</div>
    <div class="cal-wbody"><div class="cal-bg">${bg}</div>
      <div class="cal-grid">${nums}${inWeek.map((i) => calItemHTML(i, w, 1)).join('')}</div></div>
  </div>`;
}

/** The key: each unit in its colour ("no program yet" where it has none), the group's events, the holidays. */
function calKeyHTML(t) {
  const has = new Set((cal.data?.programs || []).map((p) => p.unit));
  const units = calUnits().map((u) => `<span class="cal-key-item${has.has(u.id) ? '' : ' cal-none'}"><span class="cal-swatch" style="--c:${esc(calUnitColor(u))}"></span>${esc(u.name)}${has.has(u.id) ? '' : ' <i>(no program yet)</i>'}</span>`);
  const extra = ['<span class="cal-key-item"><span class="cal-swatch cal-sw-event"></span>Group event</span>',
    '<span class="cal-key-item"><span class="cal-swatch cal-sw-ph"></span>Public holiday</span>'];
  if (t.known) extra.push('<span class="cal-key-item"><span class="cal-swatch cal-sw-hols"></span>School holidays</span>');
  return `<div class="cal-key">${units.join('')}${extra.join('')}</div>`;
}

function calPageHTML(weeks, ctx, n, of) {
  const t = ctx.t;
  const range = `${calDayNum(t.start, true)} – ${calDayNum(t.end, true)} ${t.end.slice(0, 4)}`;
  const notes = calCalendar().notes;
  return `<section class="cal-page" data-page="${n}">
    <header class="cal-head">
      <div><div class="cal-title">${esc(calTitle())}</div><div class="cal-sub">${esc(`Term ${cal.term} ${cal.year}`)} · ${esc(range)}</div></div>
      ${of > 1 ? `<span class="cal-pageno">${n} of ${of}</span>` : ''}
    </header>
    <div class="cal-days"><span></span>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<span>${d}</span>`).join('')}</div>
    <div class="cal-weeks">${weeks.map((w) => calWeekHTML(w, ctx)).join('')}</div>
    <footer class="cal-foot">${calKeyHTML(t)}${calLeadersHTML()}${notes ? `<div class="cal-notes">${esc(notes)}</div>` : ''}</footer>
  </section>`;
}

/** One A3 sheet with every week under one heading, or two A4 pages split at the middle week. */
function calPagesHTML() {
  const t = calTermDates();
  if (!t) return '';
  const weeks = calWeeks(t);
  const ctx = { items: calItems(), holidays: calHolidays(weeks), t, firstWeek: weeks[0] };
  if (cal.paper === 'a3') return calPageHTML(weeks, ctx, 1, 1);
  const half = Math.ceil(weeks.length / 2);
  return calPageHTML(weeks.slice(0, half), ctx, 1, 2) + calPageHTML(weeks.slice(half), { ...ctx, firstWeek: weeks[half] }, 2, 2);
}

/**
 * Fits the calendar on its paper in one size of text, every week the same height: the text steps down (9pt, down to
 * 5pt) until the fullest week fits in a week's share of the page with the least room. A week too full for that even
 * at 5pt (a dozen things on one day) is let be taller instead, the others sharing what's left evenly, rather than
 * being cut off; the text then steps down until each page's weeks fit.
 */
function fitCalendarPages(root) {
  const pages = $$('.cal-page', root);
  const weeks = pages.flatMap((p) => $$('.cal-week', p));
  if (!weeks.length) return;
  const weeksOf = (p) => $$('.cal-week', p);
  const room = (p) => $('.cal-weeks', p).clientHeight;
  const setFs = (fs) => pages.forEach((p) => p.style.setProperty('--cal-fs', `${fs}pt`));
  const step = (fs) => Math.round((fs - 0.25) * 100) / 100;
  weeks.forEach((w) => { w.style.height = ''; });

  // Every week the same height
  const share = () => Math.min(...pages.map((p) => room(p) / Math.max(1, weeksOf(p).length)));
  const fullest = () => Math.max(...weeks.map((w) => w.offsetHeight));
  let fs = 9;
  setFs(fs);
  while (fullest() > share() && fs > 5) setFs(fs = step(fs));
  if (fullest() <= share()) {
    const h = share();
    weeks.forEach((w) => { w.style.height = `${h}px`; });
    pages.forEach((p) => p.classList.remove('cal-overfull', 'cal-uneven'));
    return;
  }

  // Too full for that: each week as tall as it needs, the room left shared evenly
  const fits = () => pages.every((p) => weeksOf(p).reduce((sum, w) => sum + w.offsetHeight, 0) <= room(p));
  setFs(fs = 9);
  while (!fits() && fs > 5) setFs(fs = step(fs));
  for (const p of pages) {
    const ws = weeksOf(p);
    const natural = ws.map((w) => w.offsetHeight);
    const spare = Math.max(0, room(p) - natural.reduce((a, b) => a + b, 0)) / Math.max(1, ws.length);
    ws.forEach((w, i) => { w.style.height = `${natural[i] + spare}px`; });
    p.classList.add('cal-uneven');
    p.classList.toggle('cal-overfull', !fits());
  }
}

/* ------------------------------------------------------------ the screen */

function calTermTabsHTML() {
  const { past, shown, later } = termTabs(regionOf(cal.gid));
  const all = [...past.slice(-4), ...shown, ...later.slice(0, 4)];
  if (!all.some((t) => t.year === cal.year && t.term === cal.term)) all.push({ year: cal.year, term: cal.term });
  return `<label class="cal-term"><span class="sr-only">Term</span><select id="calTerm" aria-label="Term">${all.map((t) => {
    const on = t.year === cal.year && t.term === cal.term;
    return `<option value="${t.year}-${t.term}"${on ? ' selected' : ''}>Term ${t.term} ${t.year}${termOver(t) ? ' (ended)' : ''}</option>`;
  }).join('')}</select></label>`;
}

function calNoteHTML() {
  if (!cal.data) return '';
  if (calCanEdit() && !cal.data.plan) return "<p class=\"cal-note\">Changing the calendar needs the group's Group plan. It can still be opened, printed and exported.</p>";
  if (calTermOver()) return '<p class="cal-note">This term has ended, so its calendar is kept as it was. It can still be printed and exported.</p>';
  if (!calCanEdit()) return "<p class=\"cal-note\">Every unit's program for the term, on one calendar. The group's owner, admins and leaders with every unit add the group's events; a unit's activities change in its program.</p>";
  const hidden = calItems({ withHidden: true }).filter((i) => i.hidden);
  return hidden.length ? `<p class="cal-note">${hidden.length} entr${hidden.length === 1 ? 'y is' : 'ies are'} hidden from the calendar. <button type="button" class="btn-link" data-cal-unhide>Show ${hidden.length === 1 ? 'it' : 'them'} again</button></p>` : '';
}

function renderCalendar() {
  const view = $('#calView');
  if (!view || !calOpen()) return;
  const g = myGroups().find((x) => x.id === cal.gid);
  const edit = calWritable();
  view.innerHTML = `
    <div class="ws-toolbar cal-toolbar">
      <div class="ws-group">
        <span class="cal-heading">${calIcon(CAL_ICON)}<span><b>${esc(g?.name || 'Group')} calendar</b></span></span>
        ${calTermTabsHTML()}
        ${edit ? `<button class="btn btn-outline" type="button" id="calAdd">${calIcon('<path d="M12 5v14M5 12h14"/>')}Add event</button>
          <button class="btn btn-tonal" type="button" id="calSettings" title="The calendar's title, and notes printed at its foot">${calIcon('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/>')}Title and notes</button>` : ''}
      </div>
      <div class="ws-group">
        <div class="seg cal-paper" role="group" aria-label="Paper">
          <button type="button" data-cal-paper="a4" aria-pressed="${cal.paper === 'a4'}" title="Two A4 pages, landscape">2 × A4</button>
          <button type="button" data-cal-paper="a3" aria-pressed="${cal.paper === 'a3'}" title="One A3 sheet, portrait">A3</button>
        </div>
        <button class="btn btn-primary" type="button" id="calExport" aria-haspopup="menu" ${cal.data ? '' : 'disabled'}>${calIcon('<path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/>')}Export</button>
        <button class="icon-btn" type="button" id="calClose" title="Close the calendar" aria-label="Close the calendar">${calIcon('<path d="M6 6l12 12M18 6 6 18"/>')}</button>
      </div>
    </div>
    ${calNoteHTML()}
    <div class="cal-canvas" id="calCanvas">${cal.data ? (calTermDates()
      ? `<div class="cal-paper-wrap" id="calPaperWrap"><div class="cal-sheet ${cal.paper}" id="calSheet">${calPagesHTML()}</div></div>`
      : `<p class="cal-empty">Term ${cal.term} ${cal.year}'s dates aren't known yet, and nothing's on it. Its programs' dates fill it in.</p>`)
      : `<p class="cal-empty" role="status">${cal.failed ? "The calendar couldn't be loaded. Check your connection, then open it again." : '<span class="spinner" aria-hidden="true"></span>Loading the calendar…'}</p>`}</div>`;
  const sheet = $('#calSheet');
  if (sheet) { fitCalendarPages(sheet); scaleCalendar(); }
  if (document.body.classList.contains('mobile')) renderMobileCalendar();
}

/** The pages at the width of the screen. */
function scaleCalendar() {
  const wrap = $('#calPaperWrap'), sheet = $('#calSheet'), canvas = $('#calCanvas');
  if (!wrap || !sheet || !canvas) return;
  sheet.style.transform = 'none';
  const w = sheet.offsetWidth, h = sheet.offsetHeight;
  const k = Math.min(1.4, Math.max(0.3, (canvas.clientWidth - 48) / w));
  sheet.style.transform = `scale(${k})`;
  wrap.style.width = `${w * k}px`;
  wrap.style.height = `${h * k}px`;
}

/** An entry, clicked: what it is, and its program (opened, for one of the person's units), or hidden (editors). */
function openCalItem(anchor, key) {
  const i = calItems({ withHidden: true }).find((x) => x.key === key);
  if (!i) return;
  if (i.kind === 'event') { if (calWritable()) editCalEvent(i.event); else calItemPopover(anchor, i); return; }
  calItemPopover(anchor, i);
}

function calItemPopover(anchor, i) {
  const when = i.end ? rangeText(i.start, i.end) : `${DAY_LONG[parseDate(i.start).getDay()]} ${parseDate(i.start).getDate()} ${MONTH_LONG[parseDate(i.start).getMonth()]}`;
  const who = i.kind === 'event' ? (i.units ? i.units.map((u) => u.name).join(', ') : 'The whole group') : i.unit?.name;
  openPopover(anchor, `
    <div class="pop-title">${esc(i.title)}</div>
    <p class="cal-pop-line">${esc([who, when, i.time, i.where].filter(Boolean).join(' · '))}</p>
    <div class="prog-list">
      ${i.programId && i.opens ? `<button class="prog-open" data-cal-open="${esc(i.programId)}"><b>Open ${esc(i.unit?.name || 'the')} program</b><span>Change it there: the calendar follows</span></button>` : ''}
      ${i.programId && !i.opens ? `<p class="hint">From ${esc(i.unit?.name || 'a unit')}'s program, which its leaders change.</p>` : ''}
      ${i.programId && calWritable() ? `<button class="prog-open" data-cal-hide="${esc(i.key)}"><b>${i.hidden ? 'Show on the calendar' : 'Hide from the calendar'}</b><span>${i.hidden ? 'Back on it, as in its program' : "Say, when it's on as a group event already"}</span></button>` : ''}
    </div>`, { type: 'cal' });
  pop.querySelector('[data-cal-open]')?.addEventListener('click', (e) => { closePopover(); closeCalendar(); openProgram(e.currentTarget.dataset.calOpen); });
  pop.querySelector('[data-cal-hide]')?.addEventListener('click', (e) => {
    const k = e.currentTarget.dataset.calHide;
    closePopover();
    changeCalendar((c) => ({ ...c, hidden: c.hidden.includes(k) ? c.hidden.filter((x) => x !== k) : [...c.hidden, k] }));
  });
}

/* ------------------------------------------------------------ changing it (those with every unit) */

/**
 * A box with a form, as modal() is: resolves { value, read } with the button's value and what `read()` makes of
 * the form (before the box closes), or null. `validate()` keeps it open while the form isn't right.
 */
function calModal({ title, body, buttons, setUp, validate = () => true, read = () => null }) {
  return new Promise((resolve) => {
    const back = $('#modal'); const box = $('.modal', back);
    box.innerHTML = `<h2>${esc(title)}</h2><div class="modal-body">${body}</div>
      <div class="modal-actions">${buttons.map((b, i) => `<button class="btn ${b.cls || 'btn-outline'}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>`;
    back.hidden = false;
    const done = (v) => { back.hidden = true; document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    box.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      const value = buttons[+b.dataset.i].value;
      if (value === 'save' && !validate()) return;
      done(value ? { value, read: read() } : null);
    };
    back.onclick = (e) => { if (e.target === back) done(null); };
    setUp?.();
  });
}

/**
 * Saves a change: `change` turns the calendar as it is into the new one. Changed by someone else meanwhile, the
 * change is made again on theirs, once.
 */
async function changeCalendar(change) {
  if (!calWritable() || cal.busy) return false;
  cal.busy = true;
  const t = calTermDates();
  try {
    let current = calCalendar();
    for (let attempt = 0; attempt < 2; attempt++) {
      const base = { title: current.title || '', showLeaders: !!current.showLeaders, events: current.events || [], hidden: current.hidden || [], notes: current.notes || '' };
      const next = change(base);
      const r = await api('PUT', `/groups/${encodeURIComponent(cal.gid)}/calendar/${calKey()}`, {
        body: { ...next, termEnd: t?.known ? t.end : null, base: current.updatedAt ?? null },
      });
      if (r.ok) {
        cal.data = { ...cal.data, calendar: r.json.calendar };
        cal.stamp = null;
        renderCalendar();
        loadCalendar(true);
        return true;
      }
      if (r.status === 409 && errorCode(r) === 'calendar_changed') {
        current = r.json.calendar || { events: [], hidden: [], updatedAt: null };
        if (cal.data) cal.data = { ...cal.data, calendar: current };
        continue;
      }
      toast(errorText(r), 'error');
      return false;
    }
    toast('The calendar was changed by someone else at the same time. Have another go.', 'error');
    renderCalendar();
    return false;
  } catch {
    toast("The calendar couldn't be saved. Check your connection, then try again.", 'error');
    return false;
  } finally {
    cal.busy = false;
  }
}

/** Adds a group event, or changes one (or deletes it). */
async function editCalEvent(ev = null) {
  const units = calUnits();
  const t = calTermDates();
  const e = ev || { title: '', start: t?.start || '', end: '', time: '', where: '', units: 'all' };
  const all = e.units === 'all';
  const picked = new Set(all ? [] : e.units);
  const done = await calModal({
    title: ev ? 'Group event' : 'Add a group event',
    body: `<div class="cal-form">
      <label class="field"><span>What</span><input id="ceTitle" maxlength="120" value="${esc(e.title)}" placeholder="Group camp, AGM, working bee"></label>
      <div class="cal-form-row">
        <label class="field"><span>Date</span><input id="ceStart" type="date" value="${esc(e.start)}"></label>
        <label class="field"><span>Ends (several days, optional)</span><input id="ceEnd" type="date" value="${esc(e.end)}"></label>
      </div>
      <div class="cal-form-row">
        <label class="field"><span>Time (optional)</span><input id="ceTime" maxlength="60" value="${esc(e.time)}" placeholder="2pm–4pm"></label>
        <label class="field"><span>Where (optional)</span><input id="ceWhere" maxlength="120" value="${esc(e.where)}"></label>
      </div>
      <fieldset class="cal-units"><legend>For</legend>
        <label class="check"><input type="checkbox" id="ceAll"${all ? ' checked' : ''}> The whole group</label>
        ${units.map((u) => `<label class="check"><input type="checkbox" data-ce-unit="${esc(u.id)}"${picked.has(u.id) ? ' checked' : ''}${all ? ' disabled' : ''}><span class="cal-swatch" style="--c:${esc(calUnitColor(u))}"></span>${esc(u.name)}</label>`).join('')}
      </fieldset>
      <p class="cal-form-error" id="ceError" role="alert" hidden></p>
    </div>`,
    buttons: [
      ...(ev ? [{ label: 'Delete', value: 'delete', cls: 'btn-text cal-delete' }] : []),
      { label: 'Cancel', value: null, cls: 'btn-text' },
      { label: ev ? 'Save' : 'Add', value: 'save', cls: 'btn-primary' },
    ],
    validate: () => {
      const title = $('#ceTitle').value.trim(), start = $('#ceStart').value, end = $('#ceEnd').value;
      const unitIds = $$('[data-ce-unit]').filter((x) => x.checked).map((x) => x.dataset.ceUnit);
      const err = !title ? 'Give it a name.' : !start ? 'Choose its date.' : end && end < start ? 'It ends before it starts.'
        : !$('#ceAll').checked && !unitIds.length ? 'Choose who it\'s for: the whole group, or some of its units.' : '';
      $('#ceError').textContent = err;
      $('#ceError').hidden = !err;
      return !err;
    },
    read: () => ({
      title: $('#ceTitle').value.trim(), start: $('#ceStart').value, end: $('#ceEnd').value > $('#ceStart').value ? $('#ceEnd').value : '',
      time: $('#ceTime').value.trim(), where: $('#ceWhere').value.trim(),
      units: $('#ceAll').checked ? 'all' : $$('[data-ce-unit]').filter((x) => x.checked).map((x) => x.dataset.ceUnit),
    }),
    setUp: () => {
      $('#ceAll').onchange = () => $$('[data-ce-unit]').forEach((x) => { x.disabled = $('#ceAll').checked; });
      $('#ceTitle').focus();
    },
  });
  if (!done || !done.value) return;
  if (done.value === 'delete') {
    await changeCalendar((c) => ({ ...c, events: c.events.filter((x) => x.id !== ev.id) }));
    return;
  }
  const next = { id: ev?.id || uid(), ...done.read };
  const ok = await changeCalendar((c) => ({ ...c, events: ev ? c.events.map((x) => (x.id === ev.id ? next : x)) : [...c.events, next] }));
  if (ok) toast(ev ? 'Event saved.' : `${next.title} is on the calendar.`);
}

async function editCalSettings() {
  const c = calCalendar();
  const done = await calModal({
    title: 'Title and notes',
    body: `<div class="cal-form">
      <label class="field"><span>Title</span><input id="csTitle" maxlength="120" value="${esc(c.title || '')}" placeholder="${esc(`${calGroupName() || 'Group'} calendar`)}"></label>
      <label class="check"><input type="checkbox" id="csLeaders"${c.showLeaders ? ' checked' : ''}> Each unit's leaders and their contacts, at its foot</label>
      <p class="hint">As each unit's program lists them: a unit whose program keeps its leaders off its own printout has none here.</p>
      <label class="field"><span>Notes, printed at its foot (optional)</span><textarea id="csNotes" rows="3" maxlength="2000" placeholder="The hall's address, anything for every unit">${esc(c.notes || '')}</textarea></label>
    </div>`,
    buttons: [{ label: 'Cancel', value: null, cls: 'btn-text' }, { label: 'Save', value: 'save', cls: 'btn-primary' }],
    read: () => ({ title: $('#csTitle').value.trim(), showLeaders: $('#csLeaders').checked, notes: $('#csNotes').value.trim() }),
  });
  if (done?.value === 'save') await changeCalendar((x) => ({ ...x, ...done.read }));
}

/* ------------------------------------------------------------ printing and exporting */

/** The pages as printed: untransformed, in a box of their own (off the screen until printed). */
function calPrintCopy() {
  $('#calPrint')?.remove();
  const box = document.createElement('div');
  box.id = 'calPrint';
  box.className = `cal-sheet ${cal.paper}`;
  box.innerHTML = calPagesHTML();
  document.body.appendChild(box);
  fitCalendarPages(box);
  return box;
}

function printCalendar() {
  closePopover();
  if (typeof isIOS !== 'undefined' && isIOS) { calPdf().then((blob) => { if (blob) window.open(URL.createObjectURL(blob), '_blank'); }); return; }
  calPrintCopy();
  const page = $('#pageStyle');
  const was = page.textContent;
  page.textContent = `@page { size: ${cal.paper === 'a3' ? 'A3 portrait' : 'A4 landscape'}; margin: 0; }`;
  document.body.classList.add('cal-printing');
  const after = () => {
    document.body.classList.remove('cal-printing');
    page.textContent = was;
    $('#calPrint')?.remove();
    window.removeEventListener('afterprint', after);
  };
  window.addEventListener('afterprint', after);
  window.print();
  // Browsers that don't say when printing's done: tidied up once the page has the focus again
  setTimeout(() => { if (document.body.classList.contains('cal-printing')) window.addEventListener('focus', after, { once: true }); }, 1000);
}

/** The calendar as a PDF: each half drawn as an image, on two A4 pages or one A3 sheet. */
async function calPdf() {
  try {
    for (const src of PDF_LIBS) await loadScript(src);
  } catch { toast("The PDF maker couldn't be loaded. Check your connection.", 'error'); return null; }
  if (document.fonts?.ready) await document.fonts.ready;
  const box = calPrintCopy();
  box.classList.add('cal-capture');
  try {
    const shots = [];
    for (const page of $$('.cal-page', box)) {
      shots.push(await window.html2canvas(page, {
        scale: 2.5, backgroundColor: '#ffffff', logging: false, useCORS: true,
        async onclone(doc) {
          inlineStyles(doc);
          await Promise.all([...document.fonts].filter((f) => f.status === 'loaded')
            .map((f) => doc.fonts.load(`${f.style} ${f.weight} 16px "${f.family.replace(/"/g, '')}"`).catch(() => null)));
          await doc.fonts.ready;
        },
      }));
    }
    const { jsPDF } = window.jspdf;
    const a3 = cal.paper === 'a3';
    const pdf = new jsPDF({ orientation: a3 ? 'portrait' : 'landscape', unit: 'mm', format: a3 ? 'a3' : 'a4', compress: true });
    pdf.setProperties({ title: `${calTitle()} – Term ${cal.term} ${cal.year}`, creator: 'Scout Program Builder' });
    shots.forEach((c, n) => {
      if (!a3 && n) pdf.addPage();
      pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 297, a3 ? 420 : 210);
    });
    return pdf.output('blob');
  } finally {
    box.remove();
  }
}

const calFileName = () => `${calTitle()} Term ${cal.term} ${cal.year}`.replace(/[\\/:*?"<>|]+/g, '').trim();

async function downloadCalendarPdf() {
  toast('Making the PDF…');
  const blob = await calPdf();
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${calFileName()}.pdf`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Everything on it as a calendar file (.ics): each unit's entries, and the group's events. */
function calIcs() {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const at = (d, mins) => `${ymd(d)}T${pad(Math.floor(mins / 60) % 24)}${pad(mins % 60)}00`;
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Scout Program Builder//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(`${calTitle()} – Term ${cal.term} ${cal.year}`)}`];
  let count = 0;
  for (const i of calItems()) {
    const start = parseDate(i.start);
    const end = parseDate(i.end) || start;
    const [s, e] = i.noMeeting ? [null, null] : timesIn(i.time);
    const who = i.kind === 'event' ? (i.units ? i.units.map((u) => u.name).join(', ') : '') : i.unit?.name || '';
    lines.push('BEGIN:VEVENT', `UID:${icsText(`${cal.gid}-${calKey()}-${i.key}`)}@scout-program-builder`, `DTSTAMP:${stamp}`);
    if (s != null) {
      let finish = e != null && (e > s || end > start) ? e : s + 120, finishDay = end;
      if (finish >= 24 * 60) { finishDay = addDays(finishDay, 1); finish -= 24 * 60; }
      lines.push(`DTSTART:${at(start, s)}`, `DTEND:${at(finishDay, finish)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${ymd(start)}`, `DTEND;VALUE=DATE:${ymd(addDays(end, 1))}`);
    }
    lines.push(`SUMMARY:${icsText(who ? `${who}: ${i.title}` : i.title)}`);
    if (i.where && !i.noMeeting) lines.push(`LOCATION:${icsText(i.where)}`);
    if (i.noMeeting) lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
    count++;
  }
  lines.push('END:VCALENDAR');
  if (!count) { toast("There's nothing on this term's calendar yet.", 'error'); return; }
  downloadFile(`${calFileName()}.ics`, lines.map(icsFold).join('\r\n') + '\r\n', 'text/calendar');
  toast(`Calendar file with ${count} event${count === 1 ? '' : 's'} saved.`);
}

function openCalExport(anchor) {
  openPopover(anchor, `
    <div class="pop-title">Export the calendar</div>
    <div class="menu">
      <button data-cal-export="print">${calIcon('<path d="M7 9V3h10v6M7 17H4v-7h16v7h-3"/><path d="M7 14h10v7H7z"/>')}Print</button>
      <button data-cal-export="pdf">${calIcon('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/>')}Save as PDF</button>
      <button data-cal-export="ics">${calIcon(CAL_ICON)}Calendar file (.ics)</button>
    </div>
    <p class="hint">${cal.paper === 'a3' ? 'On one A3 sheet, portrait.' : 'On two A4 pages, landscape.'} Choose the paper beside Export.</p>`, { type: 'cal-export' });
  pop.querySelectorAll('[data-cal-export]').forEach((b) => {
    b.onclick = () => {
      closePopover();
      ({ print: printCalendar, pdf: downloadCalendarPdf, ics: calIcs })[b.dataset.calExport]();
    };
  });
}

/* ------------------------------------------------------------ on a phone: week by week */

function renderMobileCalendar() {
  let box = $('#mCal');
  if (!box) {
    box = document.createElement('div');
    box.id = 'mCal';
    box.className = 'm-cal';
    document.body.appendChild(box);
    box.addEventListener('click', calClick);
  }
  box.hidden = !calOpen();
  if (!calOpen()) return;
  const t = cal.data && calTermDates();
  const items = cal.data ? calItems() : [];
  const holidays = t ? calHolidays(calWeeks(t)) : {};
  const weeks = t ? calWeeks(t) : [];
  const day = (iso) => {
    const on = items.filter((i) => i.start <= iso && (i.end || i.start) >= iso);
    if (!on.length && !holidays[iso]) return '';
    const d = parseDate(iso);
    return `<div class="m-cal-day"><div class="m-cal-date">${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}${holidays[iso] ? ` <span class="cal-phname">${esc(holidays[iso])}</span>` : ''}</div>
      ${on.map((i) => `<button type="button" class="m-cal-item${i.noMeeting ? ' cal-off' : ''}${i.kind === 'event' ? ' cal-event' : ''}" data-cal-item="${esc(i.key)}"${i.color ? ` style="--c:${esc(i.color)};--t:${mixWithWhite(i.color, 0.22)}"` : ''}>
        ${i.kind === 'event' && !i.units ? '' : `<span class="cal-who">${esc(i.kind === 'event' ? i.units.map((u) => u.name).join(', ') : i.unit?.name || '')}</span>`}
        <span class="cal-what">${esc(i.title)}</span>${[i.time, i.where].filter(Boolean).length && !i.noMeeting ? `<span class="cal-where">${esc([i.time, i.where].filter(Boolean).join(' · '))}</span>` : ''}</button>`).join('')}</div>`;
  };
  box.innerHTML = `
    <header class="m-top m-cal-top">
      <button class="m-icon" type="button" id="mCalBack" aria-label="Back to the program"><svg viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></svg></button>
      <div class="m-title m-cal-title"><span class="m-title-main">${esc(calGroupName() || 'Group')} calendar</span><span class="m-title-sub">Term ${cal.term} ${cal.year}</span></div>
      ${calWritable() ? '<button class="m-icon" type="button" id="mCalAdd" aria-label="Add a group event"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>' : ''}
    </header>
    <div class="m-cal-term">${calTermTabsHTML().replace('id="calTerm"', 'id="mCalTerm"')}</div>
    <main class="m-cal-list">${!cal.data ? (cal.failed ? '<p class="cal-empty">The calendar couldn\'t be loaded.</p>' : '<qs-loading class="m-cal-loading" layout="lines" rows="8" bare label="Loading the calendar…"></qs-loading>')
      : !t ? '<p class="cal-empty">Nothing on it yet.</p>'
      : weeks.map((w) => {
        const days = w.days.map(day).join('');
        const inTerm = !t.known || (w.days[6] >= t.start && w.days[0] <= t.end);
        const n = calTermWeek(t, w.days[0]) ?? w.number;
        return `<section class="m-cal-week"><h3>${inTerm ? `Week ${n}` : 'Holidays'} <span>${esc(rangeText(w.days[0], w.days[6]))}</span></h3>${days || '<p class="hint">Nothing on.</p>'}</section>`;
      }).join('')}
      ${cal.data ? calKeyHTML(t || { known: false }) + calLeadersHTML() : ''}
    </main>`;
  $('#mCalBack', box).onclick = closeCalendar;
  const add = $('#mCalAdd', box);
  if (add) add.onclick = () => editCalEvent();
  $('#mCalTerm', box).onchange = (e) => { const [y, tm] = e.target.value.split('-').map(Number); openCalendar(cal.gid, y, tm); };
}

/* ------------------------------------------------------------ wiring */

function calClick(e) {
  const item = e.target.closest('[data-cal-item]');
  if (item) { openCalItem(item, item.dataset.calItem); return; }
  if (e.target.closest('#calClose')) { closeCalendar(); return; }
  if (e.target.closest('#calAdd')) { editCalEvent(); return; }
  if (e.target.closest('#calSettings')) { editCalSettings(); return; }
  const exp = e.target.closest('#calExport');
  if (exp) { openCalExport(exp); return; }
  if (e.target.closest('[data-cal-unhide]')) { changeCalendar((c) => ({ ...c, hidden: [] })); return; }
  const paper = e.target.closest('[data-cal-paper]');
  if (paper) {
    cal.paper = paper.dataset.calPaper;
    try { localStorage.setItem(CAL_PAPER_KEY, cal.paper); } catch { /* this visit only */ }
    renderCalendar();
  }
}

function initCalendar() {
  const view = $('#calView');
  if (!view) return;
  view.addEventListener('click', calClick);
  view.addEventListener('change', (e) => {
    if (e.target.id !== 'calTerm') return;
    const [y, t] = e.target.value.split('-').map(Number);
    openCalendar(cal.gid, y, t);
  });
  window.addEventListener('resize', () => { if (calOpen()) scaleCalendar(); });
  // Back from another tab: changes made meanwhile
  document.addEventListener('visibilitychange', () => { if (!document.hidden && calOpen() && cal.data) loadCalendar(true); });
}
