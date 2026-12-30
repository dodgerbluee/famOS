import { createServer, type Server } from 'node:http';
import { expect, type APIRequestContext, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

export const PASSWORD = 'correct-horse';

/** Creates the family the first time it is called, then signs in as the admin. */
export async function adminApi(request: APIRequestContext) {
  const { needsSetup } = await (await request.get('/api/setup/status')).json();
  const account = { username: 'alex', password: PASSWORD };
  const response = needsSetup
    ? await request.post('/api/setup', { data: { ...account, familyName: 'Testers', name: 'Alex' } })
    : await request.post('/api/auth/login', { data: account });
  expect(response.ok()).toBeTruthy();
  return request;
}

/** Adds a kid who can sign in, unless a test before this one already did. */
export async function kid(request: APIRequestContext, name: string) {
  const family = await (await request.get('/api/family')).json() as { id: string; name: string }[];
  const known = family.find((member) => member.name === name);
  if (known) return known.id;
  const response = await request.post('/api/family', { data: { name, role: 'kid', color: '#89b4fa', username: name.toLowerCase(), password: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).id as string;
}

export async function pageFor(browser: Browser, username: string, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const response = await context.request.post('/api/auth/login', { data: { username, password: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  return context.newPage();
}

/** A calendar feed with one event at 3 PM Chicago time on the given day. */
export async function calendarFeed(title: string, day: string): Promise<{ url: string; server: Server }> {
  const stamp = day.replaceAll('-', '');
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', 'BEGIN:VEVENT', 'UID:one', `DTSTAMP:${stamp}T000000Z`,
    `DTSTART;TZID=America/Chicago:${stamp}T150000`, `DTEND;TZID=America/Chicago:${stamp}T160000`, `SUMMARY:${title}`, 'DESCRIPTION:Bring the form',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const server = createServer((_, response) => response.end(body));
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/family.ics`, server };
}
