/**
 * Shared row/prop types for the candidate→jobs match view. Extracted from
 * match-client so the filter hook and future presentational subcomponents can
 * import them without pulling the component (and its server-action / server-only
 * import graph) into their bundle.
 */

import type { AgencyReason } from '@/lib/match/staffing';
import type { TravelBucket, TravelBuckets } from '@/lib/anonymize/types';

export interface JobRow {
  id: string;
  eightvanceJobId: number;
  score: number;
  /**
   * Whether `score` is trustworthy to show as a %. False for cross-company jobs
   * whose `/match/job/` score is a degenerate 1 (fake 100%) — the UI hides the %
   * and the real score appears on detail-open via `/match/specific/`.
   */
  scoreReliable: boolean;
  title: string;
  employerName: string | null;
  source: string | null;
  contractType: string | null;
  locationCity: string | null;
  locationLabel: string | null;
  remote: boolean | null;
  publishedAt: string | null;
  /** Coarse travel-time buckets (labels only) from the candidate's origin. */
  travel?: TravelBuckets;
  /** Job coordinates for the map (enriched top-N only; null otherwise). */
  lat?: number | null;
  lng?: number | null;
  /** Salary + working-hours range from /extended/ (salary often null on feeds). */
  salaryLow?: number | null;
  salaryHigh?: number | null;
  hoursMin?: number | null;
  hoursMax?: number | null;
  isStaffingAgency: boolean;
  agencyScore: number;
  isOwnPool: boolean;
  agencyReasons: AgencyReason[];
}

export type { TravelBucket };
