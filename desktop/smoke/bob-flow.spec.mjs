// Dry-run of the full recruiter flow on a REALISTIC ecosystem repro
// (mock-8vance.mjs with MOCK_SCENARIO=bob): credentials that see a parent
// company + children, 7 parent sources, talents in Oost-Groningen 60-120 km
// from a Zwolle vacancy, one absurd upstream score (1e149).
//
// @bob  detect → choose company → choose own source → create pool → vacancy
//       (project wizard) → match → shortlist (sanity: scores ≤ 100, no "e+")
//       → empty-result vacancy shows an explanation → a match that fails
//       upstream shows a visible reason → feedback button reaches "central".
//
// Writes numbered screenshots + bob-flow-findings.json to the output dir.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const BASE_URL = process.env.FT_BASE_URL;
const ADMIN_EMAIL = process.env.FT_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.FT_ADMIN_PASSWORD;
const MOCK_URL = process.env.FT_MOCK_URL;
const EXPECT_CENTRAL = process.env.FT_EXPECT_CENTRAL_FEEDBACK === '1';

const PARENT_ID = '32575';
const TYPO_ID = '32675'; // the id that was set by hand before (does not exist)
const OWN_SOURCE = 'parent_ecosysteem';
const POOL_NAME = 'Ecosystem Pool';
const CARD = 'a[href*="/talent/"]';
const ZWOLLE = {
  city: 'Zwolle',
  country: 'Nederland',
  province: 'Overijssel',
  latitude: '52.5168',
  longitude: '6.0830',
};

const findings = {};
let shot = 0;
async function snap(page, name) {
  shot += 1;
  const file = test.info().outputPath(`${String(shot).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

test.beforeAll(() => {
  const missing = ['FT_BASE_URL', 'FT_ADMIN_EMAIL', 'FT_ADMIN_PASSWORD', 'FT_MOCK_URL'].filter(
    (k) => !process.env[k],
  );
  if (missing.length) throw new Error(`missing env: ${missing.join(', ')}`);
  if (/8vance\.com$/i.test(new URL(MOCK_URL).hostname)) {
    throw new Error('FT_MOCK_URL must point at the mock, never at 8vance');
  }
});

test.afterAll(() => {
  fs.writeFileSync(test.info().outputPath('bob-flow-findings.json'), JSON.stringify(findings, null, 2));
});

async function isolate(page) {
  const appOrigin = new URL(BASE_URL).origin;
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) return route.abort('blockedbyclient');
    if (url.pathname === '/api/refdata/location') return route.fulfill({ json: { results: [ZWOLLE] } });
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

async function mock(request, path, init) {
  const url = new URL(path, MOCK_URL).href;
  const res = init ? await request.post(url, { data: init }) : await request.get(url);
  expect(res.ok(), `mock ${path}`).toBeTruthy();
  return res.json();
}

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

async function countCandidates(page) {
  const hrefs = await page
    .locator(CARD)
    .evaluateAll((els) => els.map((e) => (e.getAttribute('href') || '').split('#')[0]));
  return new Set(hrefs).size;
}

/** Project wizard: one pool, Software tester, Zwolle, given skills → shortlist URL. */
async function createVacancy(page, title, skills) {
  await page.goto('/app/projects/new');
  const pool = page.getByRole('checkbox', { name: new RegExp(POOL_NAME, 'i') }).first();
  await expect(pool).toBeVisible({ timeout: 30_000 });
  await pool.check();
  const next = page.getByRole('button', { name: /^(continue|doorgaan)$/i });
  await next.click();
  await page.getByLabel(/project ?title|projecttitel/i).fill(title);
  await page.getByPlaceholder(/search for a role|functietitel|zoek/i).first().fill('Software');
  const fnOption = page.locator('ul li', { hasText: /software tester/i }).first();
  await expect(fnOption).toBeVisible({ timeout: 30_000 });
  await fnOption.click();
  await next.click();
  const level = page.locator('#functionLevel');
  await expect(level.locator('option')).not.toHaveCount(1, { timeout: 30_000 });
  await level.selectOption({ index: 3 });
  await page.getByPlaceholder(/city|stad|locat/i).first().fill('Zwolle');
  const locOption = page.locator('ul li', { hasText: /zwolle/i }).first();
  await expect(locOption).toBeVisible({ timeout: 30_000 });
  await locOption.click();
  await next.click();
  const skillInput = page.getByPlaceholder(/search for a skill|skill/i).first();
  for (const skill of skills) {
    await skillInput.fill(skill);
    const opt = page.locator('ul.absolute li', { hasText: new RegExp(`^${skill}$`, 'i') }).first();
    await expect(opt).toBeVisible({ timeout: 30_000 });
    await opt.click();
  }
  await expect(next).toBeEnabled({ timeout: 15_000 });
  await next.click();
  const start = page.getByRole('button', { name: /start match/i });
  await expect(start).toBeEnabled({ timeout: 15_000 });
  await start.click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/shortlist/, { timeout: 120_000 });
  return new URL(page.url()).pathname;
}

test('@bob ecosystem: detect → company → source → vacancy → match → shortlist → feedback', async ({
  page,
  request,
}) => {
  await isolate(page);
  await login(page);

  // --- 1. Detect: the creds see 3 companies; nothing is picked automatically --
  await page.goto('/admin/companies/new');
  await page.locator('input[name="slug"]').fill(`eco-${Date.now().toString(36)}`);
  await page.locator('input[name="name"]').fill(POOL_NAME);
  await page.locator('input[name="eightvanceClientId"]').fill('mock-client');
  await page.locator('input[name="eightvanceClientSecret"]').fill('mock-secret');
  await page.locator('input[name="eightvanceBaseUrl"]').fill(MOCK_URL);
  await page.getByRole('button', { name: /test \/ detect credentials/i }).click();
  await expect(page.getByText(/credentials valid/i)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/found 5 compan/i)).toBeVisible();
  const companyInput = page.locator('input[name="eightvanceCompanyIdInput"]');
  findings.companyIdAfterDetect = await companyInput.inputValue();
  expect(findings.companyIdAfterDetect, 'ambiguous: no company picked for the admin').toBe('');
  const create = page.getByRole('button', { name: /create company/i });
  await expect(create).toBeDisabled();
  await snap(page, 'detect-5-companies');

  // --- 2a. A typed id the creds cannot see → explicit warning ----------------
  await companyInput.fill(TYPO_ID);
  const warn = page.getByTestId('company-id-warning');
  await expect(warn).toBeVisible();
  findings.typoWarning = await warn.innerText();
  expect(findings.typoWarning).toMatch(/not found at 8vance|niet gevonden/i);
  await snap(page, 'typo-company-warning');
  // …and a listed child without sources warns too.
  await companyInput.fill('32755');
  await expect(warn).toContainText(/no sources|geen sources/i);

  // --- 2. Choose the parent company → its 7 sources appear -------------------
  const parentRow = page.locator('tr', { hasText: PARENT_ID });
  await expect(parentRow).toBeVisible();
  await parentRow.getByRole('button', { name: /^use$/i }).click();
  await expect(companyInput).toHaveValue(PARENT_ID);
  await expect(page.getByTestId('company-id-warning')).toHaveCount(0);
  const picker = page.locator('select').filter({ has: page.locator(`option[value="${OWN_SOURCE}"]`) });
  await expect(picker).toBeVisible();
  findings.sourceOptions = await picker.locator('option').allTextContents();
  // The parent's talent sources are listed (the job-only JobDigger feed is
  // not an own-source option), default first and marked.
  const parentOpts = findings.sourceOptions.filter((o) => o.includes(`(${PARENT_ID})`));
  expect(parentOpts.length).toBe(6);
  expect(parentOpts.some((o) => o.startsWith('OnlineVacaturesNL'))).toBe(false);
  expect(parentOpts[0]).toMatch(new RegExp(`^${OWN_SOURCE} .*\\(default\\)`));

  // --- 3. Choose the own source → create -------------------------------------
  await picker.selectOption(OWN_SOURCE);
  await expect(create).toBeEnabled();
  await snap(page, 'company-and-source-chosen');
  await create.click();
  await page.waitForURL(/\/admin\/companies\/(?!new)[^/]+$/, { timeout: 60_000 });
  await snap(page, 'pool-saved');
  const body = await page.locator('body').innerText();
  findings.poolPageShowsCompany = body.includes(PARENT_ID);
  findings.poolPageShowsOwnSource = body.includes(OWN_SOURCE);
  expect(findings.poolPageShowsCompany).toBeTruthy();

  // --- 4. Vacancy (Zwolle) → match → shortlist ---------------------------------
  const projectUrl = await createVacancy(page, 'Dry-run: tester Zwolle', [
    'Project management',
    'Communication',
    'Software testing',
  ]);
  const status = await waitSettled(page, projectUrl, 180_000);
  findings.matchStatus = status.projectStatus;
  expect(status.projectStatus).toBe('READY');
  await page.reload();
  await expect(page.locator(CARD).first()).toBeVisible({ timeout: 60_000 });
  findings.cards = await countCandidates(page);
  await snap(page, 'shortlist');

  // Sanity: no absurd score anywhere; every percentage/ring number ≤ 100.
  const text = await page.locator('body').innerText();
  findings.absurdScoreText = /\d(\.\d+)?e[+-]?\d+/i.test(text) || /Infinity|NaN/.test(text);
  expect(findings.absurdScoreText, 'no 1e149 / Infinity / NaN on the shortlist').toBeFalsy();
  const pct = [...text.matchAll(/(\d{1,})\s?%/g)].map((m) => Number(m[1]));
  findings.maxPercentShown = pct.length ? Math.max(...pct) : null;
  expect(pct.every((n) => n <= 100), `percentages ≤ 100: ${pct.join(',')}`).toBeTruthy();
  findings.childCompanyTalentShown = text.includes('900001');
  findings.citiesShown = ['Winschoten', 'Stadskanaal', 'Ter Apel', 'Veendam', 'Delfzijl'].filter((c) =>
    text.includes(c),
  );

  // --- 5. A vacancy no talent matches → explained empty list -------------------
  const emptyUrl = await createVacancy(page, 'Dry-run: nobody matches', [
    'Software architecture',
    'Process improvement',
    'Stakeholder management',
  ]);
  const emptyStatus = await waitSettled(page, emptyUrl, 180_000);
  await page.reload();
  findings.emptyStatus = emptyStatus.projectStatus;
  findings.emptyCards = await countCandidates(page);
  const emptyText = await page.locator('body').innerText();
  findings.emptyExplains = /no candidates|geen kandidaten|nobody|niemand|loosen|verruim|0 candidates/i.test(
    emptyText,
  );
  await snap(page, 'empty-shortlist');
  expect(findings.emptyCards).toBe(0);
  expect(findings.emptyExplains, 'empty list carries an explanation').toBeTruthy();

  // --- 6. Upstream match fails → visible reason, not a silent empty list -------
  await mock(request, '/__mock/faults', [
    { method: 'POST', re: '^/match/talent/', status: 500, detail: 'upstream boom' },
  ]);
  const failUrl = await createVacancy(page, 'Dry-run: upstream failure', [
    'Project management',
    'Communication',
    'Software testing',
  ]);
  const failStatus = await waitSettled(page, failUrl, 240_000).catch((e) => ({ error: String(e) }));
  await mock(request, '/__mock/faults', []);
  await page.reload();
  findings.failStatus = failStatus.projectStatus ?? failStatus.error;
  const failText = await page.locator('body').innerText();
  findings.failShowsReason = /fail|mislukt|error|fout|skipped|overgeslagen/i.test(failText);
  findings.failReasonText = await page.getByTestId('failure-reason').innerText().catch(() => null);
  // An upstream 500 must not be blamed on the recruiter's skills/location.
  expect(findings.failReasonText ?? '').toMatch(/storing bij 8vance|server error|serverfehler/i);
  findings.failBannerText = (failText.match(/.{0,80}(mislukt|failed).{0,120}/i) || [null])[0];
  await snap(page, 'upstream-failure');
  expect(findings.failShowsReason, 'failed match shows a reason').toBeTruthy();

  // --- 7. Feedback button → message → status -----------------------------------
  await page.goto(projectUrl);
  await page.getByRole('button', { name: /give feedback|feedback geven/i }).click();
  const msg = `dry-run feedback ${Date.now()}`;
  await page.locator('textarea').last().fill(msg);
  await page.getByRole('button', { name: /^versturen$/i }).click();
  const statusLine = page.locator('[role="status"]').last();
  await expect(statusLine).toBeVisible({ timeout: 30_000 });
  findings.feedbackStatusText = await statusLine.innerText();
  await snap(page, 'feedback-sent');
  if (EXPECT_CENTRAL) {
    expect(findings.feedbackStatusText).toMatch(/ontvangen/i);
    const central = await mock(request, '/__mock/feedback');
    findings.centralReceived = central.some((f) => f.message === msg);
    expect(findings.centralReceived, 'central instance received the feedback').toBeTruthy();
  } else {
    expect(findings.feedbackStatusText).toMatch(/op deze computer/i);
  }

  const stats = await mock(request, '/__mock/stats');
  findings.mockUnhandled = Object.keys(stats).filter((k) => k.includes('UNHANDLED'));
  expect(findings.mockUnhandled).toEqual([]);
  console.log(`[bob-flow] findings: ${JSON.stringify(findings)}`);
});
