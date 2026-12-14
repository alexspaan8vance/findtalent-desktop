/**
 * Facturatie hangt aan de ORGANISATIE, niet aan de persoon.
 *
 * Reden: alles wat we verkopen wordt op teamniveau verbruikt. Projecten en
 * shortlists zijn gedeeld, en een onthulde kandidaat wordt door teamgenoten
 * gratis hergebruikt (zie de "shared reveal" in de reveal-actie). Een
 * persoonlijk abonnement mat daardoor alleen wie er als eerste klikte, terwijl
 * de rest van het team meelift.
 *
 * Voor een eenpitter verandert er niets: die heeft een organisatie met één lid.
 */
import { prisma } from './db';
import { getOrCreateUserOrg } from './org';

export type OrgBilling = {
  organizationId: string;
  currentPlanId: string | null;
  subscriptionStatus: string | null;
  creditsBalance: number;
  purchasedCredits: number;
  creditsPeriodEnd: Date | null;
  planNudgeDismissedAt: Date | null;
  createdAt: Date;
};

/**
 * De facturatiegegevens van de organisatie waar deze gebruiker onder valt.
 * Maakt de organisatie aan als die er nog niet is, zodat aanroepers nooit
 * met een half account zitten.
 */
export async function billingForUser(userId: string): Promise<OrgBilling> {
  const organizationId = await getOrCreateUserOrg(userId);
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: {
      currentPlanId: true,
      subscriptionStatus: true,
      creditsBalance: true,
      purchasedCredits: true,
      creditsPeriodEnd: true,
      planNudgeDismissedAt: true,
      createdAt: true,
    },
  });
  return { organizationId, ...org };
}

