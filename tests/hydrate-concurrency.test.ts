/**
 * Regression guard for the hydrate enrichment concurrency cap.
 *
 * `src/lib/match/hydrate.ts` fans out per-talent 8vance sub-resource fetches
 * (profile + skills + location) through `pLimit(FETCH_CONCURRENCY)`. The comment
 * at that constant records a live incident: a burst at concurrency 10 tripped
 * the 8vance public 60/min rate limit during a re-match, so the cap was lowered
 * to 5 to stay under the cap with backoff margin.
 *
 * This test PINS that cap. It drives a real hydrate path (the SYNC-match pool)
 * with an instrumented tenant client that counts how many `getProfile` fetches
 * are in flight at once, and asserts the peak never exceeds — and actually
 * reaches — the intended cap. If someone raises FETCH_CONCURRENCY (e.g. back to
 * 10), the observed peak climbs above 5 and this test fails.
 *
 * Only the 8vance tenant client is mocked; the pipeline + SQLite are real.
 *
 * Run with `npx vitest run tests/hydrate-concurrency.test.ts`.
 */

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

import { PrismaClient } from '@prisma/client';
import { encrypt } from '../src/lib/crypto';
import type {
  MatchResult,
  TalentProfile,
  TalentSkill,
  TalentLocation,
} from '../src/lib/eightvance/types';

// The pinned cap. Kept in lockstep with FETCH_CONCURRENCY in hydrate.ts — see
// the module comment there for why raising it is a rate-limit regression.
const EXPECTED_FETCH_CONCURRENCY = 5;

// ---------------------------------------------------------------------------
// Instrumented 8vance tenant client.
//   - match.matchSync returns a fixed batch of results (the SYNC pool path).
//   - talent.getProfile is the observable: it increments a live in-flight
//     counter on entry, holds briefly so concurrent calls overlap, then
//     decrements on exit. `maxConcurrentProfiles` records the peak — this is
//     exactly the number of enrichment tasks pLimit allowed to run at once.
// getProfile is called ONLY by the enrichment pass (loadRawTalent); the SYNC
// path does no separate scan, so its concurrency is purely the pLimit cap.
// ---------------------------------------------------------------------------

const TALENT_COUNT = 12; // > the cap, so the peak is bounded by pLimit not talent count
const TALENT_IDS = Array.from({ length: TALENT_COUNT }, (_, i) => 7001 + i);

let inFlightProfiles = 0;
let maxConcurrentProfiles = 0;

function skillRows(names: string[]): TalentSkill[] {
  return names.map((name, i) => ({ id: i + 1, skill: 2000 + i, skill_name: name }) as TalentSkill);
}

const fakeClient = {
  match: {
    matchSync: vi.fn(
      async (_jobId: number, _sources: string[]): Promise<MatchResult[]> =>
        TALENT_IDS.map((id, i) => ({ talent_id: id, score: 90 - i })),
    ),
  },
  talent: {
    getProfile: vi.fn(async (id: number): Promise<TalentProfile | null> => {
      inFlightProfiles += 1;
      maxConcurrentProfiles = Math.max(maxConcurrentProfiles, inFlightProfiles);
      try {
        // Hold long enough that pLimit fills every available slot before any
        // task resolves — so the recorded peak equals the cap, not 1.
        await new Promise((r) => setTimeout(r, 25));
        return { id, first_name: 'Test', last_name: 'Talent' } as TalentProfile;
      } finally {
        inFlightProfiles -= 1;
      }
    }),
    getSkills: vi.fn(async (_id: number) => skillRows(['Python', 'Kubernetes', 'PostgreSQL'])),
    getLocation: vi.fn(async (_id: number): Promise<TalentLocation | null> => null),
  },
  resources: {
    resolveSkillNamesByIds: vi.fn(async () => new Map<number, string>()),
  },
};

vi.mock('../src/lib/eightvance/tenant-client', () => ({
  vanceClientForTenant: vi.fn(async () => fakeClient),
  TenantNotConfiguredError: class TenantNotConfiguredError extends Error {},
}));

import { hydrateMatchesForProject } from '../src/lib/match/hydrate';
import { SYNC_TASK_SENTINEL } from '../src/lib/eightvance/job-sync';
import { _resetSkillCache } from '../src/lib/match/skill-cache';
import { _resetTalentCache } from '../src/lib/match/talent-cache';

const prisma = new PrismaClient();

async function createSyncProject() {
  const tenant = await prisma.tenant.create({
    data: {
      slug: `t-${Math.random().toString(36).slice(2, 8)}`,
      name: 'Test Pool',
      eightvanceClientId: 'cid',
      eightvanceClientSecretEnc: encrypt('sekret'),
      eightvanceCompanyId: 34231,
      ownSourceSlug: 'test_source',
      brandConfigJson: {},
    },
  });
  const user = await prisma.user.create({
    data: { email: `u-${Math.random().toString(36).slice(2, 8)}@test.local` },
  });
  const project = await prisma.project.create({
    data: {
      userId: user.id,
      title: 'Senior backend engineer',
      functionNameId: 1234,
      functionNameLabel: 'Backend Engineer',
      functionLevel: 4,
      locationCity: 'Amsterdam',
      locationCountry: 'Netherlands',
      // No origin coords → skips the travel post-pass (keeps the test focused).
      skillsJson: [{ id: 100, name: 'Python', must_have: true }],
      languagesJson: [],
      status: 'MATCHING',
      pools: {
        create: [
          {
            tenantId: tenant.id,
            eightvanceJobId: 555,
            // SYNC sentinel → matchSync path → a single hydrateResultRows call
            // that enriches every result under pLimit(FETCH_CONCURRENCY).
            eightvanceTaskId: SYNC_TASK_SENTINEL,
            status: 'MATCHING',
          },
        ],
      },
    },
    include: { pools: true },
  });
  return project;
}

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  _resetSkillCache();
  _resetTalentCache();
  inFlightProfiles = 0;
  maxConcurrentProfiles = 0;
  fakeClient.match.matchSync.mockClear();
  fakeClient.talent.getProfile.mockClear();
  await prisma.match.deleteMany();
  await prisma.reveal.deleteMany();
  await prisma.projectPool.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();
  await prisma.tenant.deleteMany();
});

describe('hydrate enrichment concurrency cap', () => {
  it(`never runs more than ${EXPECTED_FETCH_CONCURRENCY} per-talent fetches at once`, async () => {
    const project = await createSyncProject();

    const result = await hydrateMatchesForProject(project.id);
    expect(result.status).toBe('ready');

    // Every talent was enriched (proves getProfile ran for all of them, so the
    // peak measurement is meaningful and not an artefact of a short-circuit).
    expect(fakeClient.talent.getProfile).toHaveBeenCalledTimes(TALENT_COUNT);

    // The cap held: the peak in-flight count must not exceed the pinned value.
    // Raising FETCH_CONCURRENCY in hydrate.ts pushes this above the cap → fail.
    expect(maxConcurrentProfiles).toBeLessThanOrEqual(EXPECTED_FETCH_CONCURRENCY);

    // And the limiter was actually engaged (with 12 talents and a delay, an
    // uncapped run would peak at 12). Reaching the cap proves it's throttling —
    // if the cap were LOWERED this would also fail, pinning the value exactly.
    expect(maxConcurrentProfiles).toBe(EXPECTED_FETCH_CONCURRENCY);
  });
});
