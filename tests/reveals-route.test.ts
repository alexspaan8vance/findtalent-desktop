/**
 * Route-level coverage for POST /api/reveals (the cookie-auth reveal endpoint).
 *
 * Asserts the two things the route exists to guarantee:
 *   1. AUTH GUARD — no session → 401, no credit ever spent.
 *   2. CREDIT SPEND + IDEMPOTENCY — an authorized reveal debits EXACTLY 1
 *      credit and writes one ledger row; a second reveal of the same talent by
 *      the same user is a no-op (alreadyOwned) that does NOT debit again.
 *   3. AUTHORIZATION — a match on a project the caller cannot access → 404
 *      (not_found), no spend.
 *
 * The route delegates to revealAction, which calls 8vance for the full profile.
 * We mock the tenant client (never touch the network) and stub next/cache +
 * the notifier so the action runs to completion deterministically.
 *
 * Run with `npx vitest run tests/reveals-route.test.ts`.
 */

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

// --- Mocks -----------------------------------------------------------------
// @/auth — controllable cookie session.
const authMock = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => null));
vi.mock('@/auth', () => ({ auth: authMock, signIn: vi.fn(), signOut: vi.fn() }));

// 8vance tenant client — never hit the network. getProfile returns minimal PII;
// every sub-resource resolves to an empty list / null (the action .catch()es).
const getProfile = vi.hoisted(() =>
  vi.fn(async () => ({ first_name: 'Jane', last_name: 'Doe', email: 'jane@x.io', phone: null })),
);
vi.mock('@/lib/eightvance/tenant-client', () => ({
  vanceClientForTenant: vi.fn(async () => ({
    talent: {
      getProfile,
      getSkills: vi.fn(async () => []),
      getExperience: vi.fn(async () => []),
      getEducation: vi.fn(async () => []),
      getLanguages: vi.fn(async () => []),
      getLocation: vi.fn(async () => null),
    },
  })),
}));

// next/cache revalidatePath is a Next-runtime API; noop it under vitest.
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

// Notifier does prisma + email work irrelevant to this route; stub it.
vi.mock('@/lib/notifications/deliver', () => ({ notify: vi.fn(async () => {}) }));

import { POST as reveals } from '../src/app/api/reveals/route';

const prisma = new PrismaClient();

const runTag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let seq = 0;
const rand = () => `${runTag}-${seq++}`;
const future = () => new Date(Date.now() + 86_400_000);

async function mkOrgUser(credits = 5) {
  const org = await prisma.organization.create({
    data: { name: `Org ${rand()}`, creditsBalance: credits },
  });
  const user = await prisma.user.create({
    data: {
      email: `u-${rand()}@t.local`,
      organizationId: org.id,
      memberships: { create: { organizationId: org.id, role: 'OWNER' } },
    },
  });
  return { orgId: org.id, userId: user.id };
}

async function mkTenant() {
  return prisma.tenant.create({
    data: {
      slug: `t-${rand()}`,
      name: `Pool ${rand()}`,
      eightvanceClientId: 'cid',
      eightvanceClientSecretEnc: 'x',
      eightvanceCompanyId: 34231,
      brandConfigJson: {},
    },
  });
}

async function mkProject(userId: string, organizationId: string) {
  return prisma.project.create({
    data: {
      userId,
      organizationId,
      title: 'P',
      locationCity: 'Eindhoven',
      locationCountry: 'NL',
      skillsJson: [],
      languagesJson: [],
    },
  });
}

async function mkMatch(projectId: string, tenantId: string, talentId: number) {
  return prisma.match.create({
    data: {
      projectId,
      tenantId,
      eightvanceTalentId: talentId,
      opaqueId: `op-${rand()}`,
      score: 0.9,
      anonymizedPayloadJson: {},
      expiresAt: future(),
    },
  });
}

function post(matchId: unknown) {
  return new NextRequest('http://localhost/api/reveals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ matchId }),
  });
}

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  authMock.mockImplementation(async () => null);
  getProfile.mockClear();
  await prisma.revealLock.deleteMany();
  await prisma.reveal.deleteMany();
  await prisma.match.deleteMany();
  await prisma.creditTransaction.deleteMany();
  await prisma.project.deleteMany();
  await prisma.organizationMember.deleteMany();
  await prisma.user.updateMany({ data: { organizationId: null } });
  await prisma.user.deleteMany();
  await prisma.organization.deleteMany();
  await prisma.tenant.deleteMany();
});

describe('POST /api/reveals — auth guard', () => {
  it('rejects an unauthenticated request with 401 and spends no credit', async () => {
    const A = await mkOrgUser();
    const tenant = await mkTenant();
    const project = await mkProject(A.userId, A.orgId);
    const match = await mkMatch(project.id, tenant.id, 12345);

    // No session.
    const res = await reveals(post(match.id));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ok: false, reason: 'unauthorized' });

    // Nothing debited, no reveal row, no ledger entry.
    const u = await prisma.organization.findUniqueOrThrow({ where: { id: A.orgId } });
    expect(u.creditsBalance).toBe(5);
    expect(await prisma.reveal.count()).toBe(0);
    expect(await prisma.creditTransaction.count()).toBe(0);
    // The 8vance profile fetch was never reached.
    expect(getProfile).not.toHaveBeenCalled();
  });

  it('rejects a malformed body with 400', async () => {
    const A = await mkOrgUser();
    authMock.mockImplementation(async () => ({ user: { id: A.userId } }));
    const res = await reveals(post(123 /* not a string */));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/reveals — credit spend + idempotency', () => {
  it('an authorized reveal debits exactly 1 credit and is idempotent on repeat', async () => {
    const A = await mkOrgUser(5);
    const tenant = await mkTenant();
    const project = await mkProject(A.userId, A.orgId);
    const match = await mkMatch(project.id, tenant.id, 777);
    authMock.mockImplementation(async () => ({ user: { id: A.userId } }));

    // First reveal: 200, spends one credit, writes one Reveal + one ledger row.
    const res1 = await reveals(post(match.id));
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { ok: boolean; revealId: string; alreadyOwned: boolean };
    expect(body1.ok).toBe(true);
    expect(body1.alreadyOwned).toBe(false);

    const afterFirst = await prisma.organization.findUniqueOrThrow({ where: { id: A.orgId } });
    expect(afterFirst.creditsBalance).toBe(4);
    expect(await prisma.reveal.count()).toBe(1);
    const ledger = await prisma.creditTransaction.findMany();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].userId).toBe(A.userId);
    expect(ledger[0].delta).toBe(-1);

    // Second reveal of the SAME match by the SAME user: no additional debit
    // (the caller already owns the active lock → alreadyOwned).
    const res2 = await reveals(post(match.id));
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { ok: boolean; revealId: string; alreadyOwned: boolean };
    expect(body2.alreadyOwned).toBe(true);
    expect(body2.revealId).toBe(body1.revealId);

    const afterSecond = await prisma.organization.findUniqueOrThrow({ where: { id: A.orgId } });
    expect(afterSecond.creditsBalance).toBe(4); // unchanged
    expect(await prisma.reveal.count()).toBe(1);
    expect(await prisma.creditTransaction.count()).toBe(1);
  });
});

describe('POST /api/reveals — authorization', () => {
  it('a match on a project the caller cannot access → 404, no spend', async () => {
    const owner = await mkOrgUser();
    const stranger = await mkOrgUser(); // different org, no access to owner's project
    const tenant = await mkTenant();
    const project = await mkProject(owner.userId, owner.orgId);
    const match = await mkMatch(project.id, tenant.id, 999);

    authMock.mockImplementation(async () => ({ user: { id: stranger.userId } }));
    const res = await reveals(post(match.id));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, reason: 'not_found' });

    // Neither user was debited; no reveal / ledger rows; 8vance never called.
    expect(
      (await prisma.organization.findUniqueOrThrow({ where: { id: stranger.orgId } })).creditsBalance,
    ).toBe(5);
    expect(await prisma.reveal.count()).toBe(0);
    expect(await prisma.creditTransaction.count()).toBe(0);
    expect(getProfile).not.toHaveBeenCalled();
  });
});
