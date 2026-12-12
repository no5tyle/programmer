// What the page may load (its Content-Security-Policy), and the note asking leaders to keep young
// people's details out of programs (docs/premium-plan.md, section 5).
const { test, expect } = require('@playwright/test');
const { openApp, fillCubs } = require('./helpers');

/** Records anything the page's policy blocks, from before the page's own scripts run. */
async function watchPolicy(page) {
  await page.addInitScript(() => {
    window.blocked = [];
    document.addEventListener('securitypolicyviolation', (e) => window.blocked.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
}

test('the policy lets no script in from anywhere but the app itself', async ({ page }) => {
  await page.goto('/');
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  const scripts = /script-src ([^;]+)/.exec(policy)[1].trim().split(/\s+/);
  expect(scripts).toEqual(["'self'"]);
  expect(policy).toContain("object-src 'none'");
});

test('nothing the builder does is blocked by the policy: editing, help, Save file and the PDF', async ({ page }) => {
  await watchPolicy(page);
  const errors = await openApp(page);
  await fillCubs(page);
  await page.click('#btnHelp');
  await page.keyboard.press('Escape');
  await page.click('#btnExport');
  await page.keyboard.press('Escape');
  const pdf = await page.evaluate(async () => (await buildPdf()).size);
  expect(pdf).toBeGreaterThan(10_000);
  // The example activities come from the site itself
  await page.evaluate(() => fillExampleActivities?.());
  expect(await page.evaluate(() => window.blocked)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a logo or icon chosen from a file shows, under the policy', async ({ page }) => {
  await watchPolicy(page);
  const errors = await openApp(page);
  await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 40;
    c.getContext('2d').fillRect(0, 0, 40, 40);
    state.branding.logo = c.toDataURL('image/png');
    renderAll();
  });
  await expect(page.locator('#sheet .doc-logo img')).toHaveJSProperty('complete', true);
  expect(await page.locator('#sheet .doc-logo img').evaluate((img) => img.naturalWidth)).toBe(40);
  expect(await page.evaluate(() => window.blocked)).toEqual([]);
  expect(errors).toEqual([]);
});

test('asks leaders to keep young people\'s details out, under the program but not on the printout', async ({ page }) => {
  await openApp(page);
  await expect(page.locator('#privacyNote')).toContainText("keep young people's names");
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#privacyNote')).toBeHidden();
});

test("a program file's logo or icon that isn't an image is dropped, never put on the page", async ({ page }, info) => {
  await watchPolicy(page);
  const errors = await openApp(page);
  const example = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'examples', 'example-program.json'), 'utf8'));
  const hostile = 'data:image/png;"><iframe id="injected" srcdoc="<b>x</b>"></iframe><img src="';
  example.branding = { ...example.branding, groupName: 'Hostile file', logo: hostile };
  example.challenges = [{ id: 'own', label: 'Own', color: '#555555', icon: hostile }];
  const file = info.outputPath('hostile.json');
  require('fs').writeFileSync(file, JSON.stringify(example));
  await page.click('#btnFile');
  await page.click('#btnImport');
  await page.setInputFiles('#fileJson', file);
  await expect.poll(() => page.evaluate(() => state.branding.groupName)).toBe('Hostile file');
  expect(await page.evaluate(() => [state.branding.logo, state.challenges[0].icon])).toEqual([null, null]);
  await expect(page.locator('#injected')).toHaveCount(0);
  // Even put straight into the state, it isn't drawn
  await page.evaluate((v) => { state.branding.logo = v; state.challenges[0].icon = v; state.rows[0].challenge = 'own'; renderAll(); }, hostile);
  await expect(page.locator('#injected')).toHaveCount(0);
  // SVG data URLs are also dropped
  const svg = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+';
  expect(await page.evaluate((v) => imageSrc(v), svg)).toBeNull();
  expect(errors).toEqual([]);
});

test('hostile JSON fields cannot inject HTML, CSS, CSV formulas or iCalendar lines', async ({ page }, info) => {
  await watchPolicy(page);
  const errors = await openApp(page);
  const example = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'examples', 'example-program.json'), 'utf8'));
  example.options = { ...example.options, orientation: 'landscape } body { display: none' };
  example.branding = { ...example.branding, groupName: 'Hardened file', color: '#111111;background:url(evil)' };
  example.columns[0].align = 'center"><span id="inj-align">x</span><b x="';
  example.categories[0].color = '#eeeeee;position:fixed';
  example.rows[0].id = 'r1"><tr id="inj-row"></tr><tr data-x="\r\nSUMMARY:Spoofed';
  example.rows[0].activity = '=CMD|\' /C calc\'!A0';
  const file = info.outputPath('hostile-fields.json');
  require('fs').writeFileSync(file, JSON.stringify(example));
  await page.click('#btnFile');
  await page.click('#btnImport');
  await page.setInputFiles('#fileJson', file);
  await expect.poll(() => page.evaluate(() => state.branding.groupName)).toBe('Hardened file');
  await expect(page.locator('#inj-align, #inj-row')).toHaveCount(0);
  expect(await page.locator('#pageStyle').textContent()).not.toContain('display: none');
  expect(await page.evaluate(() => [state.options.orientation, state.columns[0].align, state.categories[0].color]))
    .toEqual(['landscape', 'center', '#eeeeee']);
  // CSV neutralizes formulas while keeping bare "-" untouched
  expect(await page.evaluate(() => [csvCell('=1+1'), csvCell('+2+2'), csvCell('-1+1'), csvCell('-'), csvCell(' @SUM(A1)')]))
    .toEqual(["'=1+1", "'+2+2", "'-1+1", '-', "' @SUM(A1)"]);
  // ICS strips CR/LF from UID
  await page.click('#btnExport');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#popover [data-export="ics"]')]);
  const icsFile = info.outputPath('safe.ics');
  await dl.saveAs(icsFile);
  const ics = require('fs').readFileSync(icsFile, 'utf8');
  expect(ics).not.toContain('\r\nSUMMARY:Spoofed');
  expect(errors).toEqual([]);
});

