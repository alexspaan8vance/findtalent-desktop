import type { DetectedCompany } from '@/lib/eightvance/client';

/**
 * Is the company ID (typed or stored) one the credentials can see in
 * /company/, with at least one source? A typo like 32675 vs 32575 otherwise
 * only surfaces later as "Matchtaak mislukt". Pure.
 */
export function companyIdProblem(
  companyId: string,
  companies: DetectedCompany[],
): 'not_found' | 'no_sources' | null {
  const id = companyId.trim();
  if (!/^\d+$/.test(id) || companies.length === 0) return null;
  const hit = companies.find((c) => String(c.id) === id);
  if (!hit) return 'not_found';
  return hit.sources.length === 0 ? 'no_sources' : null;
}

