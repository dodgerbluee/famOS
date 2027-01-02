import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminApi, calendarFeed, kid, pageFor, PASSWORD, flightHome } from './household.ts';

test('a new family sets itself up and lands on Home', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel('Family Name').fill('Testers');
  await page.getByLabel('Your Name').fill('Alex');
  await page.getByLabel('Username').fill('alex');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('form button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page).toHaveTitle('Horizon');
  // The server runs in UTC, as in a container; the family lives where the browser is.
  expect((await (await page.request.get('/api/config')).json() as { timezone: string }).timezone).toBe('America/Chicago');
});

test('signing in says what is wrong', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill('ALEX');
  await page.getByLabel('Password').fill('nope');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText(/do not match/);
  await page.route('**/api/auth/login', (route) => route.abort());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText(/not answering/);
  await page.unroute('**/api/auth/login');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
});

test('a screen that starts before the server waits instead of asking to sign in', async ({ page, request }) => {
  await adminApi(request);
  await page.context().addCookies((await request.storageState()).cookies);
  let down = true;
  await page.route('**/api/auth/me', (route) => (down ? route.abort() : route.continue()));
  await page.goto('/');
  await expect(page.getByText('not answering yet')).toBeVisible();
  await expect(page).not.toHaveURL(/login/);
  down = false;
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible({ timeout: 15_000 });
});

test('Home opens an event, and a week day changes the day shown', async ({ browser, request }) => {
  await adminApi(request);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const feed = await calendarFeed('Dentist', today);
  try {
    const source = await request.post('/api/calendar/sources', { data: { name: 'School', type: 'ics_url', url: feed.url, color: '#89b4fa' } });
    expect(source.ok()).toBeTruthy();
    const page = await pageFor(browser, 'alex');
    await page.goto('/');
    await page.getByRole('region', { name: 'Day events' }).getByRole('button', { name: /Dentist/ }).click();
    await expect(page.getByRole('dialog')).toContainText('Bring the form');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(page.getByText(/^Nothing on /)).toBeVisible();
    await page.getByRole('region', { name: 'Week events' }).locator('[aria-current=date]').getByRole('button', { name: /^Show / }).click();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  } finally {
    feed.server.close();
  }
});

test('cash given by a parent shows on every open screen, also after leaving Home', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Robin');
  const page = await pageFor(browser, 'alex');
  const money = page.locator('.fixed-horizon-cash');
  await page.goto('/');
  await expect(money).toContainText('Robin');
  for (const [amount, balance] of [[250, '2.50'], [500, '7.50']] as const) {
    expect((await request.post(`/api/cash/quick-award/${id}`, { data: { amount, reason: 'Helping' } })).ok()).toBeTruthy();
    await expect(money).toContainText(balance);
  }
  await page.goto('/cash');
  await page.getByRole('link', { name: 'Home', exact: true }).first().click();
  await expect(money).toContainText('7.50');
});

test('a kid asks for a reward and an adult approves it', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Robin');
  expect((await request.post('/api/rewards', { data: { name: 'Movie night', cost: 300 } })).ok()).toBeTruthy();
  const kidPage = await pageFor(browser, 'robin');
  await kidPage.goto('/cash/store');
  await kidPage.getByRole('button', { name: /Movie night|Ask/ }).first().click();
  const confirm = kidPage.getByRole('dialog').getByRole('button', { name: /ask|yes|request/i });
  if (await confirm.count()) await confirm.first().click();
  await expect.poll(async () => ((await (await request.get('/api/rewards/redemptions')).json()) as { status: string }[])[0]?.status).toBe('pending');

  const adult = await pageFor(browser, 'alex');
  await adult.goto('/cash');
  await adult.getByRole('button', { name: /approve/i }).first().click();
  await expect.poll(async () => ((await (await request.get('/api/cash/accounts')).json()) as { balance: number }[])[0].balance).toBe(450);
});

test('kids see only the pages meant for them, and changes apply at once', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Robin');
  const page = await pageFor(browser, 'robin');
  for (const path of ['/settings', '/settings/account', '/tasks', '/batch', '/chores/manage']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'This page is not turned on for you' })).toBeVisible();
  }
  await page.goto('/admin/users');
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('link', { name: 'Homelab' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Notes' }).first()).toBeVisible();
  const change = (allowed: boolean) => request.put(`/api/family/${id}/permissions`, { data: { permission: 'notes.view', allowed } });
  expect((await change(false)).ok()).toBeTruthy();
  await expect(page.getByRole('link', { name: 'Notes' })).toHaveCount(0);
  expect((await change(true)).ok()).toBeTruthy();
});

test('an open page keeps its content when permissions change', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Wren');
  const page = await pageFor(browser, 'wren');
  await page.goto('/');
  const progress = page.locator('.fixed-horizon-family');
  await expect(progress).toContainText('Wren');
  const asked = page.waitForResponse((response) => response.url().includes('/api/dashboard') && response.ok());
  const change = await request.put(`/api/family/${id}/permissions`, { data: { permission: 'cameras.view', allowed: true } });
  expect(change.ok()).toBeTruthy();
  await asked;
  await expect(progress).toContainText('Wren');
  await expect(page.locator('.fixed-horizon-cash')).toContainText('Wren');
});

test('an adult gives a kid a login from Settings', async ({ browser, request }) => {
  await adminApi(request);
  expect((await request.post('/api/family', { data: { name: 'Lee', role: 'kid', color: '#a6e3a1' } })).ok()).toBeTruthy();
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings/people');
  await page.getByRole('button', { name: 'Edit Lee' }).click();
  await page.getByLabel('Username').fill('lee');
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Your current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await (await pageFor(browser, 'lee')).goto('/');
});

test('a lost connection is said out loud', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  let drop = () => {};
  let refuse = false;
  await page.routeWebSocket('**/ws', (socket) => {
    if (refuse) { void socket.close(); return; }
    socket.connectToServer();
    drop = () => { refuse = true; void socket.close(); };
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  drop();
  await expect(page.getByText('No connection. Showing older information.')).toBeVisible({ timeout: 15_000 });
  refuse = false;
  await expect(page.getByText('No connection. Showing older information.')).toBeHidden({ timeout: 45_000 });
});

const PAGES = ['/chores/activity', '/chores/manage', '/', '/calendar', '/chores', '/tasks', '/cash', '/cash/store', '/notes', '/countdowns', '/weather', '/settings', '/admin', '/homelab', '/music'];

/** Picks from this app's own select control. */
async function choose(scope: Page | Locator, label: string | RegExp, option: string) {
  await scope.getByRole('button', { name: label }).click();
  await scope.getByRole('option', { name: option, exact: true }).click();
}

async function problems(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return violations.flatMap((rule) => rule.nodes.map((node) => `${rule.id}: ${node.target.join(' ')} ${node.failureSummary?.split('\n')[1]?.trim() ?? ''}`));
}

/** Sections of Home must not cover each other, and a wall screen is read from across a room. */
async function smallText(page: Page) {
  return page.evaluate(() => {
    const found = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement!;
      const text = walker.currentNode.textContent?.trim();
      if (!text || parent.closest('.sr-only, [aria-hidden=true]') || !parent.checkVisibility()) continue;
      const size = parseFloat(getComputedStyle(parent).fontSize);
      if (size < 16) found.add(`“${text}” is only ${size}px on a wall screen`);
    }
    return [...found];
  });
}

async function homeLayoutProblems(page: Page) {
  return page.evaluate(() => {
    const found: string[] = [];
    const sections = [...document.querySelectorAll<HTMLElement>('.fixed-horizon-home > section')];
    for (const [index, section] of sections.entries()) {
      const next = sections[index + 1];
      if (!next) continue;
      // What a list has scrolled out of sight covers nothing.
      const seen = (part: HTMLElement) => Math.min(part.getBoundingClientRect().bottom, part.closest('.horizon-event-stream')?.getBoundingClientRect().bottom ?? Infinity);
      const bottom = Math.max(...[section, ...section.querySelectorAll<HTMLElement>('.horizon-week-day, .horizon-event')].map(seen));
      if (bottom > next.getBoundingClientRect().top + 1) found.push(`Home: ${section.className} covers ${next.className}`);
    }
    return found;
  });
}

for (const colorScheme of ['light', 'dark'] as const) for (const size of [{ name: 'phone', width: 390, height: 844 }, { name: 'wall screen', width: 1920, height: 1080 }]) {
  test(`every page is accessible and fits a ${size.name} in the ${colorScheme} theme`, async ({ browser, request }) => {
    test.setTimeout(120_000);
    await adminApi(request);
    const page = await pageFor(browser, 'alex', { colorScheme });
    await page.setViewportSize(size);
    const crashes: string[] = [];
    page.on('pageerror', (error) => crashes.push(error.message));
    const found: string[] = [];
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForTimeout(900);
      if (await page.locator('h1').filter({ visible: true }).count() !== 1) found.push(`${path} needs exactly one main heading`);
      found.push(...(await problems(page)).map((problem) => `${path} ${problem}`));
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) found.push(`${path} scrolls sideways`);
      if (path === '/') found.push(...await homeLayoutProblems(page));
      if (size.name === 'wall screen') found.push(...(await smallText(page)).map((problem) => `${path}: ${problem}`));
    }
    expect(crashes).toEqual([]);
    expect(found).toEqual([]);
  });
}

test('a house photo from Settings fills Home and stays readable', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex', { colorScheme: 'light' });
  await page.goto('/settings/family');
  // A bright picture is the hardest to read on.
  const photo = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 900 });
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#fff';
    draw.fillRect(0, 0, 1600, 900);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Add a house photo').setInputFiles({ name: 'house.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  await page.getByRole('group', { name: 'Sky above the house' }).getByRole('button', { name: 'Some' }).click();
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('.house-backdrop[data-sky=some] img[data-loaded=true]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    // The menu fades to light text once the photo is there, and a slow computer starts that late.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition).length)).toBe(0);
    expect(await problems(page)).toEqual([]);
    expect(await homeLayoutProblems(page)).toEqual([]);
  }
  await page.goto('/settings/family');
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.getByLabel('Add a house photo')).toBeAttached();
  await page.goto('/');
  await expect(page.locator('.house-backdrop img')).toHaveCount(0);
});

test('Home shows the house from Smart when Settings has no photo of its own', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  // Another test may have a photo in Settings at this moment.
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), home_photo: '' } });
  });
  await page.route('**/api/smart/house-photo', (route) => route.fulfill({ json: { url: '/stub/house.svg' } }));
  await page.route('**/stub/house.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"/>' }));
  await page.goto('/');
  await expect(page.locator('.house-backdrop img[data-loaded=true]')).toHaveAttribute('src', '/stub/house.svg');
  await page.goto('/settings/family');
  await expect(page.getByText(/picture from Smart/)).toBeVisible();
});

test('Home fits without scrolling on a holiday, with the temperature at the top right', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const now = new Date();
  const hour = (offset: number) => ({ time: new Date(now.getTime() + offset * 3_600_000).toISOString(), temperature: 46, feelsLike: 43, precipitation: 0, precipProb: 0, humidity: 50, windSpeed: 5, condition: 'Clear' });
  const weather = { temperature: 46, feelsLike: 43, condition: 'Clear', high: 58, low: 35, units: 'imperial', fetchedAt: now.toISOString(), hourly: [0, 1, 2, 3, 4, 5, 6, 7].map(hour), daily: [] };
  await page.route('**/api/dashboard', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, weather, errors: { ...data.errors, weather: undefined } } });
  });
  // Every date near now, because the family may be in another time zone.
  const holiday = (offset: number) => ({ id: 'holiday:new-year', title: 'New Year’s Day', eventDate: new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10), category: 'holiday', icon: '', daysAway: 0, automatic: true });
  await page.route('**/api/countdowns*', (route) => route.fulfill({ json: { countdowns: [-1, 0, 1].map(holiday), enabledHolidays: [], holidayOptions: [] } }));
  for (const [width, height] of [[1920, 1080], [1366, 768], [1180, 820], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Happening today' })).toBeVisible();
    const temperature = (await page.getByRole('link', { name: '46° Weather' }).boundingBox())!;
    expect(temperature.y).toBeLessThan(60);
    expect(width - temperature.x - temperature.width).toBeLessThanOrEqual(45);
    const account = (await page.getByRole('button', { name: /^Account menu/ }).boundingBox())!;
    const homelab = (await page.getByRole('navigation', { name: 'Primary' }).getByRole('link').last().boundingBox())!;
    expect(account.x).toBeGreaterThanOrEqual(homelab.x + homelab.width);
    expect(await page.locator('.fixed-horizon-home').evaluate((home) => home.scrollHeight - home.clientHeight), `${width}x${height}`).toBeLessThanOrEqual(1);
  }
});

test('the account menu opens upward from the menu, and the keyboard can close it', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  for (const [width, height] of [[1366, 768], [820, 1180], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/chores');
    const button = page.getByRole('button', { name: /^Account menu/ });
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click();
    const settings = page.getByRole('link', { name: 'Settings', exact: true });
    await expect(settings).toBeInViewport({ ratio: 1 });
    expect((await settings.boundingBox())!.y).toBeLessThan((await button.boundingBox())!.y);
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(button).toBeFocused();
  }
});

test('house settings go room by room, and save each change at once', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const device = (id: string, name: string) => ({ id, name, state: 'on', kind: 'light', unit: '' });
  let bindings: Record<string, string> = {};
  let fail = false;
  await page.route('**/api/smart/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/settings')) return route.fulfill({ json: { mode: 'control', connected: true, url: '', profile: null, bindings } });
    if (path.endsWith('/areas')) return route.fulfill({ json: [
      { id: 'kitchen', name: 'Kitchen', entities: [device('light.ceiling', 'Ceiling'), device('light.window', 'Window')] },
      { id: 'den', name: 'Den', entities: [device('light.den', 'Reading light')] },
    ] });
    if (!path.endsWith('/bindings')) return route.fallback();
    if (fail) return route.fulfill({ status: 500, json: { error: 'The disk is full.' } });
    bindings = route.request().postDataJSON();
    return route.fulfill({ json: bindings });
  });
  await page.goto('/smart');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'House settings' });
  const window = dialog.getByRole('switch', { name: 'Show Window' });
  await window.uncheck();
  await dialog.getByRole('button', { name: 'Ceiling' }).click();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Big light');
  await dialog.getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(dialog.getByText('Saved')).toBeVisible();
  await expect.poll(() => bindings).toEqual({ 'hide:light.window': '1', 'label:light.ceiling': 'Big light' });
  fail = true;
  await window.check();
  await expect(dialog.getByText('The disk is full.')).toBeVisible();
  await expect(window).not.toBeChecked();
  await dialog.getByRole('searchbox').fill('reading');
  await expect(dialog.getByRole('region', { name: 'Found devices' }).getByRole('switch')).toHaveCount(1);
});

test('nine cameras fit a wall screen, and an event shows what was recorded', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const names = ['front_door', 'driveway', 'garage', 'foyer', 'yard', 'office', 'gate', 'porch', 'street'];
  await page.route('**/stub/camera.svg*', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"/>' }));
  await page.route('**/api/cameras/status', (route) => route.fulfill({ json: { available: true, configured: true } }));
  await page.route('**/api/cameras', (route) => route.fulfill({ json: names.map((name) => ({ name, snapshotUrl: '/stub/camera.svg', streamUrl: '/stub/none' })) }));
  const event = { id: '1.a', camera: 'street', label: 'person', top_score: 0.8, start_time: 1_790_000_000, end_time: 1_790_000_012, has_snapshot: true, has_clip: true, thumbnailUrl: '/stub/camera.svg' };
  await page.route('**/api/cameras/events*', (route) => route.fulfill({ json: [event] }));
  await page.route('**/api/cameras/events/1.a/snapshot', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"/>' }));
  let clips = 0;
  await page.route('**/api/cameras/events/1.a/clip', (route) => { clips++; return route.fulfill({ status: 502, json: {} }); });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/cameras');
  const wall = page.locator('.camera-wall > *');
  await expect(wall).toHaveCount(9);
  const dock = (await page.locator('.horizon-dock-links').boundingBox())!;
  for (const box of await Promise.all((await wall.all()).map((tile) => tile.boundingBox()))) expect(box!.y + box!.height).toBeLessThanOrEqual(dock.y);
  await page.getByRole('button', { name: /person/i }).click();
  const viewer = page.getByRole('dialog', { name: 'Person at street' });
  await expect(viewer.getByRole('img', { name: 'person seen by the camera' })).toBeVisible();
  await expect.poll(() => clips).toBeGreaterThan(0);
  await expect(viewer.getByText('There is no recording of this event, only the picture.')).toBeVisible();
  await viewer.getByRole('button', { name: 'Watch live' }).click();
  await expect(viewer).toBeHidden();
  await expect(page.locator('[data-camera-fullscreen]')).toBeVisible();
});

test('a countdown is on the page once, sorts by name, and says which calendar it is from', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const item = (id: string, title: string, eventDate: string) => ({ id, title, eventDate, category: 'custom', icon: '', daysAway: 9, automatic: false });
  await page.route('**/api/countdowns*', (route) => route.fulfill({ json: { countdowns: [item('1', 'Zoo', '2099-01-01'), { ...item('2', 'Beach', '2099-02-01'), automatic: true, calendars: [{ name: 'School', color: '#7cc0ff' }] }], enabledHolidays: [], holidayOptions: [] } }));
  await page.goto('/countdowns');
  await expect(page.getByRole('listitem').filter({ hasText: 'Zoo' })).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'After that' }).getByRole('listitem')).toContainText(['Beach']);
  await page.getByRole('button', { name: 'Name', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Upcoming countdowns' }).getByRole('listitem')).toContainText(['Beach', 'Zoo']);
  await page.getByRole('button', { name: /Beach/ }).click();
  await expect(page.getByRole('dialog', { name: 'Beach' })).toContainText('From this calendarSchool');
});

for (const colorScheme of ['light', 'dark'] as const) test(`every section of Settings and Admin is accessible in the ${colorScheme} theme`, async ({ browser, request }) => {
  test.setTimeout(120_000);
  await adminApi(request);
  const page = await pageFor(browser, 'alex', { colorScheme });
  const found: string[] = [];
  for (const [path, group, least] of [['/settings', 'Settings sections', 9], ['/integrations', 'Integrations', 9], ['/admin', 'Admin sections', 4]] as const) {
    await page.goto(path);
    const links = page.getByRole('navigation', { name: group }).getByRole('link');
    await expect(links.nth(least - 1)).toBeAttached();
    for (const link of await links.all()) {
      await link.click();
      await expect(link).toHaveAttribute('aria-current', 'page');
      await page.waitForTimeout(300);
      found.push(...(await problems(page)).map((problem) => `${page.url()} ${problem}`));
    }
  }
  expect(found).toEqual([]);
});

test('the sign-in page is accessible', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Horizon' })).toBeVisible();
  expect(await problems(page)).toEqual([]);
});

test('a new household can plan without any other service', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/calendar');
  await page.getByRole('button', { name: /add event|new event/i }).first().click();
  const form = page.getByRole('dialog');
  await choose(form, /^Calendar:/, 'Family');
  await form.getByLabel('Title').fill('Camping');
  await form.getByLabel('All day').focus();
  await page.keyboard.press('Space');
  await expect(form.getByLabel('Start time')).toBeHidden();
  const today = await form.getByLabel('Start date').inputValue();
  const later = (days: number) => new Date(Date.parse(`${today}T12:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  await form.getByLabel('End date').fill(later(2));
  await form.getByRole('button', { name: 'Add event' }).click();
  await expect(form).toBeHidden();

  await page.goto('/');
  await page.getByRole('region', { name: 'Day events' }).getByRole('button', { name: /Camping/ }).click();
  await form.getByRole('button', { name: 'Edit' }).click();
  await form.getByLabel('Start date').fill(later(1));
  await expect(form.getByLabel('End date')).toHaveValue(later(3));
  expect(await problems(page)).toEqual([]);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  const events = await (await request.get(`/api/calendar/events?start=${today}&end=${later(6)}`)).json() as { title: string; startAt: string; endAt: string }[];
  const trip = events.find((event) => event.title === 'Camping');
  expect([trip?.startAt.slice(0, 10), trip?.endAt.slice(0, 10)]).toEqual([later(1), later(3)]);
});

test('a chore can be added and checked off, and pays', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Robin');
  const balance = async () => ((await (await request.get('/api/cash/accounts')).json()) as { memberId: string; balance: number }[]).find((account) => account.memberId === id)!.balance;
  const before = await balance();
  expect((await request.post('/api/chore-templates', { data: { title: 'Feed the cat', recurrence: 'daily', rewardAmount: 25, assignedMembers: [id] } })).ok()).toBeTruthy();
  const page = await pageFor(browser, 'robin');
  await page.goto('/chores');
  await page.getByRole('button', { name: /Feed the cat/ }).or(page.getByRole('checkbox', { name: /Feed the cat/ })).first().click();
  await expect.poll(balance).toBe(before + 25);
});

test('a chore without a reward shows no money', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Juniper');
  const created = await request.post('/api/chore-templates', { data: { title: 'Fold socks', recurrence: 'daily', rewardAmount: 50, assignedMembers: [id] } });
  const page = await pageFor(browser, 'alex');
  await page.goto('/chores');
  const board = page.getByRole('region', { name: "Juniper's chores", exact: true });
  await expect(board).toContainText('$0.50');
  await board.getByRole('button', { name: 'Edit Fold socks' }).click();
  await page.getByLabel(/^Reward/).fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(board).not.toContainText(/\$|Earned/);
  await board.getByRole('checkbox', { name: /Fold socks/ }).click();
  await expect(board).toContainText('All done!');
  await expect(board).not.toContainText(/\$|Earned/);
  await request.delete(`/api/chore-templates/${(await created.json() as { id: string }).id}`);
});

test('a long list of chores scrolls by itself, and the page stays put', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Hazel');
  const made: string[] = [];
  for (let n = 1; n <= 18; n++) {
    const created = await request.post('/api/chore-templates', { data: { title: `Long list ${n}`, recurrence: 'daily', assignedMembers: [id] } });
    made.push((await created.json() as { id: string }).id);
  }
  const page = await pageFor(browser, 'alex');
  const list = page.getByRole('region', { name: "Hazel's chores, list" });
  for (const [width, height] of [[1920, 1080], [1366, 768], [820, 1180]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/chores');
    await expect(list.getByText('Long list 18')).toBeAttached();
    expect(await page.locator('#page').evaluate((main) => main.scrollHeight - main.clientHeight), `${width}x${height}`).toBeLessThanOrEqual(1);
    expect(await list.evaluate((element) => element.scrollHeight - element.clientHeight), `${width}x${height}`).toBeGreaterThan(50);
  }
  await page.getByRole('region', { name: "Hazel's chores", exact: true }).getByRole('button', { name: /^\+\d+ more$/ }).click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(50);
  expect(await problems(page)).toEqual([]);
  for (const one of made) await request.delete(`/api/chore-templates/${one}`);
});

test('adults have a board each on the other side of Chores', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/chores');
  await page.getByRole('navigation', { name: 'Whose list' }).getByRole('link', { name: 'Adults' }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole('navigation').last().getByRole('link', { name: 'Chores' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: '+ Add task' }).click();
  await page.getByLabel('Task', { exact: true }).fill('Renew passports');
  await page.getByRole('dialog').getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const task = page.getByRole('checkbox', { name: /Renew passports/ });
  await expect(task).toBeEnabled();
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(task).toBeHidden();
  await page.getByRole('button', { name: 'Back to today' }).click();
  const saved = page.waitForResponse((response) => /\/api\/tasks\/\d+\/complete$/.test(response.url()));
  await task.click();
  await saved;
  await expect(task).toBeChecked();
  // The page opens on today, even when the family's timezone is known late.
  await page.route('**/api/config', async (route) => { await new Promise((resolve) => setTimeout(resolve, 600)); await route.fallback(); });
  await page.reload();
  await expect(page.getByRole('group', { name: 'Choose a day' })).toContainText('Today');
  await expect(task).toBeChecked();
  await page.getByRole('button', { name: 'Edit Renew passports' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).last().getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(task).toHaveCount(0);
});

test('what is playing shows beside the menu and can be paused', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 1920, height: 1080 });
  let state = 'playing';
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json() as { connected?: Record<string, boolean> };
    await route.fulfill({ response, json: { ...config, connected: { ...config.connected, music: true } } });
  });
  await page.route('**/api/music/**', (route) => {
    const url = route.request().url();
    if (route.request().method() === 'POST') { state = 'paused'; return route.fulfill({ json: {} }); }
    if (url.includes('now-playing')) return route.fulfill({ json: { playerId: 'kitchen', playerName: 'Kitchen', track: 'Low Lantern', artist: '', artwork: '', state, volume: 20, available: true } });
    return route.fulfill({ json: { playlists: [], albums: [], artists: [], players: [{ id: 'kitchen', name: 'Kitchen', default: true, available: true }] } });
  });
  await page.goto('/chores');
  const player = page.getByRole('region', { name: 'Now playing' });
  await expect(player).toContainText('Low Lantern');
  await player.getByRole('button', { name: 'Pause' }).click();
  await expect(player.getByRole('button', { name: 'Play' })).toBeVisible();
  await player.getByRole('link').click();
  await expect(page).toHaveURL(/\/music$/);
  await expect(player).toBeHidden();
});

test('the house on Home opens the house, and its rooms fill the screen', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json() as { connected?: Record<string, boolean> };
    await route.fulfill({ response, json: { ...config, connected: { ...config.connected, smart: true } } });
  });
  let tapped = '';
  const light = { id: 'light.office', name: 'Office lamp', state: 'on', kind: 'light', unit: '' };
  await page.route('**/api/smart/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/settings')) return route.fulfill({ json: { mode: 'admin', connected: true, url: 'http://home', bindings: {}, profile: {
      version: 1, rooms: ['Office', 'Foyer'],
      photos: [{ name: 'Front', image: pixel, pins: [{ id: 1, x: 50, y: 60 }] }, { name: 'Office', room: 0, image: pixel, pins: [] }],
      views: [{ level: 0, flat: false, portrait: false, bounds: [0, 0, 100, 50], pins: [{ id: 0, x: 25, y: 50 }, { id: 1, x: 75, y: 50 }], shapes: [[0, 'M0 0L50 0L50 50L0 50Z', '#8d6a4a', 'surface', '', 0], [1, 'M50 0L100 0L100 50L50 50Z', '#8d6a4a', 'surface', '', 0]] }],
    } } });
    if (path.endsWith('/areas')) return route.fulfill({ json: [{ id: 'office', name: 'Office', entities: [light] }, { id: 'foyer', name: 'Foyer', entities: [] }] });
    if (path.endsWith('/control')) { tapped = route.request().postData() ?? ''; return route.fulfill({ json: {} }); }
    return route.fallback();
  });
  for (const [width, height] of [[1366, 768], [1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    // It is opened from the house, so it has no place of its own in the menu.
    await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'House' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Open the house' }).click();
    await expect(page).toHaveURL(/\/smart$/);
    await expect(page.getByRole('heading', { name: 'Our house' })).toBeVisible();
    const rooms = page.getByRole('navigation', { name: 'Around the house' });
    await rooms.getByRole('button', { name: /^Office/ }).click();
    await expect(page.getByRole('heading', { name: 'Office', level: 1 })).toBeVisible();
    const picture = await page.getByRole('img', { name: 'Office', exact: true }).boundingBox();
    expect(picture!.width).toBeGreaterThanOrEqual(width);
    expect(picture!.height).toBeGreaterThanOrEqual(height);
    expect(Math.abs(picture!.x + picture!.width / 2 - width / 2), 'the picture is centered').toBeLessThan(2);
    if (width < 1000) await page.getByRole('button', { name: 'Controls', exact: true }).click();
    await page.getByRole('button', { name: 'Turn room off' }).click();
    await expect.poll(() => tapped).toContain('light.office');
    tapped = '';
    if (width < 1000) await page.getByRole('button', { name: 'Close device panel' }).click();
    expect(await problems(page)).toEqual([]);
    await rooms.getByRole('button', { name: 'Floor plan' }).click();
    await expect(page.getByRole('heading', { name: 'Floor plan' })).toBeVisible();
    await page.getByRole('button', { name: 'Outside', exact: true }).first().click();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
  }
});

test('two devices changing one note keep both versions', async ({ browser, request }) => {
  await adminApi(request);
  expect((await request.post('/api/notes', { data: { title: 'Groceries', content: 'eggs' } })).ok()).toBeTruthy();
  const page = await pageFor(browser, 'alex');
  await page.goto('/notes');
  await page.getByRole('button', { name: /Groceries/ }).first().click();
  await page.getByLabel('Note content').fill('eggs, bread');
  const [note] = await (await request.get('/api/notes')).json() as { id: string }[];
  await page.waitForTimeout(1100);
  expect((await request.put(`/api/notes/${note.id}`, { data: { title: 'Groceries', content: 'eggs, milk' } })).ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText(/saved as a copy/)).toBeVisible();
  const notes = await (await request.get('/api/notes')).json() as { content: string }[];
  expect(notes.map(({ content }) => content).sort()).toEqual(['eggs, bread', 'eggs, milk']);
});

test('display choices reach every open screen', async ({ browser, request }) => {
  await adminApi(request);
  const other = await pageFor(browser, 'alex');
  await other.goto('/');
  const clock = other.locator('.briefing-time');
  await expect(clock).toHaveText(/[AP]M/);
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings?section=display');
  const clocks = page.getByRole('group', { name: 'Clock' });
  await clocks.getByRole('button', { name: '13:30' }).click();
  await expect(clocks.getByRole('button', { name: '13:30' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Currency symbol').fill('€');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Currency symbol')).toBeFocused();
  await page.getByRole('group', { name: 'Temperature and units' }).getByRole('button', { name: '°C' }).click();
  await expect.poll(async () => (await (await request.get('/api/config')).json()).units).toBe('metric');
  await expect(clock).toHaveText(/^\d\d:\d\d$/);
  await expect(other.locator('.fixed-horizon-cash')).toContainText('€');
  await expect(page.getByRole('heading', { name: 'Dates and units' })).toBeVisible();
  expect((await request.put('/api/settings', { data: { display_clock: '', display_currency_symbol: '', display_units: '' } })).ok()).toBeTruthy();
  await expect(clock).toHaveText(/[AP]M/);
});

test('what is typed while a display change draws the page again is kept', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const slow = await page.context().newCDPSession(page);
  const save = async (data: Record<string, string>) => expect((await request.put('/api/settings', { data })).ok()).toBeTruthy();
  try {
    for (let round = 0; round < 8; round++) {
      await save({ display_clock: '', display_currency_symbol: '' });
      await slow.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.goto('/settings?section=display');
      await expect(page.getByLabel('Currency symbol')).toHaveValue('$');
      await slow.send('Emulation.setCPUThrottlingRate', { rate: 4 + round });
      await page.getByRole('group', { name: 'Clock' }).getByRole('button', { name: '13:30' }).click();
      await page.getByLabel('Currency symbol').fill('€');
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await (await request.get('/api/config')).json()).currencySymbol).toBe('€');
    }
  } finally {
    await save({ display_clock: '', display_currency_symbol: '' });
  }
});

test('an open screen gets display choices when answers are slow or lost', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  let answers: 'normal' | 'held' | 'lost' = 'normal';
  let held = 0;
  let lost = 0;
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/config', async (route) => {
    if (answers === 'lost') { lost++; await route.abort(); return; }
    const response = await route.fetch();
    if (answers === 'held') { held++; await released; }
    await route.fulfill({ response });
  });
  let drop = () => {};
  await page.routeWebSocket('**/ws', (socket) => {
    socket.connectToServer();
    drop = () => { void socket.close(); };
  });
  const save = async (data: Record<string, string>) => expect((await request.put('/api/settings', { data })).ok()).toBeTruthy();
  await page.goto('/');
  const clock = page.locator('.briefing-time');
  const currency = () => page.evaluate(() => (JSON.parse(localStorage.getItem('horizon-display') ?? '{}') as { currencySymbol?: string }).currencySymbol);
  await expect.poll(currency).toBe('$');
  await expect(clock).toHaveText(/[AP]M/);
  try {
    // The answer to the first change is still on its way when the second one is made.
    answers = 'held';
    await save({ display_clock: '24' });
    await expect.poll(() => held).toBeGreaterThan(0);
    answers = 'lost';
    await save({ display_currency_symbol: '€' });
    release();
    await expect(clock).toHaveText(/^\d\d:\d\d$/);
    await expect.poll(() => lost).toBeGreaterThan(0);
    answers = 'normal';
    await expect.poll(currency, { timeout: 15_000 }).toBe('€');
    // A change made while the connection was gone.
    drop();
    await save({ display_currency_symbol: '£' });
    await expect.poll(currency, { timeout: 15_000 }).toBe('£');
  } finally {
    release();
    await save({ display_clock: '', display_currency_symbol: '' });
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a wall screen loads a new version by itself', async ({ browser, request }) => {
  await adminApi(request);
  const { pairingToken } = await (await request.post('/api/kiosks', { data: { name: 'Kitchen' } })).json() as { pairingToken: string };
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/kiosk/pair/${pairingToken}`);
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  let updated = false;
  let loads = 0;
  let drop = () => {};
  await page.routeWebSocket('**/ws', (socket) => {
    socket.connectToServer();
    drop = () => { void socket.close(); };
  });
  await page.route((url) => url.pathname === '/', async (route) => {
    if (route.request().resourceType() === 'document') { loads++; await route.continue(); return; }
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: updated && loads < 2 ? body.replace(/\/assets\/index-[^"]+\.js/, '/assets/index-newer.js') : body });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(loads).toBe(1);
  updated = true;
  drop();
  await expect.poll(() => loads, { timeout: 15_000 }).toBe(2);
});

test('forms in dialogs are accessible', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Robin');
  const page = await pageFor(browser, 'alex');
  const found: string[] = [];
  for (const [path, button] of [
    ['/calendar', /add event|new event/i], ['/chores', /add chore/i], ['/settings?section=calendars', /add calendar/i],
    ['/settings/people', /^edit /i], ['/settings/people', /^add someone/i], ['/integrations/immich', /add album/i], ['/settings/account', /change password/i], ['/admin/sign-in', /add provider/i], ['/tasks', /add task/i], ['/cash/store', /add reward/i], ['/countdowns', /countdown/i],
  ] as const) {
    await page.goto(path);
    await page.getByRole('main').getByRole('button', { name: button }).first().click();
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await page.waitForTimeout(300);
    found.push(...(await problems(page)).map((problem) => `${path} dialog ${problem}`));
  }
  expect(found).toEqual([]);
});

test('a page opened while the server is away loads when it is back', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  let away = true;
  await page.route('**/*', (route) => (away ? route.abort() : route.continue()));
  const menu = page.getByRole('navigation', { name: 'Primary' }).filter({ visible: true });
  await menu.getByRole('link', { name: 'Countdowns' }).click();
  await page.waitForTimeout(1000);
  await expect(menu).toBeVisible();
  away = false;
  await expect(page.getByRole('heading', { name: 'Countdowns', exact: true })).toBeVisible({ timeout: 10_000 });
});

test('a busy day stays inside its place and says what is hidden', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/calendar');
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA').format(new Date()));
  const ids: string[] = [];
  for (let hour = 8; hour < 20; hour++) {
    const start = String(hour).padStart(2, '0');
    const created = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: `Busy ${hour}`, startAt: `${today}T${start}:00`, endAt: `${today}T${start}:30` } });
    ids.push((await created.json() as { id: string }).id);
  }
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Day events' }).getByText('Busy 8')).toBeVisible();
    expect(await homeLayoutProblems(page)).toEqual([]);
    await expect(page.getByRole('button', { name: /^\+\d+ more$/ }).first()).toBeVisible();
  }
  for (const id of ids) await request.delete(`/api/calendar/events/${id}`);
});

test('a new name reaches every open screen, and typing is not lost by accident', async ({ browser, request }) => {
  await adminApi(request);
  const id = await kid(request, 'Robin');
  const page = await pageFor(browser, 'alex');
  await page.goto('/');
  await expect(page.locator('.horizon-person').getByText('Robin', { exact: true })).toBeVisible();
  await request.put(`/api/family/${id}`, { data: { name: 'Robbie' } });
  await expect(page.locator('.horizon-person').getByText('Robbie', { exact: true })).toBeVisible();
  await request.put(`/api/family/${id}`, { data: { name: 'Robin' } });

  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Add event' }).click();
  await page.getByLabel('Title').fill('Half done');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Title')).toHaveValue('Half done');
});

test('one repeat can be moved or removed without the others', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const page = await pageFor(browser, 'alex');
  await page.goto('/calendar');
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA').format(new Date()));
  const later = (days: number) => new Date(Date.parse(`${today}T12:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  await request.post('/api/calendar/events', { data: { sourceId: source.id, title: 'Piano', startAt: `${today}T16:00`, endAt: `${today}T17:00`, repeat: 'daily', repeatUntil: later(3) } });
  const days = async () => ((await (await request.get(`/api/calendar/events?start=${today}&end=${later(6)}`)).json()) as { title: string; startAt: string }[])
    .filter((event) => event.title === 'Piano').map((event) => event.startAt.slice(0, 16));
  expect(await days()).toHaveLength(4);
  await page.goto('/');
  await page.getByRole('region', { name: 'Day events' }).getByRole('button', { name: /Piano/ }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('button', { name: 'Edit' }).click();
  await form.getByLabel('Start time').fill('18:00');
  await expect(form.getByLabel('End time')).toHaveValue('19:00');
  expect(await problems(page)).toEqual([]);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(await days()).toEqual([`${today}T18:00`, `${later(1)}T16:00`, `${later(2)}T16:00`, `${later(3)}T16:00`]);
  await page.getByRole('button', { name: 'Next day' }).click();
  await page.getByRole('region', { name: 'Day events' }).getByRole('button', { name: /Piano/ }).click();
  await form.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'This and later' }).click();
  await expect.poll(days).toEqual([`${today}T18:00`]);
});

test('how often an event repeats can be changed later', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const page = await pageFor(browser, 'alex');
  await page.goto('/');
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA').format(new Date()));
  const later = (days: number) => new Date(Date.parse(`${today}T12:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  await request.post('/api/calendar/events', { data: { sourceId: source.id, title: 'Vitamins', startAt: `${today}T23:00`, endAt: `${today}T23:30` } });
  const days = async () => ((await (await request.get(`/api/calendar/events?start=${today}&end=${later(20)}`)).json()) as { title: string; startAt: string }[])
    .filter((event) => event.title === 'Vitamins').map((event) => event.startAt.slice(0, 10));
  const open = async () => {
    await page.reload();
    await page.getByRole('region', { name: 'Day events' }).getByRole('button', { name: /Vitamins/ }).click();
  };
  const form = page.getByRole('dialog');
  await open();
  await form.getByRole('button', { name: 'Edit' }).click();
  await choose(form, 'Repeats', 'Every day');
  await form.getByLabel('Last day').fill(later(2));
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(await days()).toEqual([today, later(1), later(2)]);

  await open();
  await expect(form).toContainText('Every day');
  await form.getByRole('button', { name: 'Edit' }).click();
  await form.getByRole('button', { name: 'Every one' }).click();
  await expect(form.getByLabel('Last day')).toHaveValue(later(2));
  await choose(form, 'Repeats', 'Every week');
  await form.getByLabel('Last day').fill(later(14));
  expect(await problems(page)).toEqual([]);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(await days()).toEqual([today, later(7), later(14)]);

  await open();
  await form.getByRole('button', { name: 'Edit' }).click();
  await form.getByRole('button', { name: 'Every one' }).click();
  await choose(form, 'Repeats', 'Never');
  await expect(form).toContainText('Only this one stays');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(await days()).toEqual([today]);
  await open();
  await form.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: /^Delete / }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(days).toEqual([]);
});

test('a wall screen left alone goes back to today on Home', async ({ browser, request }) => {
  await adminApi(request);
  const { pairingToken } = await (await request.post('/api/kiosks', { data: { name: 'Hall' } })).json() as { pairingToken: string };
  const page = await (await browser.newContext()).newPage();
  await page.clock.install();
  await page.goto(`/kiosk/pair/${pairingToken}`);
  const today = page.getByRole('heading', { name: 'Today' });
  await expect(today).toBeVisible();
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(today).toBeHidden();
  await page.clock.fastForward('02:00');
  await expect(today).toBeHidden();
  await page.clock.fastForward('05:00');
  await expect(today).toBeVisible();

  await page.getByRole('link', { name: 'Notes' }).click();
  await page.getByRole('button', { name: /new note/i }).first().click();
  await page.getByLabel(/title/i).first().fill('Half a thought');
  await page.clock.fastForward('20:00');
  await expect(page).toHaveURL(/notes/);
  await page.getByRole('link', { name: 'Calendar' }).click();
  await expect(page.getByRole('button', { name: 'Next week' })).toBeVisible();
  await page.clock.fastForward('06:00');
  await expect(today).toBeVisible();

  // Something half typed waits longer, and is not lost.
  await page.getByRole('link', { name: 'Notes' }).click();
  await page.getByRole('button', { name: /new note/i }).first().click();
  await page.getByLabel(/title/i).first().fill('Left on the wall');
  await page.clock.fastForward('31:00');
  await expect(today).toBeVisible();
  await page.getByRole('link', { name: 'Notes' }).click();
  await expect(page.getByText('Left on the wall').first()).toBeVisible();
  // A dialog nobody typed in closes with the rest.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: '+ Timer' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.clock.fastForward('06:00');
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('an open calendar moves on at midnight, and a full month fits a wall screen', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const ids: string[] = [];
  for (let hour = 8; hour < 22; hour++) {
    const start = `2027-01-31T${String(hour).padStart(2, '0')}`;
    const created = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: `Full ${hour}`, startAt: `${start}:00`, endAt: `${start}:30` } });
    ids.push((await created.json() as { id: string }).id);
  }
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.clock.install({ time: new Date('2027-01-30T23:58:00-06:00') });
  await page.goto('/calendar');
  // The calendar opens at the week. Saturday night is the end of one.
  await expect(page.getByRole('heading', { name: 'Jan 24 – Jan 30' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Day', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  for (const hour of [8, 9, 10, 11]) await expect(page.getByText(`${hour}a Full ${hour}`, { exact: true })).toBeInViewport({ ratio: 1 });
  const more = page.getByRole('button', { name: /^\+\d+ more$/ }).last();
  await expect(more).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(page.getByRole('heading', { name: 'Jan 31 – Feb 6' })).toBeVisible();
  await expect(page.getByText('Full 21')).toBeVisible();
  await page.getByRole('button', { name: 'Previous week' }).click();
  await page.getByRole('button', { name: 'Today' }).click();
  await page.clock.fastForward('03:00');
  await expect(page.getByRole('heading', { name: 'Jan 31 – Feb 6' })).toBeVisible();
  await page.getByRole('button', { name: 'Previous week' }).click();
  await page.clock.fastForward('24:00:00');
  await expect(page.getByRole('heading', { name: 'Jan 24 – Jan 30' })).toBeVisible();
  for (const id of ids) await request.delete(`/api/calendar/events/${id}`);
});

test('a server that hangs is noticed, although the socket stays open', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  let sockets = 0;
  await page.routeWebSocket('**/ws', (socket) => { if (sockets++) void socket.close(); });
  await page.clock.install();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByText('No connection.')).toBeHidden();
  await page.clock.fastForward(100_000);
  await expect(page.getByText('No connection.')).toBeVisible({ timeout: 15_000 });
});

test('an invite can be copied on a plain http address', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto('/settings?section=invites');
  await page.getByRole('button', { name: 'Invite someone' }).click();
  await page.getByRole('button', { name: 'Make a link' }).click();
  const link = page.getByLabel(/^Parent, from Alex/);
  await expect(link).toHaveValue(/\/join\/[0-9a-f]{64}$/);
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Cancel invite' }).click();
  await page.getByRole('dialog', { name: 'Cancel this parent invite?' }).getByRole('button', { name: 'Cancel invite' }).click();
  await expect(page.getByText('No open invites.')).toBeVisible();
});

test('changing page stays cheap with a full calendar', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const made: string[] = [];
  for (let hour = 8; hour < 14; hour++) {
    const created = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: `Lesson ${hour}`, startAt: `${day(-10)}T${String(hour).padStart(2, '0')}:00`, endAt: `${day(-10)}T${String(hour).padStart(2, '0')}:30`, repeat: 'daily', repeatUntil: day(25) } });
    made.push((await created.json() as { id: string }).id);
  }
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    const Real = Intl.DateTimeFormat;
    const counts = { built: 0 };
    Object.assign(window, { counts });
    Intl.DateTimeFormat = new Proxy(Real, {
      construct(target, args) { counts.built++; return Reflect.construct(target, args); },
      apply(target, self, args) { counts.built++; return Reflect.apply(target, self, args); },
    });
  });
  await page.goto('/calendar');
  await expect(page.getByText('Lesson 8').first()).toBeVisible();
  const menu = page.getByRole('navigation').last();
  await menu.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  const built = () => page.evaluate(() => (window as unknown as { counts: { built: number } }).counts.built);
  const before = await built();
  for (const name of ['Chores', 'Calendar', 'Notes', 'Home', 'Calendar']) {
    await menu.getByRole('link', { name }).click();
    await expect(page.locator('h1').filter({ visible: true })).toHaveCount(1);
  }
  // Building one per event and day took thousands, and seconds on a wall screen.
  expect(await built() - before).toBeLessThan(150);
  for (const id of made) await request.delete(`/api/calendar/events/${id}`);
});

test('the weather location is found by name, and saving one service leaves the others alone', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.route('**/api/weather/places?q=Springfield', (route) => route.fulfill({ json: [{ name: 'Springfield, Illinois', lat: 39.8, lon: -89.64 }] }));
  await page.goto('/settings?section=integrations&service=weather');
  await page.getByLabel('Town or postal code').fill('Springfield');
  await request.put('/api/settings', { data: { gatus_url: 'http://status.test' } });
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Springfield, Illinois' }).click();
  await expect(page.getByLabel('Latitude')).toHaveValue('39.8');
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Latitude')).toHaveValue('39.8');
  const saved = await (await request.get('/api/settings')).json() as Record<string, string>;
  expect([saved.location_lat, saved.location_lon, saved.gatus_url]).toEqual(['39.8', '-89.64', 'http://status.test']);
  await request.put('/api/settings', { data: { gatus_url: '', location_lat: '', location_lon: '' } });
});

test('the calendar opens at today on a phone, and a month shows the days around it', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const ids: string[] = [];
  for (const day of [...Array.from({ length: 27 }, (_, index) => `2028-02-${String(index + 1).padStart(2, '0')}`), '2028-03-02']) {
    const created = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: `On ${day}`, startAt: `${day}T09:00`, endAt: `${day}T10:00` } });
    ids.push((await created.json() as { id: string }).id);
  }
  const trip = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: 'Trip', allDay: true, startAt: '2028-02-25T00:00', endAt: '2028-02-27T00:00' } });
  expect(trip.ok()).toBe(true);
  ids.push((await trip.json() as { id: string }).id);
  const page = await pageFor(browser, 'alex');
  await page.clock.install({ time: new Date('2028-02-25T12:00:00') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/calendar');
  for (const view of ['Month', 'Week']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(page.getByText('On 2028-02-25')).toBeInViewport();
    await expect(page.getByText('Feb 25 – Feb 26')).toBeVisible();
    expect(await problems(page)).toEqual([]);
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page.getByText('On 2028-03-02')).toBeVisible();
  for (const id of ids) await request.delete(`/api/calendar/events/${id}`);
});

test('a chore can be meant for some days of the week', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Wren');
  const page = await pageFor(browser, 'alex');
  await page.goto('/chores');
  await page.getByRole('main').getByRole('button', { name: /add chore/i }).first().click();
  await page.getByLabel('Title').fill('Practise piano');
  for (const day of ['Sun', 'Sat']) await page.getByRole('button', { name: day, exact: true }).click();
  expect(await problems(page)).toEqual([]);
  await page.getByRole('button', { name: 'Add chore', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const history = await (await request.get('/api/chore-templates/history')).json() as { chores: { id: string; title: string; weekdays?: string; scheduleLabel?: string }[] };
  const chore = history.chores.find((one) => one.title === 'Practise piano');
  expect([chore?.weekdays, chore?.scheduleLabel]).toEqual(['12345', 'Weekdays']);
  await request.delete(`/api/chore-templates/${chore?.id}`);
});

test('a slow screen can open a full calendar', async ({ browser, request }) => {
  await adminApi(request);
  const [source] = await (await request.get('/api/calendar/sources')).json() as { id: string }[];
  const start = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
  const ids: string[] = [];
  for (let hour = 7; hour < 21; hour++) {
    const at = `${start}T${String(hour).padStart(2, '0')}`;
    const created = await request.post('/api/calendar/events', { data: { sourceId: source.id, title: `Full ${hour}`, startAt: `${at}:00`, endAt: `${at}:45`, repeat: 'daily' } });
    ids.push((await created.json() as { id: string }).id);
  }
  const page = await pageFor(browser, 'alex');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  for (let visit = 0; visit < 3; visit++) {
    await page.goto('/calendar');
    await expect(page.getByText('Full 7').first()).toBeVisible({ timeout: 10_000 });
  }
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  for (const id of ids) await request.delete(`/api/calendar/events/${id}`);
});

test('a note can be shared with the family', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Juno');
  const page = await pageFor(browser, 'alex');
  await page.goto('/notes');
  await page.getByLabel('Note title').fill('Shopping');
  await page.getByLabel('Note content').fill('Apples');
  await page.getByRole('button', { name: 'Share with family' }).click();
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Saved for the family')).toBeVisible();
  const other = await pageFor(browser, 'juno');
  await other.goto('/notes');
  await expect(other.getByRole('button', { name: /Groceries/ })).toHaveCount(0);
  await other.getByRole('button', { name: /Shopping/ }).click();
  await expect(other.getByLabel('Note content')).toHaveValue('Apples');
  await expect(other.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  expect(await problems(other)).toEqual([]);
});

test('a finished timer keeps ringing until someone stops it', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.addInitScript(() => {
    const start = OscillatorNode.prototype.start;
    const counted = window as unknown as { tones: number };
    counted.tones = 0;
    OscillatorNode.prototype.start = function (when) { counted.tones++; start.call(this, when); };
  });
  const tones = () => page.evaluate(() => (window as unknown as { tones: number }).tones);
  await page.goto('/notes');
  await page.getByLabel('Note title').click();
  expect((await request.post('/api/timers', { data: { title: 'Eggs', durationSeconds: 1 } })).ok()).toBeTruthy();
  const alarm = page.getByRole('dialog', { name: 'Time is up!' });
  await expect(alarm).toBeVisible();
  await expect.poll(tones, { timeout: 12_000 }).toBeGreaterThan(6);
  await alarm.getByRole('button', { name: 'Stop' }).click();
  await expect(alarm).toBeHidden();
  const after = await tones();
  await page.waitForTimeout(5_500);
  expect(await tones()).toBe(after);
});

test('closing a dialog returns the keyboard to its button', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/calendar');
  const opener = page.getByRole('button', { name: 'Add event' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(opener).toBeFocused();
});

test('a page recovers by itself after a short gap in the network', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/chores');
  await expect(page.getByRole('heading', { name: 'Chores', exact: true })).toBeVisible();
  // No "online" event here, as when only the server was away for a moment.
  let away = true;
  await page.route('**/api/**', (route) => away ? route.abort() : route.fallback());
  await page.goto('/chores', { waitUntil: 'commit' });
  await page.waitForTimeout(1_000);
  away = false;
  await expect(page.getByRole('heading', { name: 'Chores', exact: true })).toBeVisible({ timeout: 10_000 });
  away = true;
  await page.getByRole('link', { name: 'Notes' }).click();
  await page.waitForTimeout(500);
  const asked = page.waitForResponse((response) => response.url().endsWith('/api/notes') && response.ok(), { timeout: 12_000 });
  away = false;
  await asked;
});

test('names stay readable on a tablet held upright', async ({ browser, request }) => {
  await adminApi(request);
  for (const name of ['Theodora', 'Penelope', 'Sebastian']) await kid(request, name);
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  const name = page.locator('.horizon-person b', { hasText: 'Penelope' });
  await expect(name).toBeVisible();
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('a signed-out wall screen offers its pairing code', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('horizon-wall-screen', '1'));
  await page.goto('/');
  await expect(page).toHaveURL(/\/kiosk\/setup$/);
});

test('a page asks again after the server failed', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  // Failing only once is not enough: any news from the server makes the page ask again at once.
  let failing = true;
  await page.route('**/api/chore-templates*', (route) => failing ? route.fulfill({ status: 500, json: { error: 'broken' } }) : route.fallback());
  await page.goto('/chores');
  await expect(page.getByText('Could not load chores.')).toBeVisible();
  failing = false;
  await expect(page.getByText('Could not load chores.')).toBeHidden({ timeout: 25_000 });
});

test('small print on a phone stays readable', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/', '/calendar', '/countdowns', '/chores']) {
    await page.goto(path);
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await page.waitForTimeout(500);
    const tiny = await page.evaluate(() => [...document.querySelectorAll('body *')]
      .filter((el) => el.checkVisibility() && [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 12)
      .map((el) => `${el.textContent!.trim().slice(0, 20)} ${getComputedStyle(el).fontSize}`));
    expect(tiny, path).toEqual([]);
  }
});

test('an event over several days shows both ends, and Enter saves a change', async ({ browser, request }) => {
  await adminApi(request);
  const source = await (await request.post('/api/calendar/sources', { data: { name: 'Trips', type: 'local', color: '#89b4fa' } })).json() as { id: string };
  const made = await request.post('/api/calendar/events', {
    data: { sourceId: source.id, title: 'Ski trip', startAt: '2027-02-12T15:00', endAt: '2027-02-15T17:00', allDay: false },
  });
  expect(made.ok()).toBeTruthy();
  const page = await pageFor(browser, 'alex');
  await page.clock.install({ time: new Date('2027-02-12T12:00:00-06:00') });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  const bar = page.getByRole('button', { name: /3:00.PM Ski trip/ });
  await expect(bar).toBeVisible();
  // Friday and Saturday have the bar above them, so they are not open.
  expect(await page.getByText('Open', { exact: true }).count()).toBeLessThanOrEqual(5);
  await bar.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/February 12, 2027, 3:00.PM – Monday, February 15, 2027, 5:00.PM/);
  await dialog.getByRole('button', { name: 'Edit' }).click();
  await dialog.getByLabel('Title').fill('Wrong');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await dialog.getByRole('button', { name: 'Edit' }).click();
  await expect(dialog.getByLabel('Title')).toHaveValue('Ski trip');
  await dialog.getByLabel('Title').fill('Snow trip');
  await dialog.getByLabel('Title').press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: /Snow trip/ })).toBeVisible();
  await request.delete(`/api/calendar/sources/${source.id}`);
});

test('Settings keeps saying that a calendar cannot be read', async ({ browser, request }) => {
  await adminApi(request);
  const source = await (await request.post('/api/calendar/sources', {
    data: { name: 'Broken', type: 'ics_url', url: 'http://127.0.0.1:1/x.ics', color: '#89b4fa' },
  })).json() as { id: string };
  await expect.poll(async () => (await (await request.get('/api/calendar/sources')).json() as { id: string; lastError: string }[])
    .find(({ id }) => id === source.id)?.lastError).toContain('could not be read');
  const page = await pageFor(browser, 'alex');
  await page.goto('/settings?section=calendars');
  await expect(page.locator('.hz-row', { hasText: 'Broken' })).toContainText('Not up to date');
  await request.delete(`/api/calendar/sources/${source.id}`);
});

test('a screen with a wrong clock shows the same time left on a timer', async ({ browser, request }) => {
  await adminApi(request);
  const timer = await (await request.post('/api/timers', { data: { title: 'Rice', icon: '⏱️', durationSeconds: 600 } })).json() as { id: string };
  const page = await pageFor(browser, 'alex');
  await page.clock.install({ time: Date.now() + 120_000 });
  await page.goto('/');
  await expect(page.locator('.horizon-timer', { hasText: 'Rice' }).locator('strong')).toHaveText(/^(10:00|09:[2-5]\d)$/);
  await request.delete(`/api/timers/${timer.id}`);
});

test('Home does not say that there are no countdowns when they did not load', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.route('**/api/countdowns', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText('Countdowns are unavailable right now.')).toBeVisible();
  await expect(page.getByText('No countdowns yet')).toBeHidden();
});

test('Homelab says how to set up what is missing, also when opened from Home', async ({ browser, request }) => {
  await adminApi(request);
  await request.put('/api/settings', { data: { gatus_url: '' } });
  const page = await pageFor(browser, 'alex');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.evaluate(() => { history.pushState(null, '', '/homelab'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByText(/^Media requests are not set up\. Add Overseerr/)).toBeVisible();
  await expect(page.getByText(/^Service status is not set up\. Add Gatus/)).toBeVisible();
});

test('Homelab puts what is down first, and the rest by group', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const services = [{ name: 'Plex', group: 'Media', status: 'healthy' }, { name: 'Backups', group: 'Core', status: 'failing' }, { name: 'Router', group: 'Core', status: 'healthy' }, { name: 'Frigate', group: '', status: 'unstable' }];
  await page.route('**/api/gatus/status', (route) => route.fulfill({ json: { total: 4, healthy: 2, unstable: 1, failing: 1, services } }));
  await page.goto('/homelab');
  await expect(page.getByRole('heading', { name: '2 of 4 services need a look' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Needs a look' }).getByRole('listitem')).toHaveText([/Backups.*Down/, /Frigate.*Unstable/]);
  await expect(page.getByRole('heading', { level: 3 })).toHaveText([/Core.*1 of 2 up/, /Media.*1 up/, /Other.*0 of 1 up/]);
  expect(await problems(page)).toEqual([]);
});

test('an adult approves a media request, and a kid only sees it', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Remy');
  const waiting = [{ id: 7, title: 'Paddington', mediaType: 'movie', requestedBy: 'Sam' }, { id: 8, title: 'Bluey', mediaType: 'tv', requestedBy: 'Sam' }];
  const approved: string[] = [];
  const serve = async (page: Page) => {
    await page.route('**/api/dashboard', (route) => route.abort());
    await page.route('**/api/seerr/requests', (route) => route.fulfill({ json: { total: 5, pending: waiting.length, approved: 5 - waiting.length, pendingItems: waiting } }));
    await page.route('**/api/seerr/requests/*/approve', (route) => {
      const id = route.request().url().split('/').at(-2)!;
      if (id === '8') return route.fulfill({ status: 409, json: { error: 'that request was already answered' } });
      approved.push(id);
      waiting.shift();
      return route.fulfill({ json: { status: 'approved' } });
    });
    await page.goto('/homelab');
    await expect(page.getByText('Bluey')).toBeVisible();
  };

  const child = await pageFor(browser, 'remy');
  await serve(child);
  await expect(child.getByRole('button', { name: /^Approve/ })).toHaveCount(0);

  const page = await pageFor(browser, 'alex', { viewport: { width: 390, height: 844 } });
  await serve(page);
  expect(await problems(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Approve Paddington' }).click();
  await expect(page.getByText('Approved Paddington')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve Paddington' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Approve Bluey' }).click();
  await expect(page.getByText('that request was already answered')).toBeVisible();
  expect(approved).toEqual(['7']);
});

test('a week, a repeat on chosen days and today\'s countdown', async ({ browser, request }) => {
  await adminApi(request);
  const source = await (await request.post('/api/calendar/sources', { data: { name: 'Practice', type: 'local', color: '#89b4fa' } })).json() as { id: string };
  // This device is far from home, so its own midnight is another moment.
  const page = await pageFor(browser, 'alex', { timezoneId: 'Pacific/Auckland' });
  await page.clock.install({ time: new Date('2027-02-09T22:30:00-06:00') });
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect(page.locator('[aria-current=date]')).toContainText('9');
  await page.getByRole('button', { name: 'Add event' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Title').fill('Swim team');
  await choose(form, 'Repeats', 'Every week');
  await form.getByRole('button', { name: 'Thu' }).click();
  await expect(form.getByRole('button', { name: 'Tue' })).toHaveAttribute('aria-pressed', 'true');
  await form.getByRole('button', { name: /^(Add|Save|Create)/ }).last().click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('button', { name: /Swim team/ })).toHaveCount(2);
  await page.getByRole('button', { name: /Swim team/ }).first().click();
  await expect(page.getByRole('dialog')).toContainText('Every week on Tue, Thu');
  await request.delete(`/api/calendar/sources/${source.id}`);
});

test('a countdown that cannot be saved says so, and its day says Today', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  await page.goto('/countdowns');
  await page.getByRole('button', { name: '＋ Countdown' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('What are we counting down to?').fill('Science fair');
  await form.getByLabel('Date').fill(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()));
  await page.route('**/api/countdowns', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await form.getByLabel('Date').press('Enter');
  await expect(form.getByRole('alert')).toBeVisible();
  await page.unroute('**/api/countdowns');
  await form.getByRole('button', { name: 'Add countdown' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByTitle(/Science fair/).first()).toContainText('Today');
});

test('the screensaver can be a clock, and cameras say when they are not set up', async ({ browser, request }) => {
  await adminApi(request);
  await request.put('/api/settings', { data: { screensaver_style: 'clock', screensaver_timeout: '60' } });
  const page = await pageFor(browser, 'alex');
  await page.clock.install({ time: new Date('2027-02-09T18:05:00-06:00') });
  await page.route('**/api/cameras/status', (route) => route.fulfill({ json: { available: false, configured: false } }));
  await page.goto('/cameras');
  await expect(page.getByText('Cameras are not set up')).toBeVisible();
  await page.clock.runFor(61_000);
  const clock = page.getByRole('button', { name: 'Wake dashboard' });
  await expect(clock).toContainText(/6:0\d/);
  await expect(clock).toContainText('Tuesday, February 9');
  await clock.click();
  await expect(clock).toBeHidden();
  await request.put('/api/settings', { data: { screensaver_style: 'photos', screensaver_timeout: '0' } });
});

test('Home does not call a day open when its events or chores did not load', async ({ browser, request }) => {
  await adminApi(request);
  await kid(request, 'Quinn');
  const page = await pageFor(browser, 'alex');
  await page.route('**/api/calendar/events?**', (route) => route.fulfill({ status: 500, json: { error: 'no' } }));
  await page.route('**/api/dashboard', async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { errors: Record<string, string> };
    await route.fulfill({ response, json: { ...body, choreTemplates: [], errors: { ...body.errors, choreTemplates: 'unavailable right now' } } });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Kids · chores unavailable' })).toBeVisible();
  const week = page.getByRole('region', { name: 'Week events' });
  for (let i = 0; i < 9; i++) await page.getByRole('button', { name: 'Next week' }).click();
  await expect(week.getByText('Unavailable')).toHaveCount(7);
  await expect(week.getByText('Open', { exact: true })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('Flights shows what is overhead, where it goes and where to look', async ({ browser, request }) => {
  test.setTimeout(90_000);
  await adminApi(request);
  const now = Math.floor(Date.now() / 1000);
  const chicago = { airport_origin_code_iata: 'ORD', airport_origin_city: 'Chicago', airport_origin_country_name: 'United States', airport_origin_latitude: 41.97, airport_origin_longitude: -87.9, airport_origin_timezone_offset: -21600 };
  const angeles = { airport_destination_code_iata: 'LAX', airport_destination_city: 'Los Angeles', airport_destination_country_name: 'United States', airport_destination_latitude: 33.94, airport_destination_longitude: -118.4, airport_destination_timezone_offset: -28800 };
  const home = await flightHome([
    { id: 'a', flight_number: 'AB123', airline_short: 'Alpha Air', aircraft_model: 'Boeing 737-800', latitude: 40.1, longitude: -99.9, altitude: 34000, ground_speed: 450, heading: 245, vertical_speed: 0, on_ground: 0, coordinates: [[40.3, -99.4], [40.2, -99.6]], time_real_departure: now - 5400, time_estimated_arrival: now + 7200, ...chicago, ...angeles },
    { id: 'b', callsign: 'MEDIC7', aircraft_model: 'Airbus H135', aircraft_category: 'Helicopter', latitude: 39.8, longitude: -100.3, altitude: 1800, ground_speed: 120, heading: 20, on_ground: 0 },
    { id: 'c', flight_number: 'BC456', airline_short: 'Beta Jet', aircraft_model: 'Airbus A320', latitude: 40.3, longitude: -100.35, altitude: 18000, ground_speed: 380, heading: 130, vertical_speed: -1500, on_ground: 0, coordinates: [[40.42, -100.52]], ...angeles },
  ]);
  try {
    expect((await request.put('/api/smart/connection', { data: { url: home.url, token: 'test' } })).ok()).toBeTruthy();
    for (const colorScheme of ['light', 'dark'] as const) for (const size of [{ width: 390, height: 844 }, { width: 1920, height: 1080 }]) {
      const page = await pageFor(browser, 'alex', { colorScheme });
      await page.setViewportSize(size);
      await page.goto('/flights');
      await expect(page.getByRole('heading', { name: 'AB123' })).toBeVisible();
      await expect(page.getByText('Chicago to Los Angeles')).toBeVisible();
      await expect(page.getByRole('progressbar', { name: 'Part of the trip flown' })).toBeVisible();
      expect(await problems(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (size.width > 1600) expect(await smallText(page)).toEqual([]);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${colorScheme}-${size.width}.png`, fullPage: true });
      await page.getByRole('button', { name: /MEDIC7.*Helicopter/ }).click();
      await expect(page.getByRole('heading', { name: 'MEDIC7' })).toBeVisible();
      await expect(page.getByText('This aircraft does not share where it is going.')).toBeVisible();
      await page.getByRole('button', { name: 'Show nearest' }).click();
      await expect(page.getByRole('heading', { name: 'AB123' })).toBeVisible();
      await page.route('**/api/smart/flights', async (route) => {
        const sky = await (await route.fetch()).json();
        const recent = sky.flights.map((flight: object, index: number) => ({ ...flight, seenAt: now - 600 * (index + 1), closestKm: 5 + index }));
        await route.fulfill({ json: { ...sky, flights: [], recent } });
      });
      await page.reload();
      const last = page.getByRole('region', { name: 'Last flights over home' });
      await expect(last.getByRole('listitem')).toHaveCount(3);
      await expect(last.getByText('10 min ago')).toBeVisible();
      expect(await problems(page)).toEqual([]);
      if (size.width > 1600) expect(await smallText(page)).toEqual([]);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/recent-${colorScheme}-${size.width}.png`, fullPage: true });
      await page.context().close();
    }
  } finally {
    await request.delete('/api/smart/connection');
    home.server.closeAllConnections();
    home.server.close();
  }
});

test('Home says in few words what the homelab needs', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const needs = { failing: 1, unstable: 1, pending: 3 };
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({ response, json: { ...config, connected: { ...config.connected, homelab: true } } });
  });
  await page.route('**/api/gatus/status', (route) => route.fulfill({ json: { total: 9, healthy: 7, failing: needs.failing, unstable: needs.unstable, services: [] } }));
  await page.route('**/api/seerr/requests', (route) => route.fulfill({ json: { total: 9, pending: needs.pending, approved: 6, pendingItems: [] } }));
  await page.goto('/');
  const signal = page.locator('.horizon-signal');
  await expect(signal).toHaveText('Homelab: 1 down · 1 unstable · 3 requests');
  await expect(signal).toHaveAttribute('data-level', 'failing');
  Object.assign(needs, { failing: 0, unstable: 0, pending: 1 });
  await page.reload();
  await expect(signal).toHaveText('Homelab: 1 request');
  await signal.click();
  await expect(page).toHaveURL(/\/homelab$/);
});

test('a hundred services fit Homelab without scrolling, and a phone shows their groups', async ({ browser }) => {
  const page = await pageFor(browser, 'alex');
  const sizes = { AI: 8, Apps: 24, Cameras: 10, Dashboard: 1, 'Game Server': 3, 'Home Server': 23, Public: 8, Router: 7, Servarr: 19 };
  const names = ['plex', 'audiobookshelf', 'adguard', 'music-assistant', 'nginx', 'fantasy-football', 'dns', 'homeassistant'];
  const services = Object.entries(sizes).flatMap(([group, count]) => Array.from({ length: count }, (_, i) => ({ name: `${names[i % names.length]}${i < names.length ? '' : i}`, group, status: 'healthy' })));
  await page.route('**/api/gatus/status', (route) => route.fulfill({ json: { total: 103, healthy: services.filter((one) => one.status === 'healthy').length, unstable: 0, failing: services.filter((one) => one.status === 'failing').length, services } }));
  await page.route('**/api/seerr/requests', (route) => route.fulfill({ json: { total: 379, pending: 0, approved: 379, pendingItems: [] } }));
  for (const [width, height] of [[1920, 1080], [1568, 739], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/homelab');
    await expect(page.getByRole('heading', { name: 'All 103 services are up' })).toBeVisible();
    const last = page.locator('.lab-groups li').last();
    await expect(last).toBeVisible();
    expect(await page.locator('.horizon-page').evaluate((element) => element.scrollHeight - element.clientHeight), `${width}x${height}`).toBeLessThanOrEqual(0);
  }
  services[3].status = 'failing';
  await page.setViewportSize({ width: 1568, height: 739 });
  await page.reload();
  await expect(page.getByRole('heading', { name: '1 of 103 services needs a look' })).toBeVisible();
  expect(await page.locator('.horizon-page').evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const apps = page.locator('details', { hasText: '24 up' });
  await expect(apps.getByRole('listitem').first()).toBeHidden();
  await apps.locator('summary').click();
  await expect(apps.getByRole('listitem').first()).toBeVisible();
});

test('a camera with a code stays covered until it is entered, and again after closing', async ({ browser, request }) => {
  await adminApi(request);
  const page = await pageFor(browser, 'alex');
  const pictures: string[] = [];
  await page.route('**/stub/*.svg*', (route) => { pictures.push(new URL(route.request().url()).pathname); return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"/>' }); });
  await page.route('**/api/cameras/status', (route) => route.fulfill({ json: { available: true, configured: true } }));
  await page.route('**/api/cameras', (route) => route.fulfill({ json: ['front_door', 'yard'].map((name) => ({ name, snapshotUrl: `/stub/${name}.svg`, streamUrl: '/stub/none' })) }));
  await page.route('**/api/cameras/events*', (route) => route.fulfill({ json: [] }));

  await page.goto('/integrations/frigate');
  await page.getByRole('button', { name: 'Set the code for Front door' }).click();
  const setting = page.getByRole('dialog', { name: 'Code for Front door' });
  await setting.getByLabel('New code').fill('12');
  await setting.getByRole('button', { name: 'Save code' }).click();
  await expect(setting.getByText('Use 4 to 8 digits.')).toBeVisible();
  await setting.getByLabel('New code').fill('2468');
  await setting.getByRole('button', { name: 'Save code' }).click();
  await expect(page.getByText('Code on', { exact: true })).toBeVisible();

  await page.goto('/cameras');
  const tile = page.getByRole('button', { name: 'Open front door, needs a code' });
  await expect(tile).toBeVisible();
  await expect.poll(() => pictures).toContain('/stub/yard.svg');
  expect(pictures).not.toContain('/stub/front_door.svg');
  await tile.click();
  const pad = page.getByRole('dialog', { name: 'front door' });
  for (const digit of '1111') await pad.getByRole('button', { name: digit, exact: true }).click();
  await pad.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(pad.getByText('That is not the code.')).toBeVisible();
  await expect(page.locator('[data-camera-fullscreen]')).toHaveCount(0);
  await page.keyboard.type('2468');
  await pad.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-camera-fullscreen]')).toBeVisible();
  const closed = page.waitForResponse('**/api/cameras/front_door/close');
  await page.getByRole('button', { name: 'Close camera' }).click();
  expect((await closed).status()).toBe(200);
  await tile.click();
  await expect(pad).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pad).toBeHidden();
  expect((await request.put('/api/cameras/front_door/code', { data: { code: '' } })).status()).toBe(200);
});
