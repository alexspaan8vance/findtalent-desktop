/**
 * Welke 8vance-source hoort bij deze pool?
 *
 * `sources` bij het matchen MOET de eigen source-slug van de pool zijn. Een
 * lege lijst geeft 401 "Found invalid sources or not enough privileges", en de
 * aanroeper vertaalt die 401 naar een lokale noodranglijst. Dat faalt volledig
 * stil: je krijgt resultaten die eruitzien als 8vance-matches maar het niet
 * zijn. Stond `tenant.ownSourceSlug` leeg, dan gebeurde dat bij élke match.
 *
 * Daarom wordt de slug voortaan ontdekt in plaats van afgewacht. De keuze is
 * hier een pure functie, zodat de volgorde te testen is zonder API.
 */

/**
 * Open-marktfeeds. Een talent uit zo'n feed is niet van deze klant; die slug
 * als "eigen source" gebruiken vervuilt het eigenaarschap van de pool.
 */
const FEED_SLUG = /vacatures|vacancies|jobdigger|public_|onlinevacatures|ecosystem/i;

/** Verzamelslugs die 8vance overal meelevert en niets over de klant zeggen. */
const GENERIEK = new Set(['default', 'all', 'none', 'other', 'overig']);

/** Alles wat geen letter of cijfer is weg, zodat u2w_nl en u2w-nl gelijk zijn. */
function normaliseer(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export type PickOwnSourceInput = {
  /** Slugs zoals 8vance ze teruggeeft. */
  sources: readonly string[];
  /** De tenant-slug in findtalent, bijvoorbeeld "acmework". */
  tenantSlug?: string | null;
  /** Een al geconfigureerde waarde; die wint als 8vance hem kent. */
  preferred?: string | null;
};

/**
 * Kiest de eigen source. Volgorde, van sterk naar zwak bewijs:
 *
 *  1. de al ingestelde waarde, mits 8vance hem kent;
 *  2. een source die exact gelijk is aan de tenant-slug;
 *  3. een source die daar genormaliseerd op uitkomt (u2w-nl ~ u2w_nl);
 *  4. een source die de tenant-slug bevat of andersom;
 *  5. de eerste die geen feed en niet generiek is;
 *  6. de eerste die geen feed is;
 *  7. niets.
 *
 * Stap 2 t/m 4 zijn de reden dat deze functie bestaat. "Eerste niet-feed"
 * alleen — wat de talent-sync deed — koos voor een klant-tenant `buurpool_a`
 * uit [buurpool_a, acmework, buurpool_b, default,
 * OnlineVacaturesNL], en dat is een naburige pool die nul talenten oplevert.
 */
export function pickOwnSource({ sources, tenantSlug, preferred }: PickOwnSourceInput): string | null {
  const schoon = sources
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (schoon.length === 0) return null;

  if (preferred && schoon.includes(preferred)) return preferred;

  const slug = tenantSlug?.trim();
  if (slug) {
    const exact = schoon.find((s) => s === slug);
    if (exact) return exact;

    const n = normaliseer(slug);
    if (n) {
      const genormaliseerd = schoon.find((s) => normaliseer(s) === n);
      if (genormaliseerd) return genormaliseerd;

      // Alleen op echte niet-feed kandidaten, anders wint een feed die
      // toevallig de klantnaam bevat.
      const bevat = schoon.find(
        (s) => !FEED_SLUG.test(s) && (normaliseer(s).includes(n) || n.includes(normaliseer(s))),
      );
      if (bevat) return bevat;
    }
  }

  const eigenAchtig = schoon.filter((s) => !FEED_SLUG.test(s) && !GENERIEK.has(s.toLowerCase()));
  if (eigenAchtig[0]) return eigenAchtig[0];

  const nietFeed = schoon.filter((s) => !FEED_SLUG.test(s));
  return nietFeed[0] ?? null;
}

/**
 * Zoekt de eigen source-slug op en legt hem vast op de tenant.
 *
 * Draait alleen als er nog niets staat, dus in de praktijk eenmalig per pool.
 * Faalt de ontdekking, dan levert dit `null` en gedraagt de aanroeper zich als
 * voorheen — dit mag een match nooit blokkeren.
 */
export async function resolveOwnSourceSlug(
  client: {
    listTalentIds: (limit: number) => Promise<number[]>;
    talent: { getSources: (id: number) => Promise<string[]> };
  },
  tenant: { tenantId: string; tenantSlug?: string | null; current?: string | null },
  deps: {
    persist?: (tenantId: string, slug: string) => Promise<unknown>;
    log?: (msg: string) => void;
  } = {},
): Promise<string | null> {
  if (tenant.current && tenant.current.trim()) return tenant.current.trim();

  const log = deps.log ?? ((m: string) => console.warn(m));

  let sources: string[] = [];
  try {
    const ids = await client.listTalentIds(1);
    if (ids[0] === undefined) {
      log(`[source-resolver] tenant ${tenant.tenantId}: geen talenten, source onbekend`);
      return null;
    }
    sources = await client.talent.getSources(ids[0]);
  } catch (err) {
    log(
      `[source-resolver] tenant ${tenant.tenantId}: ophalen mislukt (${
        err instanceof Error ? err.message : String(err)
      })`,
    );
    return null;
  }

  const gekozen = pickOwnSource({ sources, tenantSlug: tenant.tenantSlug });
  if (!gekozen) {
    log(
      `[source-resolver] tenant ${tenant.tenantId}: geen bruikbare source in [${sources.join(', ')}]`,
    );
    return null;
  }

  // Slugs zijn niet geheim; deze regel is het enige spoor dat de configuratie
  // niet klopte, dus die hoort in het log.
  log(
    `[source-resolver] tenant ${tenant.tenantId}: ownSourceSlug stond leeg, gekozen "${gekozen}" uit [${sources.join(', ')}]`,
  );

  if (deps.persist) {
    try {
      await deps.persist(tenant.tenantId, gekozen);
    } catch (err) {
      // Vastleggen is een optimalisatie, geen voorwaarde: bij een fout wordt
      // hij de volgende keer gewoon opnieuw ontdekt.
      log(
        `[source-resolver] tenant ${tenant.tenantId}: opslaan mislukt (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }
  }

  return gekozen;
}
