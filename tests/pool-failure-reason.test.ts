import { describe, expect, it } from 'vitest';

import { classifyPoolFailure, isPoolFailureReason } from '@/lib/match/failure-reason';
import { CompanyIdGateError, VanceAuthError, VanceError } from '@/lib/eightvance/errors';
import { companyIdProblem } from '@/lib/eightvance/company-id-check';

const named = (name: string) => Object.assign(new Error('x'), { name });

describe('classifyPoolFailure', () => {
  it('maps 8vance errors to the recruiter-facing cause', () => {
    expect(classifyPoolFailure(new VanceError('/match/talent/', 500, 'boom'))).toBe('upstream');
    expect(classifyPoolFailure(new VanceError('/match/talent/', 0, 'AbortError: This operation was aborted'))).toBe('timeout');
    expect(classifyPoolFailure(new VanceError('/job/', 0, 'ECONNREFUSED'))).toBe('unreachable');
    expect(classifyPoolFailure(new VanceError('/job/', 504, 'gw'))).toBe('timeout');
    expect(classifyPoolFailure(new VanceError('/job/', 429, 'slow down'))).toBe('rate_limited');
    expect(classifyPoolFailure(new VanceError('/job/', 400, 'bad'))).toBe('rejected');
    expect(classifyPoolFailure(new VanceError('/job/', 403, 'no'))).toBe('auth');
    expect(classifyPoolFailure(new VanceAuthError('/oauth/', 401, 'no'))).toBe('auth');
  });
  it('checks the company gate before the generic 403', () => {
    const gate = Object.create(CompanyIdGateError.prototype) as CompanyIdGateError;
    Object.assign(gate, { status: 403, message: 'gate', name: 'CompanyIdGateError' });
    expect(classifyPoolFailure(gate)).toBe('company_gate');
  });
  it('recognises non-8vance causes', () => {
    expect(classifyPoolFailure(named('TenantNotConfiguredError'))).toBe('not_configured');
    expect(classifyPoolFailure(named('MatchPreconditionError'))).toBe('precondition');
    expect(classifyPoolFailure(new Error('?'))).toBe('internal');
    expect(isPoolFailureReason('upstream')).toBe(true);
    expect(isPoolFailureReason('nonsense')).toBe(false);
    expect(isPoolFailureReason(null)).toBe(false);
  });
});

describe('companyIdProblem', () => {
  const companies = [
    { id: 32575, name: 'Parent', sources: ['own', 'OnlineVacaturesNL'] },
    { id: 32755, name: 'Child', sources: [] },
  ];
  it('warns for an id the creds cannot see, or one without sources', () => {
    expect(companyIdProblem('32675', companies)).toBe('not_found');
    expect(companyIdProblem('32755', companies)).toBe('no_sources');
    expect(companyIdProblem('32575', companies)).toBeNull();
  });
  it('stays quiet without detection or input', () => {
    expect(companyIdProblem('32675', [])).toBeNull();
    expect(companyIdProblem('', companies)).toBeNull();
  });
});

import { sanitizePoolScore } from '@/lib/match/score-sanity';

describe('sanitizePoolScore', () => {
  it('keeps valid scores (0..100, fractions too)', () => {
    expect(sanitizePoolScore(92, 't')).toBe(92);
    expect(sanitizePoolScore(0.83, 't')).toBe(0.83);
    expect(sanitizePoolScore(0, 't')).toBe(0);
  });
  it('turns garbage into 0 (sorts last), never 100', () => {
    expect(sanitizePoolScore(1e149, 't')).toBe(0);
    expect(sanitizePoolScore(101, 't')).toBe(0);
    expect(sanitizePoolScore(-3, 't')).toBe(0);
    expect(sanitizePoolScore(Number.NaN, 't')).toBe(0);
    expect(sanitizePoolScore(Infinity, 't')).toBe(0);
    expect(sanitizePoolScore(null, 't')).toBe(0);
  });
});
