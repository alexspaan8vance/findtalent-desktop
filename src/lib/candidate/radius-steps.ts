/**
 * ALS-228: a location-bounded open-market match that 413s (feed too large) is
 * retried at smaller radius steps instead of the feed being skipped.
 */
import { VanceError } from "@/lib/eightvance/errors";
import type { MatchFilters } from "@/lib/eightvance/client-helpers";

/** Radius steps when a bounded open-market match still 413s. */
export const OPEN_MARKET_RADIUS_STEPS_KM = [100, 60, 30] as const;

/** The smaller steps to retry after a 413 at `radiusKm`. Pure. */
export function smallerRadiusSteps(radiusKm: number): number[] {
  return OPEN_MARKET_RADIUS_STEPS_KM.filter((r) => r < radiusKm);
}

/**
 * Run one source match; when a location-bounded call 413s (feed too large),
 * retry at the next smaller radius step (100 → 60 → 30) instead of skipping
 * the feed (ALS-228). Unbounded calls and non-413 errors are rethrown as-is.
 */
export async function runWithRadiusSteps<T>(
  run: (filters: MatchFilters | undefined) => Promise<T>,
  filters: MatchFilters | undefined,
  onStep: (radiusKm: number) => void = () => {},
): Promise<T> {
  try {
    return await run(filters);
  } catch (err) {
    const loc = filters?.location;
    if (!loc || !(err instanceof VanceError) || err.status !== 413) throw err;
    let last: unknown = err;
    for (const radius of smallerRadiusSteps(loc.radius)) {
      onStep(radius);
      try {
        return await run({ ...filters, location: { ...loc, radius } });
      } catch (e) {
        last = e;
        if (!(e instanceof VanceError) || e.status !== 413) throw e;
      }
    }
    throw last;
  }
}

