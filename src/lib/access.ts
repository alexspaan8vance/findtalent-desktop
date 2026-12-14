import type { AppRole } from '@/types/next-auth';

/**
 * Whether an account may access the Candidates surface (talent pool +
 * candidate→jobs match). ADMIN always may; everyone else needs an explicit
 * `candidatesEnabled === true` grant.
 *
 * FAIL-CLOSED on purpose. This used to grandfather `undefined` (only an
 * explicit `false` blocked), which meant any code path that built a user object
 * without the flag — a pre-migration JWT, a partial `select`, a hand-rolled
 * object in a new route — silently handed out access to the candidate database.
 * A missing grant is not a grant.
 *
 * The cost is that a session minted before the flag existed loses candidate
 * access until its next sign-in, which is the correct direction to fail for a
 * surface that gates the reveal-credit economics.
 *
 * Pure + dependency-free so it's usable from the edge middleware, server
 * components, and tests alike.
 */
export function canAccessCandidates(user: {
  role: AppRole;
  candidatesEnabled?: boolean;
}): boolean {
  return user.role === 'ADMIN' || user.candidatesEnabled === true;
}
