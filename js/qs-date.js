/* qstored-shared 85d2577 · qs-date.js · sha256:4039951112cd2c95 · a copy: change it in no5tyle/qstored-shared, then run its scripts/sync.mjs */
/*
 * Day-first dates (DD/MM/YYYY) in every date field, whatever the browser's or phone's own language.
 *
 * A browser draws <input type="date"> in the order of the device's locale, so a phone or Chrome set to US English shows
 * MM/DD/YYYY, even on a page marked en-AU. This script quietly takes over each <input type="date"> and
 * <input type="datetime-local"> on the page, now and as they're added: the field itself stays (hidden), keeps its
 * name, value (YYYY-MM-DD, or YYYY-MM-DDTHH:MM), min, max and required, and still fires input and change as the date
 * changes, so forms and frameworks (Svelte's bind:value, a form's FormData) work with it as before. In its place
 * the person sees a text box that takes and shows DD/MM/YYYY, a calendar button that opens a Monday-first calendar,
 * and, for a date and time, the browser's own time field beside it.
 *
 * Load it once on the page (<script src="qs-date.js" defer>). A field marked data-qs-date="native" is left alone.
 * window.qsDate has the helpers: qsDate.dmy('2026-11-28') → '28/11/2026', qsDate.parse('28/11/26') → '2026-11-28'
 * (null if it isn't a date), qsDate.upgrade(root) to take over the fields under root straight away.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.qsDate) return;

  const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (y, m, d) => `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;
  const todayIso = () => { const d = new Date(); return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };

  /** '2026-11-28' (or '2026-11-28T18:30') → '28/11/2026'; anything else → ''. */
  function dmy(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
  }

  /** A date typed day first → '2026-11-28'; '' when blank; null when it isn't a date. Takes 28/11/2026, 28-11-26, 28.11.2026, 28 11 2026, 28112026. */
  function parse(text) {
    const t = String(text ?? '').trim();
    if (!t) return '';
    let m = /^(\d{1,2})\s*[/.\-\s]\s*(\d{1,2})\s*[/.\-\s]\s*(\d{2}|\d{4})$/.exec(t);
    if (!m) m = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(t);
    if (!m) { const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t); if (iso) m = [t, iso[3], iso[2], iso[1]]; }   // pasted as 2026-11-28
    if (!m) return null;
    const d = Number(m[1]), mo = Number(m[2]), y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate() || y < 1000) return null;
    return isoOf(y, mo, d);
  }

  const STYLE = `
.qs-date { display: flex; gap: .5em; align-items: center; min-width: 0; max-width: 100%; }
.qs-date-day { position: relative; display: flex; flex: 1 1 auto; min-width: 0; }
.qs-date-day > input.qs-date-text { flex: 1 1 auto; width: 100%; min-width: 7.5em; padding-right: 2.4em !important; box-sizing: border-box; }
.qs-date-day > input.qs-date-text.qs-date-bad { border-color: var(--danger, #d70015) !important; }
.qs-date > input.qs-date-time { flex: 0 0 auto; width: 8.5em !important; display: inline-block !important; }
.qs-date-btn, .qs-date-pop button { -webkit-tap-highlight-color: transparent; }
.qs-date-btn { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); width: 2.1em; height: 2.1em; display: grid; place-items: center;
  border: 0; border-radius: 6px; background: none; color: inherit; opacity: .65; cursor: pointer; padding: 0; margin: 0; }
.qs-date-btn:hover, .qs-date-btn:focus-visible { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
.qs-date-btn:disabled { cursor: default; opacity: .3; background: none; }
.qs-date-btn svg { width: 1.15em; height: 1.15em; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.qs-date-pop { position: fixed; inset: auto; margin: 0; z-index: 2147483000; box-sizing: border-box; width: 17.5em; padding: .6em;
  font: 14px/1.3 var(--font, system-ui, -apple-system, sans-serif); color: var(--text, CanvasText); background: var(--surface, Canvas);
  border: 1px solid var(--border, color-mix(in srgb, CanvasText 15%, transparent)); border-radius: 12px;
  box-shadow: 0 10px 30px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.08); overflow: visible; }
.qs-date-pop:not(:popover-open):not(.qs-date-open) { display: none; }
.qs-date-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: .4em; }
.qs-date-head b { font-weight: 600; }
.qs-date-pop button { font: inherit; color: inherit; background: none; border: 0; border-radius: 8px; cursor: pointer; padding: 0; margin: 0; }
.qs-date-nav { width: 2em; height: 2em; font-size: 1.1em !important; }
.qs-date-pop button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 10%, transparent); }
.qs-date-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; text-align: center; }
.qs-date-grid > span { font-size: .78em; color: var(--muted, GrayText); padding: .2em 0; }
.qs-date-grid > button { height: 2.1em; font-variant-numeric: tabular-nums; }
.qs-date-grid > button.qs-date-other { color: var(--muted, GrayText); }
.qs-date-grid > button.qs-date-today { box-shadow: inset 0 0 0 1px var(--accent, AccentColor); }
.qs-date-grid > button.qs-date-on, .qs-date-grid > button.qs-date-on:hover { background: var(--accent, AccentColor); color: var(--accent-text, AccentColorText); font-weight: 600; }
.qs-date-grid > button:disabled { opacity: .3; cursor: default; }
.qs-date-grid > button:focus-visible, .qs-date-pop button:focus-visible { outline: 2px solid var(--accent, AccentColor); outline-offset: 1px; }
.qs-date-foot { display: flex; justify-content: space-between; margin-top: .4em; }
.qs-date-foot button { padding: .35em .6em; color: var(--accent, LinkText); font-weight: 500; }
`;
  const CAL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const canPopover = typeof HTMLElement.prototype.showPopover === 'function';
  const fields = new Set();

  function addStyle() {
    if (document.getElementById('qs-date-style')) return;
    const s = document.createElement('style');
    s.id = 'qs-date-style';
    s.textContent = STYLE;
    (document.head || document.documentElement).appendChild(s);
  }

  /** Takes over one native date (or date and time) field. */
  function take(native) {
    if (native.__qsDate || native.dataset.qsDate === 'native') return;
    const withTime = /^datetime-local$/i.test(native.getAttribute('type') || '');
    const ui = document.createElement('span');
    ui.className = 'qs-date';
    const dayWrap = document.createElement('span');
    dayWrap.className = 'qs-date-day';
    const text = document.createElement('input');
    text.type = 'text';
    text.inputMode = 'numeric';
    text.autocomplete = 'off';
    text.placeholder = 'DD/MM/YYYY';
    text.spellcheck = false;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qs-date-btn';
    btn.innerHTML = CAL_ICON;
    dayWrap.append(text, btn);
    ui.append(dayWrap);
    let time = null;
    if (withTime) {
      time = document.createElement('input');
      time.type = 'time';
      ui.append(time);
    }
    const pop = document.createElement('div');
    pop.className = 'qs-date-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Choose a date');
    if (canPopover) pop.popover = 'manual';
    ui.append(pop);

    const f = { native, ui, text, time, btn, pop, withTime, view: null, open: false };
    native.__qsDate = f;
    fields.add(f);

    // The value the field holds, split into its date and time
    const held = () => { const v = VALUE.get.call(native) || ''; return { day: v.slice(0, 10), clock: withTime ? v.slice(11, 16) : '' }; };

    // The app sets the field's value: show it
    Object.defineProperty(native, 'value', {
      configurable: true,
      get() { return VALUE.get.call(this); },
      set(v) { VALUE.set.call(this, v); show(); }
    });
    native.showPicker = () => openCal();
    native.focus = (o) => text.focus(o);

    function mirror() {
      const cls = [...native.classList].filter((c) => !c.startsWith('qs-date')).join(' ');
      text.className = `${cls} qs-date-text`.trim();
      if (time) time.className = `${cls} qs-date-time`.trim();
      // The page's own styles for its fields that the box, sitting a level further in, would miss (label > input)
      const cs = getComputedStyle(native);
      for (const k of ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']) ui.style[k] = cs[k];
      for (const el of [text, time]) if (el) { el.style.color = cs.color; el.style.fontWeight = cs.fontWeight; }
      const label = native.getAttribute('aria-label');
      if (label) text.setAttribute('aria-label', withTime ? `${label}, date (DD/MM/YYYY)` : `${label} (DD/MM/YYYY)`);
      else text.removeAttribute('aria-label');
      if (time) time.setAttribute('aria-label', label ? `${label}, time` : 'Time');
      btn.setAttribute('aria-label', label ? `Choose ${label.toLowerCase()} from a calendar` : 'Choose from a calendar');
      btn.title = 'Choose from a calendar';
      for (const el of [text, time, btn]) if (el) el.disabled = native.disabled;
      text.readOnly = native.readOnly;
      if (time) time.readOnly = native.readOnly;
      text.required = native.required;
      if (time) time.required = native.required;
      check();
    }

    function show() {
      const { day, clock } = held();
      // Leave what's being typed while it says the same date
      if (!(document.activeElement === text && parse(text.value) === day)) text.value = dmy(day);
      if (time && document.activeElement !== time) time.value = clock;
      text.classList.remove('qs-date-bad');
      check();
      if (f.open) draw();
    }

    function bounds() {
      const min = native.min || '', max = native.max || '';
      return { min: min.slice(0, 10), max: max.slice(0, 10) };
    }

    /** Puts the hidden field's own checks (a date, required, min, max) on the box the person sees. */
    function check() {
      const typed = parse(text.value);
      const { min, max } = bounds();
      let msg = '';
      if (typed === null) msg = 'Enter the date day first, as DD/MM/YYYY';
      else if (typed && min && typed < min) msg = `Choose a date on or after ${dmy(min)}`;
      else if (typed && max && typed > max) msg = `Choose a date on or before ${dmy(max)}`;
      text.setCustomValidity(msg);
      if (time) {
        let tmsg = '';
        if (typed && !time.value && native.required) tmsg = 'Enter a time';
        else if (typed && time.value) {
          const v = `${typed}T${time.value}`;
          if (native.min && v < native.min.slice(0, 16)) tmsg = `Choose a time on or after ${dmy(native.min)} ${native.min.slice(11, 16)}`;
          else if (native.max && v > native.max.slice(0, 16)) tmsg = `Choose a time on or before ${dmy(native.max)} ${native.max.slice(11, 16)}`;
        }
        time.setCustomValidity(tmsg);
      }
    }

    /** Sets the hidden field from the date (and time) shown, and tells the page, as the browser's own field would. */
    function commit(day) {
      const clock = time ? time.value : '';
      const next = !day ? '' : withTime ? (clock ? `${day}T${clock}` : '') : day;
      check();
      if (next === VALUE.get.call(native)) return;
      VALUE.set.call(native, next);
      native.dispatchEvent(new Event('input', { bubbles: true }));
      native.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // The box the person types in: its own events stay here, the page hears the hidden field's
    const quiet = (e) => e.stopPropagation();
    text.addEventListener('input', (e) => {
      quiet(e);
      // Digits alone (a phone's number pad has no /) take their slashes as they're typed: 28112026 → 28/11/2026
      const v = text.value;
      if (e.inputType === 'insertText' && text.selectionStart === v.length && /^\d{2}\/?\d{0,2}\/?\d{0,4}$/.test(v)) {
        const d = v.replace(/\//g, '');
        let out = d.slice(0, 2);
        if (d.length > 2 || v[2] === '/') out += `/${d.slice(2, 4)}`;
        if (d.length > 4 || /^\d\d\/\d\d\//.test(v)) out += `/${d.slice(4, 8)}`;
        if (out !== v) text.value = out;
      }
      const day = parse(text.value);
      text.classList.toggle('qs-date-bad', day === null);
      if (day !== null) commit(day); else check();
      if (f.open && day) { f.view = day.slice(0, 7); draw(); }
    });
    text.addEventListener('change', quiet);
    text.addEventListener('blur', () => {
      const day = parse(text.value);
      if (day) text.value = dmy(day);
      text.classList.toggle('qs-date-bad', day === null);
      native.dispatchEvent(new FocusEvent('blur'));
    });
    text.addEventListener('keydown', (e) => {
      if ((e.key === 'ArrowDown' && e.altKey) || e.key === 'F4') { e.preventDefault(); openCal(true); }
      else if (e.key === 'Escape' && f.open) { e.preventDefault(); e.stopPropagation(); closeCal(); }
    });
    if (time) {
      time.addEventListener('input', (e) => { quiet(e); const day = parse(text.value); if (day) commit(day); else check(); });
      time.addEventListener('change', (e) => { quiet(e); const day = parse(text.value); if (day) commit(day); });
    }
    btn.addEventListener('click', (e) => { e.preventDefault(); f.open ? closeCal() : openCal(true); });

    // The calendar
    function openCal(focusGrid) {
      if (native.disabled || native.readOnly) return;
      for (const o of fields) if (o !== f && o.open) o.close();
      const day = parse(text.value) || held().day;
      // Open on the date chosen, or today, moved into the days that may be chosen
      const { min, max } = bounds();
      let at = day || todayIso();
      if (min && at < min) at = min;
      if (max && at > max) at = max;
      f.view = at.slice(0, 7);
      f.focus = at;
      f.open = true;
      draw();
      if (canPopover) { try { pop.showPopover(); } catch { pop.classList.add('qs-date-open'); } } else pop.classList.add('qs-date-open');
      place();
      addEventListener('pointerdown', outside, true);
      addEventListener('scroll', place, true);
      addEventListener('resize', place);
      if (focusGrid) pop.querySelector('.qs-date-grid button[tabindex="0"]')?.focus();
    }
    function closeCal(refocus = true) {
      if (!f.open) return;
      f.open = false;
      if (canPopover) { try { pop.hidePopover(); } catch { /* not open as a popover */ } }
      pop.classList.remove('qs-date-open');
      removeEventListener('pointerdown', outside, true);
      removeEventListener('scroll', place, true);
      removeEventListener('resize', place);
      if (refocus && pop.contains(document.activeElement)) text.focus();
    }
    f.close = () => closeCal(false);
    function outside(e) { if (!ui.contains(e.target)) closeCal(false); }
    function place() {
      if (!f.open) return;
      const r = dayWrap.getBoundingClientRect();
      const w = pop.offsetWidth, h = pop.offsetHeight;
      let top = r.bottom + 4;
      if (top + h > innerHeight - 8 && r.top - h - 4 > 8) top = r.top - h - 4;
      const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
      pop.style.top = `${Math.max(8, top)}px`;
      pop.style.left = `${left}px`;
    }
    const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const addMonths = (ym, n) => { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
    const allowed = (iso) => { const { min, max } = bounds(); return !(min && iso < min) && !(max && iso > max); };

    function draw() {
      const [y, m] = f.view.split('-').map(Number);
      const first = `${f.view}-01`;
      const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;   // Monday first
      const start = addDays(first, -lead);
      const chosen = parse(text.value) || held().day;
      const today = todayIso();
      if (!f.focus || f.focus.slice(0, 7) !== f.view) f.focus = chosen && chosen.slice(0, 7) === f.view ? chosen : (today.slice(0, 7) === f.view ? today : first);
      let cells = '';
      for (let i = 0; i < 42; i++) {
        const iso = addDays(start, i);
        const cls = [iso.slice(0, 7) !== f.view && 'qs-date-other', iso === today && 'qs-date-today', iso === chosen && 'qs-date-on'].filter(Boolean).join(' ');
        const [yy, mm, dd] = iso.split('-').map(Number);
        cells += `<button type="button" data-iso="${iso}" class="${cls}" tabindex="${iso === f.focus ? 0 : -1}"${allowed(iso) ? '' : ' disabled'}
          aria-label="${DAYS[(i % 7)]} ${dd} ${MONTHS[mm - 1]} ${yy}"${iso === chosen ? ' aria-pressed="true"' : ''}>${dd}</button>`;
      }
      pop.innerHTML = `
        <div class="qs-date-head">
          <button type="button" class="qs-date-nav" data-move="-1" aria-label="Previous month">‹</button>
          <b aria-live="polite">${MONTHS[m - 1]} ${y}</b>
          <button type="button" class="qs-date-nav" data-move="1" aria-label="Next month">›</button>
        </div>
        <div class="qs-date-grid" role="grid">${DAYS.map((d) => `<span>${d.slice(0, 2)}</span>`).join('')}${cells}</div>
        <div class="qs-date-foot">
          <button type="button" data-pick="${today}"${allowed(today) ? '' : ' disabled'}>Today</button>
          ${native.required ? '' : '<button type="button" data-pick="">Clear</button>'}
        </div>`;
    }
    function pick(iso) {
      text.value = dmy(iso);
      text.classList.remove('qs-date-bad');
      if (time && iso && !time.value) {
        // A date and time with no time yet: start at the earliest it may be that day, or leave the time to fill in
        if (native.min && native.min.slice(0, 10) === iso) time.value = native.min.slice(11, 16);
      }
      commit(iso);
      closeCal();
      if (time && iso && !time.value) time.focus(); else text.focus();
    }
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.move) { f.view = addMonths(f.view, Number(b.dataset.move)); f.focus = null; draw(); place(); return; }
      if (b.dataset.iso) pick(b.dataset.iso);
      else if ('pick' in b.dataset) pick(b.dataset.pick);
    });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCal(); return; }
      const b = e.target.closest('.qs-date-grid button');
      if (!b) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      let next = null;
      if (step) next = addDays(b.dataset.iso, step);
      else if (e.key === 'PageUp' || e.key === 'PageDown') {
        const ym = addMonths(b.dataset.iso.slice(0, 7), e.key === 'PageUp' ? -1 : 1);
        const day = Math.min(Number(b.dataset.iso.slice(8)), new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate());
        next = `${ym}-${pad(day)}`;
      } else if (e.key === 'Home') next = addDays(b.dataset.iso, -((new Date(`${b.dataset.iso}T00:00:00Z`).getUTCDay() + 6) % 7));
      else if (e.key === 'End') next = addDays(b.dataset.iso, 6 - ((new Date(`${b.dataset.iso}T00:00:00Z`).getUTCDay() + 6) % 7));
      if (!next) return;
      e.preventDefault();
      f.focus = next;
      f.view = next.slice(0, 7);
      draw();
      pop.querySelector(`[data-iso="${next}"]`)?.focus();
    });

    // A form's reset puts the hidden field back: show it once it has
    native.form?.addEventListener('reset', () => setTimeout(show));
    new MutationObserver(mirror).observe(native, { attributes: true, attributeFilter: ['class', 'aria-label', 'disabled', 'readonly', 'required', 'min', 'max'] });

    native.hidden = true;
    native.style.setProperty('display', 'none', 'important');
    native.before(ui);
    mirror();
    show();
  }

  function drop(f) {
    f.close?.();
    f.ui.remove();
    fields.delete(f);
    delete f.native.__qsDate;
  }

  function upgrade(root = document) {
    if (!root.querySelectorAll) return;
    addStyle();
    const found = root.matches?.('input') ? [root] : root.querySelectorAll('input[type="date"], input[type="datetime-local"]');
    for (const el of found) if (/^(date|datetime-local)$/i.test(el.getAttribute('type') || '') && el.isConnected) take(el);
  }

  // Fields come and go as the page draws itself: take over new ones; when a field goes, so does what stood in for it
  function tidy() {
    for (const f of fields) {
      if (!f.native.isConnected) drop(f);
      else if (!f.ui.isConnected || f.ui.nextSibling !== f.native) f.native.before(f.ui);
    }
  }
  function start() {
    upgrade(document);
    new MutationObserver((records) => {
      let removed = false;
      for (const r of records) {
        if (r.removedNodes.length) removed = true;
        for (const n of r.addedNodes) if (n.nodeType === 1 && !n.classList?.contains('qs-date')) upgrade(n);
      }
      if (removed) tidy();
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  window.qsDate = { dmy, parse, upgrade };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
