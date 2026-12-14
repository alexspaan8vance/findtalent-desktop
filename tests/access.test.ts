import { describe, it, expect } from 'vitest';

import { canAccessCandidates } from '../src/lib/access';

describe('canAccessCandidates', () => {
  it('ADMIN always may (even with the flag false)', () => {
    expect(canAccessCandidates({ role: 'ADMIN', candidatesEnabled: false })).toBe(true);
    expect(canAccessCandidates({ role: 'ADMIN' })).toBe(true);
  });
  it('CUSTOMER with the flag true may', () => {
    expect(canAccessCandidates({ role: 'CUSTOMER', candidatesEnabled: true })).toBe(true);
  });
  it('CUSTOMER with the flag false may NOT (new signups)', () => {
    expect(canAccessCandidates({ role: 'CUSTOMER', candidatesEnabled: false })).toBe(false);
  });
  it('missing flag is NOT a grant — fail closed', () => {
    // Used to be grandfathered ("only an explicit false blocks"), which meant a
    // pre-migration JWT or any partial `select` that dropped the field silently
    // handed out candidate access. A missing grant is not a grant; the cost is
    // that an old session loses access until it signs in again.
    expect(canAccessCandidates({ role: 'CUSTOMER' })).toBe(false);
    expect(canAccessCandidates({ role: 'CUSTOMER', candidatesEnabled: undefined })).toBe(false);
  });
});
