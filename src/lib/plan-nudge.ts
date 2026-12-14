/**
 * Wanneer herinneren we een account eraan dat het nog geen abonnement heeft?
 *
 * Na e-mailverificatie landt een nieuw account direct op /billing/choose-plan.
 * Daar mag het weg zonder te kiezen — vacatures plaatsen is gratis, een
 * abonnement is alleen nodig om contactgegevens te onthullen. Maar wie nooit
 * kiest moet er af en toe weer aan herinnerd worden.
 *
 * De teller loopt vanaf het laatste "niet nu": is er nog nooit weggeklikt, dan
 * vanaf de aanmaakdatum. Dat geeft meteen een rustperiode na aanmelden — je
 * komt net van die pagina af, dan is een banner op dag één alleen maar irritant.
 */
export const PLAN_NUDGE_INTERVAL_DAYS = 7;

const DAG_IN_MS = 24 * 60 * 60 * 1000;

export type PlanNudgeInput = {
  /** Null zolang er geen abonnement loopt. */
  currentPlanId: string | null | undefined;
  /** Wanneer de banner voor het laatst is weggeklikt. */
  planNudgeDismissedAt: Date | null | undefined;
  /** Aanmaakdatum van het account — de teller vóór het eerste wegklikken. */
  createdAt: Date;
  now?: Date;
};

export function shouldShowPlanNudge({
  currentPlanId,
  planNudgeDismissedAt,
  createdAt,
  now = new Date(),
}: PlanNudgeInput): boolean {
  // Wie een abonnement heeft, hoort deze banner nooit te zien.
  if (currentPlanId) return false;

  const sinds = planNudgeDismissedAt ?? createdAt;

  // Een ongeldige of toekomstige datum mag nooit een banner forceren of
  // blokkeren op een manier die van de systeemklok afhangt; behandel hem als
  // "zojuist" en wacht gewoon het volle interval af.
  const sindsMs = sinds instanceof Date ? sinds.getTime() : Number.NaN;
  if (!Number.isFinite(sindsMs)) return false;

  return now.getTime() - sindsMs >= PLAN_NUDGE_INTERVAL_DAYS * DAG_IN_MS;
}
