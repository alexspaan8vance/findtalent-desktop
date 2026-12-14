'use client';

/**
 * Client-side filter state for the candidate→jobs match view.
 *
 * This is a mechanical extraction of the filter `useState` block that used to
 * live inline in match-client: same defaults, same seeds, same setters. It owns
 * ONLY the pure client-side narrowing controls (agency-hide, text query, source/
 * contract/city facets, min-score, sort, origin, remote, published, travel,
 * distance, fit-to-preference). View-only state (map open) and the geocode
 * re-match flow (cityQuery / cityGeo) stay in the component — they aren't part of
 * the narrowing predicate.
 *
 * Behaviour is identical to the previous inline state; see the seed helpers in
 * match-client (seedContractSelection / seedRemoteOnly) for the WHY behind the
 * intersected seeds.
 */

import { useState } from 'react';

import type { TravelMode } from '@/lib/travel/haversine';
import type { TravelBucket } from '@/lib/anonymize/types';

import { seedContractSelection, seedRemoteOnly } from './match-filters-seed';
import type { JobRow } from './match-types';

/**
 * Highest value the score-smoothing table can output: a raw 100% maps to 92
 * (see lib/candidate/score-smoothing CALIBRATION). The min-match slider filters
 * on the smoothed display value, so its max must be capped here — a range up to
 * 100 would let 93–100 hide EVERY row, including perfect matches.
 */
export const SMOOTHED_SCORE_MAX = 92;

export type SortKey = 'score' | 'newest';
export type PublishedKey = 'all' | '7d' | '30d';
export type OriginKey = 'all' | 'ownpool' | 'open';

interface UseMatchFiltersArgs {
  rows: ReadonlyArray<Pick<JobRow, 'contractType' | 'remote'>>;
  preferences?: {
    contractTypes?: string[];
    workMode?: 'office' | 'hybrid' | 'remote';
    hoursPerWeek?: number;
    salary?: { min?: number; max?: number; period?: 'hour' | 'month' | 'year' };
  } | null;
  defaultTravelMax?: TravelBucket;
}

export interface MatchFilters {
  hideAgencies: boolean;
  setHideAgencies: (v: boolean) => void;
  query: string;
  setQuery: (v: string) => void;
  selectedSources: Set<string>;
  setSelectedSources: React.Dispatch<React.SetStateAction<Set<string>>>;
  selectedContracts: Set<string>;
  setSelectedContracts: React.Dispatch<React.SetStateAction<Set<string>>>;
  selectedCities: Set<string>;
  setSelectedCities: React.Dispatch<React.SetStateAction<Set<string>>>;
  minScore: number;
  setMinScore: (v: number) => void;
  sort: SortKey;
  setSort: (v: SortKey) => void;
  origin: OriginKey;
  setOrigin: (v: OriginKey) => void;
  remoteOnly: boolean;
  setRemoteOnly: (v: boolean) => void;
  published: PublishedKey;
  setPublished: (v: PublishedKey) => void;
  travelMode: TravelMode | null;
  setTravelMode: React.Dispatch<React.SetStateAction<TravelMode | null>>;
  travelMax: NonNullable<TravelBucket>;
  setTravelMax: (v: NonNullable<TravelBucket>) => void;
  travelIncludeUnknown: boolean;
  setTravelIncludeUnknown: (v: boolean) => void;
  maxDistanceKm: number;
  setMaxDistanceKm: (v: number) => void;
  fitHoursOnly: boolean;
  setFitHoursOnly: (v: boolean) => void;
  fitSalaryOnly: boolean;
  setFitSalaryOnly: (v: boolean) => void;
  /** One-click "toon alles": clear EVERY client-side narrowing. */
  showAllFilters: () => void;
}

export function useMatchFilters({
  rows,
  preferences,
  defaultTravelMax,
}: UseMatchFiltersArgs): MatchFilters {
  // Headline toggle: hide staffing agencies (ON by default).
  const [hideAgencies, setHideAgencies] = useState(true);

  const [query, setQuery] = useState('');
  const [selectedSources, setSelectedSources] = useState<Set<string>>(new Set());
  // Seed the contract filter from the candidate's captured preference,
  // INTERSECTED with the loaded rows' values so the seed can never become an
  // invisible, un-clearable filter that zeroes the list.
  const [selectedContracts, setSelectedContracts] = useState<Set<string>>(
    () => seedContractSelection(preferences?.contractTypes, rows),
  );
  const [minScore, setMinScore] = useState(0);
  const [sort, setSort] = useState<SortKey>('score');
  const [origin, setOrigin] = useState<OriginKey>('all');
  // Remote preset only engages when a remote row exists.
  const [remoteOnly, setRemoteOnly] = useState(() =>
    seedRemoteOnly(preferences?.workMode, rows),
  );
  const [published, setPublished] = useState<PublishedKey>('all');
  // The city filter starts EMPTY (auto-seeding home city silently hid jobs).
  const [selectedCities, setSelectedCities] = useState<Set<string>>(new Set());
  // Travel-time filter starts OFF; travelMax still seeds from education so
  // applying the one-click preset lands on the right bucket.
  const [travelMode, setTravelMode] = useState<TravelMode | null>(null);
  const [travelMax, setTravelMax] = useState<NonNullable<TravelBucket>>(
    (defaultTravelMax ?? 'lt30') as NonNullable<TravelBucket>,
  );
  const [travelIncludeUnknown, setTravelIncludeUnknown] = useState(true);
  // Fit-to-preference filters (jobs without the data are kept).
  const [fitHoursOnly, setFitHoursOnly] = useState(false);
  const [fitSalaryOnly, setFitSalaryOnly] = useState(false);
  // Straight-line distance (km) filter from the match centre. 0 = off.
  const [maxDistanceKm, setMaxDistanceKm] = useState(0);

  function showAllFilters(): void {
    setHideAgencies(false);
    setQuery('');
    setSelectedSources(new Set());
    setSelectedContracts(new Set());
    setSelectedCities(new Set());
    setMinScore(0);
    setOrigin('all');
    setRemoteOnly(false);
    setPublished('all');
    setTravelMode(null);
    setTravelIncludeUnknown(true);
    setMaxDistanceKm(0);
    setFitHoursOnly(false);
    setFitSalaryOnly(false);
  }

  return {
    hideAgencies,
    setHideAgencies,
    query,
    setQuery,
    selectedSources,
    setSelectedSources,
    selectedContracts,
    setSelectedContracts,
    selectedCities,
    setSelectedCities,
    minScore,
    setMinScore,
    sort,
    setSort,
    origin,
    setOrigin,
    remoteOnly,
    setRemoteOnly,
    published,
    setPublished,
    travelMode,
    setTravelMode,
    travelMax,
    setTravelMax,
    travelIncludeUnknown,
    setTravelIncludeUnknown,
    maxDistanceKm,
    setMaxDistanceKm,
    fitHoursOnly,
    setFitHoursOnly,
    fitSalaryOnly,
    setFitSalaryOnly,
    showAllFilters,
  };
}
