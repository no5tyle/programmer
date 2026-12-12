/*
 * Phone and tablet view. Editing happens in a compact week list and full-screen forms; the real
 * printed sheet is kept laid out off-screen and shown by Preview. Uses the same state, saving
 * and rendering as the desktop editor (js/app.js), and reuses its settings controls.
 */
'use strict';

const VIEW_KEY = 'scoutProgramBuilder.view';   // 'auto' | 'desktop' | 'mobile'
const smallScreen = window.matchMedia('(max-width: 1099px), (pointer: coarse) and (max-width: 1400px)');
const panelStack = [];

function viewPref() { try { return localStorage.getItem(VIEW_KEY) || 'auto'; } catch { return 'auto'; } }
function isMobileView() { const p = viewPref(); return p === 'mobile' || (p === 'auto' && smallScreen.matches); }
function setViewPref(v) {
  try { localStorage.setItem(VIEW_KEY, v); } catch { /* per-session only */ }
  applyView();
}

function applyView() {
  const mobile = isMobileView();
  document.body.classList.toggle('mobile', mobile);
  if (!mobile) { closeAllPanels(); document.body.classList.remove('m-preview'); }
  closePopover(); hideHandle();
  renderMobile();
  fit();
  // The group calendar, open: as pages on a big screen, week by week on a phone (js/calendar.js)
  if (typeof calOpen === 'function' && calOpen()) { renderCalendar(); if (!mobile) $('#mCal')?.setAttribute('hidden', ''); }
}

/* ---------------------------------------------------------------- main list */

function shortDate(r) {
  if (r.dateLabel) return r.dateLabel;
  const d = parseDate(r.date);
  if (!d) return 'No date';
  let txt = `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
  const e = parseDate(r.endDate);
  if (e && r.endDate !== r.date) txt += ` – ${DAY_SHORT[e.getDay()]} ${e.getDate()}`;
  return txt;
}

function rowMeta(r) {
  if (r.noMeeting) return '';
  const ch = state.challenges.find((c) => c.id === r.challenge);
  const visible = (k) => state.columns.find((c) => c.key === k)?.visible;
  const bits = [];
  // The patrol's colour on its own reads as nothing: named with its column (Patrol, or the group's own word)
  const patrolLabel = state.columns.find((c) => c.key === 'patrol')?.label || 'Patrol';
  if (r.patrol && visible('patrol')) bits.push(`<span><span class="m-lab">${esc(patrolLabel)}</span> ${patrolHTML(r.patrol)}</span>`);
  if (r.leader && visible('leader')) bits.push(`<span>${esc(r.leader)}</span>`);
  if (r.where && visible('where')) bits.push(`<span>${esc(r.where)}</span>`);
  if (r.cost && r.cost !== '-' && visible('cost')) bits.push(`<span>${esc(r.cost)}</span>`);
  // The Challenge Area's icon alone means nothing to most leaders: named beside it, on a line of its own
  return `${bits.join('')}${ch ? `<span class="m-chal">${challengeIconOnly(ch)}${esc(ch.label)}</span>` : ''}`;
}

function rowItem(r) {
  if (r.emptyWeek) {
    const ws = parseDate(r.date);
    return `<button class="m-row m-empty-week" data-week="${esc(r.date)}">
    <span class="m-when"><b>${esc(weekRangeText(ws))}</b></span>
    <span class="m-what"><span class="m-act"><i>No activities yet</i></span><small class="m-meta m-add-hint">+ Add an activity</small></span>
  </button>`;
  }
  const cat = state.categories.find((c) => c.id === r.category);
  const time = r.noMeeting ? '' : (r.time || '').split('\n')[0];
  const meta = rowMeta(r);
  return `<button class="m-row ${r.noMeeting ? 'off' : ''}" data-id="${esc(r.id)}" ${cat && !r.noMeeting ? `style="--cat:${esc(safeHex(cat.color, '#eeeeee'))}"` : ''}>
    <span class="m-when"><b>${esc(shortDate(r))}</b>${time ? `<small>${esc(time)}</small>` : ''}</span>
    <span class="m-what"><span class="m-act">${r.activity ? esc(r.activity) : '<i>Add activity</i>'}</span>${meta ? `<small class="m-meta">${meta}</small>` : ''}</span>
    <svg class="m-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
  </button>`;
}

function renderMobile() {
  if (!document.body.classList.contains('mobile')) return;
  if (!library.current) {
    // No program open: the list offers to start one, as the computer's page does
    $('#mTitleMain').textContent = 'Programs';
    $('#mTitleSub').textContent = 'Tap to open one';
    $('#mList').innerHTML = `<section class="empty-state m-empty">${emptyStateHTML()}</section>`;
    return;
  }
  $('#mTitleMain').textContent = titleText() || 'Untitled program';
  $('#mTitleSub').textContent = state.branding.groupName.trim() || 'Tap to switch program';
  const groups = weekGroups();
  $('#mList').innerHTML = state.rows.length
    ? groups.map((g) => `
      <section class="m-week">
        <div class="m-wk">${esc(typeof g.key === 'number' ? `${state.options.weekPrefix || ''}${g.key}`.trim() : (state.options.holidayLabel || '–'))}
          ${g.rows[0].emptyWeek ? '' : `<button class="m-wk-add" data-week="${toISO(rowWeekStart(g.rows[0]))}" aria-label="Add an activity to this week" title="Add an activity on any day of this week"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>`}</div>
        <div class="m-rows">${g.rows.map(rowItem).join('')}</div>
      </section>`).join('')
    : `<div class="m-empty"><p>No activities yet.</p><button class="btn btn-primary" id="mGenerate">Generate meeting dates</button>
        <p><button class="link-btn" id="mExample">Or fill in example activities to start from</button></p></div>`;
  $('#mGenerate')?.addEventListener('click', generateDates);
  $('#mExample')?.addEventListener('click', () => fillExampleActivities());
  const status = $('#fitStatus');
  $('#mFit').textContent = status.textContent;
  $('#mFit').className = status.className;
  // Keep an open editor in step (e.g. after Undo).
  panelStack.forEach((p) => p.refresh?.());
}

/* ---------------------------------------------------------------- panels */

function openPanel({ title, build, onClose, cls = '' }) {
  const host = $('#mPanels');
  host.hidden = false;
  panelStack.forEach((p) => { p.el.hidden = true; });
  const el = document.createElement('section');
  el.className = `m-panel ${cls}`;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', title);
  el.innerHTML = `
    <header class="m-panel-head">
      <button class="m-head-btn" data-panel-back aria-label="${panelStack.length ? 'Back' : 'Close'}">
        <svg viewBox="0 0 24 24">${panelStack.length ? '<path d="m15 6-6 6 6 6"/>' : '<path d="M6 6l12 12M18 6 6 18"/>'}</svg>
      </button>
      <h2>${esc(title)}</h2>
      <button class="m-head-btn m-done" data-panel-done>Done</button>
    </header>
    <div class="m-panel-body"></div>`;
  host.appendChild(el);
  const entry = { el, onClose, body: el.querySelector('.m-panel-body') };
  panelStack.push(entry);
  el.querySelector('[data-panel-back]').onclick = () => closePanel();
  el.querySelector('[data-panel-done]').onclick = () => closeAllPanels();
  build(entry.body, entry);
  return entry;
}

function closePanel() {
  closePopover();
  const entry = panelStack.pop();
  if (!entry) return;
  entry.onClose?.();
  entry.el.remove();
  const top = panelStack[panelStack.length - 1];
  if (top) { top.el.hidden = false; top.refresh?.(); }
  else $('#mPanels').hidden = true;
  renderMobile();
}
function closeAllPanels() { while (panelStack.length) closePanel(); }

/* ---------------------------------------------------------------- menu & settings */

function openMenu() {
  openPanel({
    title: 'Menu',
    build(body) {
      const cards = $$('#sidebar details.card');
      const item = (attr, icon, label, sub = '') => `<button class="m-item" ${attr}><span class="card-icon">${icon}</span><span class="m-item-text">${label}${sub ? `<small>${sub}</small>` : ''}</span><svg class="m-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></button>`;
      const cardItem = (c, i) => item(`data-card="${i}"`, c.querySelector('.card-icon').innerHTML, esc(c.querySelector('summary').textContent.trim()));
      body.innerHTML = `
        <div class="m-group">
          ${item('data-m="programs"', '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>', 'Programs', !accountsOn() ? `${library.items.length} saved in this browser` : signedIn() ? `${library.items.length} in your account` : 'One on this phone. Sign in to save it to your account')}
          ${item('data-m="new"', '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>', 'New program')}
          ${item('data-m="open"', '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>', 'Open a file', 'A program file you saved, or a spreadsheet of activities')}
          ${item('data-m="generate"', '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>', 'Generate meeting dates')}
          ${typeof unpublishedChanges === 'function' && unpublishedChanges() ? item('data-m="publish"', '<svg viewBox="0 0 24 24"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M5 20h14"/></svg>', 'Publish changes', 'Families see the program as last published') : ''}
          ${accountsOn() && signedIn() ? item('data-m="history"', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>', 'History', 'Earlier versions of this program') : ''}
          ${undoStack.length ? item('data-m="undo"', '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>', 'Undo last change') : ''}
        </div>
        <div class="m-group-label">Settings</div>
        <div class="m-group">
          ${cards.map((c, i) => [c, i]).filter(([c]) => !c.closest('.more-settings')).map(([c, i]) => cardItem(c, i)).join('')}
        </div>
        <div class="m-group-label">More settings</div>
        <div class="m-group">
          ${cards.map((c, i) => [c, i]).filter(([c]) => c.closest('.more-settings')).map(([c, i]) => cardItem(c, i)).join('')}
        </div>
        ${accountsOn() ? `<div class="m-group">
          ${signedIn()
    ? item('data-m="account"', '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>', 'Account', `${esc(session.email)} · account.qstored.org`)
      + item('data-m="signout"', '<svg viewBox="0 0 24 24"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h9"/></svg>', 'Sign out')
    : item('data-m="signin"', '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>', 'Sign in', 'Save your programs to your account, to use on any device')}
        </div>` : ''}
        <div class="m-group">
          ${item('data-m="help"', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>', 'Help', 'How do I…? Answers to everyday questions')}
          ${item('data-m="tour"', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01"/></svg>', 'Take the tour', 'A quick look around')}
          ${item('data-m="desktop"', '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>', 'Use the desktop editor', 'Edit on the sheet itself')}
        </div>
        <p class="hint m-note">${!accountsOn() ? 'Programs are saved on this phone only. To keep a copy or move to another device, use Share, then Full program file.'
    : signedIn() ? 'Your programs save to your account as you work, and on this phone when there\'s no signal.'
      : 'Your program is saved on this phone only. Sign in to save it to your account and use it on any device.'}</p>`;
      body.onclick = (e) => {
        const b = e.target.closest('[data-m], [data-card]');
        if (!b) return;
        if (b.dataset.card !== undefined) { openSettings(cards[+b.dataset.card]); return; }
        const m = b.dataset.m;
        if (m === 'programs') { closeAllPanels(); openProgramsMenu($('#mTitle')); }
        if (m === 'new') { closeAllPanels(); newProgram(); }
        if (m === 'open') { closeAllPanels(); importJson(); }
        if (m === 'generate') { closeAllPanels(); generateDates(); }
        if (m === 'undo') { undo(); closeAllPanels(); }
        if (m === 'history') { closeAllPanels(); openHistoryBox(); }
        if (m === 'publish') { closeAllPanels(); publishCurrent(); }
        if (m === 'tour') { closeAllPanels(); startTour(); }
        if (m === 'help') { closeAllPanels(); openHelp(); }
        if (m === 'signin') { closeAllPanels(); openSignIn(); }
        if (m === 'account') { closeAllPanels(); openQstoredAccount(); }
        if (m === 'signout') { closeAllPanels(); signOut(); }
        if (m === 'desktop') { closeAllPanels(); setViewPref('desktop'); }
      };
    },
  });
}

/** Show one of the sidebar's settings sections on its own screen (the same controls, moved). */
function openSettings(card) {
  const content = card.querySelector('.card-body');
  const spot = document.createComment('settings');
  openPanel({
    title: card.querySelector('summary').textContent.trim(),
    cls: 'm-settings-panel',
    build(body) {
      body.classList.add('m-settings');
      content.replaceWith(spot);
      body.appendChild(content);
      syncInputs();
    },
    onClose() { spot.replaceWith(content); },
  });
}

/* ---------------------------------------------------------------- activity editor */

const FIELD_LABELS = { time: 'Time', activity: 'Activity', description: 'Description', uniform: 'Uniform', forms: 'Forms',
  where: 'Where', patrol: 'Patrol', leader: 'Leader', cost: 'Cost', challenge: 'Challenge area', notes: 'Notes' };

function chips(name, options, current, extra = '') {
  return `<div class="m-chips" data-chips="${name}">${options.map((o) => `<button class="m-chip ${o.value === current ? 'on' : ''}" data-v="${esc(o.value)}">${o.html}</button>`).join('')}${extra}</div>`;
}

/** How a night at one of the group's spaces stands, for the phone's editor. */
function whereHintHTML(r) {
  const st = nightStatus(r);
  return st ? `<span class="night ${st.status}${st.warn ? ' warn' : ''}">${esc(st.label)}</span> ${esc(st.title)}` : '';
}
/** Brings the open editor's Where status up to date (the API says, as each save is answered), without redrawing it. */
function refreshWhereHint() {
  document.querySelectorAll('[data-style-field="where"][data-row]').forEach((f) => {
    const r = rowById(f.dataset.row);
    const hint = f.querySelector('[data-where-hint]');
    if (r && hint) hint.innerHTML = whereHintHTML(r);
  });
}

function openEditor(id) {
  pushHistory();
  openPanel({
    title: 'Activity',
    cls: 'm-editor',
    build(body, entry) {
      const draw = () => {
        const r = rowById(id);
        if (!r) { closePanel(); return; }
        entry.el.querySelector('h2').textContent = r.noMeeting ? 'Week off' : 'Activity';
        body.innerHTML = editorHTML(r);
      };
      entry.refresh = draw;
      draw();
      wireEditor(body, id, draw);
    },
    onClose() { sortRows(); save(); renderDoc(); },
  });
}

function editorHTML(r) {
  const ws = rowWeekStart(r);
  const days = ws ? Array.from({ length: 7 }, (_, i) => addDays(ws, i)) : [];
  const wk = ws ? weekOf(toISO(ws)) ?? weekOf(toISO(addDays(ws, 6))) : null;
  const label = (k) => state.columns.find((c) => c.key === k)?.label || FIELD_LABELS[k];
  const cols = state.columns.filter((c) => c.visible && !['week', 'date'].includes(c.key)).map((c) => c.key);
  // With the Time column hidden, the time is shown with the date: still set here
  if (!cols.includes('time') && !r.noMeeting) cols.unshift('time');
  // With the Where column hidden, still set here: for families' calendars, the group calendar and the group's spaces
  if (!cols.includes('where') && !r.noMeeting) cols.push('where');
  const datalists = { forms: ['-', 'C2G', 'MyScout', 'Event form'] };

  // "Aa" beside a picked field's name brings up its style toolbar (bold, italic, colour)
  const aa = (k, text) => `<span class="m-label">${text}<button type="button" class="m-style" data-style-cell="${k}" aria-label="Style ${esc(label(k) || k)}" title="Bold, italic, colour and alignment for this">Aa</button></span>`;
  const field = (k) => {
    const v = r[k] || '';
    if (k === 'patrol') {
      const opts = state.patrols.filter((p) => p.name).map((p) => ({ value: p.name, html: `<span class="dot" style="background:${esc(p.color)}"></span>${esc(p.name)}` }));
      return `<div class="m-field" data-style-field="patrol">${aa('patrol', esc(label(k)))}${chips('patrol', [...opts, { value: '', html: 'None' }], v)}</div>`;
    }
    if (k === 'leader' || k === 'uniform') {
      const cfg = PICKERS[k];
      const { section, others } = cfg.choices();
      const opts = [...section, ...others].map((n) => ({ value: n, html: esc(n) }));
      const isOther = v && !section.includes(v) && !others.includes(v);
      return `<div class="m-field" data-style-field="${k}">${aa(k, esc(label(k)))}${chips(k, [...opts, { value: '', html: 'None' }], v)}
        <input type="text" data-f="${k}" class="m-other" placeholder="${esc(cfg.otherLabel)}, ${esc(cfg.placeholder)}" value="${isOther ? esc(v) : ''}"></div>`;
    }
    if (k === 'where') {
      // The group's spaces (booked for the night), places used in this program, or anywhere else
      const spaces = typeof spacesFor === 'function' ? spacesFor() : [];
      const places = wherePlaces(spaces);
      const cur = r.space && spaces.some((x) => x.id === r.space) ? `space:${r.space}` : v;
      const opts = [...spaces.map((x) => ({ value: `space:${x.id}`, html: `<span class="dot place"></span>${esc(x.name)}` })), ...places.map((n) => ({ value: n, html: esc(n) }))];
      const isOther = v && !r.space && !places.includes(v);
      return `<div class="m-field" data-style-field="where" data-row="${esc(r.id)}">${aa('where', esc(label(k)))}${chips('where', [...opts, { value: '', html: 'None' }], cur)}
        <p class="hint" data-where-hint>${whereHintHTML(r)}</p>${whereShown() ? '' : '<p class="hint">Not printed (the Where column is hidden), but on the family page and in families\' calendars.</p>'}
        <input type="text" data-f="where" class="m-other" placeholder="Somewhere else, e.g. The oval" value="${isOther ? esc(v) : ''}"></div>`;
    }
    if (k === 'challenge') {
      const opts = state.challenges.map((c) => ({ value: c.id, html: `${challengeIconOnly(c)}${esc(c.label)}` }));
      return `<div class="m-field"><span>${esc(label(k))}</span>${chips('challenge', [...opts, { value: '', html: 'None' }], v)}</div>`;
    }
    if (k === 'time') {
      // Quick choices, the phone's own time pickers, and the text shown (which can be typed over)
      const meet = defaultTimeText();
      const [st, en] = timesIn(v);
      const opts = [...(meet ? [{ value: meet, html: 'Meeting night' }] : []), { value: 'TBA', html: 'TBA' }, { value: '', html: 'No time' }];
      return `<div class="m-field m-time" data-style-field="time">${aa('time', esc(label(k)))}${chips('time', opts, v)}
        <div class="m-two">
          <label class="m-field"><span>Starts</span><input type="time" step="300" data-tm="start" value="${hhmm(st)}" data-prev="${hhmm(st)}"></label>
          <label class="m-field"><span>Finishes</span><input type="time" step="300" data-tm="end" value="${hhmm(en)}"></label>
        </div>
        <label class="m-field"><span>Shown as, or type anything</span><textarea data-f="time" rows="2" placeholder="e.g. Pick up 9 AM">${esc(v)}</textarea></label></div>`;
    }
    if (['activity', 'description', 'notes', 'cost'].includes(k)) return richField(k, label(k), r);
    const list = datalists[k] ? `<datalist id="dl-${k}">${datalists[k].map((x) => `<option value="${esc(x)}">`).join('')}</datalist>` : '';
    return `<label class="m-field"><span>${esc(label(k))}</span><input type="text" data-f="${k}" value="${esc(v)}" ${list ? `list="dl-${k}"` : ''}>${list}</label>`;
  };

  const up = movePlan(r.id, -1), down = movePlan(r.id, 1);
  // A formattable text field (js/rich.js): its toolbar hovers above it while it's being edited
  function richField(k, text, row, ph = '') {
    const tall = k === 'description' || k === 'notes';
    return `<div class="m-field"><span id="mf-${k}">${esc(text)}</span><div class="m-rich ${tall ? 'tall' : ''}" contenteditable="true" data-rich data-f="${k}" data-row="${esc(row.id)}" style="text-align:${safeAlign(typedCellAlign(row.id, k))}" role="textbox" aria-multiline="true" aria-labelledby="mf-${k}" spellcheck="true"${ph ? ` data-ph="${esc(ph)}"` : ''}>${richHTML(row, k)}</div></div>`;
  }
  return `
    <div class="m-card">
      ${ws ? `<div class="m-field" data-style-field="week">${aa('week', `<span>Week: <b>${esc(weekName(ws))}</b></span>`)}</div>` : ''}
      <div class="m-field" data-style-field="date">${aa('date', 'Day')}
        ${days.length ? `<div class="days">${days.map((d) => `<button class="day ${toISO(d) === r.date ? 'on' : ''}" data-day="${toISO(d)}"><b>${DAY_SHORT[d.getDay()]}</b><span>${d.getDate()}</span></button>`).join('')}</div>` : ''}
      </div>
      <div class="m-two">
        <label class="m-field"><span>Date</span><input type="date" data-f="date" value="${esc(r.date)}"></label>
        <label class="m-field"><span>Ends (optional)</span><input type="date" data-f="endDate" value="${esc(r.endDate)}"></label>
      </div>
      <label class="m-field"><span>Custom date text (optional)</span><input type="text" data-f="dateLabel" value="${esc(r.dateLabel)}" placeholder="e.g. Sat or Sun 7 or 8 Nov"></label>
      <label class="m-switch"><input type="checkbox" data-f="noMeeting" ${r.noMeeting ? 'checked' : ''}><span>No meeting this week</span></label>
    </div>
    ${r.noMeeting
    ? `<div class="m-card">${richField('activity', 'Text shown', r, `No ${state.branding.sectionName || 'meeting'} – Public holiday`)}</div>`
    : `<div class="m-card">${cols.map(field).join('')}</div>
      <p class="hint m-note m-privacy">${esc(PRIVACY_NOTE)}</p>
      <div class="m-card m-notes">
        <label class="m-field"><span>Leaders' notes</span><textarea data-f="leaderNotes" rows="4" placeholder="Planning for the leaders: who's bringing what, the plan for the night">${esc(r.leaderNotes || '')}</textarea></label>
        <p class="hint">Only leaders see these: not printed, and not on the family page or calendar.</p>
        <label class="m-field"><span>Details for families</span><textarea data-f="details" rows="6" placeholder="More for families: what to bring, where to meet, how it'll run">${esc(r.details || '')}</textarea></label>
        <p class="hint">On the family page and in the calendar for families. Not printed.</p>
      </div>
      <div class="m-card"><div class="m-field"><span>Highlight</span>
        ${chips('category', [...state.categories.map((c) => ({ value: c.id, html: `<span class="dot" style="background:${esc(safeHex(c.color, '#eeeeee'))}"></span>${esc(c.label)}` })), { value: '', html: 'None' }], r.category)}
      </div>
</div>`}
    <div class="m-actions">
      <button class="btn btn-outline" data-act="add">Add another activity this week</button>
      <div class="m-two">
        <button class="btn btn-outline" data-act="up" ${up ? '' : 'disabled'}>${up ? `Move to ${esc(up.name)}` : 'Move up a week'}</button>
        <button class="btn btn-outline" data-act="down" ${down ? '' : 'disabled'}>${down ? `Move to ${esc(down.name)}` : 'Move down a week'}</button>
      </div>
      <div class="m-two">
        <button class="btn btn-outline" data-act="dup">Duplicate</button>
        <button class="btn btn-outline danger" data-act="del">Delete</button>
      </div>
    </div>`;
}

/** Attached once per editor; looks the row up each time so redraws never double up. */
function wireEditor(body, id, draw) {
  body.addEventListener('input', (e) => {
    // The time pickers write the time text; the text, typed over, moves the pickers to its times
    const tm = e.target.closest('[data-tm]');
    const row = rowById(id);
    if (tm && row) {
      const start = body.querySelector('[data-tm="start"]'), end = body.querySelector('[data-tm="end"]');
      const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
      // A later or earlier start keeps the length the same (data-prev is the start before this change)
      const prev = start.dataset.prev;
      if (tm === start && prev && start.value && end.value) end.value = hhmm(toMin(end.value) + toMin(start.value) - toMin(prev));
      if (!start.value) end.value = '';
      start.dataset.prev = start.value;
      row.time = timeTextFor(start.value, end.value);
      body.querySelector('[data-f="time"]').value = row.time;
      body.querySelectorAll('[data-chips="time"] .m-chip').forEach((c) => c.classList.toggle('on', c.dataset.v === row.time));
      saveSoon(); return;
    }
    if (e.target.dataset.f === 'time' && row) {
      const [st, en] = timesIn(e.target.value);
      const start = body.querySelector('[data-tm="start"]');
      start.value = hhmm(st); start.dataset.prev = start.value;
      body.querySelector('[data-tm="end"]').value = hhmm(en);
    }
    const el = e.target.closest('[data-f]');
    const r = rowById(id);
    if (!el || !r) return;
    const f = el.dataset.f;
    if (f === 'noMeeting') {
      r.noMeeting = el.checked; r.autoHoliday = false;
      if (r.noMeeting && !r.activity.trim()) r.activity = `No ${state.branding.sectionName || 'meeting'} this week`;
      saveSoon(); draw(); return;
    }
    if (el.isContentEditable) readRichField(r, f, el);
    else r[f] = el.value;
    if (f === 'where') r.space = '';   // typed: a place by name, not one of the group's spaces
    r.autoHoliday = false;
    if (f === 'time') body.querySelectorAll('[data-chips="time"] .m-chip').forEach((c) => c.classList.toggle('on', c.dataset.v === el.value));
    if (el.classList.contains('m-other')) body.querySelectorAll(`[data-chips="${f}"] .m-chip`).forEach((c) => c.classList.toggle('on', c.dataset.v === el.value));
    if (f === 'date' || f === 'endDate') { if (f === 'date' && r.dateLabel && el.value) r.dateLabel = ''; saveSoon(); draw(); return; }
    saveSoon();
  });
  body.addEventListener('click', (e) => {
    const r = rowById(id);
    if (!r) return;
    // "Aa" beside a picked field's name: the style toolbar over that field (a tap elsewhere takes it away)
    const styleBtn = e.target.closest('[data-style-cell]');
    if (styleBtn) {
      const k = styleBtn.dataset.styleCell;
      setStyleTarget({
        getEl: () => document.querySelector(`.m-panel:not([hidden]) [data-style-field="${k}"]`),
        ref: k === 'week' ? weekStyleRef(rowWeekStart(rowById(id))) : cellStyleRef(id, k),
      });
      return;
    }
    setStyleTarget(null);
    const chip = e.target.closest('.m-chip');
    if (chip) {
      const key = chip.parentElement.dataset.chips;
      if (key === 'where') {
        // One of the group's spaces, or a place by name
        const id = chip.dataset.v.startsWith('space:') ? chip.dataset.v.slice(6) : '';
        r.space = id;
        r.where = id ? (spacesFor().find((x) => x.id === id)?.name || '') : chip.dataset.v;
      } else r[key] = chip.dataset.v;
      saveSoon(); draw(); return;
    }
    const day = e.target.closest('[data-day]');
    if (day) {
      const old = parseDate(r.date), next = day.dataset.day;
      if (r.endDate && old) r.endDate = toISO(addDays(parseDate(r.endDate), dayDiff(old, parseDate(next))));
      r.date = next; r.dateLabel = '';
      saveSoon(); draw(); return;
    }
    const act = e.target.closest('[data-act]');
    if (!act || act.disabled) return;
    const i = state.rows.indexOf(r);
    switch (act.dataset.act) {
      case 'add': {
        const n = newRow(r.date, { uniform: r.uniform });
        state.rows.splice(i + 1, 0, n);
        save(); renderDoc(); closePanel(); openEditor(n.id);
        return;
      }
      case 'up': moveRow(r.id, -1); break;
      case 'down': moveRow(r.id, 1); break;
      case 'dup': {
        const n = { ...clone(r), id: uid() };
        state.rows.splice(i + 1, 0, n);
        save(); renderDoc(); closePanel(); openEditor(n.id);
        toast('Duplicated — you are editing the copy.');
        return;
      }
      case 'del':
        state.rows.splice(i, 1);
        save(); closePanel();
        toast('Activity deleted. Undo is in the menu.');
        return;
      default: return;
    }
    save(); draw();
  });
}

/* ---------------------------------------------------------------- add, preview, share */

/** Ask which day of a week, then add an activity on it and open it in the editor. */
function openAddToWeek(ws) {
  if (!ws) return;
  openPanel({
    title: 'Add an activity',
    cls: 'm-small',
    build(body) {
      body.innerHTML = `
        <div class="m-card">
          <p class="m-week-title"><b>${esc(weekName(ws))}</b> · ${esc(weekRangeText(ws))}</p>
          <p class="hint">Which day? Your meeting night is underlined.</p>
          ${weekDaysHTML(ws)}
        </div>`;
      body.onclick = (e) => {
        const b = e.target.closest('[data-day]');
        if (!b) return;
        closeAllPanels();
        addActivityOn(b.dataset.day);
      };
    },
  });
}

function weekItem(where, label, path) {
  const ws = newWeekStart(where);
  if (!ws) return '';
  return `<button class="m-item" data-add="${where}"><span class="card-icon"><svg viewBox="0 0 24 24">${path}</svg></span><span class="m-item-text">${label}<small>Empty ${esc(weekName(ws))} · ${esc(weekRangeText(ws))}</small></span></button>`;
}

/** Pick one of the program's weeks, then the day. */
function openPickWeek() {
  const starts = [...new Set(weekGroups().map((g) => rowWeekStart(g.rows[0])).filter(Boolean).map(toISO))];
  openPanel({
    title: 'Which week?',
    cls: 'm-small',
    build(body) {
      if (!starts.length) { body.innerHTML = '<div class="m-card"><p class="hint">There are no weeks yet. Generate meeting dates or add a week first.</p></div>'; return; }
      body.innerHTML = `<div class="m-group">${starts.map((iso) => {
        const ws = parseDate(iso);
        return `<button class="m-item" data-pick="${iso}"><span class="m-item-text">${esc(weekName(ws))}<small>${esc(weekRangeText(ws))}</small></span><svg class="m-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></button>`;
      }).join('')}</div>`;
      body.onclick = (e) => {
        const b = e.target.closest('[data-pick]');
        if (!b) return;
        closePanel();
        openAddToWeek(parseDate(b.dataset.pick));
      };
    },
  });
}

function openAddMenu() {
  openPanel({
    title: 'Add',
    cls: 'm-small',
    build(body) {
      body.innerHTML = `
        <div class="m-group">
          <button class="m-item" data-add="activity"><span class="card-icon"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></span><span class="m-item-text">Activity<small>On the next free meeting night</small></span></button>
          <button class="m-item" data-add="day"><span class="card-icon"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/></svg></span><span class="m-item-text">Activity on another day<small>Pick the week and day</small></span></button>
          <button class="m-item" data-add="off"><span class="card-icon"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M10 14l4 4M14 14l-4 4"/></svg></span><span class="m-item-text">Week off<small>Public holiday, school holidays…</small></span></button>
        </div>
        <div class="m-group-label">Weeks</div>
        <div class="m-group">
          ${weekItem('before', 'Week before', '<path d="M12 19V5M5 12l7-7 7 7"/>')}
          ${programWeekBounds()?.none ? '' : weekItem('after', 'Week after', '<path d="M12 5v14M5 12l7 7 7-7"/>')}
        </div>`;
      body.onclick = (e) => {
        const b = e.target.closest('[data-add]');
        if (!b) return;
        if (b.dataset.add === 'before' || b.dataset.add === 'after') { closeAllPanels(); addEmptyWeek(b.dataset.add); return; }
        if (b.dataset.add === 'day') { closePanel(); openPickWeek(); return; }
        if (b.dataset.add === 'activity') {
          const used = new Set(state.rows.filter((x) => !isBlankRow(x)).map((x) => x.date));
          const blank = state.rows.find((x) => x.date && isBlankRow(x));
          if (blank && !used.has(blank.date)) { closeAllPanels(); openEditor(blank.id); return; }
          pushHistory();
          const last = [...state.rows].reverse().find((x) => x.date)?.date || '';
          const next = meetingDates().find((d) => d > last) || last;
          const n = newRow(next);
          state.rows.push(n);
          save(); renderDoc(); closeAllPanels(); openEditor(n.id);
        } else { closePanel(); openWeekOff(); }
      };
    },
  });
}

function openWeekOff() {
  const used = new Set(state.rows.map((r) => r.date));
  const firstFree = meetingDates().find((d) => !used.has(d)) || meetingDates()[0] || state.term.start || '';
  const section = state.branding.sectionName || 'meeting';
  const reasons = ['Public holiday', 'School holidays', 'No meeting this week'];
  const textFor = (reason) => (reason.startsWith('No meeting') ? `No ${section} this week` : `No ${section} – ${reason}`);
  openPanel({
    title: 'Add a week off',
    cls: 'm-small',
    build(body) {
      body.innerHTML = `
        <div class="m-card">
          <label class="m-field"><span>Date</span><input type="date" id="mOffDate" value="${esc(firstFree)}"></label>
          <div class="m-field"><span>Reason</span>${chips('reason', reasons.map((x) => ({ value: x, html: esc(x) })), reasons[0])}</div>
          <label class="m-field"><span>Text shown</span><input type="text" id="mOffText" value="${esc(textFor(reasons[0]))}"></label>
          <p class="hint">If there's an empty meeting row on that date, it's replaced.</p>
        </div>
        <div class="m-actions"><button class="btn btn-primary" id="mOffAdd">Add week off</button></div>`;
      body.querySelector('#mOffDate').addEventListener('input', (e) => {
        const h = publicHoliday(e.target.value);
        if (h) body.querySelector('#mOffText').value = weekOffText(h);
      });
      body.onclick = (e) => {
        const chip = e.target.closest('.m-chip');
        if (chip) {
          body.querySelectorAll('.m-chip').forEach((c) => c.classList.toggle('on', c === chip));
          body.querySelector('#mOffText').value = textFor(chip.dataset.v);
        }
        if (e.target.closest('#mOffAdd')) {
          addWeekOff(body.querySelector('#mOffDate').value, body.querySelector('#mOffText').value.trim() || `No ${section} this week`);
          closeAllPanels();
        }
      };
    },
  });
}

function showPreview(on) {
  closeAllPanels();
  document.body.classList.toggle('m-preview', on);
  renderDoc();
  window.scrollTo(0, 0);
}

function openShare() {
  openPanel({
    title: 'Share',
    cls: 'm-small',
    build(body) {
      const item = (key, icon, label, sub) => `<button class="m-item" data-share="${key}"><span class="card-icon">${icon}</span><span class="m-item-text">${label}<small>${sub}</small></span></button>`;
      const canShare = !!navigator.canShare;
      body.innerHTML = `
        <div class="m-group">
          ${item('pdf', '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>', 'Program PDF', 'Print, email, message or save it, always on one correctly turned page')}
          ${isIOS ? '' : item('print', '<svg viewBox="0 0 24 24"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/></svg>', 'Print from the browser', 'Uses the browser’s own print screen')}
        </div>
        <div class="m-group-label">${canShare ? 'Send a file' : 'Download a file'}</div>
        <div class="m-group">
          ${accountsOn() ? item('live', '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>', 'Link for families', 'A page and calendar that always show the latest program') : ''}
          ${item('ics', '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>', accountsOn() ? 'Calendar file' : 'Calendar for families', accountsOn() ? 'A one-off copy for Google, Apple or Outlook: it won\'t update' : 'Adds every meeting to Google, Apple or Outlook calendars')}
          ${item('csv', '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/></svg>', 'Activities spreadsheet', 'For other leaders to edit in Excel or Google Sheets')}
          ${item('json', '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>', 'Full program file', 'Everything, including branding and settings')}
        </div>`;
      body.onclick = (e) => {
        const b = e.target.closest('[data-share]');
        if (!b) return;
        const kind = b.dataset.share;
        if (kind === 'print') { closeAllPanels(); printProgram(); return; }
        if (kind === 'live') { closeAllPanels(); openShareBox(); return; }
        if (kind === 'pdf') { preparePdf(body); return; }
        shareFiles = true;   // send through the device's share menu where it has one
        try {
          if (kind === 'ics') exportCalendar();
          if (kind === 'csv') exportCsv();
          if (kind === 'json') exportJson();
        } finally { shareFiles = false; }
        closeAllPanels();
      };
    },
  });
}

/**
 * Make the PDF, then offer it. The share menu has to be opened by a tap, and making the PDF
 * takes a moment, so it is offered on a second button once it's ready.
 */
async function preparePdf(body) {
  body.onclick = null;
  body.innerHTML = '<div class="m-busy"><span class="m-spinner"></span><p>Making the PDF…</p></div>';
  let blob;
  try { blob = await buildPdf(); } catch (err) {
    console.warn(err);
    body.innerHTML = '<div class="m-busy"><p>The PDF couldn’t be made. Check you’re online, or use <strong>Print from the browser</strong>.</p></div>';
    return;
  }
  const name = `${programFileName()}.pdf`;
  const file = new File([blob], name, { type: 'application/pdf' });
  const canShare = !!navigator.canShare && navigator.canShare({ files: [file] });
  body.innerHTML = `
    <div class="m-busy"><p><strong>${esc(name)}</strong> is ready.</p></div>
    <div class="m-actions">
      ${canShare ? '<button class="btn btn-primary" data-pdf="share">Share PDF</button><p class="hint">Choose Print, Mail, Messages or Save to Files.</p>' : ''}
      <button class="btn ${canShare ? 'btn-outline' : 'btn-primary'}" data-pdf="save">${canShare ? 'Download instead' : 'Download PDF'}</button>
    </div>`;
  body.onclick = (e) => {
    const b = e.target.closest('[data-pdf]');
    if (!b) return;
    if (b.dataset.pdf === 'share') {
      navigator.share({ files: [file], title: titleText() || 'Program' })
        .then(() => closeAllPanels())
        .catch((err) => { if (err.name !== 'AbortError') downloadFile(name, blob, 'application/pdf'); });
    } else { downloadFile(name, blob, 'application/pdf'); closeAllPanels(); }
  };
}

/* ---------------------------------------------------------------- wiring */

function initMobile() {
  $('#mMenu').onclick = openMenu;
  $('#mTitle').onclick = (e) => openProgramsMenu(e.currentTarget);
  $('#mAdd').onclick = openAddMenu;
  $('#mPreview').onclick = () => showPreview(true);
  $('#mShare').onclick = openShare;
  $('#mBack').onclick = () => showPreview(false);
  $('#mShare2').onclick = openShare;
  $('#mList').addEventListener('click', (e) => {
    const empty = e.target.closest('[data-empty]');
    if (empty) {
      if (empty.dataset.empty === 'start') startFirstProgram();
      if (empty.dataset.empty === 'units') openUnitsBox();
      if (empty.dataset.empty === 'open') importJson();
      if (empty.dataset.empty === 'signin') openSignIn();
      if (empty.dataset.empty === 'join' && invitesWaiting[0]) askToJoin(invitesWaiting[0]);
      return;
    }
    const week = e.target.closest('[data-week]');
    if (week) { openAddToWeek(parseDate(week.dataset.week)); return; }
    const row = e.target.closest('.m-row');
    if (row) openEditor(row.dataset.id);
  });
  $('#mPanels').addEventListener('click', (e) => { if (e.target.id === 'mPanels') closeAllPanels(); });
  $('#btnMobileView').onclick = () => setViewPref('mobile');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelStack.length && $('#popover').hidden && $('#modal').hidden) closePanel();
  });
  smallScreen.addEventListener('change', applyView);
  applyView();
}

initMobile();
