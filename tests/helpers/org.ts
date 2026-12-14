import type { PrismaClient } from '@prisma/client';

/**
 * Maakt een gebruiker MET eigen organisatie en teamsaldo.
 *
 * Sinds 2026-09-01 hangen credits aan de organisatie. Een eenpitter is in de
 * app precies dit: een organisatie met één eigenaar. Tests die vroeger een
 * user met `creditsBalance` aanmaakten, gebruiken deze helper.
 */
export async function maakGebruikerMetTeam(
  prisma: PrismaClient,
  opts: { email?: string; creditsBalance?: number; purchasedCredits?: number } = {},
) {
  const suffix = Math.random().toString(36).slice(2, 8);
  const org = await prisma.organization.create({
    data: {
      name: `team-${suffix}`,
      creditsBalance: opts.creditsBalance ?? 0,
      purchasedCredits: opts.purchasedCredits ?? 0,
    },
  });
  const user = await prisma.user.create({
    data: {
      email: opts.email ?? `u-${suffix}@test.local`,
      organizationId: org.id,
    },
  });
  await prisma.organizationMember.create({
    data: { organizationId: org.id, userId: user.id, role: 'OWNER' },
  });
  return { user, org, actor: { organizationId: org.id, userId: user.id } };
}
