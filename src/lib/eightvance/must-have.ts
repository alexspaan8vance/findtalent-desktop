/**
 * Welke skill wordt de harde eis wanneer de gebruiker er geen aanwijst?
 *
 * 8vance filtert de pool op must-have skills. Markeert de wizard-gebruiker
 * niets, dan promoveerde de oude code `i === 0` — de skill die toevallig
 * vooraan stond. Op de DevOps-vacature "devoots" werd dat "Intercultural
 * communications", waarna 8vance van 1440 talenten er 3 overhield met scores
 * 6, 5 en 3. Technisch werkte alles; de vraag was alleen onzin.
 *
 * Er blijft één must-have nodig, dus de keuze moet beter — niet weg.
 */

export type SkillLike = {
  name?: string | null;
  must_have?: boolean | null;
};

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
}

/**
 * De index van de skill die als harde eis gebruikt wordt.
 *
 * Voorkeur voor de skill die het dichtst bij de gekozen functienaam ligt: op
 * een functie "Devops" is dat "Devops" en niet "Intercultural communications".
 * Gelijkspel wordt beslecht op de kortste naam, zodat "Devops" wint van
 * "DevOps Orchestration" — de brede term filtert minder hard weg dan een
 * specialisatie.
 *
 * Levert de functienaam niets op, dan blijft het de eerste skill; dat is het
 * oude gedrag en nog altijd beter dan geen must-have.
 */
export function pickMustHaveIndex(
  skills: readonly SkillLike[],
  functionLabel?: string | null,
): number {
  if (skills.length === 0) return -1;

  // Heeft de gebruiker zelf gekozen, dan blijft die keuze staan.
  const gekozen = skills.findIndex((s) => s.must_have === true);
  if (gekozen !== -1) return gekozen;

  const functie = tokens(functionLabel ?? '');
  if (functie.length === 0) return 0;

  let beste = -1;
  let besteScore = 0;
  let besteLengte = Number.POSITIVE_INFINITY;

  for (let i = 0; i < skills.length; i++) {
    const naam = skills[i]?.name;
    if (typeof naam !== 'string' || !naam.trim()) continue;
    const st = tokens(naam);
    if (st.length === 0) continue;

    const overlap = st.filter((t) => functie.includes(t)).length;
    if (overlap === 0) continue;

    const lengte = naam.trim().length;
    if (overlap > besteScore || (overlap === besteScore && lengte < besteLengte)) {
      beste = i;
      besteScore = overlap;
      besteLengte = lengte;
    }
  }

  return beste === -1 ? 0 : beste;
}
