import { describe, expect, it } from 'vitest';

import {
  matchesQuery,
  passesKeywords,
  passesMinScore,
  passesTravel,
} from '@/lib/match/filter-rows';
import type { TravelBuckets } from '@/lib/anonymize/types';

describe('passesTravel', () => {
  const travel: TravelBuckets = { car: 'lt30', bike: 'gt60', ov: null };

  it('passes everything when the mode is null (filter off)', () => {
    expect(passesTravel(travel, null, 'lt15', false)).toBe(true);
    expect(passesTravel(undefined, null, 'lt15', false)).toBe(true);
  });

  it('keeps a row whose bucket is at or below the max', () => {
    expect(passesTravel(travel, 'car', 'lt30', false)).toBe(true); // equal
    expect(passesTravel(travel, 'car', 'lt60', false)).toBe(true); // below
  });

  it('drops a row whose bucket exceeds the max', () => {
    expect(passesTravel(travel, 'car', 'lt15', false)).toBe(false);
    expect(passesTravel(travel, 'bike', 'lt60', true)).toBe(false); // gt60 > lt60
  });

  it('treats a null bucket per include-unknown', () => {
    expect(passesTravel(travel, 'ov', 'lt30', true)).toBe(true);
    expect(passesTravel(travel, 'ov', 'lt30', false)).toBe(false);
  });

  it('treats a missing mode key as unknown', () => {
    expect(passesTravel({ car: 'lt15' }, 'bike', 'lt60', true)).toBe(true);
    expect(passesTravel({ car: 'lt15' }, 'bike', 'lt60', false)).toBe(false);
    expect(passesTravel(undefined, 'car', 'lt60', true)).toBe(true);
    expect(passesTravel(undefined, 'car', 'lt60', false)).toBe(false);
  });
});

describe('passesMinScore', () => {
  it('passes everything when minScore is 0 or negative', () => {
    expect(passesMinScore(0, 0)).toBe(true);
    expect(passesMinScore(-5, -1)).toBe(true);
  });

  it('passes at or above the threshold, drops below', () => {
    expect(passesMinScore(80, 80)).toBe(true);
    expect(passesMinScore(81, 80)).toBe(true);
    expect(passesMinScore(79, 80)).toBe(false);
  });
});

describe('matchesQuery', () => {
  it('passes everything on an empty/whitespace query', () => {
    expect(matchesQuery('anything', '')).toBe(true);
    expect(matchesQuery('anything', '   ')).toBe(true);
  });

  it('is case-insensitive substring matching', () => {
    expect(matchesQuery('Senior Java Developer', 'java')).toBe(true);
    expect(matchesQuery('Senior Java Developer', 'JAVA')).toBe(true);
    expect(matchesQuery('Senior Java Developer', 'python')).toBe(false);
  });
});

describe('passesKeywords', () => {
  const hay = 'react typescript node aws';

  it('passes when there are no include/exclude terms', () => {
    expect(passesKeywords(hay, [], [])).toBe(true);
  });

  it('requires ALL include terms (AND)', () => {
    expect(passesKeywords(hay, ['react', 'aws'], [])).toBe(true);
    expect(passesKeywords(hay, ['react', 'python'], [])).toBe(false);
  });

  it('drops when ANY exclude term hits (OR)', () => {
    expect(passesKeywords(hay, [], ['python'])).toBe(true);
    expect(passesKeywords(hay, [], ['node'])).toBe(false);
    expect(passesKeywords(hay, ['react'], ['aws'])).toBe(false);
  });
});
