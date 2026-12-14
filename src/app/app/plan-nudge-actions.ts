'use server';

import { revalidatePath } from 'next/cache';

import { prisma } from '@/lib/db';
import { getOrCreateUserOrg } from '@/lib/org';
import { requireUser } from '@/lib/auth-helpers';

/**
 * Zet de "kies een abonnement"-banner weg voor het huidige account.
 *
 * We slaan het moment op in plaats van een vlag: shouldShowPlanNudge() rekent
 * daarmee zelf uit wanneer de banner weer mag verschijnen. Een boolean zou
 * hem voorgoed dempen, en dat is niet de bedoeling — wie geen abonnement
 * neemt hoort er periodiek aan herinnerd te worden.
 */
export async function dismissPlanNudgeAction(): Promise<void> {
  const user = await requireUser();

  const organizationId = await getOrCreateUserOrg(user.id);
  await prisma.organization.update({
    where: { id: organizationId },
    data: { planNudgeDismissedAt: new Date() },
  });

  // De banner hangt in de /app-layout, dus het hele segment moet opnieuw.
  revalidatePath('/app', 'layout');
}
