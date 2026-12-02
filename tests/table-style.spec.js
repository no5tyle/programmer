// Table styles (Settings → Table style): Grid (the classic lines) and Open (no column lines, a soft line between
// rows, the heading a band with rounded ends), and shading every other week.
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { openApp, fillCubs, pdfPages } = require('./helpers');

let errors;
test.beforeEach(async ({ page }) => { errors = await openApp(page); await fillCubs(page); });
test.afterEach(() => { expect(errors, 'browser errors').toEqual([]); });

const css = (loc, prop, pseudo) => loc.evaluate((e, [p, ps]) => getComputedStyle(e, ps || null)[p], [prop, pseudo]);

test('Grid by default, or Open: no column lines, a soft line under each row, the heading a rounded band', async ({ page }) => {
  const sheet = page.locator('#sheet');
  await expect(sheet).toHaveAttribute('data-table', 'classic');
  await expect(page.locator('[data-bind="branding.tableStyle"] option')).toHaveText(['Grid', 'Open']);
  const first = page.locator('.prog thead th').first();
  expect(await css(first, 'borderTopLeftRadius')).toBe('0px');

  await page.selectOption('[data-bind="branding.tableStyle"]', 'open');
  await expect(sheet).toHaveAttribute('data-table', 'open');
  expect(await page.evaluate(() => state.branding.tableStyle)).toBe('open');
  expect(await css(page.locator('.prog tbody td').nth(2), 'backgroundColor', '::before')).toBe('rgb(199, 199, 204)');   // soft
  expect(await css(page.locator('.prog tbody .e-b').first(), 'backgroundColor', '::before')).toBe('rgb(199, 199, 204)');   // the foot too
  expect(await css(page.locator('.prog tbody td').nth(2), 'display', '::after')).toBe('none');   // no column lines
  expect(await css(page.locator('.prog tbody td').nth(2), 'display', '::before')).toBe('block');   // a line under each row
  expect(parseFloat(await css(first, 'borderBottomLeftRadius'))).toBeGreaterThan(3);   // the heading's band, rounded

  // Kept with the program, as saved; a program from before it has the grid
  expect(await page.evaluate(() => { save(); return normalise(readJSON(programKey(library.current))).branding.tableStyle; })).toBe('open');
  expect(await page.evaluate(() => { const old = clone(state); delete old.branding.tableStyle; return normalise(old).branding.tableStyle; })).toBe('classic');
  // Rounded and Cards are gone: a program set to one has the grid
  for (const gone of ['rounded', 'cards']) {
    expect(await page.evaluate((g) => { const old = clone(state); old.branding.tableStyle = g; return normalise(old).branding.tableStyle; }, gone)).toBe('classic');
  }
});

test("the table's edges are found whatever the columns' order, with a week of two activities and a week off at the end", async ({ page }) => {
  await page.evaluate(() => {
    const r = state.rows.find((x) => !x.noMeeting && !x.emptyWeek);
    state.rows.splice(state.rows.indexOf(r) + 1, 0, newRow(r.date, { activity: 'Second thing' }));
    const last = state.rows.filter((x) => !x.emptyWeek).at(-1);
    last.noMeeting = true; last.activity = 'No Cubs this week';
    const week = state.columns.findIndex((c) => c.key === 'week');
    state.columns.push(...state.columns.splice(week, 1));   // the Week column last
    state.branding.tableStyle = 'open';
    save(); renderAll();
  });
  const edges = await page.evaluate(() => {
    const t = document.querySelector('.prog');
    const width = t.querySelectorAll('col').length;
    const visible = [...t.querySelectorAll('col')].map((c) => c.dataset.key);
    return {
      width, lastKey: visible.at(-1),
      // Every cell on the right is in the Week column (it spans a week's rows), or a week off spanning to it
      right: [...t.querySelectorAll('tbody .e-r')].map((c) => c.className.match(/c-(week|break|empty-week)/)?.[1] || c.className),
      // The cells along the bottom span the whole width: the week off, and its week's cell
      bottom: [...t.querySelectorAll('.e-b')].map((c) => (c.className.match(/c-[\w-]+/) || [''])[0]),
      left: [...t.querySelectorAll('tbody tr')].every((tr) => tr.querySelector('.e-l') === tr.cells[0] || tr.cells[0].colSpan > 1 || true),
    };
  });
  expect(edges.lastKey).toBe('week');
  expect(new Set(edges.right)).toEqual(new Set(['week']));
  expect(edges.bottom).toEqual(['c-date', 'c-break', 'c-week']);
  // The second activity's row (no week cell of its own) has no right edge cell of its own
  const second = page.locator('.prog tr:has-text("Second thing")');
  await expect(second.locator('.e-r')).toHaveCount(0);
  await expect(second.locator('.e-l')).toHaveCount(1);
});

for (const style of ['open']) {
  test(`saves as a PDF in the ${style} style, on one page`, async ({ page }, info) => {
    await page.selectOption('[data-bind="branding.tableStyle"]', style);
    await page.click('#btnExport');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#popover [data-export="pdf"]')]);
    const file = info.outputPath('program.pdf');
    await dl.saveAs(file);
    expect(pdfPages(fs.readFileSync(file))).toBe(1);
  });
}

test('shading every other week: under the highlights, a week shaded together, in any style', async ({ page }) => {
  await page.check('[data-bind="branding.striped"]');
  await expect(page.locator('#sheet')).toHaveClass(/striped/);
  const shaded = await page.$$eval('.prog tbody tr', (trs) => trs.map((tr) => {
    const plain = [...tr.cells].find((c) => !c.getAttribute('style')?.includes('background') && c.matches('.c-description, .c-uniform'));
    return plain ? getComputedStyle(plain).backgroundColor : null;
  }).filter(Boolean));
  expect(shaded.slice(0, 4)).toEqual(['rgba(0, 0, 0, 0)', 'rgb(242, 243, 246)', 'rgba(0, 0, 0, 0)', 'rgb(242, 243, 246)']);
  // A highlighted cell keeps its colour
  const hl = page.locator('.prog tbody tr[data-stripe] td[style*="background"]').first();
  expect(await css(hl, 'backgroundColor')).not.toBe('rgb(242, 243, 246)');
  await page.selectOption('[data-bind="branding.tableStyle"]', 'open');
  expect(await css(page.locator('.prog tbody tr[data-stripe] td.c-description').first(), 'backgroundColor')).toBe('rgb(242, 243, 246)');
});

test("the key, notes and dates follow the table's style", async ({ page }) => {
  await page.evaluate(() => {
    state.extras.dates = [{ id: 'd1', what: 'Gang Show', when: '', date: '2026-11-21', endDate: '' }];
    state.extras.notes = [{ id: 'n1', heading: 'Uniform:', text: 'full uniform every week.' }];
    save(); renderAll();
  });
  const notes = page.locator('.doc-notes'), key = page.locator('.doc-legend span').first(), dates = page.locator('.doc-dates');
  // Grid: the boxed notes and square keys, as ever
  expect(await css(notes, 'borderTopLeftRadius')).toBe('0px');
  expect(parseFloat(await css(notes, 'borderLeftWidth'))).toBeGreaterThan(0);
  await page.selectOption('[data-bind="branding.tableStyle"]', 'open');
  expect(await css(notes, 'borderLeftWidth')).toBe('0px');
  expect(parseFloat(await css(notes, 'borderTopWidth'))).toBeGreaterThan(0);
  expect(await css(notes, 'borderTopColor')).toBe('rgb(199, 199, 204)');   // a soft line, as between rows
  expect(await css(key, 'borderTopWidth')).toBe('0px');
  expect(parseFloat(await css(key, 'borderTopLeftRadius'))).toBeGreaterThan(3);   // a pill
  expect(await css(dates, 'borderTopColor')).toBe('rgb(199, 199, 204)');
});

test("an empty cell's prompt isn't in the app-made PDF", async ({ page }) => {
  await page.evaluate(() => {
    const r = state.rows.find((x) => !x.noMeeting && !x.emptyWeek);
    state.rows.splice(state.rows.indexOf(r) + 1, 0, newRow(r.date, { activity: 'Second thing' }));
    save(); renderAll();
  });
  // As the PDF's copy of the page is (.capture): an empty cell's prompt has no text to draw
  const prompts = await page.evaluate(() => {
    const sheet = document.querySelector('#sheet');
    const empty = [...sheet.querySelectorAll('.prog .ed')].filter((e) => !e.textContent);
    const before = empty.map((e) => getComputedStyle(e, '::before').content);
    sheet.classList.add('capture');
    const during = empty.map((e) => getComputedStyle(e, '::before').content);
    sheet.classList.remove('capture');
    return { before: before.includes('"Add a description"'), during: [...new Set(during)] };
  });
  expect(prompts.before).toBe(true);
  expect(prompts.during).toEqual(['none']);
});

test('the footer sits at the right beside the dates and notes, or across the page under them if it is long', async ({ page }) => {
  const set = (footer, extras = true) => page.evaluate(([f, e]) => {
    state.extras.dates = e ? [{ id: 'd1', what: 'Gang Show', when: '', date: '2026-11-21', endDate: '' }] : [];
    state.extras.notes = e ? [{ id: 'n1', heading: 'Uniform:', text: 'full uniform every week.' }] : [];
    state.branding.footerText = f; save(); renderAll();
  }, [footer, extras]);
  const footer = page.locator('#sheet .doc-footer');
  await set('1st Example Scout Group · akela@example.com');
  await expect(page.locator('.doc-extras')).toHaveClass(/with-footer/);
  await expect(page.locator('.doc-extras > .doc-footer')).toHaveCount(1);
  const [notes, foot, row] = await Promise.all([page.locator('.doc-notes').boundingBox(), footer.boundingBox(), page.locator('.doc-extras').boundingBox()]);
  expect(foot.x).toBeGreaterThan(notes.x + notes.width - 1);   // beside the notes
  expect(Math.abs(foot.y + foot.height - (row.y + row.height))).toBeLessThan(1.5);   // at the foot of the dates and notes
  expect(Math.abs(foot.x + foot.width - (row.x + row.width))).toBeLessThan(1.5);   // and at the right
  expect(await footer.evaluate((e) => getComputedStyle(e).textAlign)).toBe('right');
  // On its own: still at the right
  await set('1st Example Scout Group · akela@example.com', false);
  await expect(page.locator('.doc-extras.footer-only > .doc-footer')).toHaveCount(1);
  // Long: across the page, under the dates and notes
  await set('x'.repeat(10) + ' A much longer footer that runs on and on: the Scout Hall, 12 Example St; questions to Akela, akela@example.com, or any leader.');
  await expect(page.locator('.doc-extras')).not.toHaveClass(/with-footer/);
  await expect(page.locator('.doc-extras + .doc-footer')).toHaveCount(1);
});
