import { describe, expect, it } from 'vitest';

import { checkSeat } from '@/lib/seats';
import { FREE_SEATS, PLAN_TIERS, seatsForPlanKey } from '@/lib/stripe/plans';

describe('seatsForPlanKey', () => {
  it('geeft de gratis grens zonder abonnement', () => {
    expect(seatsForPlanKey(null)).toBe(FREE_SEATS);
    expect(seatsForPlanKey(undefined)).toBe(FREE_SEATS);
    expect(seatsForPlanKey('')).toBe(FREE_SEATS);
  });

  it('kent elk tier uit de catalogus', () => {
    for (const tier of PLAN_TIERS) {
      expect(seatsForPlanKey(tier.key)).toBe(tier.seats);
    }
  });

  it('valt terug op de gratis grens bij een onbekend plan', () => {
    // Een verwijderd of hernoemd plan mag nooit stilzwijgend onbeperkt worden.
    expect(seatsForPlanKey('bestaat-niet')).toBe(FREE_SEATS);
  });

  it('Pro is onbeperkt', () => {
    expect(seatsForPlanKey('pro')).toBeNull();
  });
});

describe('checkSeat', () => {
  it('laat toe zolang er ruimte is', () => {
    expect(checkSeat(0, 1).allowed).toBe(true);
    expect(checkSeat(4, 5).allowed).toBe(true);
  });

  it('weigert op de grens', () => {
    // Gratis account: jij bent de ene stoel, dus geen tweede lid.
    expect(checkSeat(1, 1).allowed).toBe(false);
    expect(checkSeat(5, 5).allowed).toBe(false);
  });

  it('weigert ook als het er al te veel zijn', () => {
    // Kan gebeuren na een downgrade; dan mag er in elk geval niemand bij.
    expect(checkSeat(9, 5).allowed).toBe(false);
  });

  it('staat alles toe bij een onbeperkt plan', () => {
    expect(checkSeat(250, null).allowed).toBe(true);
  });

  it('geeft de gebruikte en toegestane aantallen terug voor de melding', () => {
    expect(checkSeat(5, 5)).toEqual({ used: 5, limit: 5, allowed: false });
  });
});
