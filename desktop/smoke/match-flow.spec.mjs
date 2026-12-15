// Desktop smoke: full match flow against the 8vance MOCK (desktop/smoke/mock-8vance.mjs).
//
// @phase1  admin login → add a talent pool pointing at the mock → project wizard
//          → Start matching → shortlist shows ≥1 candidate card.
// @phase2  (after the server process was restarted on the SAME DB + keys)
//          fresh login → open the project → the shortlist cards are still there.
//
// Self-contained: every browser request to a host other than FT_BASE_URL is
// aborted (e.g. OSM map tiles), and the wizard's location autocomplete
// (/api/refdata/location, which the server forwards to OpenStreetMap Nominatim —
// a hard-coded external host, not 8vance) is answered in the browser with a
// synthetic place. Everything 8vance-related goes app server → mock.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE_URL = process.env.FT_BASE_URL;
const ADMIN_EMAIL = process.env.FT_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.FT_ADMIN_PASSWORD;
const MOCK_URL = process.env.FT_MOCK_URL;
const STATE_FILE =
  process.env.FT_SMOKE_STATE_FILE || path.join(os.tmpdir(), 'findtalent-smoke-state.json');

const POOL_NAME = 'Mock Talent Pool';
const PROJECT_TITLE = 'Smoke test: mock software tester';
const SKILLS = ['Project management', 'Communication', 'Software testing'];
const CARD = 'a[href*="/talent/"]';
const SYNTHETIC_PLACE = {
  city: 'Utrecht',
  country: 'Nederland',
  province: 'Utrecht',
  latitude: '52.0907',
  longitude: '5.1214',
};

test.beforeAll(() => {
  const missing = ['FT_BASE_URL', 'FT_ADMIN_EMAIL', 'FT_ADMIN_PASSWORD', 'FT_MOCK_URL'].filter(
    (k) => !process.env[k],
  );
  if (missing.length) throw new Error(`missing env: ${missing.join(', ')}`);
  const host = new URL(MOCK_URL).hostname;
  if (/8vance\.com$/i.test(host)) throw new Error('FT_MOCK_URL must point at the mock, never at 8vance');
});

/** Keep the browser on the app host; stub the external geocoder. */
async function isolate(page) {
  const appOrigin = new URL(BASE_URL).origin;
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) return route.abort('blockedbyclient');
    if (url.pathname === '/api/refdata/location') {
      return route.fulfill({ json: { results: [SYNTHETIC_PLACE] } });
    }
    return route.fallback();
  });
}

async function login(page) {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
}

async function mockStats(request) {
  const res = await request.get(new URL('/__mock/stats', MOCK_URL).href);
  expect(res.ok(), 'mock stats endpoint reachable').toBeTruthy();
  return res.json();
}

/** Poll the app's own status endpoint until every pool has settled. */
async function waitSettled(page, projectUrl, timeoutMs) {
  const id = projectUrl.split('/')[3];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await page.request.get(`/api/projects/${id}/status`);
    const body = res.ok() ? await res.json() : null;
    if (body && body.settled) return body;
    if (Date.now() > deadline) throw new Error(`project not settled: ${JSON.stringify(body)}`);
    await page.waitForTimeout(1_000);
  }
}

/** Distinct candidates on the page (a card links its detail page twice, once with #reveal). */
async function countCandidates(page) {
  const hrefs = await page
    .locator(CARD)
    .evaluateAll((els) => els.map((e) => (e.getAttribute('href') || '').split('#')[0]));
  return new Set(hrefs).size;
}

/** Reload the shortlist until ≥1 card is rendered (hydration is async). */
async function waitForCards(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const n = await countCandidates(page);
    if (n > 0) return n;
    const failed = await page
      .getByText(/match task failed|matchtaak mislukt/i)
      .first()
      .isVisible()
      .catch(() => false);
    if (failed) throw new Error('shortlist shows "match task failed"');
    if (Date.now() > deadline) throw new Error(`no candidate cards after ${timeoutMs / 1000}s`);
    await page.waitForTimeout(3_000);
    await page.reload();
  }
}

test('@phase1 admin adds mock pool, creates project, match yields candidates', async ({ page, request }) => {
  await isolate(page);
  await login(page);

  // --- Admin: add a talent pool pointing at the mock -----------------------
  await page.goto('/admin/companies/new');
  const slug = `mock-pool-${Date.now().toString(36)}`;
  await page.locator('input[name="slug"]').fill(slug);
  await page.locator('input[name="name"]').fill(POOL_NAME);
  await page.locator('input[name="eightvanceClientId"]').fill('mock-client');
  await page.locator('input[name="eightvanceClientSecret"]').fill('mock-secret');
  await page.locator('input[name="eightvanceBaseUrl"]').fill(MOCK_URL);
  await page.getByRole('button', { name: /test \/ detect credentials/i }).click();
  await expect(page.getByText(/credentials valid/i)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/found 1 company/i)).toBeVisible();
  await expect(page.locator('input[name="eightvanceCompanyIdInput"]')).toHaveValue(/^\d+$/);
  const create = page.getByRole('button', { name: /create company/i });
  await expect(create).toBeEnabled();
  await create.click();
  await page.waitForURL(/\/admin\/companies\/(?!new)[^/]+$/, { timeout: 60_000 });

  // --- Project wizard ---------------------------------------------------------
  await page.goto('/app/projects/new');
  const pool = page.getByRole('checkbox', { name: new RegExp(POOL_NAME, 'i') }).first();
  await expect(pool).toBeVisible({ timeout: 30_000 });
  await pool.check();
  const next = page.getByRole('button', { name: /^(continue|doorgaan)$/i });
  await expect(next).toBeEnabled();
  await next.click();

  // Role
  await page.getByLabel(/project ?title|projecttitel/i).fill(PROJECT_TITLE);
  await page.getByPlaceholder(/search for a role|functietitel|zoek/i).first().fill('Software');
  const fnOption = page.locator('ul li', { hasText: /software tester/i }).first();
  await expect(fnOption).toBeVisible({ timeout: 30_000 });
  await fnOption.click();
  await next.click();

  // Level + location
  const level = page.locator('#functionLevel');
  await expect(level.locator('option')).not.toHaveCount(1, { timeout: 30_000 }); // levels loaded
  await level.selectOption({ index: 3 });
  await page.getByPlaceholder(/city|stad|locat/i).first().fill('Utrecht');
  const locOption = page.locator('ul li', { hasText: /utrecht/i }).first();
  await expect(locOption).toBeVisible({ timeout: 30_000 });
  await locOption.click();
  await next.click();

  // Skills (≥3) via the search field; the dropdown is the `ul.absolute`.
  const skillInput = page.getByPlaceholder(/search for a skill|skill/i).first();
  for (const skill of SKILLS) {
    await skillInput.fill(skill);
    const opt = page.locator('ul.absolute li', { hasText: new RegExp(`^${skill}$`, 'i') }).first();
    await expect(opt).toBeVisible({ timeout: 30_000 });
    await opt.click();
  }
  await expect(next).toBeEnabled({ timeout: 15_000 });
  await next.click();

  // Profile step (languages/education optional) → Start matching
  const start = page.getByRole('button', { name: /start match/i });
  await expect(start).toBeEnabled({ timeout: 15_000 });
  await start.click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/shortlist/, { timeout: 120_000 });
  const projectUrl = new URL(page.url()).pathname;

  // --- Shortlist --------------------------------------------------------------
  expect(await waitForCards(page, 120_000)).toBeGreaterThanOrEqual(1);
  // Cards stream in (minimal row first, enrichment after); wait for the match
  // to settle so the count recorded for phase 2 is final.
  const status = await waitSettled(page, projectUrl, 120_000);
  expect(status.projectStatus).toBe('READY');
  await page.reload();
  const cards = await countCandidates(page);
  expect(cards).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: test.info().outputPath('shortlist-phase1.png'), fullPage: true });

  // The REAL sync match path ran (not the local fallback ranker).
  const stats = await mockStats(request);
  expect(stats['POST /job/ 201'], 'job created on mock').toBeGreaterThanOrEqual(1);
  expect(stats['POST /match/talent/ 200'], 'sync match served by mock').toBeGreaterThanOrEqual(1);
  const unhandled = Object.keys(stats).filter((k) => k.includes('UNHANDLED'));
  expect(unhandled, 'mock saw no unhandled routes').toEqual([]);

  fs.writeFileSync(STATE_FILE, JSON.stringify({ projectUrl, cards, matchCount: status.matchCount }));
  console.log(`[smoke] phase1: ${cards} candidate(s), ${status.matchCount} match row(s) at ${projectUrl}`);
});

test('@phase2 after restart: project and shortlist candidates persist', async ({ page }) => {
  await isolate(page);
  await login(page);

  await page.goto('/app/projects');
  const link = page.getByText(PROJECT_TITLE).first();
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/shortlist/, { timeout: 60_000 });

  await expect(page.locator(CARD).first()).toBeVisible({ timeout: 30_000 });
  const cards = await countCandidates(page);
  expect(cards).toBeGreaterThanOrEqual(1);
  const projectUrl = new URL(page.url()).pathname;
  const status = await waitSettled(page, projectUrl, 30_000);
  expect(status.projectStatus).toBe('READY');

  if (fs.existsSync(STATE_FILE)) {
    const prev = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    expect(projectUrl).toBe(prev.projectUrl);
    expect(cards, 'same number of cards as before the restart').toBe(prev.cards);
    expect(status.matchCount, 'same match rows as before the restart').toBe(prev.matchCount);
  }
  await page.screenshot({ path: test.info().outputPath('shortlist-phase2.png'), fullPage: true });
  console.log(`[smoke] phase2: ${cards} candidate(s), ${status.matchCount} match row(s) still present`);
});
