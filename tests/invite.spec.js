// Invited to a group (on the account site) and sent straight here: asked to join it, rather than left to start alone.
// The API is stood in for by tests/account-helpers.js.
const { test, expect } = require('@playwright/test');
const { mockAccount, SIGN_IN_LINK } = require('./account-helpers');
const { fontsLoaded } = require('./helpers');

const UNITS = [{ id: 'banksia', name: 'Banksia Cubs', section: 'cubs' }];
const INVITE = { id: 'i1', group: { id: 'g1', name: '1st Wattle Creek' }, role: 'leader', gearRole: 'leader', note: 'Kaa', invitedBy: 'Akela', units: UNITS };

let errors;
test.afterEach(() => { expect(errors, 'browser errors').toEqual([]); });

async function open(page) {
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00+10:30'));
  const server = await mockAccount(page, { signedIn: true, limit: 1 });
  server.invites = [{ ...INVITE }];
  server.libraries.set('g1', { units: UNITS, styling: { shared: { groupName: '1st Wattle Creek' } }, region: 'SA' });
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(SIGN_IN_LINK);
  await fontsLoaded(page);
  return server;
}

test('signed in with an invite: asked to join, with their name, instead of the setup wizard; then the group is in view', async ({ page }) => {
  const server = await open(page);
  const box = page.locator('#modal .modal');
  await expect(box.locator('h2')).toHaveText('Join 1st Wattle Creek?');
  await expect(box).toContainText("Akela has invited you to join 1st Wattle Creek to plan Banksia Cubs's programs.");
  await expect(page.locator('.wz')).toHaveCount(0);
  // No name yet: asked for, starting with the one the invite was made with
  await expect(page.locator('#joinName')).toHaveValue('Kaa');
  await page.fill('#joinName', '');
  await box.locator('.btn-primary').click();
  await expect(page.locator('#toasts .toast.error')).toContainText('Enter your name');
  await page.fill('#joinName', 'Kaa the python');
  await box.locator('.btn-primary').click();
  await expect(page.locator('#emptyState h2')).toHaveText('Your programs are with 1st Wattle Creek');
  await expect(page.locator('.dir-unit[data-unit="banksia"]')).toBeVisible();
  expect(server.name).toBe('Kaa the python');
  expect(server.called('POST /invites/i1/accept')).toHaveLength(1);
  // The empty program started for them before they joined is gone: the group's are theirs now
  await expect.poll(() => server.live().length).toBe(0);
  await expect(page.locator('[data-dir-join]')).toHaveCount(0);
});

test('"Not now": no wizard, and the programs list still offers to join', async ({ page }) => {
  const server = await open(page);
  await page.locator('#modal .modal .btn-text').click();
  await expect(page.locator('.wz')).toHaveCount(0);
  await expect(page.locator('.dir-invite')).toContainText('1st Wattle Creek has invited you');
  await page.click('[data-dir-join]');
  await page.locator('#modal .modal .btn-primary').click();
  await expect(page.locator('#emptyState h2')).toHaveText('Your programs are with 1st Wattle Creek');
  expect(server.groups.map((g) => g.id)).toEqual(['g1']);
});

test('signed out, the setup wizard says how to join a group they were invited to', async ({ page }) => {
  await mockAccount(page, { signedIn: false });
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('.wz-invited')).toContainText('Invited to a group? Sign in with the email you were invited at');
});
