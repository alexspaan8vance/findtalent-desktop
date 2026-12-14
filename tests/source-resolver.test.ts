import { describe, expect, it } from 'vitest';

import { pickOwnSource } from '@/lib/eightvance/source-resolver';

// Exact wat 8vance op 30-08-2026 teruggaf voor een klant-tenant (namen geanonimiseerd).
const ECHT = ['buurpool_a', 'acmework', 'buurpool_b', 'default', 'OnlineVacaturesNL'];

describe('pickOwnSource', () => {
  it('kiest de eigen pool en niet de buurpool (de echte productiecasus)', () => {
    // "eerste niet-feed" gaf hier buurpool_a: een naburige pool met 0 talenten.
    expect(pickOwnSource({ sources: ECHT, tenantSlug: 'acmework' })).toBe('acmework');
  });

  it('respecteert een al ingestelde waarde die 8vance kent', () => {
    expect(
      pickOwnSource({ sources: ECHT, tenantSlug: 'acmework', preferred: 'buurpool_b' }),
    ).toBe('buurpool_b');
  });

  it('negeert een ingestelde waarde die 8vance niet kent', () => {
    expect(
      pickOwnSource({ sources: ECHT, tenantSlug: 'acmework', preferred: 'bestaat_niet' }),
    ).toBe('acmework');
  });

  it('matcht ondanks streepjes of underscores', () => {
    expect(pickOwnSource({ sources: ['u2w-nl', 'default'], tenantSlug: 'u2w_nl' })).toBe('u2w-nl');
  });

  it('valt terug op bevatten wanneer er geen exacte treffer is', () => {
    expect(
      pickOwnSource({ sources: ['acme_talent_pool', 'default'], tenantSlug: 'acme' }),
    ).toBe('acme_talent_pool');
  });

  it('kiest nooit een open-marktfeed, ook niet als die de klantnaam bevat', () => {
    expect(
      pickOwnSource({ sources: ['acme_public_vacancies', 'acme_eigen'], tenantSlug: 'acme' }),
    ).toBe('acme_eigen');
  });

  it('slaat generieke verzamelslugs over', () => {
    expect(pickOwnSource({ sources: ['default', 'klantpool'], tenantSlug: null })).toBe('klantpool');
  });

  it('neemt liever een generieke dan een feed als er niets anders is', () => {
    expect(pickOwnSource({ sources: ['OnlineVacaturesNL', 'default'], tenantSlug: null })).toBe('default');
  });

  it('geeft null bij een lege of onbruikbare lijst', () => {
    expect(pickOwnSource({ sources: [], tenantSlug: 'acme' })).toBeNull();
    expect(pickOwnSource({ sources: ['  ', ''], tenantSlug: 'acme' })).toBeNull();
  });

  it('geeft null als er alleen feeds zijn — liever niets dan andermans pool', () => {
    expect(pickOwnSource({ sources: ['jobdigger', 'public_vacancies'], tenantSlug: 'acme' })).toBeNull();
  });
});
