import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { expect, type APIRequestContext, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

export const PASSWORD = 'correct-horse';

/** Creates the family the first time it is called, then signs in as the admin. */
export async function adminApi(request: APIRequestContext) {
  const { needsSetup } = await (await request.get('/api/setup/status')).json();
  const account = { username: 'alex', password: PASSWORD };
  const response = needsSetup
    ? await request.post('/api/setup', { data: { ...account, familyName: 'Testers', name: 'Alex', timezone: 'America/Chicago' } })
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

/** A sign-in service that lets everyone in as `person`, without asking anything. */
export async function signInService(person: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const nonces = new Map<string, string>();
  const service = { person, url: '', close: () => { server.closeAllConnections(); server.close(); } };
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, service.url);
    const answer = (value: unknown) => response.setHeader('Content-Type', 'application/json').end(JSON.stringify(value));
    const who = { sub: `id-${service.person}`, preferred_username: service.person, name: service.person };
    if (pathname === '/authorize') {
      const code = randomUUID();
      nonces.set(code, searchParams.get('nonce')!);
      const back = new URL(searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code, state: searchParams.get('state')! }).toString();
      response.writeHead(302, { Location: back.href }).end();
    } else if (pathname === '/token') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; }).on('end', () => {
        const now = Math.floor(Date.now() / 1000);
        const signed = `${part({ alg: 'RS256', kid: 'k' })}.${part({ ...who, iss: service.url, aud: 'c', nonce: nonces.get(new URLSearchParams(body).get('code')!), iat: now, exp: now + 60 })}`;
        answer({ access_token: 'a', token_type: 'Bearer', id_token: `${signed}.${sign('sha256', Buffer.from(signed), privateKey).toString('base64url')}` });
      });
    } else if (pathname === '/keys') answer({ keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'k' }] });
    else if (pathname === '/me') answer(who);
    else answer({ issuer: service.url, authorization_endpoint: `${service.url}/authorize`, token_endpoint: `${service.url}/token`, jwks_uri: `${service.url}/keys`, userinfo_endpoint: `${service.url}/me`, id_token_signing_alg_values_supported: ['RS256'] });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  service.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return service;
}

/** Adds a sign-in provider as the admin. Its client ID is the one that signInService knows. */
export async function addProvider(request: APIRequestContext, displayName: string, issuerUrl: string) {
  const response = await request.post('/api/admin/oauth-providers', { data: { displayName, clientId: 'c', clientSecret: 's', issuerUrl, currentPassword: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).id as string;
}

/** A Home Assistant with the FlightRadar24 integration, which sees `flights`. */
export async function flightHome(flights: unknown[]) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; }).on('end', () => {
      const id = 'sensor.flightradar24_current_in_area';
      const answer = request.url === `/api/states/${id}`
        ? { state: String(flights.length), attributes: { flights, latitude: 40, longitude: -100, bounds: '40.45,39.55,-100.59,-99.41' } }
        : body.includes('flightradar24') ? { id, age: 1 } : [];
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server };
}
