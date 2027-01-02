import { expect, test, type Locator, type Page } from '@playwright/test';
import { addProvider, adminApi, kid, PASSWORD, pageFor, signInService } from './household.ts';

const menu = (page: Page) => page.getByRole('button', { name: /^Account menu for/ });

const HOME = { provider: 'home', providerName: 'Home login', enabled: true, connectedAt: null, lastUsedAt: null };
const WORK = { ...HOME, provider: 'work', providerName: 'Work' };

/** A parent of the family, who is not its admin. */
async function parent(request: Parameters<typeof adminApi>[0], name: string) {
  const response = await request.post('/api/family', { data: { name, role: 'parent', color: '#fab387', username: name.toLowerCase(), password: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).id as string;
}

test('the account menu has everything in order, with the version', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex', { colorScheme: 'light' });
  await page.goto('/');
  await menu(page).click();
  const items = page.locator('.account-menu').locator('button, a');
  await expect(items).toContainText(['Dark mode', 'Settings', 'Integrations', 'Admin', 'Sign out', 'GitHub', /^\s*(dev|\d+\.\d+\.\d+)\s*$/]);
  await expect(page.getByRole('link', { name: /Version / })).toHaveAttribute('href', 'https://github.com/dodgerbluee/famOS/releases');
  await expect(page.getByRole('link', { name: 'Horizon on GitHub' })).toHaveAttribute('href', 'https://github.com/dodgerbluee/famOS');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeFocused();

  await kid(request, 'Robin');
  const theirs = await pageFor(browser, 'robin');
  await theirs.goto('/');
  await menu(theirs).click();
  await expect(theirs.getByRole('button', { name: 'Sign out' })).toBeVisible();
  for (const name of ['Settings', 'Integrations', 'Admin']) await expect(theirs.getByRole('link', { name })).toHaveCount(0);
});

test('light and dark follow the device until someone chooses', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex', { colorScheme: 'light' });
  const theme = page.locator('html');
  await page.goto('/settings/appearance');
  await expect(theme).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(theme).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await page.reload();
  await expect(theme).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
});

test('drawing a page never hides that the device went dark', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex', { colorScheme: 'light' });
  // Chromium drops the event for a change that was already read.
  await page.addInitScript(() => {
    const { get } = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'matches')!;
    Object.assign(window, { themeReads: 0 });
    Object.defineProperty(MediaQueryList.prototype, 'matches', {
      configurable: true,
      get(this: MediaQueryList) {
        if (this.media.includes('prefers-color-scheme')) (window as unknown as { themeReads: number }).themeReads++;
        return get!.call(this);
      },
    });
  });
  await page.goto('/settings/appearance');
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  // One before the first paint, one when the app starts.
  expect(await page.evaluate(() => (window as unknown as { themeReads: number }).themeReads)).toBeLessThanOrEqual(2);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('a wall screen stays dark and stays signed in', async ({ browser, request }) => {
  await adminApi(request);
  const { pairingToken } = await (await request.post('/api/kiosks', { data: { name: 'Hall' } })).json() as { pairingToken: string };
  const context = await browser.newContext({ colorScheme: 'light', viewport: { width: 1920, height: 1080 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`/kiosk/pair/${pairingToken}`);
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await menu(page).click();
  for (const name of ['Settings', 'Integrations', 'Admin']) await expect(page.getByRole('link', { name })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  // The releases page would leave Horizon, with no way back on a wall.
  await expect(page.locator('p.horizon-build')).toBeVisible();
  await expect(page.getByRole('link', { name: /Version |GitHub/ })).toHaveCount(0);
});

test('old addresses still open the right place, and a reload stays there', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  for (const [from, to] of [
    ['/settings', '/settings/family'], ['/settings?section=display', '/settings/family'], ['/settings?section=family', '/settings/people'],
    ['/settings?section=kiosks', '/settings/kiosks'], ['/settings?section=sso', '/admin/sign-in'], ['/batch', '/admin/jobs'],
    ['/settings/integrations?service=gatus', '/integrations/gatus'], ['/settings?section=integrations&service=mqtt', '/integrations/mqtt'], ['/integrations', '/integrations/weather'],
  ]) {
    await page.goto(from);
    await expect(page).toHaveURL(to);
  }
  await page.goto('/settings/account');
  await page.reload();
  await expect(page.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('a form asks before it is thrown away, however someone leaves', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/cash');
  await page.getByRole('link', { name: 'Friends and family' }).click();
  await page.getByRole('button', { name: 'Add person' }).click();
  const form = page.getByRole('dialog', { name: 'Add a person' });
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await form.getByLabel('Name', { exact: true }).fill('Grandma');
  const ask = page.getByRole('dialog', { name: 'Discard changes?' });
  for (const leave of [
    () => form.getByRole('button', { name: 'Cancel' }).click(),
    () => form.getByRole('button', { name: 'Close dialog' }).click(),
    () => page.keyboard.press('Escape'),
    () => page.goBack(),
  ]) {
    await leave();
    await expect(ask.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    await expect(ask).toBeHidden();
    await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Grandma');
  }
  await page.keyboard.press('Escape');
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add person' })).toBeFocused();
});

test('something can be added, changed and deleted in Settings', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/cash');
  await page.getByRole('button', { name: 'Add quick reward' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('Raked leaves');
  await dialog.getByLabel(/^Usual amount/).fill('3.50');
  await dialog.getByRole('button', { name: 'Add quick reward' }).click();
  await expect(page.locator('.hz-row', { hasText: 'Raked leaves' })).toContainText('$3.50');
  await page.getByRole('button', { name: 'Edit Raked leaves' }).click();
  await dialog.getByLabel('Reason').fill('Raked the yard');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Edit Raked the yard' }).click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog', { name: 'Remove Raked the yard?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Raked the yard')).toHaveCount(0);
});

test('a failed save keeps the form and says why', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Change password' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change password' });
  await dialog.getByLabel('Current password').fill('not this one');
  await dialog.getByLabel('New password').fill('another-long-one');
  await dialog.getByLabel('Confirm password').fill('another-long-two');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not the same/);
  await dialog.getByLabel('Confirm password').fill('another-long-one');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await expect(dialog.getByLabel('New password')).toHaveValue('another-long-one');
});

test('a new password signs the other devices out, and this one stays', async ({ browser, request }) => {
  await adminApi(request);
  await parent(request, 'Sam');
  const page = await pageFor(browser, 'sam');
  const other = await pageFor(browser, 'sam');
  await page.goto('/settings/account');
  await expect(page.getByText('Signed in on 1 other device')).toBeVisible();
  await page.getByRole('button', { name: 'Change password' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByLabel('New password').fill('correct-horse-2');
  await dialog.getByLabel('Confirm password').fill('correct-horse-2');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('You are not signed in anywhere else.')).toBeVisible();
  await other.goto('/');
  await expect(other).toHaveURL(/login/);
  await page.goto('/admin');
  await expect(page).toHaveURL('/');
});

test('an admin stops someone signing in and lets them back', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Jo');
  const page = await pageFor(browser, 'alex');
  const signIn = async () => (await (await browser.newContext()).request.post('/api/auth/login', { data: { username: 'jo', password: PASSWORD } })).status();
  await page.goto('/admin/users');
  for (const status of [401, 200]) {
    await page.getByRole('button', { name: 'Edit Jo' }).click();
    await page.getByRole('dialog').getByLabel('Can sign in').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await signIn()).toBe(status);
  }
  await request.delete(`/api/family/${id}`);
});

test('a saved key is never sent back, and stays when its field is left empty', async ({ browser, request }) => {
  await adminApi(request);
  await request.put('/api/settings', { data: { seerr_url: 'http://127.0.0.1:1', seerr_api_key: 'hidden-key' } });
  const page = await pageFor(browser, 'alex');
  await page.goto('/integrations/overseerr');
  const main = page.getByRole('main');
  await expect(main.getByLabel('API key', { exact: true })).toHaveValue('');
  await expect(main).toContainText('Saved. Leave blank to keep it.');
  const save = main.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await main.getByLabel('Address').fill('http://127.0.0.1:1/');
  await save.click();
  await expect(save).toBeDisabled();
  await expect(main.getByLabel('Address')).toHaveValue('http://127.0.0.1:1/');
  expect((await (await request.get('/api/settings')).json()).seerr_api_key).toBe('********');
  await main.getByLabel('API key', { exact: true }).fill('another-key');
  await page.getByRole('link', { name: 'Gatus' }).click();
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Keep editing' }).click();
  await expect(main.getByLabel('API key', { exact: true })).toHaveValue('another-key');
  await save.click();
  await expect(main.getByLabel('API key', { exact: true })).toHaveValue('');
  await main.getByRole('button', { name: 'Test connection' }).click();
  await expect(main.locator('.hz-section .hz-badge')).toContainText('Error');
  await main.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('dialog', { name: 'Disconnect Overseerr?' }).getByRole('button', { name: 'Disconnect' }).click();
  await expect(main.locator('.hz-section .hz-badge')).toContainText('Off');
  expect((await (await request.get('/api/settings')).json()).seerr_api_key).toBeFalsy();
});

test('logs can be read and filtered by an admin', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/admin/logs');
  await expect(page.getByText(/alex signed in from/).first()).toBeVisible();
  await page.getByRole('button', { name: /^Show/ }).click();
  await page.getByRole('option', { name: 'Errors', exact: true }).click();
  await expect(page.getByText(/alex signed in from/)).toHaveCount(0);
});

test('someone who only uses single sign-on can be edited and turned off', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Kim');
  const page = await pageFor(browser, 'alex');
  // Linking needs a real provider, so the server's answers are changed to say it happened.
  const saved: Record<string, unknown>[] = [];
  await page.route('**/api/family', async (route) => {
    const members = await (await request.get('/api/family')).json() as { id: string }[];
    await route.fulfill({ json: members.map((member) => (member.id === id ? { ...member, canLogin: false, singleSignOn: true } : member)) });
  });
  await page.route(`**/api/family/${id}`, async (route) => {
    if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON());
    await route.continue();
  });
  await page.goto('/settings/people');
  await expect(page.locator('main')).toContainText('Kim');
  await page.getByRole('button', { name: 'Edit Kim' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Kimberly');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Edit Kimberly' }).click();
  await dialog.getByLabel('Can sign in').click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  expect(saved.map(({ disabled, password }) => ({ disabled, password }))).toEqual([{}, { disabled: true }]);
  const users = await (await request.get('/api/admin/users')).json() as { id: string; disabled: boolean }[];
  expect(users.find((user) => user.id === id)?.disabled).toBe(true);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await request.delete(`/api/family/${id}`);
});

test('an admin disconnects one provider of someone who has a password', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Jo');
  const page = await pageFor(browser, 'alex');
  // Linking needs a real provider, so the server's answers are changed to say it happened.
  let connections = [HOME, WORK];
  let canLogin = false;
  const asked: unknown[] = [];
  await page.route('**/api/family', async (route) => {
    const members = await (await request.get('/api/family')).json() as { id: string }[];
    await route.fulfill({ json: members.map((member) => (member.id === id ? { ...member, canLogin, singleSignOn: connections.length > 0 } : member)) });
  });
  await page.route('**/api/admin/users', async (route) => {
    const users = await (await request.get('/api/admin/users')).json() as { id: string }[];
    await route.fulfill({ json: users.map((user) => (user.id === id ? { ...user, hasPassword: canLogin, connections } : user)) });
  });
  await page.route('**/api/admin/users/*/disconnect', async (route) => {
    asked.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
    if (asked.length === 1) return route.fulfill({ status: 500, json: { error: 'could not disconnect it' } });
    connections = [WORK];
    return route.fulfill({ json: { status: 'ok' } });
  });
  // The dashboard's answer has the family too. It comes last here, as it can on a slow server.
  let sendDashboard = () => {};
  const familyShown = new Promise<void>((resolve) => { sendDashboard = resolve; });
  await page.route('**/api/dashboard', async (route) => {
    await familyShown;
    await route.continue();
  });
  const dashboard = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/dashboard');
  await page.goto('/admin/users');
  await expect(page.getByRole('button', { name: 'Edit Jo' })).toBeVisible();
  sendDashboard();
  await (await dashboard).finished();
  await page.getByRole('button', { name: 'Edit Alex' }).click();
  const form = page.getByRole('dialog', { name: /^Edit/ });
  await expect(form.getByText('Single sign-on', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Edit Jo' }).click();
  await expect(form.getByText('Set a password first, or they can’t get in')).toBeVisible();
  for (const name of ['Home login', 'Work']) await expect(form.getByRole('button', { name: `Disconnect ${name}` })).toBeDisabled();

  canLogin = true;
  await page.reload();
  await page.getByRole('button', { name: 'Edit Jo' }).click();
  await form.getByLabel('Name', { exact: true }).fill('Joanna');
  await expect(form.getByText('They can also sign in with their password')).toBeVisible();
  await form.getByRole('button', { name: 'Disconnect Home login' }).click();
  const question = page.getByRole('dialog', { name: 'Disconnect Home login for Jo?' });
  await expect(question).toContainText('To keep someone out, disable the account instead.');
  await question.getByRole('button', { name: 'Disconnect' }).click();
  await expect(question.getByRole('alert')).toHaveText('could not disconnect it');
  await question.getByRole('button', { name: 'Disconnect' }).click();
  await expect(question).toBeHidden();
  await expect(form.getByRole('button', { name: /^Disconnect/ })).toHaveCount(1);
  await expect(form.getByRole('button', { name: 'Disconnect Work' })).toBeVisible();
  // What was typed in the form is still there.
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Joanna');
  const once = [`/api/admin/users/${id}/disconnect`, { provider: 'home' }];
  expect(asked).toEqual([once, once]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await request.delete(`/api/family/${id}`);
});

test('editing someone under People keeps their email and leaves them turned off', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Lou');
  expect((await request.put(`/api/family/${id}`, { data: { email: 'lou@example.com', disabled: true } })).ok()).toBeTruthy();
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/people');
  await page.getByRole('button', { name: 'Edit Lou' }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Louis');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(await (await request.get(`/api/family/${id}`)).json()).toMatchObject({ name: 'Louis', email: 'lou@example.com', disabled: true });
  await request.delete(`/api/family/${id}`);
});

test('a username is changed in the profile, with the current password', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Ray');
  const page = await pageFor(browser, 'ray');
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Username').fill('raymond');
  await dialog.getByLabel('Current password').fill('not this one');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('main')).toContainText('raymond');
  await request.delete(`/api/family/${id}`);
});

test('a photo is cropped in the form itself, which asks before it is thrown away', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const form = page.getByRole('dialog', { name: 'Edit profile' });
  const picture = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 200;
    canvas.getContext('2d')!.fillRect(0, 0, 300, 200);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  const choose = () => form.locator('input[type=file]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: picture });
  await choose();
  const crop = form.getByRole('group', { name: 'Adjust photo' });
  await expect(crop).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Keep editing' }).click();
  await crop.getByRole('button', { name: 'Use photo' }).click();
  await expect(crop).toBeHidden();
  await expect(form.getByRole('button', { name: 'Remove photo' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a service is tested with what is typed, and nothing is saved', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/integrations/gatus');
  const main = page.getByRole('main');
  await main.getByLabel('Address').fill('http://127.0.0.1:1');
  await main.getByRole('button', { name: 'Test connection' }).click();
  await expect(main.getByText('Gatus is not answering')).toBeVisible();
  await expect(main.getByLabel('Address')).toHaveValue('http://127.0.0.1:1');
  expect((await (await request.get('/api/settings')).json()).gatus_url).toBeFalsy();
});

test('Home Assistant is on the Integrations page, for an admin', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Max');
  const page = await pageFor(browser, 'alex');
  await page.goto('/integrations/home-assistant');
  const main = page.getByRole('main');
  await main.getByLabel('Address').fill('http://127.0.0.1:1');
  await main.getByLabel('Access token').fill('made-up');
  await main.getByRole('button', { name: 'Test connection' }).click();
  await expect(main.getByText(/Could not read Home Assistant areas/)).toBeVisible();
  const other = await pageFor(browser, 'max');
  await other.goto('/integrations/home-assistant');
  await expect(other).toHaveURL('/integrations/weather');
  await expect(other.getByRole('link', { name: 'Home Assistant' })).toHaveCount(0);
  await request.delete(`/api/family/${id}`);
});

test('connecting an account after single sign-on asks for its password', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  const sent: unknown[] = [];
  await page.route('**/api/auth/oauth/link', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { username: 'alex', provider: 'Home login' } });
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 401, json: { error: 'wrong password' } });
  });
  await page.goto('/auth/oauth/connect');
  await expect(page.getByText('An account named alex already exists. Enter its password to connect it.')).toBeVisible();
  await page.getByLabel('Password').fill('a-guess');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(sent).toEqual([{ password: 'a-guess' }]);
  expect(new URL(page.url()).search).toBe('');
});

test('a new email asks for the current password', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Pat');
  const page = await pageFor(browser, 'pat');
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Current password')).toHaveCount(0);
  await dialog.getByLabel('Email').fill('pat@example.com');
  await dialog.getByLabel('Current password').fill('not this one');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('pat@example.com')).toBeVisible();
  await request.delete(`/api/family/${id}`);
});

test('a sign-in provider can be tested before it is saved', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/admin/sign-in');
  await page.getByRole('button', { name: 'Add provider' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Test' })).toBeDisabled();
  await dialog.getByLabel(/^Address/).fill('http://127.0.0.1:1');
  await dialog.getByRole('button', { name: 'Test' }).click();
  await expect(dialog.getByText('The address does not work: nothing answers there')).toBeVisible();
  // The answer is about those settings only.
  await dialog.getByLabel(/^Address/).fill('http://127.0.0.1:2');
  await expect(dialog.getByText('Tries these settings without saving')).toBeVisible();
  expect((await (await request.get('/api/admin/oauth-providers')).json() ?? []).length).toBe(0);
});

test('the callback address is copied from the provider form, also without https', async ({ browser, request }) => {
  await adminApi(request);
  const { callbackUrl } = await (await request.get('/api/admin/sign-in')).json() as { callbackUrl: string };
  const page = await pageFor(browser, 'alex', { permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 390, height: 844 } });
  await page.goto('/admin/sign-in');
  await page.getByRole('button', { name: 'Add provider' }).click();
  const dialog = page.getByRole('dialog');
  expect(await dialog.evaluate((element) => [element.scrollTop, element.scrollWidth - element.clientWidth])).toEqual([0, 0]);
  await expect(dialog.getByText(callbackUrl, { exact: true })).toBeVisible();
  const copy = dialog.getByRole('button', { name: 'Copy callback address' });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await copy.click();
  await expect(copy).toHaveText(/Copied/);
  expect(await clipboard()).toBe(callbackUrl);
  await expect(copy).toHaveText('Copy', { timeout: 4000 });

  // Over plain http there is no clipboard to write to, only the older way.
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('something else');
    navigator.clipboard.writeText = () => Promise.reject(new Error('not allowed'));
  });
  await copy.click();
  await expect(copy).toHaveText(/Copied/);
  expect(await clipboard()).toBe(callbackUrl);

  await page.evaluate(() => { document.execCommand = () => false; });
  await copy.click();
  await expect(dialog.getByText('Could not copy. Select the address and copy it yourself.')).toBeVisible();
  await expect(copy).toHaveText('Copy');

  // The page has a row of its own.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => navigator.clipboard.writeText('').catch(() => undefined));
  await page.reload();
  await expect(page.getByText(`Enter it at your provider: ${callbackUrl}`)).toBeVisible();
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('Callback address copied')).toBeVisible();
  expect(await clipboard()).toBe(callbackUrl);
});

test('an answer that comes in while a page is being drawn is shown', async ({ browser, request }) => {
  await adminApi(request);
  const family = await (await request.get('/api/family')).json();
  const { cookies } = await (await pageFor(browser, 'alex')).context().storageState();
  // The account menu asks first, and its answer can land in the middle of the page's
  // first draw. That was missed about once in twenty times, with nothing in the cache.
  for (let wait = 0; wait < 40; wait++) {
    const context = await browser.newContext();
    await context.addCookies(cookies);
    const page = await context.newPage();
    await page.route('**/api/family', async (route) => {
      await new Promise((done) => setTimeout(done, wait % 10));
      await route.fulfill({ json: family });
    });
    await page.goto('/settings/people');
    await expect(page.getByRole('button', { name: 'Edit Alex' })).toBeVisible();
    await context.close();
  }
});

test('an old answer that comes in late does not replace newer news', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Robin');
  const page = await pageFor(browser, 'alex');
  // Holds back the first answer until the test has changed what it says.
  let letGo = () => {};
  const held = new Promise<void>((done) => { letGo = done; });
  let caught = () => {};
  const asked = new Promise<void>((done) => { caught = done; });
  await page.route('**/api/dashboard', async (route) => {
    const answer = await request.get('/api/dashboard');
    caught();
    await held;
    await route.fulfill({ response: answer });
  }, { times: 1 });
  const cents = async () => ((await (await request.get('/api/cash/accounts')).json()) as { memberId: string; balance: number }[]).find((account) => account.memberId === id)!.balance;
  const socket = page.waitForEvent('websocket');
  await page.goto('/', { waitUntil: 'commit' });
  await asked;
  const told = (await socket).waitForEvent('framereceived', { predicate: ({ payload }) => String(payload).includes('cash_accounts') });
  await expect.poll(() => page.evaluate(() => document.readyState)).toBe('complete');
  expect((await request.post(`/api/cash/quick-award/${id}`, { data: { amount: 125, reason: 'Helping' } })).ok()).toBeTruthy();
  await told;
  letGo();
  await expect(page.locator('.fixed-horizon-cash')).toContainText(((await cents()) / 100).toFixed(2));
});

test('two changes in a row both reach an open screen', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const clock = page.locator('.briefing-time');
  const connections: string[] = [];
  page.on('websocket', (socket) => connections.push(socket.url()));
  const heard = page.waitForEvent('websocket').then((socket) => socket.waitForEvent('framereceived', { predicate: ({ payload }) => String(payload).includes('settings_updated') }));
  await page.goto('/');
  await expect(clock).toHaveText(/[AP]M/);
  // The change after this one was missed while the page connected again.
  await expect(async () => {
    await request.put('/api/settings', { data: { display_clock: '24' } });
    await expect(clock).toHaveText(/^\d\d:\d\d$/, { timeout: 1000 });
  }).toPass();
  await heard;
  expect(connections).toHaveLength(1);

  // The answer about the first change arrives after the one about the second.
  let asked = 0;
  await page.route('**/api/config', async (route) => {
    const answer = await request.get('/api/config');
    const { clock: said } = await answer.json() as { clock: string };
    if (said === '24') {
      asked++;
      await new Promise((done) => setTimeout(done, 1000));
    }
    await route.fulfill({ response: answer });
  });
  await request.put('/api/settings', { data: { display_currency_symbol: '€' } });
  await expect.poll(() => asked).toBeGreaterThan(0);
  await request.put('/api/settings', { data: { display_clock: '', display_currency_symbol: '' } });
  // Long enough for the held answer to come in.
  await page.waitForTimeout(1500);
  await expect(clock).toHaveText(/[AP]M/);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('connecting single sign-on asks for the current password', async ({ browser, request }) => {
  await adminApi(request);
  const id = await addProvider(request, 'Home login', 'http://127.0.0.1:1');
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Connect Home login' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect Home login' });
  await dialog.getByLabel('Current password').fill('not this one');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  // Nothing answers at that address, so it goes no further than this.
  await expect(dialog.getByRole('alert')).toHaveText(/unavailable/);
  expect((await request.delete(`/api/admin/oauth-providers/${id}`)).ok()).toBeTruthy();
});

test('disconnecting your own single sign-on asks for the current password', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.route('**/api/account', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), connections: [HOME] } });
  });
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Disconnect Home login' }).click();
  const dialog = page.getByRole('dialog', { name: 'Disconnect Home login?' });
  await expect(dialog).toContainText('You will sign in with your password or another provider.');
  await dialog.getByLabel('Current password').fill('not this one');
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('someone connects two providers, signs in with either, and loses one when it is removed', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Ray');
  const [home, work] = [await signInService('ray'), await signInService('ray.at.work')];
  const added = [await addProvider(request, 'Home login', home.url), await addProvider(request, 'Work', work.url)];
  const page = await pageFor(browser, 'ray');
  await page.goto('/settings/account');
  await expect(page.getByText('You have not connected any yet.')).toBeVisible();
  const table = page.getByRole('table', { name: 'Single sign-on' });
  for (const name of ['Home login', 'Work']) {
    await page.getByRole('button', { name: `Connect ${name}`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Connect ${name}` });
    await dialog.getByLabel('Current password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(table.getByRole('row').filter({ hasText: name })).toContainText('Not yet');
  }
  await expect(page.getByRole('button', { name: /^Connect / })).toHaveCount(0);

  expect((await table.getByRole('button', { name: 'Disconnect Work' }).boundingBox())!.height).toBeLessThan(60);

  // Nothing scrolls sideways on a phone, and each date says what it is.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(table.getByRole('button', { name: 'Disconnect Work' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const signIn = async (name: string) => {
    const other = await (await browser.newContext()).newPage();
    await other.goto('/login');
    await expect(other.getByRole('button', { name: /^Sign in with/ })).toHaveText(['Sign in with Home login', 'Sign in with Work']);
    await other.getByRole('button', { name: `Sign in with ${name}` }).click();
    return other;
  };
  for (const name of ['Home login', 'Work']) await expect(menu(await signIn(name))).toBeVisible();
  await page.reload();
  await expect(table).not.toContainText('Not yet');

  // A username that is here already proves itself with the password, once.
  work.person = 'alex';
  const alex = await signIn('Work');
  await expect(alex.getByRole('heading', { name: 'Connect your account' })).toBeVisible();
  await expect(alex.getByText('An account named alex already exists.')).toBeVisible();
  expect(alex.url()).toMatch(/\/auth\/oauth\/connect$/);
  await alex.getByLabel('Password').fill(PASSWORD);
  await alex.getByRole('button', { name: 'Connect account' }).click();
  await expect(menu(alex)).toBeVisible();

  const admin = await pageFor(browser, 'alex');
  await admin.goto('/admin/sign-in');
  const question = admin.getByRole('dialog');
  await admin.getByRole('button', { name: 'Remove Work' }).click();
  await expect(question).toContainText('2 people are connected. Their connections are deleted, and they sign in with their password or another provider. Their accounts stay. To pause it, turn it off in Edit.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await admin.getByRole('button', { name: 'Remove Home login' }).click();
  await expect(question).toContainText('1 person is connected.');
  await question.getByRole('button', { name: 'Remove provider' }).click();
  await expect(question).toBeHidden();
  await page.reload();
  await expect(table.getByRole('button', { name: /^Disconnect/ })).toHaveCount(1);
  await expect(table.getByRole('button', { name: 'Disconnect Work' })).toBeVisible();

  await request.delete(`/api/admin/oauth-providers/${added[1]}`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Devices' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Single sign-on' })).toHaveCount(0);
  await request.delete(`/api/family/${id}`);
  home.close();
  work.close();
});

test('without a password, Settings says who can set one instead of asking for it', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Kim');
  for (const [who, advice] of [['kim', 'Ask an admin to set one under Admin > Users.'], ['alex', 'Ask another admin to set one under Admin > Users, or run reset-password on the server.']] as const) {
    const page = await pageFor(browser, who);
    await page.route('**/api/account', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), hasPassword: false, connections: [HOME] } });
    });
    await page.goto('/settings/account');
    await expect(page.getByText(advice)).toBeVisible();
    await expect(page.getByRole('button', { name: /password|username|disconnect/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit profile' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(advice)).toBeVisible();
    await expect(dialog.getByLabel('Email')).toHaveCount(0);
    if (who === 'kim') await dialog.getByLabel('Name').fill('Kim K');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    if (who === 'kim') await expect(page.getByText('Kim K').first()).toBeVisible();
    await page.goto('/settings/data');
    await expect(page.getByText(advice)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete account' })).toHaveCount(0);
    await page.unrouteAll({ behavior: 'wait' });
  }
  await request.delete(`/api/family/${id}`);
});

test('a new password for someone, and a new admin, ask for your own password', async ({ browser, request }) => {
  await adminApi(request);
  const id = await parent(request, 'Val');
  const page = await pageFor(browser, 'alex');
  await page.goto('/admin/users');
  const dialog = page.getByRole('dialog');
  const own = dialog.getByLabel('Your current password');
  const signIn = async (password: string) => (await (await browser.newContext()).request.post('/api/auth/login', { data: { username: 'val', password } })).status();

  await page.getByRole('button', { name: 'Edit Val' }).click();
  await expect(own).toHaveCount(0);
  await dialog.getByLabel(/^New password/).fill('vals-second-one');
  await expect(dialog.getByText('Needed to set someone’s password')).toBeVisible();
  await own.fill('not this one');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  await expect(dialog.getByLabel(/^New password/)).toHaveValue('vals-second-one');
  expect(await signIn(PASSWORD)).toBe(200);
  await own.fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  expect(await signIn('vals-second-one')).toBe(200);

  const admin = dialog.getByLabel(/^Admin: can do everything/);
  await page.getByRole('button', { name: 'Edit Val' }).click();
  await admin.click();
  await expect(dialog.getByText('Needed to make someone an admin')).toBeVisible();
  await own.fill(PASSWORD);
  // The page is slow to hear back, and shows what was saved all the same.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  for (const path of ['family', 'admin/users', 'dashboard']) {
    await page.route(`**/api/${path}`, async (route) => {
      await answered;
      await route.continue();
    });
  }
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  expect(await (await request.get(`/api/family/${id}`)).json()).toMatchObject({ role: 'admin' });

  // Taking it away again needs none.
  await page.getByRole('button', { name: 'Edit Val' }).click();
  await admin.click();
  await expect(own).toHaveCount(0);
  answer();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await page.route('**/api/account', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), hasPassword: false } });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Edit Val' }).click();
  await dialog.getByLabel(/^New password/).fill('vals-third-one');
  await expect(dialog.getByText(/You need a password of your own.*Ask another admin/)).toBeVisible();
  await expect(own).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.unrouteAll({ behavior: 'wait' });
  await request.delete(`/api/family/${id}`);
});

test('a sign-in provider asks for your own password, but not to rename it or turn it off', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/admin/sign-in');
  const dialog = page.getByRole('dialog');
  const own = dialog.getByLabel('Your current password');
  await page.getByRole('button', { name: 'Add provider' }).click();
  await dialog.getByLabel('Name on the button').fill('House login');
  await dialog.getByLabel(/^Address/).fill('http://127.0.0.1:1');
  await dialog.getByLabel('Client ID').fill('c');
  await dialog.getByLabel('Client secret').fill('s');
  await own.fill('not this one');
  await dialog.getByRole('button', { name: 'Add provider' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/not your current password/);
  expect(await (await request.get('/api/admin/oauth-providers')).json()).toEqual([]);
  await own.fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Add provider' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'Edit House login' }).click();
  await expect(own).toHaveCount(0);
  await dialog.getByLabel('Name on the button').fill('Home login');
  await dialog.getByRole('switch', { name: /^On/ }).click();
  await expect(own).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'Edit Home login' }).click();
  // Who gets an account says nothing about who is an admin.
  await dialog.getByRole('switch', { name: /^Create accounts/ }).click();
  await expect(own).toHaveCount(0);
  await dialog.getByRole('switch', { name: /^On/ }).click();
  await expect(dialog.getByText('Needed to turn a provider on')).toBeVisible();
  await own.fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const [{ id, name, providerType, enabled }] = await (await request.get('/api/admin/oauth-providers')).json();
  // The name stays the one that it was made with.
  expect({ name, providerType, enabled }).toEqual({ name: 'house-login', providerType: 'generic_oidc', enabled: true });

  // The form tries the saved secret when it is left blank, and the row does the same.
  const tried: unknown[] = [];
  await page.route('**/api/admin/oauth-providers/**/test', (route) => { tried.push(route.request().postDataJSON()); return route.fulfill({ json: { works: true } }); });
  await page.route('**/api/admin/oauth-providers/test', (route) => { tried.push(route.request().postDataJSON()); return route.fulfill({ json: { works: null, reason: 'Could not be checked.' } }); });
  await page.getByRole('button', { name: 'Test Home login' }).click();
  await expect(page.getByText('It works')).toBeVisible();
  await page.getByRole('button', { name: 'Edit Home login' }).click();
  await dialog.getByRole('button', { name: 'Test' }).click();
  await expect(dialog.getByText('Could not be checked.')).toBeVisible();
  expect(tried).toEqual([{}, { id, issuerUrl: 'http://127.0.0.1:1', clientId: 'c', clientSecret: '' }]);
  await page.route('**/api/admin/oauth-providers/test', (route) => route.fulfill({ json: { works: true } }));
  await dialog.getByRole('button', { name: 'Test' }).click();
  await expect(dialog.locator('.hz-badge[data-tone="on"]')).toHaveText('It works');
  await expect(dialog.getByRole('button', { name: /Remove|Delete/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Remove Home login' }).click();
  await expect(dialog).toContainText('Remove Home login?');
  await expect(dialog).toContainText('Nobody is connected to it. To pause it, turn it off in Edit.');
  await dialog.getByRole('button', { name: 'Remove provider' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Add an OpenID Connect provider, such as Authentik, Keycloak or Okta')).toBeVisible();
  expect(await (await request.get('/api/admin/oauth-providers')).json()).toEqual([]);
});

test('the link of an admin invite is not shown again, and it can be cancelled', async ({ browser, request }) => {
  await adminApi(request);
  const made = await (await request.post('/api/invites', { data: { role: 'admin', currentPassword: PASSWORD } })).json() as { token: string };
  expect(made.token).toMatch(/^[0-9a-f]{64}$/);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings?section=invites');
  await expect(page.getByText(/^Admin, from Alex, until/)).toBeVisible();
  await expect(page.getByText('Link shown once. Make a new one if it is lost.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel invite' }).click();
  await page.getByRole('dialog', { name: 'Cancel this admin invite?' }).getByRole('button', { name: 'Cancel invite' }).click();
  await expect(page.getByText('No open invites.')).toBeVisible();
});

test('Settings and Integrations each have one menu, beside the page on a wide screen and above it on a phone', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const box = async (item: Locator) => (await item.boundingBox())!;
  for (const [path, name, heading] of [['/settings/cash', 'Settings sections', 'Quick rewards'], ['/integrations/gatus', 'Integrations', 'Gatus']] as const) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(path);
    const menu = page.getByRole('navigation', { name, exact: true });
    const content = page.getByRole('heading', { name: heading });
    await expect(content).toBeVisible();
    await expect(page.getByRole('main').getByRole('navigation')).toHaveCount(1);
    expect((await box(menu)).x + (await box(menu)).width).toBeLessThan((await box(content)).x);
    await page.setViewportSize({ width: 390, height: 800 });
    expect((await box(menu)).y + (await box(menu)).height).toBeLessThan((await box(content)).y);
  }
  await page.getByRole('link', { name: 'MQTT' }).click();
  await expect(page).toHaveURL('/integrations/mqtt');
  await expect(page.getByRole('heading', { name: 'MQTT' })).toBeVisible();
});

test('a setting is saved as soon as it changes, without a dialog', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const saved = async (key: string) => (await (await request.get('/api/settings')).json() as Record<string, string>)[key];
  await page.goto('/settings/family');
  const name = page.getByLabel('Family name');
  const before = await name.inputValue();
  await name.fill('The Testers');
  await page.keyboard.press('Tab');
  await expect.poll(() => saved('family_name')).toBe('The Testers');
  await name.fill('');
  await page.keyboard.press('Enter');
  await expect(name).toHaveValue('The Testers');
  await page.getByRole('group', { name: 'Screensaver' }).getByRole('button', { name: 'Large clock' }).click();
  await expect.poll(() => saved('screensaver_style')).toBe('clock');
  // A choice draws the whole page again, and what is being typed stays.
  let answer = () => {};
  const asked = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/config', async (route) => { await asked; await route.continue(); });
  const clock = page.getByRole('group', { name: 'Clock' });
  await clock.getByRole('button', { name: '13:30' }).click();
  await name.fill('The Test');
  answer();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('horizon-display'))).toContain('"clock":"24"');
  await expect(name).toBeFocused();
  await page.keyboard.type('ers too');
  await page.keyboard.press('Enter');
  await expect.poll(() => saved('family_name')).toBe('The Testers too');
  await clock.getByRole('button', { name: '1:30 PM' }).click();
  await expect.poll(() => saved('display_clock')).toBe('12');
  await page.route('**/api/settings', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'No room' } }) : route.continue()));
  await page.getByRole('group', { name: 'Screensaver' }).getByRole('button', { name: 'Photos' }).click();
  await expect(page.getByRole('group', { name: 'Screensaver' }).getByRole('button', { name: 'Large clock' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await request.put('/api/settings', { data: { family_name: before, screensaver_style: '' } });
});
