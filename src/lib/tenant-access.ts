/**
 * Authorization source of truth for "which talent pools (Tenant rows) may this
 * user/org target?". Mirrors the org-ownership scoping used by the candidate
 * pool routes (src/app/app/candidates/page.tsx, api/candidates/pool/route.ts):
 *
 *   - ADMIN (platform operator) — every pool, incl. freshly-added ones with no
 *     owner-org/candidates yet.
 *   - everyone else — pools their primary org OWNS (Tenant.ownerOrganizationId)
 *     OR pools their org already has at least one Candidate in (the same loose
 *     scope the candidate list uses).
 *
 * Used to close an IDOR: project create/edit and refdata previously accepted any
 * existing tenant id, letting a caller drive an arbitrary tenant's 8vance creds.
 * Returns the set of tenant ids the caller is authorized to use.
 *
 * NB: lives in a NEUTRAL lib module (prisma + org only) — NOT in the
 * `/api/refdata/_shared` route module, which pulls in NextAuth/`next/server`
 * and would drag those into every server-action (and break vitest's node env)
 * if the helper were imported from there.
 */

import { prisma } from '@/lib/db';
import { getOrCreateUserOrg } from '@/lib/org';

export async function getAllowedTenantIds(
  userId: string,
  role: string,
): Promise<Set<string>> {
  if (role === 'ADMIN') {
    const all = await prisma.tenant.findMany({ select: { id: true } });
    return new Set(all.map((t) => t.id));
  }
  const orgId = await getOrCreateUserOrg(userId);
  const localTenantIds = (
    await prisma.candidate.findMany({
      where: { organizationId: orgId, tenantId: { not: null } },
      select: { tenantId: true },
      distinct: ['tenantId'],
    })
  )
    .map((c) => c.tenantId)
    .filter((id): id is string => !!id);
  const rows = await prisma.tenant.findMany({
    where: {
      OR: [
        { ownerOrganizationId: orgId },
        ...(localTenantIds.length > 0 ? [{ id: { in: localTenantIds } }] : []),
      ],
    },
    select: { id: true },
  });
  return new Set(rows.map((t) => t.id));
}

/**
 * Which pools may this caller TARGET WITH A VACANCY?
 *
 * Deliberately wider than `getAllowedTenantIds`, and used only where the answer
 * is "run a match against this pool" — project create/edit, the pool picker and
 * reference-data lookups. It never widens who may READ a pool's candidate
 * roster: that stays on `getAllowedTenantIds` (see api/candidates/pool).
 *
 * On top of the pools an org owns or already works in, this adds the deploy's
 * SHARED pool(s) — the whole point of a public employer portal is that a company
 * signs up and immediately matches against the operator's talent pool. Without
 * this, a fresh account owns nothing, so the picker came up empty and no
 * vacancy could be created at all.
 *
 * A pool is shared when:
 *   - its slug is listed in `PUBLIC_POOL_SLUGS` (comma-separated), or
 *   - that variable is unset AND the deploy has exactly one pool — a
 *     single-pool install is by definition a shared-pool install.
 *
 * Multi-pool deploys therefore stay strict until the operator names the shared
 * pools explicitly.
 */
export async function getProjectTargetableTenantIds(
  userId: string,
  role: string,
): Promise<Set<string>> {
  const owned = await getAllowedTenantIds(userId, role);
  if (role === 'ADMIN') return owned;

  for (const id of await getSharedTenantIds()) owned.add(id);
  return owned;
}

/** Ids of the pools every account may run a vacancy against. */
export async function getSharedTenantIds(): Promise<string[]> {
  const slugs = (process.env.PUBLIC_POOL_SLUGS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);

  if (slugs.length > 0) {
    const rows = await prisma.tenant.findMany({
      where: { slug: { in: slugs } },
      select: { id: true },
    });
    return rows.map((t) => t.id);
  }

  const all = await prisma.tenant.findMany({ select: { id: true }, take: 2 });
  return all.length === 1 ? [all[0]!.id] : [];
}
