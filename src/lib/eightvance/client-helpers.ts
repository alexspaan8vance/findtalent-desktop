/**
 * Pure, stateless helpers + constants for the 8vance client.
 *
 * Extracted verbatim from `client.ts` (behaviour-preserving split). Everything
 * here is module-level and touches no client instance state — the `VanceClient`
 * class and its `buildX` sub-client factories import back from this module.
 *
 * `seedTermsFromTitle`, `skillNameCandidates`, `MatchFilters`, `SkillCategory`
 * are part of the public surface: they are re-exported from `client.ts` so
 * existing importers of `@/lib/eightvance/client` are unaffected.
 */

import { isRecord, sleep } from "./util";

export const DEFAULT_BASE_URL = "https://app.8vance.com/public/v1";
export const DEFAULT_PROFICIENCY_ID = 25;

/**
 * Default taxonomy locale for 8vance reference-data reads.
 *
 * 8vance stores one taxonomy row per (concept x locale). The talent
 * sub-resource GETs (profile.function_name, skill_name, experience
 * function_title, education field) return the TALENT'S stored locale (often
 * German for a German talent) and do NOT accept a lang/Accept-Language param
 * (only the /resources/ reference endpoints document ?lang=; see
 * docs/8vance-api-prod.md section 29). So to render names in a consistent app
 * locale we resolve taxonomy ids to names via /resources/...?lang=<this>.
 *
 * Defaults to "en". Override with EIGHTVANCE_LANG (en|nl|de|fr|it). Read here
 * (module load) so it costs nothing per request; absence/blank falls to "en".
 */
const EIGHTVANCE_DEFAULT_LANG =
  ((process.env.EIGHTVANCE_LANG ?? "").trim().toLowerCase()) || "en";

/**
 * Resolve the ?lang= value for a reference-data read: an explicit
 * preferredLocale (e.g. an NL/DE autocomplete request) wins so the
 * locale-parameterized callers keep working; otherwise fall back to the app
 * default (English). Never hardcoded-English so NL/DE app locales still work.
 */
export function refLang(preferredLocale?: string): string {
  const p = (preferredLocale ?? "").trim().toLowerCase();
  return p || EIGHTVANCE_DEFAULT_LANG;
}

export const MAX_5XX_RETRIES = 3;
export const BACKOFF_BASE_MS = 500;
export const RATE_LIMIT_DEFAULT_PENALTY_MS = 5_000;

// Poll the async match task every 1.2s (8vance frequently finishes in <2s, so
// a tighter interval surfaces results sooner). The first status poll fires
// IMMEDIATELY (before the first sleep) in both runToCompletion loops below, so
// a sub-1.2s task returns without waiting a full interval. Attempts bumped to
// 100 so the total wall budget stays ≈ the same (100 × 1.2s = 120s ≈ 60 × 2s).
export const MATCH_POLL_INTERVAL_MS = 1_200;
export const MATCH_POLL_MAX_ATTEMPTS = 100;

/** Page size for the synchronous match endpoints (job→talent + talent→job). */
export const MATCH_PAGE_SIZE = 100;

/**
 * Optional bounded-match filters for `POST /match/job/`. Passing a `location`
 * (small radius) and/or `keywords` shrinks the ElasticSearch candidate set so a
 * match against a large open-market feed (JobDigger `OnlineVacaturesNL`,
 * `public_vacancies_*`) actually completes instead of timing out at the ~60s
 * gateway. An UNFILTERED match on such a feed processes 800k+ ES docs — it
 * times out and, verified live, can spike PROD ES to 100% CPU. Keep filters on.
 */
export interface MatchFilters {
  location?: { lat: number; lng: number; radius: number; radius_unit?: "km" | "mi" };
  keywords?: { include?: string[]; exclude?: string[] };
}

/** Build the `/match/job/` body: `sources` (required) plus any bounded filters. */
export function buildMatchBody(sources: string[], filters?: MatchFilters): Record<string, unknown> {
  const body: Record<string, unknown> = { sources };
  if (filters?.location) {
    body.location = { radius_unit: "km", ...filters.location };
  }
  const inc = filters?.keywords?.include?.filter((s) => s && s.trim());
  const exc = filters?.keywords?.exclude?.filter((s) => s && s.trim());
  if ((inc && inc.length) || (exc && exc.length)) {
    body.keywords = { include: inc ?? [], exclude: exc ?? [] };
  }
  return body;
}
/** Delay before the single under-delivery retry (see `matchWithRetry`). */
const MATCH_UNDERDELIVERY_RETRY_MS = 1_500;
/**
 * A first-page row count at/under this is treated as SUSPICIOUSLY LOW and
 * retried once — even if 8vance's own `count` agrees with it. Verified live:
 * the endpoint sometimes returns a truncated `{count:2, results:[2]}` for a job
 * that otherwise matches 733, so a count-vs-rows check alone doesn't catch it.
 * A genuinely tiny result set just pays one extra 1.5s call (rare, acceptable).
 */
const MATCH_SUSPICIOUS_LOW_ROWS = 5;

/**
 * Pull the result rows + the reported total `count` out of a match response,
 * tolerating the array / `{results}` / `{matches}` shapes 8vance uses.
 */
export function extractMatchRows<T>(payload: unknown): { rows: T[]; count: number } {
  if (Array.isArray(payload)) return { rows: payload as T[], count: payload.length };
  if (isRecord(payload)) {
    const rows = Array.isArray(payload.results)
      ? (payload.results as T[])
      : Array.isArray(payload.matches)
        ? (payload.matches as T[])
        : [];
    const count = typeof payload.count === "number" ? payload.count : rows.length;
    return { rows, count };
  }
  return { rows: [], count: 0 };
}

/**
 * Normalize reverse-match (job→talent) rows so every row carries `talent_id`.
 * The endpoint returns the talent id on `id` (the row IS the talent), NOT
 * `talent_id` — verified live: keys are [id, first_name, …, score]. Downstream
 * (hydrate) reads `talent_id`, so an un-normalized row is silently dropped and
 * the shortlist stays empty. Also tolerates `talent` (older deploy shape).
 */
export function withTalentIds<T extends { talent_id?: number | null }>(rows: T[]): T[] {
  return rows.map((r) => {
    const rr = r as T & { id?: number; talent?: number };
    return rr.talent_id != null ? rr : { ...rr, talent_id: Number(rr.id ?? rr.talent) };
  });
}

/**
 * Mitigate 8vance match-endpoint UNDER-DELIVERY. Both /match/talent/ and
 * /match/job/ intermittently return a near-empty first page — verified live: the
 * same job swings between 2 and 733, a freshly-onboarded talent returns 0 then
 * 181 a moment later, and sometimes the truncated page even carries a matching
 * low `count` (e.g. {count:2, results:[2]}). So we retry ONCE when EITHER:
 *   - the page is short of what `count` promises (count > rows), OR
 *   - the row count is suspiciously low (≤ MATCH_SUSPICIOUS_LOW_ROWS) — catches
 *     the lie-count truncation a count-vs-rows check misses.
 * Keep whichever attempt returned more rows. A genuinely full page is trusted
 * immediately; a genuinely tiny result just pays one extra call.
 */
export async function matchWithRetry<T>(
  fetchPage: (page?: number) => Promise<{ rows: T[]; count: number }>,
): Promise<T[]> {
  const first = await fetchPage();
  const expected = Math.min(first.count, MATCH_PAGE_SIZE);
  const underDelivered = first.rows.length < expected;
  const suspiciouslyLow = first.rows.length <= MATCH_SUSPICIOUS_LOW_ROWS;
  if (!underDelivered && !suspiciouslyLow) return first.rows;
  await sleep(MATCH_UNDERDELIVERY_RETRY_MS);
  const second = await fetchPage();
  return second.rows.length >= first.rows.length ? second.rows : first.rows;
}

/** Hard ceiling on pages fetched by {@link matchAllPages}, whatever the env says. */
export const MATCH_MAX_PAGES = 10;

/**
 * Pages the sync match may read, from `MATCH_SYNC_MAX_PAGES` (1..10).
 * Default 1 = the old behaviour (first page of MATCH_PAGE_SIZE only). Every
 * extra row is hydrated per talent under the 55/min bucket, while the
 * shortlist shows at most 100 cards — so paging further costs minutes of
 * rate budget and is opt-in per deploy, not on by default.
 */
export function matchSyncMaxPages(): number {
  const n = Number(process.env.MATCH_SYNC_MAX_PAGES);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MATCH_MAX_PAGES) : 1;
}

/**
 * Fetch ALL pages of a match result, not just the first. The match endpoints
 * report `count` (total) but return one page of `MATCH_PAGE_SIZE` rows; without
 * paging a job with 733 candidates silently yields 100. Page 1 goes through
 * {@link matchWithRetry} (under-delivery handling); further pages are fetched
 * with `page=N` while rows < count. NEVER follow the response `next` link — it
 * points at an internal host (talent-matching-scout-router-web). Stops on an
 * empty page, a page that adds no new rows (endpoint ignoring `page`), or
 * after `maxPages` pages (default {@link matchSyncMaxPages}, i.e. 1 unless the
 * deploy opts in). A failure on a later page keeps what we have.
 */
export async function matchAllPages<T>(
  fetchPage: (page: number) => Promise<{ rows: T[]; count: number }>,
  keyOf: (row: T) => string | number | null | undefined,
  maxPages: number = matchSyncMaxPages(),
): Promise<T[]> {
  const first = await matchWithRetry<T>((page = 1) => fetchPage(page));
  // Only page further when the first page is exactly full: a short page with a
  // higher count is the under-delivery blip, which matchWithRetry already handled.
  if (maxPages <= 1 || first.length < MATCH_PAGE_SIZE) return first;
  const limit = Math.min(maxPages, MATCH_MAX_PAGES);
  const all = [...first];
  const seen = new Set<string | number>();
  for (const r of first) {
    const k = keyOf(r);
    if (k != null) seen.add(k);
  }
  let total = Number.POSITIVE_INFINITY;
  for (let page = 2; page <= limit; page += 1) {
    let res: { rows: T[]; count: number };
    try {
      res = await fetchPage(page);
    } catch {
      break;
    }
    total = res.count;
    if (res.rows.length === 0) break;
    let added = 0;
    for (const r of res.rows) {
      const k = keyOf(r);
      if (k != null) {
        if (seen.has(k)) continue;
        seen.add(k);
      }
      all.push(r);
      added += 1;
    }
    if (added === 0 || all.length >= total || res.rows.length < MATCH_PAGE_SIZE) break;
  }
  return all;
}

// Concurrency cap for the independent sub-resource attach POSTs on job/talent
// create (skills, languages, education, job-experience). Keeps create fast
// (N parallel round-trips instead of N sequential) while staying comfortably
// under the per-bucket rate limit.
export const ATTACH_CONCURRENCY = 4;

export interface RequestOpts {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  /**
   * Raw multipart/form-data body (e.g. a file upload). When set, `body` is
   * ignored and the FormData is sent as-is — fetch adds the correct
   * `multipart/form-data; boundary=…` Content-Type, so we must NOT set our own.
   */
  formBody?: FormData;
  /** Bucket key suffix; defaults to `path`. */
  endpointKey?: string;
}

export interface MatchRunToCompletionOpts {
  pollIntervalMs?: number;
  maxAttempts?: number;
  pageSize?: number;
  /** Source SLUG strings (e.g. the pool's ownSourceSlug) — never numeric ids. */
  sources?: string[];
}

/**
 * Build a URL with query params. Skips undefined/null. Booleans serialise
 * as "true"/"false". Numbers via `String()`.
 */
export function buildUrl(
  base: string,
  path: string,
  query?: RequestOpts["query"],
): string {
  const root = base.replace(/\/$/, "");
  const url = new URL(`${root}/${path.replace(/^\//, "")}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/**
 * Detect pagination shape (gap #9):
 *   - `{count, results: [...]}` → return `results` and `next`
 *   - flat array → return as-is, no `next`
 *   - anything else → empty list, no `next`
 */
export function unwrapPaginated<T>(payload: unknown): {
  rows: T[];
  next: string | null;
} {
  if (Array.isArray(payload)) {
    return { rows: payload as T[], next: null };
  }
  if (isRecord(payload) && Array.isArray(payload.results)) {
    const next =
      typeof payload.next === "string" && payload.next.length > 0
        ? payload.next
        : null;
    return { rows: payload.results as T[], next };
  }
  return { rows: [], next: null };
}

/**
 * Clamp a job-language proficiency to the 8vance level scale (0..5, 5 = native).
 * Non-finite/missing input falls back to `fallback`. Used to expand the wizard's
 * single 1..5 proficiency onto read/write/speak levels.
 */
export function clampLevel(raw: number | undefined | null, fallback: number): number {
  const n = typeof raw === "number" ? raw : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(5, Math.round(n)));
}

/**
 * Coerce a CV "year" string (e.g. "2019") into an ISO-ish date string the
 * 8vance sub-resource date fields expect (`YYYY-01-01`). Returns undefined for
 * anything that isn't a plausible 4-digit year so we never post garbage dates.
 */
export function yearToDate(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const m = raw.trim().match(/\b(19|20)\d{2}\b/);
  return m ? `${m[0]}-01-01` : undefined;
}

/**
 * Tech tokens that must survive verbatim — naive splitting/lowercasing/length
 * filters mangle them (".NET" → "net" → fuzzy "netwerk"; "C#"/"C++" dropped as
 * <4 chars). Matched case-insensitively against raw title tokens; the value is
 * the canonical query term we feed to `/resources/skill/?q=`.
 */
const TECH_TOKEN_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\.?net$/i, ".NET"],
  [/^c#$/i, "C#"],
  [/^c\+\+$/i, "C++"],
  [/^f#$/i, "F#"],
  [/^objective-?c$/i, "Objective-C"],
  [/^node\.?js$/i, "Node.js"],
  [/^vue\.?js$/i, "Vue.js"],
  [/^next\.?js$/i, "Next.js"],
  [/^ci\/cd$/i, "CI/CD"],
];

/**
 * Generic role/seniority words that carry no skill signal — searching them
 * pollutes the suggestion buckets with noise ("senior", "medewerker", etc.).
 */
const SEED_STOPWORDS: ReadonlySet<string> = new Set([
  "and", "or", "of", "the", "for", "with", "een", "the",
  "en", "de", "het", "van", "voor", "met", "bij",
  "senior", "junior", "medior", "lead", "principal", "staff", "head",
  "manager", "medewerker", "specialist", "officer", "assistant", "intern",
  "stagiair", "trainee", "freelance", "fulltime", "parttime",
]);

/**
 * Extract searchable seed terms from a role/job title.
 *  - Splits on whitespace, slashes, commas, parens (keeps `+`, `#`, `.` so
 *    tech tokens survive).
 *  - Canonicalises known tech tokens verbatim (`.NET`, `C#`, `C++`, …).
 *  - Drops generic role/seniority stopwords.
 *  - Keeps remaining tokens of length ≥ 3 (tech tokens bypass the floor).
 *  - Dedupes case-insensitively; orders specific (longer) first, but tech
 *    tokens are surfaced first since they're the strongest hard-skill signal.
 */
export function seedTermsFromTitle(title: string): string[] {
  const rawTokens = (title ?? "")
    .split(/[\s/,()|_]+/)
    .map((w) => w.trim().replace(/^[.\-]+|[.\-]+$/g, ""))
    .filter((w) => w.length > 0);

  const tech: string[] = [];
  const plain: string[] = [];
  const seen = new Set<string>();

  for (const tok of rawTokens) {
    const lc = tok.toLowerCase();
    const canon = TECH_TOKEN_MAP.find(([re]) => re.test(tok));
    if (canon) {
      const term = canon[1];
      if (!seen.has(term.toLowerCase())) {
        seen.add(term.toLowerCase());
        tech.push(term);
      }
      continue;
    }
    if (SEED_STOPWORDS.has(lc)) continue;
    if (tok.length < 3) continue;
    if (seen.has(lc)) continue;
    seen.add(lc);
    plain.push(tok);
  }

  plain.sort((a, b) => b.length - a.length);
  return [...tech, ...plain.slice(0, 4)];
}

/** Skill suggestion bucket, derived from 8vance `extra_data`. */
export type SkillCategory = "soft" | "hard" | "knowledge";

export interface SkillExtraData {
  soft_transferrable?: boolean;
  domain_specific?: boolean;
}

/**
 * Bucket a skill from its 8vance `extra_data`:
 *  - soft     → transferable/soft skill (soft_transferrable)
 *  - hard     → domain-specific competency (domain_specific, not soft)
 *  - knowledge→ general knowledge area (neither)
 */
export function classifySkill(extra: SkillExtraData | undefined): SkillCategory {
  if (extra?.soft_transferrable) return "soft";
  if (extra?.domain_specific) return "hard";
  return "knowledge";
}

/**
 * 8vance reference lists carry one row per (concept × locale). For autocomplete
 * we want clean options: keep ONLY the requested locale, and dedupe by id AND
 * by normalized name (so the same concept doesn't appear in four languages).
 *
 * Locale filtering is STRICT when the rows carry `language_code` metadata —
 * a Dutch search never leaks German/French results. Only when the rows have
 * no `language_code` at all (filtering impossible) do we return everything.
 */
export function localeDedupe(
  rows: Array<{ id?: number | string; name?: string; language_code?: string }>,
  fallbackName: string,
  preferredLocale?: string,
  // When false, never fall back to other locales (used mid-pagination so a
  // later page's locale rows aren't pre-empted by an early all-locale page).
  allowFallback = true,
): Array<{ id: number; name: string }> {
  const locale = (preferredLocale ?? "").toLowerCase();
  const hasLocaleMeta = rows.some((r) => typeof r.language_code === "string");

  const collect = (onlyLocale: boolean): Array<{ id: number; name: string }> => {
    const out: Array<{ id: number; name: string }> = [];
    const seenId = new Set<number>();
    const seenName = new Set<string>();
    for (const r of rows) {
      if (onlyLocale) {
        const lc = r.language_code;
        if (typeof lc !== "string" || lc.toLowerCase() !== locale) continue;
      }
      if (r.id === undefined || r.id === null) continue;
      const id = Number(r.id);
      if (!Number.isFinite(id) || seenId.has(id)) continue;
      const name = String(r.name ?? fallbackName).trim();
      const nKey = name.toLowerCase();
      if (!name || seenName.has(nKey)) continue;
      seenId.add(id);
      seenName.add(nKey);
      out.push({ id, name });
    }
    return out;
  };

  // Strict locale when possible — a Dutch search stays Dutch. But if the
  // requested locale yields NOTHING (8vance has no rows in that language for
  // this query, e.g. English function titles), fall back to all locales so the
  // dropdown is never empty.
  if (locale.length > 0 && hasLocaleMeta) {
    const localed = collect(true);
    if (localed.length > 0 || !allowFallback) return localed;
  }
  return collect(false);
}

/**
 * Re-rank reference-data rows by RELEVANCE to the typed term. 8vance's
 * `/resources/*?q=` returns substring/fuzzy matches in an order that puts the
 * literal best match anywhere — so a "SQL" search surfaced "SQLite" first,
 * "Java" → "JavaScript", "engineer" → "Mining engineering". Picking row[0] (or
 * showing the API order in the wizard dropdown) then poisoned the job/talent
 * with the wrong taxonomy id and matching scored ~0.
 *
 * Score (lower = better): 0 exact (case-insensitive ==), 1 starts-with the term,
 * 2 contains the term as a whole word, 3 everything else. Tiebreak: shorter name
 * (the canonical concept — "SQL" beats "SQLite"/"SQL Server"), then original
 * order (stable). Pure string ranking; never drops rows.
 */
export function rankByRelevance<T extends { name?: string }>(rows: T[], term: string): T[] {
  const t = (term ?? "").trim().toLowerCase();
  if (!t) return rows;
  const wordRe = new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  const score = (raw: string): number => {
    const n = (raw ?? "").trim().toLowerCase();
    if (!n) return 4;
    if (n === t) return 0;
    if (n.startsWith(t)) return 1;
    if (wordRe.test(n)) return 2;
    return 3;
  };
  return rows
    .map((r, i) => ({ r, i, s: score(String(r.name ?? "")) }))
    .sort(
      (a, b) =>
        a.s - b.s ||
        String(a.r.name ?? "").length - String(b.r.name ?? "").length ||
        a.i - b.i,
    )
    .map((x) => x.r);
}

/**
 * Progressive query candidates for resolving a free-text job/role TITLE to a
 * function-name id. A real CV title is often a COMPOUND ("Piping Engineer /
 * Plant 3D Engineer") or carries a seniority prefix ("Senior Backend
 * developer") — and `/resources/function-name/?q=` matches the WHOLE string, so
 * the full title frequently returns ZERO rows (verified live: the compound
 * title → 0, but "Piping Engineer" → 3). Without a fallback the talent gets NO
 * linked function_name and is invisible to reverse (job→talent) matching.
 *
 * So we derive a short list of increasingly-generic candidates, tried in order
 * until one returns rows: full → first segment (split on / | , & " en/and ") →
 * seniority-stripped → head two tokens. Deduped, each ≥2 chars.
 */
export function functionNameCandidates(raw: string): string[] {
  const phrase = (raw ?? "").trim();
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string): void => {
    const v = (s ?? "").trim();
    if (v.length >= 2 && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  };
  add(phrase);
  // First segment, splitting on slash/pipe/comma/ampersand or " en/and/& ".
  const seg = phrase.split(/\s*[/|,&]\s*|\s+(?:en|and)\s+/i)[0] ?? phrase;
  add(seg);
  // Drop leading/standalone seniority + qualifier words.
  const stripped = seg
    .replace(
      /\b(senior|sr\.?|medior|mid[- ]?level|junior|jr\.?|lead|teamlead|team lead|principal|staff|hoofd|chief|aankomend|ervaren|allround|all[- ]?round|trainee|stagiair|aspirant)\b/gi,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
  add(stripped);
  // Head two tokens of the stripped segment (e.g. "Plant 3D Engineer" → "Plant 3D").
  const toks = stripped.split(/\s+/).filter(Boolean);
  if (toks.length > 2) add(toks.slice(0, 2).join(" "));
  return out;
}

/**
 * Trailing Dutch infinitives that turn a NOUN concept into a TASK phrase
 * ("installaties" → "installaties aanleggen"). `/resources/skill/?q=` matches
 * the WHOLE string, so the task phrase frequently returns 0 rows while the noun
 * core ("Elektrische installaties") resolves cleanly. Stripped to recover it.
 */
const SKILL_TRAILING_INFINITIVE_RE =
  /\s+(aanleggen|assembleren|monteren|demonteren|repareren|herstellen|uitvoeren|onderhouden|bedienen|installeren|configureren|programmeren|ontwerpen|analyseren|beheren|opstellen|aansturen|lassen|solderen|testen|inspecteren|kalibreren|afstellen)$/i;

/**
 * Leading "maintenance/repair" qualifier (+ optional van/aan) that prefixes the
 * real noun core: "Onderhoud elektrische apparatuur" → "elektrische apparatuur",
 * "Reparaties aan elektronica" → "elektronica".
 */
const SKILL_LEADING_TASK_RE =
  /^(onderhoud|reparaties|reparatie|installatie|montage|beheer|inspectie|reiniging)\s+(?:van\s+|aan\s+|op\s+)?/i;

/**
 * Progressive query candidates for resolving a free-text SKILL phrase to a
 * taxonomy id — the skill analogue of {@link functionNameCandidates}. A CV
 * skill is often a Dutch TASK phrase ("Elektrische installaties aanleggen",
 * "Onderhoud elektrische apparatuur") and `/resources/skill/?q=` matches the
 * whole string, so the full phrase returns ZERO rows and the skill is dropped
 * as "not recognized". We derive increasingly-generic candidates, tried in
 * order until one returns rows: full phrase → trailing-infinitive stripped (the
 * noun core) → leading-task-word stripped → head two tokens → head token.
 * Deduped, each ≥2 chars. Conservative: it only broadens the QUERY — the caller
 * keeps its relevance / nameMatchesTerm gate so a broadened candidate never
 * resolves to an unrelated skill.
 */
export function skillNameCandidates(raw: string): string[] {
  const phrase = (raw ?? "").trim();
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string): void => {
    const v = (s ?? "").trim();
    if (v.length >= 2 && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  };
  add(phrase);
  // Drop a trailing Dutch infinitive so the task phrase collapses to its noun
  // core: "Elektrische installaties aanleggen" → "Elektrische installaties".
  const noVerb = phrase.replace(SKILL_TRAILING_INFINITIVE_RE, "").trim();
  add(noVerb);
  // Drop a leading maintenance/repair qualifier (+ optional van/aan):
  // "Onderhoud elektrische apparatuur" → "elektrische apparatuur".
  const core = noVerb.replace(SKILL_LEADING_TASK_RE, "").trim();
  add(core);
  // Head one/two significant tokens of the noun core (≥2 chars each).
  const toks = core.split(/\s+/).filter((t) => t.length >= 2);
  if (toks.length > 2) add(toks.slice(0, 2).join(" "));
  if (toks.length > 1) add(toks[0]);
  return out;
}
