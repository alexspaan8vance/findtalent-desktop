/**
 * Hoeveel teamleden mag een organisatie hebben?
 *
 * Nodig omdat alles wat we verkopen op teamniveau wordt verbruikt: projecten
 * en shortlists zijn gedeeld, en een teamgenoot hergebruikt een onthulde
 * kandidaat GRATIS. Zonder grens kan iemand op een gratis account vijftig
 * collega's uitnodigen die allemaal meeliften op één betaald abonnement.
 */
import { prisma } from './db';
import { seatsForPlanKey } from './stripe/plans';

export type SeatCheck = {
  /** Huidig aantal leden. */
  used: number;
  /** Maximum; null = onbeperkt. */
  limit: number | null;
  /** Mag er nog iemand bij? */
  allowed: boolean;
};

/**
 * Pure beslissing, zodat de grens testbaar is zonder database.
 * `limit === null` betekent onbeperkt.
 */
export function checkSeat(used: number, limit: number | null): SeatCheck {
  if (limit === null) return { used, limit, allowed: true };
  return { used, limit, allowed: used < limit };
}

/**
 * De tier-sleutel van het lopende abonnement van een organisatie.
 *
 * `Plan.featuresJson.tierKey` is de STABIELE sleutel — nooit op naam matchen,
 * want een beheerder kan een plan hernoemen (dezelfde reden als op de
 * kies-een-plan-pagina).
 */
export async function planKeyForOrg(organizationId: string): Promise<string | null> {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { currentPlanId: true },
  });
  if (!org?.currentPlanId) return null;
  const plan = await prisma.plan.findUnique({
    where: { id: org.currentPlanId },
    select: { featuresJson: true },
  });
  const features = (plan?.featuresJson ?? {}) as { tierKey?: string };
  return features.tierKey ?? null;
}

/** Kan er nog een lid bij deze organisatie? */
export async function seatCheckForOrg(organizationId: string): Promise<SeatCheck> {
  const [used, planKey] = await Promise.all([
    prisma.organizationMember.count({ where: { organizationId } }),
    planKeyForOrg(organizationId),
  ]);
  return checkSeat(used, seatsForPlanKey(planKey));
}
