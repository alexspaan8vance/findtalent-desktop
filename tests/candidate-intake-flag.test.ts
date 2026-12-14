import { describe, it, expect } from 'vitest';

import {
  isCandidateIntakeEnabled,
  isCandidateIntakePath,
} from '../src/lib/candidate-intake';

/**
 * An employer-only deploy must not ship a candidate database. The flag decides
 * whether that whole surface exists, so its default matters more than its
 * behaviour: forgetting to set it must fail towards "no intake", never towards
 * "everyone gets the talent pool".
 */
describe('candidate intake flag', () => {
  it('is OFF unless explicitly enabled', () => {
    expect(isCandidateIntakeEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isCandidateIntakeEnabled({ CANDIDATE_INTAKE: '' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isCandidateIntakeEnabled({ CANDIDATE_INTAKE: 'false' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isCandidateIntakeEnabled({ CANDIDATE_INTAKE: 'maybe' } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });

  it('accepts the usual truthy spellings', () => {
    for (const raw of ['true', 'TRUE', '1', 'on', 'yes', ' true ']) {
      expect(isCandidateIntakeEnabled({ CANDIDATE_INTAKE: raw } as unknown as NodeJS.ProcessEnv)).toBe(true);
    }
  });

  it('covers every intake path, including the public ones', () => {
    for (const p of [
      '/app/candidates',
      '/app/candidates/abc/match',
      '/api/candidates',
      '/api/candidates/pool',
      '/candidate/some-token',
      '/apply/acmework',
    ]) {
      expect(isCandidateIntakePath(p)).toBe(true);
    }
  });

  it('leaves the employer surface alone', () => {
    for (const p of [
      '/app/projects',
      '/app/projects/1/shortlist',
      '/app/reveals',
      '/api/projects/1/hydrate',
      '/admin/companies',
      '/login',
    ]) {
      expect(isCandidateIntakePath(p)).toBe(false);
    }
  });
});
