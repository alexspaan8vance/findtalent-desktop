/**
 * Upstream match scores must be a finite number in [0, 100] (0..1 fractions
 * fall inside that range too). Anything else — 1e149 was seen live — is
 * garbage: store 0 so the row sorts LAST, instead of clamping it to 100 and
 * presenting it as the best match. Same rule as the candidate flow (ALS-232).
 */
export function sanitizePoolScore(raw: unknown, ctx: string): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100) return raw;
  if (raw != null) {
    // eslint-disable-next-line no-console
    console.warn(`[match] invalid upstream score ${String(raw)} (${ctx}); stored as 0`);
  }
  return 0;
}
