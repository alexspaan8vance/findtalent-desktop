/**
 * Classify why a pool match failed into a short, stable code the shortlist can
 * explain. Stored on ProjectPool.failureReason. Pure; never includes secrets.
 */
import { CompanyIdGateError, VanceAuthError, VanceError } from '@/lib/eightvance/errors';

export const POOL_FAILURE_REASONS = [
  'not_configured',
  'auth',
  'company_gate',
  'timeout',
  'unreachable',
  'rate_limited',
  'upstream',
  'rejected',
  'precondition',
  'internal',
] as const;
export type PoolFailureReason = (typeof POOL_FAILURE_REASONS)[number];

export function isPoolFailureReason(v: unknown): v is PoolFailureReason {
  return typeof v === 'string' && (POOL_FAILURE_REASONS as readonly string[]).includes(v);
}

export function classifyPoolFailure(err: unknown): PoolFailureReason {
  const name = err instanceof Error ? err.name : '';
  if (name === 'TenantNotConfiguredError') return 'not_configured';
  if (name === 'MatchPreconditionError') return 'precondition';
  // CompanyIdGateError extends VanceError (403): check it first.
  if (err instanceof CompanyIdGateError) return 'company_gate';
  if (err instanceof VanceAuthError) return 'auth';
  if (err instanceof VanceError) {
    if (err.status === 0) return /abort|timeout|timed out/i.test(err.message) ? 'timeout' : 'unreachable';
    if (err.status === 401 || err.status === 403) return 'auth';
    if (err.status === 429) return 'rate_limited';
    if (err.status === 408 || err.status === 504) return 'timeout';
    if (err.status >= 500) return 'upstream';
    if (err.status >= 400) return 'rejected';
  }
  if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
  return 'internal';
}
