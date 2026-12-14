import { test, expect } from '@playwright/test';

import { ADMIN, CUSTOMER, login, e2ePrisma, expectNoPIIInBody } from './helpers';

/**
 * Cross-user access isolation on the anonymous talent-detail page.
 *
 * The talent page enforces `userCanAccessProject` (see
 * src/app/app/projects/[id]/talent/[opaqueId]/page.tsx) — a user must never be
 * able to open another user's project talent page (and thus its reveal CTA).
 *
 * WHY THIS USED TO SKIP: the original spec depended on 04-project-flow having
 * run first (it reused the "E2E Software Engineer — automated test" project +
 * revealed candidate created there). But 04 only runs under E2E_LIVE_8VANCE,
 * so on every PR without live IVTA creds that project never existed and this
 * spec hit an UNCONDITIONAL `test.skip(true, ...)` — asserting nothing, ever.
 *
 * FIX: self-seed the precondition. We create an isolated Project owned by the
 * CUSTOMER plus a single anonymized Match row DIRECTLY in the e2e DB (on the
 * demo-pool tenant — bogus creds, never touches PROD 8vance). The seeded
 * payload already carries experience/education/languages, so the detail page's
 * lazy `enrichMatch` short-circuits and makes NO 8vance call. The spec then
 * runs fully offline on every PR. Cleaned up in afterAll so it can't leak into
 * other specs' counts.
 */

const LOCK_PROJECT_TITLE = 'E2E Lock Isolation Project';
const OPAQUE_ID = 'anon_e2e_lock_isolation';

/** Seed an isolated project + one anon Match owned by CUSTOMER on demo-pool. */
async function seedLockFixture(): Promise<{ projectId: string; talentUrl: string }> {
  const db = e2ePrisma();
  try {
    const customer = await db.user.findUnique({
      where: { email: CUSTOMER.email },
      select: { id: true },
    });
    if (!customer) throw new Error('customer user not found — check e2e/seed.ts');
    // demo-pool tenant: bogus 8vance creds, so nothing here can reach PROD.
    const tenant = await db.tenant.findUnique({
      where: { slug: 'demo-pool' },
      select: { id: true },
    });
    if (!tenant) throw new Error('demo-pool tenant not found — check e2e/seed.ts');

    // Idempotent: a previous interrupted run may have left the project behind.
    await db.project.deleteMany({ where: { title: LOCK_PROJECT_TITLE } });

    const project = await db.project.create({
      data: {
        userId: customer.id,
        title: LOCK_PROJECT_TITLE,
        locationCity: 'Amsterdam',
        locationCountry: 'Netherlands',
        skillsJson: [{ id: 1, name: 'Project management', must_have: true }],
        languagesJson: [],
        status: 'READY',
      },
      select: { id: true },
    });

    // A fully-formed anonymized payload (non-empty experience/education/languages
    // → the detail page skips lazy enrichMatch, so NO 8vance round-trip). Carries
    // zero PII by construction (province/country buckets, no name/email/phone).
    const payload = {
      opaque_id: OPAQUE_ID,
      score: 87,
      score_source: 'sync',
      function_level: 4,
      total_years_experience_bucket: '5-10',
      hours_per_week_bucket: 'FT',
      start_within_days: 'unknown',
      location: { province: 'Noord-Holland', country: 'Nederland' },
      skills: [
        { name: 'Project management', proficiency_label: '⭐⭐⭐⭐', must_have_match: true, gap: false },
        { name: 'Communication', proficiency_label: '⭐⭐⭐', must_have_match: false, gap: false },
      ],
      experience: [
        { function_title: 'Projectmanager', sector: 'IT', duration_bucket: '3-5y', is_current: true },
      ],
      education: [{ level: 'HBO', field_of_study_category: 'Bedrijfskunde' }],
      languages: [{ language: 'Nederlands', speak_level: 'native' }],
    };

    await db.match.create({
      data: {
        projectId: project.id,
        tenantId: tenant.id,
        eightvanceTalentId: 990071,
        opaqueId: OPAQUE_ID,
        score: 87,
        anonymizedPayloadJson: payload,
        skillGapJson: [],
        fetchedAt: new Date(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    return {
      projectId: project.id,
      talentUrl: `/app/projects/${project.id}/talent/${OPAQUE_ID}`,
    };
  } finally {
    await db.$disconnect();
  }
}

test.describe('14-day exclusive lock — cross-user access isolation', () => {
  let talentUrl = '';

  test.beforeAll(async () => {
    ({ talentUrl } = await seedLockFixture());
  });

  test.afterAll(async () => {
    // Remove the fixture so it can't leak into other specs' project/match counts.
    const db = e2ePrisma();
    try {
      await db.project.deleteMany({ where: { title: LOCK_PROJECT_TITLE } });
    } finally {
      await db.$disconnect();
    }
  });

  test('owner sees the anon talent page; a different user is blocked', async ({ page, browser }) => {
    test.setTimeout(120_000);

    // --- Owner (CUSTOMER): the seeded talent page renders with a reveal CTA and
    // never leaks PII. Proves the fixture is valid + the happy path works. ---
    await login(page, CUSTOMER);
    const ownerRes = await page.goto(talentUrl);
    expect(ownerRes?.status(), 'owner should get the talent page (200)').toBe(200);
    await expect(page.getByRole('button', { name: /onthul|reveal/i })).toBeVisible({
      timeout: 30_000,
    });
    await expectNoPIIInBody(page, ['@gmail.', '@hotmail.', 'linkedin.com/in/']);

    // --- Different user (ADMIN): the SAME url must be blocked — no talent detail,
    // no reveal CTA. userCanAccessProject → notFound() for a non-owner. ---
    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await login(adminPage, ADMIN);
      const res = await adminPage.goto(talentUrl);
      const status = res?.status() ?? 0;
      const revealBtn = adminPage.getByRole('button', { name: /onthul|reveal/i });
      const visible = await revealBtn.isVisible().catch(() => false);
      expect(
        visible,
        `admin can see another user's talent page (status ${status})`,
      ).toBe(false);
    } finally {
      await adminContext.close();
    }
  });
});
