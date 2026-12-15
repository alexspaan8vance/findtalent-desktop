/**
 * ALS-228: the open-market radius is no longer capped by the education
 * heuristic (secondary = 30 km made a 60-minute commute impossible), is
 * adjustable per run, and a 413 steps the radius down instead of skipping.
 */
import { describe, expect, it, vi } from 'vitest';

import { MAX_TRAVEL_KM, effectiveTravelKm, openMarketRadiusKm } from '@/lib/candidate/preferences';
import { runWithRadiusSteps, smallerRadiusSteps } from '@/lib/candidate/radius-steps';
import { VanceError } from '@/lib/eightvance/errors';
import type { MatchFilters } from '@/lib/eightvance/client-helpers';

const loc = (radius: number): MatchFilters => ({ location: { lat: 52, lng: 5, radius, radius_unit: 'km' } });

function err(status: number) {
  return new VanceError('/match/job/', status, `HTTP ${status}`);
}

describe('openMarketRadiusKm', () => {
  it('defaults to MAX_TRAVEL_KM, not the education estimate', () => {
    expect(MAX_TRAVEL_KM).toBe(100);
    expect(openMarketRadiusKm(null)).toBe(100);
    expect(openMarketRadiusKm({})).toBe(100);
    // the heuristic still exists as a UI suggestion
    expect(effectiveTravelKm(null, 'secondary')).toBe(30);
  });
  it('match-view choice > explicit preference > legacy radius; clamped', () => {
    expect(openMarketRadiusKm({ maxTravelKm: 40 }, 60)).toBe(60);
    expect(openMarketRadiusKm({ maxTravelKm: 40 })).toBe(40);
    expect(openMarketRadiusKm({ radiusKm: 25 })).toBe(25);
    expect(openMarketRadiusKm(null, 500)).toBe(100);
    expect(openMarketRadiusKm(null, 3)).toBe(10);
  });
});

describe('smallerRadiusSteps', () => {
  it('returns only the steps below the current radius', () => {
    expect(smallerRadiusSteps(100)).toEqual([60, 30]);
    expect(smallerRadiusSteps(60)).toEqual([30]);
    expect(smallerRadiusSteps(30)).toEqual([]);
  });
});

describe('runWithRadiusSteps', () => {
  it('steps 100 → 60 after a 413 and returns that result', async () => {
    const run = vi.fn(async (f: MatchFilters | undefined) => {
      if ((f?.location?.radius ?? 0) > 60) throw err(413);
      return ['job'];
    });
    const steps: number[] = [];
    await expect(runWithRadiusSteps(run, loc(100), (r) => steps.push(r))).resolves.toEqual(['job']);
    expect(steps).toEqual([60]);
    expect(run.mock.calls.map((c) => c[0]?.location?.radius)).toEqual([100, 60]);
  });
  it('rethrows the last 413 when even 30 km is too large', async () => {
    const run = vi.fn(async () => {
      throw err(413);
    });
    await expect(runWithRadiusSteps(run, loc(100))).rejects.toMatchObject({ status: 413 });
    expect(run).toHaveBeenCalledTimes(3);
  });
  it('does not retry other errors or unbounded calls', async () => {
    const r403 = vi.fn(async () => {
      throw err(403);
    });
    await expect(runWithRadiusSteps(r403, loc(100))).rejects.toMatchObject({ status: 403 });
    expect(r403).toHaveBeenCalledTimes(1);
    const unbounded = vi.fn(async () => {
      throw err(413);
    });
    await expect(runWithRadiusSteps(unbounded, undefined)).rejects.toMatchObject({ status: 413 });
    expect(unbounded).toHaveBeenCalledTimes(1);
  });
});
