/**
 * Candidate-intake feature flag.
 *
 * This product ships two surfaces: an EMPLOYER portal (vacancies, matches,
 * reveals, pipeline) and a CANDIDATE-INTAKE surface (own talent pool, CV
 * upload, self-onboard portal, public registration page, candidate→jobs
 * matching).
 *
 * A deploy that is purely an employer portal — candidates onboard elsewhere,
 * e.g. on the operator's own candidate platform — turns intake off. Then:
 *
 *   - `/app/candidates/*` is gone from the navigation and 404s,
 *   - `/api/candidates/*` returns 404,
 *   - the public `/apply/[slug]` and `/candidate/[token]` pages 404,
 *
 * for everyone except ADMIN, who keeps access for support and migration work.
 *
 * Off by default: an employer portal must never hand a fresh business account a
 * candidate database. A whitelabel deploy that sells the recruiting side sets
 * `CANDIDATE_INTAKE=true`.
 *
 * Pure + dependency-free so the edge middleware, server components and tests
 * can all share it. Reads env at CALL time so a runtime change needs only a
 * container restart, not a rebuild.
 */

export function isCandidateIntakeEnabled(
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (source.CANDIDATE_INTAKE ?? '').trim().toLowerCase();
  return ['true', '1', 'on', 'yes'].includes(raw);
}

/** Path prefixes that belong to the candidate-intake surface. */
export function isCandidateIntakePath(pathname: string): boolean {
  return (
    pathname === '/app/candidates' ||
    pathname.startsWith('/app/candidates/') ||
    pathname === '/api/candidates' ||
    pathname.startsWith('/api/candidates/') ||
    pathname.startsWith('/candidate/') ||
    pathname.startsWith('/apply/')
  );
}
