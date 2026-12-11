// The group calendar (js/calendar.js): a term for the whole group, laid out Monday to Sunday, filled from every unit's
// program in the group's library, with the group's own events (added by those with every unit). It prints on two A4
// pages or one A3 sheet. The API is stood in for by tests/account-helpers.js; the page's clock is fixed at
// 18 November 2026, so the term that's on is Term 4 2026 (SA's).
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { program, mockAccount, openAccountApp, SIGN_IN_LINK } = require('./account-helpers');
const { pdfPages, pdfPageSize, fillDate } = require('./helpers');

const EXAMPLE = require('../examples/example-program.json');   // Cubs, Term 1 2027 (SA), from 1 Feb
const UNITS = [
  { id: 'banksia', name: 'Banksia Cubs', section: 'cubs' }, { id: 'kingfisher', name: 'Kingfisher Scouts', section: 'scouts' },
  { id: 'mob', name: 'Mob Joeys', section: 'joeys' },
];
const T1 = { year: 2027, term: 1 };
const scouts = {
  ...EXAMPLE, branding: { ...EXAMPLE.branding, section: 'scouts' },
  rows: [
    { id: 'k1', date: '2027-02-02', time: '19:00–21:00', activity: 'Hike planning', where: 'Den' },
    { id: 'k2', date: '2027-03-13', endDate: '2027-03-14', time: '', activity: 'Overnight hike', where: 'Belair' },
    { id: 'k3', date: '2027-03-09', activity: 'No Scouts: Adelaide Cup', noMeeting: true },
  ],
  extras: { ...EXAMPLE.extras, dates: [] },
};
const lib = (id, unit, data, name) => program(id, { ...data, unit }, { name, owner: 'group:g1', unit, version: 2, ...T1 });
const EVENTS = [
  { id: 'camp', title: 'Group camp', start: '2027-03-19', end: '2027-03-21', time: '', where: 'Woodhouse', units: 'all' },
  { id: 'agm', title: 'AGM', start: '2027-02-20', end: '', time: '2pm', where: 'Hall', units: ['banksia', 'kingfisher'] },
];

let errors;
test.afterEach(() => { expect(errors, 'browser errors').toEqual([]); });

/** Signed in, in group g1 (`role`, `myUnits`), with Banksia's and Kingfisher's Term 1 programs (Mob has none). */
async function open(page, { role = 'owner', myUnits = 'all', plan = true, calendar = { events: EVENTS }, viewport } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  await page.clock.setFixedTime(new Date('2026-11-18T10:00:00+10:30'));
  const server = await mockAccount(page, {
    signedIn: true, groups: [{ id: 'g1', name: '1st Example', role, gearRole: 'leader', plan }],
    programs: [lib('libbank1', 'banksia', EXAMPLE, 'Banksia T1'), lib('libking1', 'kingfisher', scouts, 'Kingfisher T1')],
  });
  server.libraries.set('g1', { units: UNITS, region: 'SA', myUnits, styling: { shared: {}, sections: { scouts: { color: '#0B6E4F' } } } });
  if (calendar) {
    server.calendars.set('g1/2027-1', { title: '', hidden: [], notes: '', termEnd: '2027-04-09', updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: { id: 'u9', name: 'Hathi' }, ...calendar });
  }
  errors = await openAccountApp(page, SIGN_IN_LINK);
  return server;
}

/** Opens the calendar from the Programs list, at Term 1 2027. */
async function openTerm1(page) {
  await page.click('.dir-cal');
  await expect(page.locator('#calView')).toBeVisible();
  await page.selectOption('#calTerm', '2027-1');
  await expect(page.locator('.cal-page')).toHaveCount(2);
}
const item = (page, text) => page.locator('.cal-item', { hasText: text });

test("opens at the term of the group's program opened most recently, remembered once another's open", async ({ page }) => {
  await open(page);
  // A Term 1 2027 program of the group's is open: its term
  await expect.poll(() => page.evaluate(() => libItem(library.current)?.owner)).toBe('group:g1');
  await page.click('.dir-cal');
  await expect(page.locator('#calTerm')).toHaveValue('2027-1');
  await page.click('#calClose');
  // Nothing of the group's open now (as with the leader's own program open): the term last opened
  await page.evaluate(() => { library.current = null; });
  await page.click('.dir-cal');
  await expect(page.locator('#calTerm')).toHaveValue('2027-1');
  await expect(page.locator('.cal-page')).toHaveCount(2);
});

test("opens from the Programs list in the program's place, at the term that's on when no program of the group's has been", async ({ page }) => {
  const server = await open(page);
  await expect(page.locator('.dir-cal')).toHaveText('Group calendar');
  await page.evaluate(() => { library.current = null; localStorage.removeItem('scoutProgramBuilder.calendarTerm'); });
  await page.click('.dir-cal');
  await expect(page.locator('#calTerm')).toHaveValue('2026-4');
  await expect(page.locator('.dir-cal')).toHaveAttribute('aria-current', 'true');
  for (const hidden of ['#sheet', '#btnExport', '#btnAddRow']) await expect(page.locator(hidden)).toBeHidden();
  expect(server.scopes).toContain('GET /groups/g1/calendar/2026-4 g1');
  // Term 4 2026 has no programs: the term's weeks, empty, with each unit in the key as having none
  await expect(page.locator('.cal-key').first()).toContainText('Mob Joeys (no program yet)');
  // A program, from the list: the calendar closes
  await page.locator('.dir-unit[data-unit="banksia"] .term-tab.has').click();
  await expect(page.locator('#calView')).toBeHidden();
  await expect(page.locator('#sheet')).toBeVisible();
});

test("every unit's dated rows and key dates, in its colour, with the group's events, over the term's weeks", async ({ page }) => {
  await open(page);
  await openTerm1(page);
  // SA's Term 1 2027 runs 27 January to 9 April: 11 weeks from Monday 25 January, split 6 and 5
  await expect(page.locator('.cal-page').nth(0).locator('.cal-week')).toHaveCount(6);
  await expect(page.locator('.cal-page').nth(1).locator('.cal-week')).toHaveCount(5);
  await expect(page.locator('.cal-wk')).toHaveText(['Wk 1', 'Wk 2', 'Wk 3', 'Wk 4', 'Wk 5', 'Wk 6', 'Wk 7', 'Wk 8', 'Wk 9', 'Wk 10', 'Wk 11']);
  await expect(page.locator('.cal-sub').first()).toHaveText('Term 1 2027 · 27 Jan – 9 Apr 2027');
  // Each unit's rows, in its section's colour (the group's own, where it set one), led by the unit's name
  const hike = item(page, 'Hike planning');
  await expect(hike).toContainText('Kingfisher Scouts');
  await expect(hike).toContainText('19:00–21:00');
  await expect(hike).toContainText('Den');
  expect(await hike.evaluate((e) => getComputedStyle(e).borderLeftColor)).toBe('rgb(11, 110, 79)');
  expect(await item(page, 'Welcome Back Games').evaluate((e) => getComputedStyle(e).borderLeftColor)).toBe('rgb(255, 200, 46)');
  // Several days: one bar across them; a week off, greyed
  const overnight = item(page, 'Overnight hike');
  expect((await overnight.getAttribute('style')).startsWith('grid-column:6 / 8')).toBe(true);
  await expect(item(page, 'No Scouts: Adelaide Cup')).toHaveClass(/cal-off/);
  // A key date under a program (Banksia's fundraiser), and the group's events
  await expect(item(page, 'Bunnings sausage sizzle')).toContainText('Banksia Cubs');
  const camp = item(page, 'Group camp');
  await expect(camp).toHaveClass(/cal-event/);
  await expect(camp.locator('.cal-who')).toHaveCount(0);   // the whole group: no units named
  await expect(page.locator('.cal-event', { hasText: 'AGM' })).toContainText('Banksia Cubs, Kingfisher Scouts');
  // Public holidays and school holidays (SA)
  await expect(page.locator('.cal-num', { hasText: 'Adelaide Cup Day' })).toHaveCount(1);
  await expect(page.locator('.cal-hols')).toHaveCount(2 + 2);   // Mon and Tue before it starts; Sat and Sun after it ends
  await expect(page.locator('.cal-key').last()).toContainText('Mob Joeys (no program yet)');
  // Leaders' notes and details for families aren't asked for, and aren't there
  await expect(page.locator('#calSheet')).not.toContainText('Leaders only');
});

test('a leader of some units reads it: no changing it, and only their own units\' programs open from it', async ({ page }) => {
  const server = await open(page, { role: 'leader', myUnits: ['banksia'] });
  await openTerm1(page);
  await expect(page.locator('#calAdd')).toHaveCount(0);
  await expect(page.locator('.cal-note')).toContainText('The group\'s owner, admins and leaders with every unit add the group\'s events');
  await item(page, 'Hike planning').click();
  await expect(page.locator('#popover')).toContainText("From Kingfisher Scouts's program, which its leaders change.");
  await expect(page.locator('#popover [data-cal-open]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // A group event: what it is, not a form
  await item(page, 'Group camp').click();
  await expect(page.locator('#popover .pop-title')).toHaveText('Group camp');
  await expect(page.locator('.modal')).toBeHidden();
  await page.keyboard.press('Escape');
  await item(page, 'Welcome Back Games').click();
  await page.click('#popover [data-cal-open]');
  await expect(page.locator('#calView')).toBeHidden();
  await expect.poll(() => page.evaluate(() => library.current)).toBe('libbank1');
  expect(server.calendarPuts || 0).toBe(0);
});

test('those with every unit add, change and delete group events, and hide an entry', async ({ page }) => {
  const server = await open(page);
  await openTerm1(page);
  await page.click('#calAdd');
  await expect(page.locator('.modal h2')).toHaveText('Add a group event');
  // Checked before it's saved
  await page.fill('#ceTitle', '');
  await page.click('.modal [data-i="1"]');
  await expect(page.locator('#ceError')).toHaveText('Give it a name.');
  await page.fill('#ceTitle', 'Working bee');
  await fillDate(page, '#ceStart', '2027-02-27');
  await fillDate(page, '#ceEnd', '2027-02-26');
  await page.click('.modal [data-i="1"]');
  await expect(page.locator('#ceError')).toHaveText('It ends before it starts.');
  await fillDate(page, '#ceEnd', '');
  await page.uncheck('#ceAll');
  await page.click('.modal [data-i="1"]');
  await expect(page.locator('#ceError')).toContainText("Choose who it's for");
  await page.check('[data-ce-unit="mob"]');
  await page.fill('#ceTime', '9am');
  await page.click('.modal [data-i="1"]');
  await expect(page.locator('.modal-backdrop')).toBeHidden();
  await expect(item(page, 'Working bee')).toContainText('Mob Joeys');
  const kept = server.calendars.get('g1/2027-1');
  expect(kept.events.map((e) => e.title)).toEqual(['Group camp', 'AGM', 'Working bee']);
  expect(kept.events[2]).toMatchObject({ start: '2027-02-27', end: '', time: '9am', units: ['mob'] });
  expect(kept.termEnd).toBe('2027-04-09');

  // Changed: its form, filled in
  await item(page, 'Working bee').click();
  await expect(page.locator('.modal h2')).toHaveText('Group event');
  await expect(page.locator('#ceTitle')).toHaveValue('Working bee');
  await page.fill('#ceWhere', 'The den');
  await page.click('.modal button:has-text("Save")');
  await expect(item(page, 'Working bee')).toContainText('The den');
  // And deleted
  await item(page, 'Working bee').click();
  await page.click('.modal button:has-text("Delete")');
  await expect(item(page, 'Working bee')).toHaveCount(0);

  // An entry on it twice: hidden, and shown again
  await item(page, 'Bunnings sausage sizzle').click();
  await page.click('#popover [data-cal-hide]');
  await expect(item(page, 'Bunnings sausage sizzle')).toHaveCount(0);
  expect(server.calendars.get('g1/2027-1').hidden).toEqual([expect.stringMatching(/^libbank1:date:/)]);
  await expect(page.locator('.cal-note')).toContainText('1 entry is hidden from the calendar');
  await page.click('[data-cal-unhide]');
  await expect(item(page, 'Bunnings sausage sizzle')).toHaveCount(1);
});

test("changed by someone else meanwhile: the change goes onto theirs, and neither's lost", async ({ page }) => {
  const server = await open(page);
  await openTerm1(page);
  // Hathi adds the Gang Show while this page has the calendar open
  const theirs = server.calendars.get('g1/2027-1');
  server.calendars.set('g1/2027-1', { ...theirs, events: [...theirs.events, { id: 'gang', title: 'Gang Show', start: '2027-03-27', end: '', time: '', where: '', units: 'all' }], updatedAt: '2026-11-17T00:00:00.000Z' });
  await page.click('#calAdd');
  await page.fill('#ceTitle', 'Working bee');
  await fillDate(page, '#ceStart', '2027-02-27');
  await page.click('.modal [data-i="1"]');
  await expect(item(page, 'Working bee')).toHaveCount(1);
  await expect(item(page, 'Gang Show')).toHaveCount(1);
  expect(server.calendars.get('g1/2027-1').events.map((e) => e.title)).toEqual(['Group camp', 'AGM', 'Gang Show', 'Working bee']);
});

test('a title and notes, printed at its foot', async ({ page }) => {
  await open(page);
  await openTerm1(page);
  await expect(page.locator('.cal-title').first()).toHaveText('1st Example calendar');
  await page.click('#calSettings');
  await page.fill('#csTitle', '1st Example: Term 1');
  await page.fill('#csNotes', 'Hall: 12 Example St');
  await page.click('.modal button:has-text("Save")');
  await expect(page.locator('.cal-title').first()).toHaveText('1st Example: Term 1');
  await expect(page.locator('.cal-notes').last()).toHaveText('Hall: 12 Example St');
});

test("without the Group plan, or once the term's ended, it's read only", async ({ page }) => {
  await open(page, { plan: false });
  await openTerm1(page);
  await expect(page.locator('#calAdd')).toHaveCount(0);
  await expect(page.locator('.cal-note')).toContainText("needs the group's Group plan");
  await page.selectOption('#calTerm', '2026-3');   // ended
  await expect(page.locator('.cal-note')).toContainText("needs the group's Group plan");
});

test('an ended term is kept as it was', async ({ page }) => {
  await open(page);
  await page.click('.dir-cal');
  await page.selectOption('#calTerm', '2026-3');
  await expect(page.locator('.cal-note')).toContainText('This term has ended');
  await expect(page.locator('#calAdd')).toHaveCount(0);
});

test("another leader's change to a program is on it at its next look; nothing changed, nothing's sent again", async ({ page }) => {
  const server = await open(page);
  await openTerm1(page);
  const before = server.calls.filter((c) => c === 'GET /groups/g1/calendar/2027-1').length;
  await page.evaluate(() => loadCalendar(true));
  await expect(item(page, 'Hike planning')).toHaveCount(1);
  server.otherSaves('libking1', (d) => { d.rows[0].activity = 'Map and compass'; });
  await page.evaluate(() => loadCalendar(true));
  await expect(item(page, 'Map and compass')).toHaveCount(1);
  expect(server.calls.filter((c) => c === 'GET /groups/g1/calendar/2027-1').length).toBe(before + 2);
});

test('a crowded week still fits its page, in smaller text', async ({ page }) => {
  const many = Array.from({ length: 14 }, (_, n) => ({ id: `e${n}`, title: `Busy thing number ${n + 1} with a long name`, start: '2027-02-17', end: '', time: '6pm', where: 'Hall', units: 'all' }));
  await open(page, { calendar: { events: many } });
  await openTerm1(page);
  const first = page.locator('.cal-page').first();
  await expect(first).not.toHaveClass(/cal-overfull/);
  const fs1 = await first.evaluate((e) => parseFloat(e.style.getPropertyValue('--cal-fs')));
  const fs2 = await page.locator('.cal-page').nth(1).evaluate((e) => parseFloat(e.style.getPropertyValue('--cal-fs')));
  expect(fs1).toBeLessThan(9);
  expect(fs2).toBe(fs1);   // the same size of text throughout
  // Too full for every week to be the same height: that week's taller, the rest the same as each other
  await expect(first).toHaveClass(/cal-uneven/);
  const heights = await weekHeights(page);
  expect(heights[3]).toBeGreaterThan(heights[0]);
  expect(new Set(heights.slice(0, 3)).size).toBe(1);
});

test('saves as a PDF on two A4 pages or one A3 sheet (the paper remembered), and as a calendar file', async ({ page }, info) => {
  await open(page);
  await openTerm1(page);
  const save = async (kind) => {
    await page.click('#calExport');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click(`[data-cal-export="${kind}"]`)]);
    const file = info.outputPath(dl.suggestedFilename());
    await dl.saveAs(file);
    return { name: dl.suggestedFilename(), buf: fs.readFileSync(file) };
  };
  const a4 = await save('pdf');
  expect(a4.name).toBe('1st Example calendar Term 1 2027.pdf');
  expect(pdfPages(a4.buf)).toBe(2);
  expect(pdfPageSize(a4.buf).map(Math.round)).toEqual([842, 595]);   // A4, landscape

  await page.click('[data-cal-paper="a3"]');
  await expect(page.locator('#calSheet')).toHaveClass(/a3/);
  const a3 = await save('pdf');
  expect(pdfPages(a3.buf)).toBe(1);
  expect(pdfPageSize(a3.buf).map(Math.round)).toEqual([842, 1191]);   // A3, portrait
  await page.reload();
  await page.click('.dir-cal');
  await expect(page.locator('[data-cal-paper="a3"]')).toHaveAttribute('aria-pressed', 'true');
  await page.selectOption('#calTerm', '2027-1');
  await expect(page.locator('.cal-page')).toHaveCount(1);

  const ics = (await save('ics')).buf.toString();
  expect(ics).toContain('SUMMARY:Kingfisher Scouts: Overnight hike');
  expect(ics).toContain('DTSTART;VALUE=DATE:20270313\r\nDTEND;VALUE=DATE:20270315');
  expect(ics).toContain('SUMMARY:Group camp');
  expect(ics).toContain('SUMMARY:Banksia Cubs\\, Kingfisher Scouts: AGM');
  expect(ics).toContain('DTSTART:20270220T140000');
});

test('prints its pages alone, at their size', async ({ page }) => {
  await open(page);
  await openTerm1(page);
  await page.evaluate(() => { window.print = () => { window.printed = { style: $('#pageStyle').textContent, pages: $$('#calPrint .cal-page').length, cls: document.body.className }; }; });
  await page.click('#calExport');
  await page.click('[data-cal-export="print"]');
  const printed = await page.evaluate(() => window.printed);
  expect(printed).toMatchObject({ style: '@page { size: A4 landscape; margin: 0; }', pages: 2 });
  expect(printed.cls).toContain('cal-printing');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('#calPrint')).toHaveCount(0);
  expect(await page.evaluate(() => $('#pageStyle').textContent)).toContain('@page { size: A4 landscape; margin: 8mm; }');
});

test('on a phone: the week by week list, opened from the programs menu', async ({ page }) => {
  const server = await open(page, { viewport: { width: 390, height: 844 } });
  await page.click('#mTitle');
  await page.click('#popover [data-calendar]');
  await expect(page.locator('#mCal')).toBeVisible();
  await page.selectOption('#mCalTerm', '2027-1');
  await expect(page.locator('.m-cal-week h3').first()).toHaveText(/^Week 1/);
  await expect(page.locator('.m-cal-item', { hasText: 'Hike planning' })).toContainText('Kingfisher Scouts');
  await page.click('#mCalAdd');
  await page.fill('#ceTitle', 'Working bee');
  await fillDate(page, '#ceStart', '2027-02-27');
  await page.click('.modal [data-i="1"]');
  await expect(page.locator('.m-cal-item', { hasText: 'Working bee' })).toHaveCount(1);
  expect(server.calendars.get('g1/2027-1').events).toHaveLength(3);
  await page.click('#mCalBack');
  await expect(page.locator('#mCal')).toBeHidden();
  await expect(page.locator('#mApp')).toBeVisible();
});

/** Each week's height on the page, in CSS pixels. */
const weekHeights = (page) => page.$$eval('.cal-week', (ws) => ws.map((w) => Math.round(w.getBoundingClientRect().height / (w.closest('.cal-sheet').getBoundingClientRect().height / w.closest('.cal-sheet').offsetHeight) * 10) / 10));

test('on A3: one sheet, every week under one heading, every week the same height', async ({ page }) => {
  await open(page);
  await openTerm1(page);
  await page.click('[data-cal-paper="a3"]');
  await expect(page.locator('.cal-page')).toHaveCount(1);
  await expect(page.locator('.cal-head')).toHaveCount(1);
  await expect(page.locator('.cal-days')).toHaveCount(1);
  await expect(page.locator('.cal-foot')).toHaveCount(1);
  await expect(page.locator('.cal-pageno')).toHaveCount(0);
  await expect(page.locator('.cal-week')).toHaveCount(11);
  const heights = await weekHeights(page);
  expect(new Set(heights).size).toBe(1);
  // The weeks fill the sheet: the last one ends at the foot
  const gap = await page.evaluate(() => {
    const weeks = document.querySelector('.cal-weeks').getBoundingClientRect();
    const last = [...document.querySelectorAll('.cal-week')].at(-1).getBoundingClientRect();
    return (weeks.bottom - last.bottom) / weeks.height;
  });
  expect(gap).toBeLessThan(0.02);
});

test('on two A4 pages, every week is the same height on both, even with one week much fuller', async ({ page }) => {
  const many = Array.from({ length: 4 }, (_, n) => ({ id: `e${n}`, title: `Busy thing ${n + 1}`, start: '2027-02-17', end: '', time: '6pm', where: 'Hall', units: 'all' }));
  await open(page, { calendar: { events: many } });
  await openTerm1(page);
  const heights = await weekHeights(page);
  expect(heights).toHaveLength(11);
  expect(new Set(heights).size).toBe(1);
  // One size of text throughout
  const sizes = await page.$$eval('.cal-page', (ps) => ps.map((p) => p.style.getPropertyValue('--cal-fs')));
  expect(new Set(sizes).size).toBe(1);
  await expect(page.locator('.cal-page.cal-overfull, .cal-page.cal-uneven')).toHaveCount(0);
});

test("optionally, each unit's leaders and their contacts at the printout's foot, as their programs list them", async ({ page }) => {
  const server = await open(page);
  // The troop's program keeps its leaders off its own printout: none here either
  server.programs.get('libking1').data.branding = { ...server.programs.get('libking1').data.branding, showLeaders: false };
  await openTerm1(page);
  await expect(page.locator('.cal-leaders')).toHaveCount(0);   // off until it's asked for
  await page.click('#calSettings');
  await page.check('#csLeaders');
  await page.click('.modal button:has-text("Save")');
  expect(server.calendars.get('g1/2027-1').showLeaders).toBe(true);
  const leaders = page.locator('.cal-page').last().locator('.cal-leaders-unit');
  await expect(leaders).toHaveCount(1);
  await expect(leaders).toContainText('Banksia Cubs');
  await expect(leaders).toContainText('Wombat 0491 570 156');
  await expect(leaders).toContainText('Bilby 0491 570 159');
  await expect(page.locator('.cal-page').last()).not.toContainText('Kingfisher Scouts Wombat');
  // Still one page each, the weeks fitting round it; and in the copy that's printed, on A3 too
  await expect(page.locator('.cal-page.cal-overfull')).toHaveCount(0);
  await page.click('[data-cal-paper="a3"]');
  await expect(page.locator('.cal-page .cal-leaders-unit')).toHaveCount(1);
  expect(await page.evaluate(() => { calPrintCopy(); const n = document.querySelectorAll('#calPrint .cal-leaders-unit').length; document.querySelector('#calPrint').remove(); return n; })).toBe(1);
  // Turned off again
  await page.click('#calSettings');
  await page.uncheck('#csLeaders');
  await page.click('.modal button:has-text("Save")');
  await expect(page.locator('.cal-leaders')).toHaveCount(0);
});
