// The page's parts that are set in Settings (the logo, group name, title, leaders, notes, dates, key, footer):
// outlined while the pointer's on one, with an Edit button that opens Settings there, scrolled to the field, the
// cursor in it.
const { test, expect } = require('@playwright/test');
const { openApp, fillCubs } = require('./helpers');

let errors;
test.beforeEach(async ({ page }) => {
  errors = await openApp(page);
  await fillCubs(page);
  await page.evaluate(() => {
    state.branding.footerText = '1st Example Scout Group';
    state.branding.headerNote = 'Bring a hat to every outdoor activity';
    state.extras.dates = [{ id: 'd1', what: 'Gang Show', when: '', date: '2026-11-21', endDate: '' }];
    state.extras.notes = [{ id: 'n1', heading: 'Uniform:', text: 'full uniform every week.' }];
    setSettingsOpen(false); save(); renderAll();
  });
});
test.afterEach(() => { expect(errors, 'browser errors').toEqual([]); });

/** Hovers a part of the page and presses its Edit button. */
async function edit(page, part) {
  await page.hover(`#sheet ${part}`);
  await expect(page.locator(`#sheet ${part}`)).toHaveClass(/edit-hover/);
  await expect(page.locator('#editChip')).toBeVisible();
  await page.click('#editChip');
}
const focused = (page) => page.evaluate(() => { const e = document.activeElement; return e?.dataset.bind || (e?.dataset.list ? `${e.dataset.list}:${e.dataset.field}` : e?.id); });

for (const [part, field, label] of [
  ['.doc-group', 'branding.groupName', 'Edit the group name in Settings'],
  ['.doc-title', 'branding.titleTemplate', 'Edit the title in Settings'],
  ['.doc-note', 'branding.headerNote', 'Edit the heading note in Settings'],
  ['.doc-leaders', 'leaders:name', 'Edit the leaders in Settings'],
  ['.doc-dates', 'dates:what', 'Edit the dates in Settings'],
  ['.doc-notes', 'notes:heading', 'Edit the notes in Settings'],
  ['.doc-footer', 'branding.footerText', 'Edit the footer in Settings'],
  ['.doc-logo', 'btnLogo', 'Edit the logo in Settings'],
]) {
  test(`${part}: Edit opens Settings at its field, unfolded, with the cursor in it`, async ({ page }) => {
    await page.hover(`#sheet ${part}`);
    await expect(page.locator('#editChip')).toHaveAttribute('aria-label', label);
    await page.click('#editChip');
    await expect(page.locator('#sidebar')).toBeVisible();
    await expect.poll(() => focused(page)).toBe(field);
    const target = page.locator('#sidebar :focus');
    await expect(target).toBeInViewport();
    expect(await target.evaluate((e) => !!e.closest('details')?.open)).toBe(true);
    await expect(page.locator('#editChip')).toBeHidden();
  });
}

test('the key of highlights opens More settings, then its card', async ({ page }) => {
  expect(await page.evaluate(() => document.querySelector('#moreSettings').open)).toBe(false);
  await edit(page, '.doc-legend');
  await expect.poll(() => focused(page)).toBe('categories:label');
  expect(await page.evaluate(() => document.querySelector('#moreSettings').open)).toBe(true);
});

test("isn't offered in full screen, which is for looking at the program", async ({ page }) => {
  await page.click('#btnFull');
  await page.hover('#sheet .doc-title');
  await expect(page.locator('#editChip')).toBeHidden();
  await expect(page.locator('#sheet .edit-hover')).toHaveCount(0);
});

test('the outline and the button never print, nor go in the PDF', async ({ page }) => {
  await page.hover('#sheet .doc-title');
  await expect(page.locator('#editChip')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#editChip')).toBeHidden();
  expect(await page.locator('#sheet .doc-title').evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('none');
  await page.emulateMedia({ media: 'screen' });
  expect(await page.evaluate(() => { const s = document.querySelector('#sheet'); s.classList.add('capture'); const o = getComputedStyle(s.querySelector('.doc-title')).outlineStyle; s.classList.remove('capture'); return o; })).toBe('none');
});

test('the button goes when the pointer leaves', async ({ page }) => {
  await page.hover('#sheet .doc-title');
  await expect(page.locator('#editChip')).toBeVisible();
  await page.mouse.move(5, 500);
  await expect(page.locator('#editChip')).toBeHidden();
  await expect(page.locator('#sheet .edit-hover')).toHaveCount(0);
});
