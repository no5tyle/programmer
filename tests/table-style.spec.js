// Table styles (Settings → Table style): Grid (the classic lines), Rounded (a rounded outer edge, soft lines
// inside) and Open (no column lines, a line between rows). The outer edge is drawn on the cells along it.
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { openApp, fillCubs, pdfPages } = require('./helpers');

let errors;
test.beforeEach(async ({ page }) => { errors = await openApp(page); await fillCubs(page); });
test.afterEach(() => { expect(errors, 'browser errors').toEqual([]); });

const css = (loc, prop, pseudo) => loc.evaluate((e, [p, ps]) => getComputedStyle(e, ps || null)[p], [prop, pseudo]);

test('Grid by default; Rounded rounds the outer corners and softens the lines inside; Open has no column lines', async ({ page }) => {
  const sheet = page.locator('#sheet');
  await expect(sheet).toHaveAttribute('data-table', 'classic');
  await expect(page.locator('[data-bind="branding.tableStyle"]')).toHaveValue('classic');
  const first = page.locator('.prog thead th').first();
  expect(await css(first, 'borderTopLeftRadius')).toBe('0px');

  await page.selectOption('[data-bind="branding.tableStyle"]', 'rounded');
  await expect(sheet).toHaveAttribute('data-table', 'rounded');
  expect(await page.evaluate(() => state.branding.tableStyle)).toBe('rounded');
  expect(parseFloat(await css(first, 'borderTopLeftRadius'))).toBeGreaterThan(5);
  expect(parseFloat(await css(page.locator('.prog .e-b.e-r').first(), 'borderBottomRightRadius'))).toBeGreaterThan(5);
  expect(await css(page.locator('.prog tbody td:not(.e-r)').first(), 'backgroundColor', '::after')).toBe('rgb(199, 199, 204)');   // soft inner lines
  expect(await css(page.locator('.prog .e-r').first(), 'display', '::after')).toBe('none');   // the edge, not a line, on the right

  await page.selectOption('[data-bind="branding.tableStyle"]', 'open');
  await expect(sheet).toHaveAttribute('data-table', 'open');
  expect(await css(page.locator('.prog tbody td').nth(2), 'display', '::after')).toBe('none');   // no column lines
  expect(await css(page.locator('.prog tbody td').nth(2), 'display', '::before')).toBe('block');   // a line under each row
  expect(parseFloat(await css(first, 'borderBottomLeftRadius'))).toBeGreaterThan(3);   // the heading's band, rounded

  // Kept with the program, as saved; a program from before it has the grid
  expect(await page.evaluate(() => { save(); return normalise(readJSON(programKey(library.current))).branding.tableStyle; })).toBe('open');
  expect(await page.evaluate(() => { const old = clone(state); delete old.branding.tableStyle; return normalise(old).branding.tableStyle; })).toBe('classic');
});

test("the edge is found whatever the columns' order, with a week of two activities and a week off at the end", async ({ page }) => {
  await page.evaluate(() => {
    const r = state.rows.find((x) => !x.noMeeting && !x.emptyWeek);
    state.rows.splice(state.rows.indexOf(r) + 1, 0, newRow(r.date, { activity: 'Second thing' }));
    const last = state.rows.filter((x) => !x.emptyWeek).at(-1);
    last.noMeeting = true; last.activity = 'No Cubs this week';
    const week = state.columns.findIndex((c) => c.key === 'week');
    state.columns.push(...state.columns.splice(week, 1));   // the Week column last
    state.branding.tableStyle = 'rounded';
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

for (const style of ['rounded', 'open']) {
  test(`saves as a PDF in the ${style} style, on one page`, async ({ page }, info) => {
    await page.selectOption('[data-bind="branding.tableStyle"]', style);
    await page.click('#btnExport');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#popover [data-export="pdf"]')]);
    const file = info.outputPath('program.pdf');
    await dl.saveAs(file);
    expect(pdfPages(fs.readFileSync(file))).toBe(1);
  });
}
