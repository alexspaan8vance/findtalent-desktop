'use server';

/**
 * PUBLIC (token-scoped) reference-data helpers for the self-onboard portal.
 *
 * The portal is unauthed, so it can NOT call the authed `/api/refdata/skill`
 * route the recruiter wizard uses. But these server actions run server-side,
 * where a tenant 8vance client is available. The candidate is resolved STRICTLY
 * by an unexpired, not-yet-synced `portalToken` — we never trust the client for
 * which tenant to query. This gives the portal the SAME skill taxonomy (search
 * + reverse-resolve) the wizard has, scoped to the candidate's own pool.
 *
 * Both actions are best-effort: any failure returns an empty result rather than
 * throwing, so the form degrades gracefully (no autocomplete / generic labels)
 * instead of erroring.
 */

import { prisma } from '@/lib/db';
import { isCandidateIntakeEnabled } from '@/lib/candidate-intake';
import { vanceClientForTenant } from '@/lib/eightvance/tenant-client';

export interface PortalSkillHit {
  id: number;
  name: string;
}

/**
 * Resolve the tenant for a live portal link. Returns null when the token is
 * missing/expired/already-synced or the candidate has no tenant — the same
 * liveness rules the submit actions enforce.
 */
async function tenantForLiveToken(token: string): Promise<string | null> {
  const cleanToken = String(token ?? '').trim();
  if (!cleanToken) return null;
  const candidate = await prisma.candidate.findUnique({
    where: { portalToken: cleanToken },
    select: { tenantId: true, portalTokenExpires: true, eightvanceTalentId: true },
  });
  if (
    !candidate ||
    !candidate.tenantId ||
    candidate.eightvanceTalentId != null ||
    !candidate.portalTokenExpires ||
    candidate.portalTokenExpires.getTime() < Date.now()
  ) {
    return null;
  }
  return candidate.tenantId;
}

const ALLOWED_LOCALES = ['nl', 'en', 'de'] as const;
function cleanLocale(locale: string | undefined): string {
  const l = String(locale ?? '').toLowerCase();
  return (ALLOWED_LOCALES as readonly string[]).includes(l) ? l : 'en';
}

/**
 * Free-text skill autocomplete for the portal — mirrors the wizard's
 * `/api/refdata/skill` fetcher, but authorized by the portal token instead of a
 * session. Returns [] for short queries or any failure.
 */
export async function searchPortalSkillsAction(
  token: string,
  q: string,
  locale?: string,
): Promise<PortalSkillHit[]> {
  // Employer-only deploys have no self-onboard portal (src/lib/candidate-intake).
  if (!isCandidateIntakeEnabled()) return [];
  const typed = String(q ?? '').trim();
  if (typed.length < 2) return [];
  const tenantId = await tenantForLiveToken(token);
  if (!tenantId) return [];
  try {
    const client = await vanceClientForTenant(tenantId);
    const hits = await client.resources.searchSkills(typed, 10, cleanLocale(locale));
    return hits
      .filter((h) => typeof h.id === 'number' && typeof h.name === 'string')
      .map((h) => ({ id: h.id, name: h.name }));
  } catch {
    return [];
  }
}

/**
 * Reverse-resolve seeded skill taxonomy ids → human names so the portal shows
 * real skill labels instead of the offline `#<id>` placeholder page.tsx seeds.
 * Returns a plain id→name record (Maps don't serialize across the RSC boundary).
 */
export async function resolvePortalSkillNamesAction(
  token: string,
  ids: number[],
): Promise<Record<number, string>> {
  // Employer-only deploys have no self-onboard portal (src/lib/candidate-intake).
  if (!isCandidateIntakeEnabled()) return {};
  const clean = (ids ?? []).filter((id) => Number.isFinite(id) && id > 0);
  if (clean.length === 0) return {};
  const tenantId = await tenantForLiveToken(token);
  if (!tenantId) return {};
  try {
    const client = await vanceClientForTenant(tenantId);
    const map = await client.resources.resolveSkillNamesByIds(clean);
    return Object.fromEntries(map);
  } catch {
    return {};
  }
}
