import { devices, expect, test, type Browser } from '@playwright/test';
import { adminApi, kid, PASSWORD } from './household.ts';

async function phone(browser: Browser, username: string) {
  const context = await browser.newContext({ ...devices['iPhone 14'] });
  expect((await context.request.post('/api/auth/login', { data: { username, password: PASSWORD } })).ok()).toBeTruthy();
  return context.newPage();
}

test('every page opens and fits on an iPhone', async ({ browser, request }) => {
  test.setTimeout(90_000);
  await adminApi(request);
  const page = await phone(browser, 'alex');
  const crashes: string[] = [];
  page.on('pageerror', (error) => crashes.push(error.message));
  for (const path of ['/', '/calendar', '/chores', '/tasks', '/notes', '/countdowns', '/sanders-cash', '/settings', '/settings/people', '/settings/integrations', '/settings/account', '/admin/logs', '/activity']) {
    await page.goto(path);
    await expect(page.locator('h1').filter({ visible: true }), path).toHaveCount(1);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} scrolls sideways`).toBe(true);
    // Safari zooms the whole page when a smaller field is tapped.
    const small = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file]), select, textarea')]
      .filter((field) => field.checkVisibility() && parseFloat(getComputedStyle(field).fontSize) < 16).map((field) => field.outerHTML.slice(0, 120)));
    expect(small, path).toEqual([]);
  }
  expect(crashes).toEqual([]);
});

test('a kid ticks a chore on an iPhone and a parent adds an event', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Willa');
  expect((await request.post('/api/chore-templates', { data: { title: 'Water plants', icon: '🪴', recurrence: 'daily', rewardAmount: 25, assignedMembers: [id] } })).ok()).toBeTruthy();
  const theirs = await phone(browser, 'willa');
  await theirs.goto('/chores');
  await theirs.getByRole('checkbox', { name: /Water plants/ }).tap();
  await expect(theirs.getByRole('checkbox', { name: /Water plants/ })).toBeChecked();
  await theirs.reload();
  await expect(theirs.getByRole('checkbox', { name: /Water plants/ })).toBeChecked();

  const page = await phone(browser, 'alex');
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Add event' }).tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill('Dentist on a phone');
  await dialog.getByRole('button', { name: /^(Add|Save)/ }).tap();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Dentist on a phone').first()).toBeVisible();
});
