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

test("Cards: a week is one band, the same height across its row, highlights included, with a gap between weeks", async ({ page }) => {
  await page.evaluate(() => {
    const r = state.rows.find((x) => !x.noMeeting && !x.emptyWeek);
    state.rows.splice(state.rows.indexOf(r) + 1, 0, newRow(r.date, { activity: 'Second thing' }));
    state.branding.tableStyle = 'cards';
    save(); renderAll();
  });
  // Every cell in a week's first row is painted from the same top (a highlight's colour stays out of the gap)
  const tops = await page.$$eval('.prog tbody tr[data-wk-first]', (trs) => trs.slice(0, 4).map((tr) => [...new Set([...tr.cells].map((c) => {
    const cs = getComputedStyle(c);
    return Math.round((c.getBoundingClientRect().top + parseFloat(cs.borderTopWidth) * (cs.backgroundClip === 'padding-box' ? 1 : 0)) * 10) / 10;
  }))].length));
  expect(tops).toEqual([1, 1, 1, 1]);
  expect(await page.$$eval('.prog tbody td[style*="background"]', (tds) => [...new Set(tds.map((t) => getComputedStyle(t).backgroundClip))])).toEqual(['padding-box']);
  // The week of two: its week cell spans both, rounded top and bottom; its second row has no gap above it
  const weekCell = page.locator('.prog tbody tr[data-wk-first] td.c-week').first();
  await expect(weekCell).toHaveClass(/g-t/);
  await expect(weekCell).toHaveClass(/g-b/);
  const second = page.locator('.prog tr:has-text("Second thing") td').first();
  expect(parseFloat(await css(second, 'borderTopWidth'))).toBeLessThan(2);
  // The gap between weeks (0.8mm, about 3px) is wider than the hairline between a week's own rows
  expect(parseFloat(await css(page.locator('.prog tbody tr[data-wk-first] td').nth(3), 'borderTopWidth'))).toBeGreaterThan(2.5);
});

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
  await page.selectOption('[data-bind="branding.tableStyle"]', 'cards');
  expect(await css(page.locator('.prog tbody tr[data-stripe] td.c-description').first(), 'backgroundColor')).toBe('rgb(226, 228, 234)');
});

test("the key, notes and dates follow the table's style", async ({ page }) => {
  await page.evaluate(() => {
    state.extras.dates = [{ id: 'd1', what: 'Gang Show', when: '', date: '2026-11-21', endDate: '' }];
    state.extras.notes = [{ id: 'n1', heading: 'Uniform:', text: 'full uniform every week.' }];
    save(); renderAll();
  });
  const notes = page.locator('.doc-notes'), key = page.locator('.doc-legend span').first(), dates = page.locator('.doc-dates');
  expect(await css(notes, 'borderTopLeftRadius')).toBe('0px');
  await page.selectOption('[data-bind="branding.tableStyle"]', 'rounded');
  expect(parseFloat(await css(notes, 'borderTopLeftRadius'))).toBeGreaterThan(5);
  expect(parseFloat(await css(notes, 'borderLeftWidth'))).toBe(2);   // 1.5pt, the table's edge
  expect(parseFloat(await css(key, 'borderTopLeftRadius'))).toBeGreaterThan(3);
  await page.selectOption('[data-bind="branding.tableStyle"]', 'open');
  expect(await css(notes, 'borderLeftWidth')).toBe('0px');
  expect(parseFloat(await css(notes, 'borderTopWidth'))).toBeGreaterThan(0);
  expect(await css(notes, 'borderTopColor')).toBe('rgb(199, 199, 204)');   // a soft line, as between rows
  expect(await css(key, 'borderTopWidth')).toBe('0px');
  await page.selectOption('[data-bind="branding.tableStyle"]', 'cards');
  for (const box of [notes, dates]) expect(await css(box, 'backgroundColor')).toBe('rgb(240, 241, 244)');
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
