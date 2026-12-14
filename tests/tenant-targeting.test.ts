/**
 * Pool targeting vs pool reading.
 *
 * A public employer portal has to let a brand-new company run a vacancy against
 * the operator's shared pool — otherwise the pool picker is empty and no
 * vacancy can be created at all. It must NOT let that same company read the
 * pool's candidate roster (names + emails).
 *
 * These two answers therefore come from two different functions, and this test
 * pins the difference: widening the first one must never widen the second.
 *
 * Run with `npx vitest run tests/tenant-targeting.test.ts`.
 */

import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';

import { encrypt } from '../src/lib/crypto';
import {
  getAllowedTenantIds,
  getProjectTargetableTenantIds,
  getSharedTenantIds,
} from '../src/lib/tenant-access';

const prisma = new PrismaClient();

const runTag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let seq = 0;
const rand = () => `${runTag}-${seq++}`;

async function mkOrgUser(role: 'ADMIN' | 'CUSTOMER' = 'CUSTOMER') {
  const org = await prisma.organization.create({ data: { name: `Org ${rand()}` } });
  const user = await prisma.user.create({
    data: {
      email: `u-${rand()}@t.local`,
      role,
      organizationId: org.id,
      memberships: { create: { organizationId: org.id, role: 'OWNER' } },
    },
  });
  return { orgId: org.id, userId: user.id, role };
}

async function mkTenant(ownerOrganizationId: string | null = null) {
  return prisma.tenant.create({
    data: {
      slug: `t-${rand()}`,
      name: `Pool ${rand()}`,
      eightvanceClientId: 'cid',
      eightvanceClientSecretEnc: encrypt('sekret'),
      eightvanceCompanyId: 34231,
      ownerOrganizationId,
      brandConfigJson: {},
    },
  });
}

const originalPublicPools = process.env.PUBLIC_POOL_SLUGS;

beforeEach(() => {
  delete process.env.PUBLIC_POOL_SLUGS;
});

afterAll(async () => {
  if (originalPublicPools === undefined) delete process.env.PUBLIC_POOL_SLUGS;
  else process.env.PUBLIC_POOL_SLUGS = originalPublicPools;
  await prisma.$disconnect();
});

describe('shared pool targeting', () => {
  it('lets any org target a pool named in PUBLIC_POOL_SLUGS', async () => {
    const shared = await mkTenant();
    const outsider = await mkOrgUser();
    process.env.PUBLIC_POOL_SLUGS = shared.slug;

    const targetable = await getProjectTargetableTenantIds(outsider.userId, outsider.role);
    expect(targetable.has(shared.id)).toBe(true);
  });

  it('does NOT hand that org the pool roster', async () => {
    const shared = await mkTenant();
    const outsider = await mkOrgUser();
    process.env.PUBLIC_POOL_SLUGS = shared.slug;

    // The roster scope is a separate function and must stay closed — this is
    // the line between "match against our talent" and "read our talent".
    const readable = await getAllowedTenantIds(outsider.userId, outsider.role);
    expect(readable.has(shared.id)).toBe(false);
  });

  it('keeps unlisted pools invisible', async () => {
    const shared = await mkTenant();
    const someoneElses = await mkTenant();
    const outsider = await mkOrgUser();
    process.env.PUBLIC_POOL_SLUGS = shared.slug;

    const targetable = await getProjectTargetableTenantIds(outsider.userId, outsider.role);
    expect(targetable.has(someoneElses.id)).toBe(false);
  });

  it('still includes pools the org owns', async () => {
    const me = await mkOrgUser();
    const mine = await mkTenant(me.orgId);
    const shared = await mkTenant();
    process.env.PUBLIC_POOL_SLUGS = shared.slug;

    const targetable = await getProjectTargetableTenantIds(me.userId, me.role);
    expect(targetable.has(mine.id)).toBe(true);
    expect(targetable.has(shared.id)).toBe(true);
  });

  it('shares nothing when PUBLIC_POOL_SLUGS is unset and several pools exist', async () => {
    await mkTenant();
    await mkTenant();
    const outsider = await mkOrgUser();

    // Multi-pool deploys stay strict until the operator names the shared pools:
    // guessing wrong here would expose one customer's pool to another.
    expect(await getSharedTenantIds()).toEqual([]);
    const targetable = await getProjectTargetableTenantIds(outsider.userId, outsider.role);
    expect(targetable.size).toBe(0);
  });

  it('an unknown slug in PUBLIC_POOL_SLUGS shares nothing', async () => {
    const outsider = await mkOrgUser();
    process.env.PUBLIC_POOL_SLUGS = 'does-not-exist';
    expect(await getSharedTenantIds()).toEqual([]);
  });
});
