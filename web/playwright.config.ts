import { defineConfig, devices } from '@playwright/test';

// Another run on the same computer can take its own port.
const port = Number(process.env.BROWSER_TEST_PORT) || 8123;
const folder = './node_modules/.tmp/browser';

// Runs the real server with an empty database and the built pages. No outside
// service is used: `npm run build` first, then `npm run test:browser`.
export default defineConfig({
  testDir: './browser',
  outputDir: `${folder}/results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${port}`, trace: 'retain-on-failure', serviceWorkers: 'block', timezoneId: 'America/Chicago' },
  // iPhones use Safari's engine. It gets the pages a phone is used for, after the
  // full run in Chromium has set up the family.
  projects: [
    { name: 'chromium', testMatch: ['app.spec.ts', 'settings.spec.ts'] },
    { name: 'iphone', testMatch: 'iphone.spec.ts', dependencies: ['chromium'], use: { ...devices['iPhone 14'], serviceWorkers: 'block', timezoneId: 'America/Chicago' } },
  ],
  webServer: {
    command: `rm -rf ${folder}/data && mkdir -p ${folder}/data && (cd ../server && go build -o ../web/${folder}/horizon ./cmd/sandershome) && ${folder}/horizon`,
    url: `http://localhost:${port}/healthz`,
    timeout: 180_000,
    reuseExistingServer: false,
    // The first start moves FRIGATE_URL into Settings.
    env: {
      PORT: String(port), DATABASE_PATH: `${folder}/data/test.db`, STATIC_DIR: './dist', SESSION_SECRET: 'browser-tests',
      FRONTEND_URL: `http://localhost:${port}`, TZ: 'UTC', OLLAMA_URL: 'http://127.0.0.1:1', FRIGATE_URL: 'http://127.0.0.1:1',
    },
  },
});
