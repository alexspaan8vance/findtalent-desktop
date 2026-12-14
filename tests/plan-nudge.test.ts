import { describe, expect, it } from 'vitest';

import { PLAN_NUDGE_INTERVAL_DAYS, shouldShowPlanNudge } from '@/lib/plan-nudge';

const NU = new Date('2026-09-01T12:00:00.000Z');
const dagenGeleden = (n: number) => new Date(NU.getTime() - n * 24 * 60 * 60 * 1000);

describe('shouldShowPlanNudge', () => {
  it('zwijgt zodra er een abonnement loopt, hoe oud het account ook is', () => {
    expect(
      shouldShowPlanNudge({
        currentPlanId: 'plan_basic',
        planNudgeDismissedAt: null,
        createdAt: dagenGeleden(365),
        now: NU,
      }),
    ).toBe(false);
  });

  it('zwijgt binnen de rustperiode na aanmelden', () => {
    // Je komt net van /billing/choose-plan af; een banner op dag een is onzin.
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: null,
        createdAt: dagenGeleden(1),
        now: NU,
      }),
    ).toBe(false);
  });

  it('meldt zich als het interval sinds aanmelden is verstreken', () => {
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: null,
        createdAt: dagenGeleden(PLAN_NUDGE_INTERVAL_DAYS),
        now: NU,
      }),
    ).toBe(true);
  });

  it('telt vanaf het laatste wegklikken, niet vanaf de aanmaakdatum', () => {
    // Oud account, gisteren weggeklikt: nog even stil.
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: dagenGeleden(1),
        createdAt: dagenGeleden(200),
        now: NU,
      }),
    ).toBe(false);
  });

  it('komt terug als het interval sinds het wegklikken is verstreken', () => {
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: dagenGeleden(PLAN_NUDGE_INTERVAL_DAYS),
        createdAt: dagenGeleden(200),
        now: NU,
      }),
    ).toBe(true);
  });

  it('is inclusief op de grens en stil net daarvoor', () => {
    const grens = dagenGeleden(PLAN_NUDGE_INTERVAL_DAYS);
    expect(
      shouldShowPlanNudge({ currentPlanId: null, planNudgeDismissedAt: grens, createdAt: dagenGeleden(200), now: NU }),
    ).toBe(true);

    const netErvoor = new Date(grens.getTime() + 1000);
    expect(
      shouldShowPlanNudge({ currentPlanId: null, planNudgeDismissedAt: netErvoor, createdAt: dagenGeleden(200), now: NU }),
    ).toBe(false);
  });

  it('forceert niets bij een datum in de toekomst', () => {
    // Klokverschil of geknoei mag geen banner opleveren die niet meer weggaat.
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: new Date(NU.getTime() + 60_000),
        createdAt: dagenGeleden(200),
        now: NU,
      }),
    ).toBe(false);
  });

  it('valt stil bij een ongeldige datum in plaats van te blijven melden', () => {
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: new Date('onzin'),
        createdAt: dagenGeleden(200),
        now: NU,
      }),
    ).toBe(false);
  });

  it('blijft melden zolang er niet wordt weggeklikt', () => {
    // Twee intervallen verder, nooit weggeklikt: nog steeds zichtbaar.
    expect(
      shouldShowPlanNudge({
        currentPlanId: null,
        planNudgeDismissedAt: null,
        createdAt: dagenGeleden(PLAN_NUDGE_INTERVAL_DAYS * 2),
        now: NU,
      }),
    ).toBe(true);
  });
});
