// Playwright config for the desktop smoke test (match flow against mock-8vance).
//
// Env:
//   FT_BASE_URL        app under test, e.g. http://127.0.0.1:3490 (required)
//   FT_ADMIN_EMAIL     first-run admin email (required)
//   FT_ADMIN_PASSWORD  first-run admin password (required)
//   FT_MOCK_URL        mock 8vance base, e.g. http://127.0.0.1:4010/public/v1 (required)
//   FT_SMOKE_OUT       output dir for traces/screenshots (default ./test-results next to this file)
//
// Run one phase with --grep @phase1 / --grep @phase2.
import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  testDir: here,
  testMatch: /(match|bob)-flow\.spec\.mjs$/,
  outputDir: process.env.FT_SMOKE_OUT || path.join(here, 'test-results'),
  timeout: 240_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.FT_BASE_URL,
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
