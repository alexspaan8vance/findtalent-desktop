/**
 * Pure, React-free row-filter predicates shared by the candidate→jobs match
 * view (match-client) and the project shortlist grid (shortlist-grid).
 *
 * These two views filter over different row shapes (JobRow vs AnonymizedTalent),
 * but the travel-time, min-score and keyword-substring DIMENSIONS have identical
 * semantics in both — the code even carried the comment "mirrors the shortlist
 * filter". Centralising them here removes that duplication and makes the exact
 * predicate behaviour unit-testable without mounting a component.
 *
 * Each function is a pure boolean predicate: it returns true when the row PASSES
 * (should stay visible) and false when it should be dropped. Callers keep owning
 * how they read fields off their own row type and which score scale they pass —
 * these helpers only encode the shared decision.
 */

import type { TravelBucket, TravelBuckets } from '@/lib/anonymize/types';
import type { TravelMode } from '@/lib/travel/haversine';
import { bucketRank } from '@/lib/travel/bucketize';

/**
 * Travel-time predicate. Keep a row iff its bucket for the selected mode is at
 * or below `travelMax`; a null/undefined bucket is kept only when
 * `includeUnknown` is on. A null `mode` means the travel filter is off → keep.
 *
 * Identical semantics in both the match view and the shortlist grid.
 */
export function passesTravel(
  travel: TravelBuckets | null | undefined,
  mode: TravelMode | null,
  travelMax: NonNullable<TravelBucket>,
  includeUnknown: boolean,
): boolean {
  if (mode === null) return true;
  const bucket = travel?.[mode] ?? null;
  if (bucket == null) return includeUnknown;
  return bucketRank(bucket) <= bucketRank(travelMax);
}

/**
 * Minimum-score predicate. `scoreValue` is whatever scale the caller filters on
 * (the match view passes the smoothed display percent; the shortlist passes the
 * raw score) — the comparison is the same: pass when at/above `minScore`. A
 * `minScore` of 0 (or below) disables the filter.
 */
export function passesMinScore(scoreValue: number, minScore: number): boolean {
  if (minScore <= 0) return true;
  return scoreValue >= minScore;
}

/**
 * Single free-text substring predicate (used by the match view's search box).
 * An empty/whitespace query passes everything. Case-insensitive; the caller
 * builds the haystack from whatever row fields it searches.
 */
export function matchesQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return haystack.toLowerCase().includes(q);
}

/**
 * Include/exclude keyword predicate (used by the shortlist grid). Exclude terms
 * are OR (any hit drops the row); include terms are AND (all must be present).
 * Terms are matched as-is against the (already lowercased) haystack — callers
 * lowercase terms when collecting them, matching the existing behaviour.
 */
export function passesKeywords(
  haystack: string,
  include: readonly string[],
  exclude: readonly string[],
): boolean {
  if (exclude.some((k) => haystack.includes(k))) return false;
  if (!include.every((k) => haystack.includes(k))) return false;
  return true;
}
