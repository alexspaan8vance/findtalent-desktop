/**
 * `resources` sub-client factory — 8vance reference-data reads / resolvers.
 * Extracted verbatim from `client.ts` (behaviour-preserving split); `self` is
 * the low-level `VanceClient` plumbing, typed structurally to avoid a cycle.
 */

import type { LocationResult, ReferenceItem, TalentRoleFieldOfWork } from "../types";
import type { VanceClientInternals } from "../internal";
import {
  classifySkill,
  functionNameCandidates,
  localeDedupe,
  rankByRelevance,
  refLang,
  seedTermsFromTitle,
  skillNameCandidates,
  unwrapPaginated,
  type SkillCategory,
  type SkillExtraData,
} from "../client-helpers";

export function buildResources(self: VanceClientInternals) {
  return {
    /** Batch-resolve skill names → ids via `/resources/skill/?q=`. */
    async resolveSkills(
      names: string[],
    ): Promise<Array<{ name: string; id: number }>> {
      const seen = new Set<number>();
      const out: Array<{ name: string; id: number }> = [];
      for (const raw of names ?? []) {
        const q = (raw ?? "").trim();
        if (!q) continue;
        // Try progressively-generic candidates (full phrase → noun core →
        // head tokens) until one returns rows: a Dutch TASK phrase like
        // "Elektrische installaties aanleggen" matches 0 rows for the whole
        // string, which would silently drop the skill. Mirrors
        // resolveFunctionName — stop at the first candidate that returns rows.
        for (const candidate of skillNameCandidates(q)) {
          const payload = await self.request<unknown>("/resources/skill/", {
            // NO lang filter: this resolves a typed/CV skill NAME -> id, and the
            // term can be in any language (a Dutch CV says "Lassen", a German one
            // "Schweißen"). Forcing lang=en made non-English terms resolve to 0
            // rows -> "no skills from the parser". The returned `name` is the
            // input `q` anyway, and the taxonomy id is locale-agnostic, so we
            // match across all locales and take the first hit.
            query: { q: candidate, page_size: 3 },
            endpointKey: "/resources/skill/",
          });
          const { rows } = unwrapPaginated<{ id?: number | string; name?: string }>(payload);
          if (rows.length === 0) continue;
          // Pick the most RELEVANT row, not the API's first — "SQL" must resolve
          // to SQL, not SQLite (rankByRelevance prefers exact/whole-word + the
          // shorter canonical name). Rank against the CANDIDATE actually queried.
          const first = rankByRelevance(rows, candidate)[0];
          if (first && first.id !== undefined && first.id !== null) {
            const id = Number(first.id);
            if (Number.isFinite(id) && !seen.has(id)) {
              seen.add(id);
              out.push({ name: q, id });
            }
          }
          break;
        }
      }
      return out;
    },

    /**
     * Reverse-resolve skill taxonomy IDS → names via `/resources/skill/`.
     *
     * Talent-skill rows occasionally arrive without a `skill_name`, which would
     * otherwise leak as a raw `skill_<id>` label in the anonymized UI. We look
     * each id up against the skill reference data and read its name back.
     *
     * Defensive by design: `/resources/skill/` is primarily a `?q=` (name)
     * search, so we pass the id as the `id` filter and ONLY accept a row whose
     * own id matches exactly (no name-search false positives). Any id that
     * doesn't resolve is simply omitted from the result map — the caller falls
     * back to a generic label, never to the raw id. Never throws per-id (a
     * lookup failure for one id must not sink the batch).
     */
    async resolveSkillNamesByIds(
      ids: number[],
    ): Promise<Map<number, string>> {
      const out = new Map<number, string>();
      const unique = Array.from(
        new Set((ids ?? []).filter((id) => Number.isFinite(id) && id > 0)),
      );
      for (const id of unique) {
        try {
          const payload = await self.request<unknown>("/resources/skill/", {
            // ?lang=en (default) so a reverse-resolved skill_name comes back in
            // the app locale, not the talent's stored (e.g. German) locale.
            query: { id, page_size: 5, lang: refLang() },
            endpointKey: "/resources/skill/",
          });
          const { rows } = unwrapPaginated<{ id?: number | string; name?: string }>(
            payload,
          );
          // Accept ONLY an exact-id match so a non-filtering backend (which
          // would echo an unrelated default page) can't mislabel the skill.
          const match = rows.find((r) => Number(r?.id) === id);
          const name =
            match && typeof match.name === "string" && match.name.trim()
              ? match.name.trim()
              : null;
          if (name) out.set(id, name);
        } catch {
          // Per-id best-effort: skip on failure, caller uses generic fallback.
        }
      }
      return out;
    },

    /** `/resources/function-name/?q=` — int id on write side (quirk #1). */
    async resolveFunctionName(q: string): Promise<{ id: number; name: string } | null> {
      const phrase = (q ?? "").trim();
      if (!phrase) return null;
      // Try progressively-generic candidates (full title → first segment →
      // seniority-stripped → head tokens): a compound/seniority-prefixed CV
      // title often returns ZERO rows for the whole string, which would leave
      // the talent without a function_name and INVISIBLE to reverse matching.
      for (const candidate of functionNameCandidates(phrase)) {
        const payload = await self.request<unknown>("/resources/function-name/", {
          // No lang filter: resolve the typed term in ANY language (id is
          // locale-agnostic). Forcing en breaks non-English function titles.
          query: { q: candidate, page_size: 5 },
          endpointKey: "/resources/function-name/",
        });
        const { rows } = unwrapPaginated<{ id?: number | string; name?: string }>(payload);
        if (rows.length === 0) continue;
        // Most-relevant row, not the API's first — "Backend developer" must
        // resolve to that, not "Mining engineering" for an "engineer" search.
        const first = rankByRelevance(rows, candidate)[0];
        if (!first || first.id === undefined || first.id === null) continue;
        const id = Number(first.id);
        if (!Number.isFinite(id)) continue;
        return { id, name: String(first.name ?? candidate) };
      }
      return null;
    },

    /**
     * `/resources/role-field-of-work/?q=` — the 2D counterpart of
     * {@link resolveFunctionName}.
     *
     * Three things make it unlike the 1D lookup. It is an AI classifier, so it
     * is slow (allow ~60s) and rate-limited. It answers on 1D tenants too, so a
     * successful call says nothing about which taxonomy a company runs. And it
     * returns no scores — only a ranked list, best first, whose tail is noise;
     * hence the caps.
     *
     * Returns the payload shape the functional-area endpoint expects, or null
     * when the classifier gave nothing usable.
     */
    async resolveRoleFieldOfWork(
      q: string,
      opts: { maxRoles?: number; maxFields?: number } = {},
    ): Promise<TalentRoleFieldOfWork | null> {
      const phrase = (q ?? "").trim();
      if (!phrase) return null;
      const maxRoles = opts.maxRoles ?? 3;
      const maxFields = opts.maxFields ?? 2;
      let payload: unknown;
      try {
        payload = await self.request<unknown>("/resources/role-field-of-work/", {
          query: { q: phrase },
          endpointKey: "/resources/role-field-of-work/",
        });
      } catch {
        // Non-fatal: a talent without the 2D axis still onboards.
        return null;
      }
      const body = (payload ?? {}) as {
        roles?: { role_id?: number }[];
        fields_of_work?: { field_of_work_id?: number }[];
      };
      const roleIds = (body.roles ?? [])
        .map((r) => Number(r?.role_id))
        .filter((n) => Number.isFinite(n))
        .slice(0, maxRoles);
      const fieldIds = (body.fields_of_work ?? [])
        .map((f) => Number(f?.field_of_work_id))
        .filter((n) => Number.isFinite(n))
        .slice(0, maxFields);
      if (roleIds.length === 0 || fieldIds.length === 0) return null;
      return {
        classifier_input: phrase,
        role_ids: roleIds,
        field_of_work_ids: fieldIds,
        top_field_of_work_id: fieldIds[0],
        specialisation_by_fow_ids: {},
      };
    },

    /** Multi-row search variant of {@link resolveFunctionName} for autocomplete UIs. */
    async searchFunctionNames(
      q: string,
      limit = 10,
      preferredLocale?: string,
    ): Promise<Array<{ id: number; name: string }>> {
      const phrase = (q ?? "").trim();
      if (!phrase) return [];
      // Fetch the max page so locale-filtering + name-dedupe still leaves
      // enough to fill `limit` (8vance returns one row per title × locale).
      const payload = await self.request<unknown>("/resources/function-name/", {
        // No API lang filter — localeDedupe(preferredLocale) below prefers the
        // locale with a fallback; sending lang= would defeat that fallback.
        query: { q: phrase, page_size: 25 },
        endpointKey: "/resources/function-name/",
      });
      const { rows } = unwrapPaginated<{
        id?: number | string;
        name?: string;
        language_code?: string;
      }>(payload);
      // Locale-dedupe, then relevance-rank so the autocomplete dropdown shows
      // the literal best match first (exact > prefix > whole-word > rest).
      return rankByRelevance(
        localeDedupe(rows, phrase, preferredLocale),
        phrase,
      ).slice(0, Math.max(limit, 1));
    },

    /** `/resources/location/?q=` (quirk #5: q REQUIRED, empty → 400). */
    async resolveLocation(q: string): Promise<LocationResult | null> {
      const phrase = (q ?? "").trim();
      if (!phrase) return null;
      const payload = await self.request<unknown>("/resources/location/", {
        query: { q: phrase, page_size: 10 },
        endpointKey: "/resources/location/",
      });
      const { rows } = unwrapPaginated<LocationResult>(payload);
      return rows[0] ?? null;
    },

    /** Multi-row search variant of {@link resolveLocation} for autocomplete UIs. */
    async searchLocations(q: string, limit = 10): Promise<LocationResult[]> {
      const phrase = (q ?? "").trim();
      if (!phrase) return [];
      const payload = await self.request<unknown>("/resources/location/", {
        query: { q: phrase, page_size: Math.min(Math.max(limit, 1), 25) },
        endpointKey: "/resources/location/",
      });
      const { rows } = unwrapPaginated<LocationResult>(payload);
      return rows;
    },

    /**
     * Multi-row skill search for autocomplete. With an empty `q` it returns
     * a default list of platform skills (suggestions shown on focus before
     * the user types).
     *
     * 8vance returns one row per (skill × locale), so to reliably surface
     * `limit` options IN the requested language we page through several
     * pages (page_size 25) and locale-filter + name-dedupe across all of
     * them. Strictly the requested locale — no other-language leakage.
     */
    async searchSkills(
      q: string,
      limit = 10,
      preferredLocale?: string,
    ): Promise<Array<{ id: number; name: string }>> {
      const phrase = (q ?? "").trim();
      const target = Math.max(limit, 1);
      const maxPages = 4;
      const acc: Array<{
        id?: number | string;
        name?: string;
        language_code?: string;
      }> = [];
      let result: Array<{ id: number; name: string }> = [];
      for (let page = 1; page <= maxPages; page += 1) {
        // NO API `lang` filter: it returns one row per (concept × locale) and
        // `localeDedupe(preferredLocale)` below picks the preferred locale WITH
        // a fallback to other locales. Sending lang= filters at the API and
        // defeats that fallback — a term in another language (a Dutch CV skill
        // while the UI locale is en) then resolves to 0 rows → "no skills from
        // the parser". Match all locales here, prefer client-side.
        const query: Record<string, string | number> = {
          page_size: 25,
          page,
        };
        if (phrase) query.q = phrase;
        const payload = await self.request<unknown>("/resources/skill/", {
          query,
          endpointKey: "/resources/skill/",
        });
        const { rows, next } = unwrapPaginated<{
          id?: number | string;
          name?: string;
          language_code?: string;
        }>(payload);
        acc.push(...rows);
        // Strict locale while paging: don't let an early all-locale page
        // pre-empt locale rows that may appear on a later page.
        result = localeDedupe(acc, phrase, preferredLocale, false);
        // Stop once we have enough clean options or 8vance has no more pages.
        if (result.length >= target || !next || Array.isArray(payload)) break;
      }
      // Only after exhausting pages do we fall back to other locales (so the
      // dropdown is never empty when the requested locale has no rows).
      if (result.length === 0) {
        result = localeDedupe(acc, phrase, preferredLocale, true);
      }
      // Relevance-rank so the dropdown's first option is the literal best match
      // ("SQL" before "SQLite", "Java" before "JavaScript") — the user picks
      // the top option, which then drives the job's skill taxonomy id.
      return rankByRelevance(result, phrase).slice(0, target);
    },

    /**
     * Role-relevant skill suggestions, grouped into soft / hard / knowledge
     * buckets for a clickable tile grid. Seeds the search from the role
     * being created (cascade: full title → cleaned seed terms → generic
     * platform list) and fills up to `perBucket` per group in the requested
     * locale (strict, name-deduped).
     *
     * Options:
     *  - `category`  — when set, only that bucket is filled (the other two
     *    are returned empty). Used by the per-category "+ 5 more" button so a
     *    single category can be extended without re-fetching the others.
     *  - `exclude`   — skill ids already shown/added. They are skipped so a
     *    "load more" request returns the NEXT distinct batch (no repeats).
     *
     * Cost: cascades candidate terms × paginates `/resources/skill/`. To stay
     * well under the 55/min bucket we (a) cap the candidate list, (b) bound
     * the total page count via MAX_TOTAL_PAGES, and (c) stop a term as soon
     * as the target bucket(s) are full — so the common "initial 5/bucket"
     * case resolves in ~1-3 calls. Each call uses a large page_size (100) so
     * a single request reaches deep into a term's ranking; that gives the
     * per-category "+5 more" (which carries a growing `exclude` set) a wide
     * distinct-result pool to draw from for several rounds — plus a set of
     * category-appropriate generic broadener terms appended only on load-more
     * — without increasing the request count.
     */
    async suggestSkills(
      seed: string,
      preferredLocale?: string,
      perBucket = 5,
      opts: {
        category?: SkillCategory;
        exclude?: Iterable<number>;
      } = {},
    ): Promise<Record<SkillCategory, Array<{ id: number; name: string }>>> {
      const locale = (preferredLocale ?? "").toLowerCase();
      const base = (seed ?? "").trim();
      // Tokenise the role/title into meaningful, searchable terms. The old
      // tokenizer split on whitespace/slash only and truncated to an 8-char
      // prefix, which mangled tech terms: ".Net" → "net" fuzzy-matched
      // "netwerk", "C#"/"C++" were dropped (<4 chars), and the prefix slice
      // turned "JavaScript" into "javascri". {@link seedTermsFromTitle}
      // preserves known tech tokens verbatim, keeps short abbreviations,
      // strips generic role stopwords, and never blind-truncates.
      const words = seedTermsFromTitle(base);

      const candidates: string[] = [];
      const pushTerm = (c: string) => {
        const term = c.trim();
        if (term.length >= 2 && !candidates.includes(term)) candidates.push(term);
      };
      // Full title first (most specific), then the cleaned terms.
      if (base.length >= 2) pushTerm(base);
      for (const w of words) pushTerm(w);
      // Cap the keyword terms, but ALWAYS end with the generic platform list
      // ("") — that's where soft/transversal skills live, so it must never be
      // sliced off (otherwise soft buckets come back near-empty).
      const MAX_KEYWORD_TERMS = 4;
      // Category-appropriate generic broadeners. The few title-derived
      // keyword terms overlap heavily (the role title and its sub-tokens
      // surface nearly the same top-ranked rows), so after a couple of
      // "+5 more" rounds the growing `exclude` set covers everything those
      // terms reach and the bucket runs dry. These extra generic terms open
      // a much wider distinct-result pool per bucket, keeping "+5 more"
      // productive for several rounds before genuine taxonomy exhaustion.
      // Only appended for "load more" (a single category with an exclude
      // set) so the cheap initial full-grid fetch is unaffected.
      const BROADEN_TERMS: Record<SkillCategory, string[]> = {
        soft: ["communicatie", "samenwerken", "leiderschap", "communication", "teamwork"],
        hard: ["software", "techniek", "analyse", "ontwikkeling", "engineering"],
        knowledge: ["management", "kennis", "proces", "wet", "knowledge"],
      };
      // After the title-derived keyword terms, always append the generic
      // broadeners so the grid still surfaces common soft/transversal and
      // cross-domain skills a specific job title never fuzzy-matches. This
      // REPLACES a former q-less "" catch-all term: `/resources/skill/` now
      // HARD-REQUIRES `q` and returns 400 ("q: This query parameter is
      // required.") without it — the empty term made every suggestSkills call
      // throw, so the whole grid came back empty. For a single-category
      // "load more" only that category's broadeners are needed; the initial
      // full grid pulls broadeners for all three buckets.
      const genericTerms = opts.category
        ? BROADEN_TERMS[opts.category]
        : [...BROADEN_TERMS.soft, ...BROADEN_TERMS.hard, ...BROADEN_TERMS.knowledge];
      const cascade = [...candidates.slice(0, MAX_KEYWORD_TERMS)];
      for (const t of genericTerms) {
        if (!cascade.includes(t)) cascade.push(t);
      }

      const wantCats: SkillCategory[] = opts.category
        ? [opts.category]
        : ["soft", "hard", "knowledge"];
      const wantSet = new Set<SkillCategory>(wantCats);

      const buckets: Record<SkillCategory, Array<{ id: number; name: string }>> = {
        soft: [],
        hard: [],
        knowledge: [],
      };
      const seenName = new Set<string>();
      const seenId = new Set<number>();
      // Pre-seed the exclude set so already-shown/added skills never reappear.
      for (const ex of opts.exclude ?? []) {
        const n = Number(ex);
        if (Number.isFinite(n)) seenId.add(n);
      }
      // "Full" = every WANTED bucket has reached perBucket. With a category
      // filter this is just that one bucket, which lets us stop far sooner.
      const full = () => wantCats.every((c) => buckets[c].length >= perBucket);
      // Global page budget so a profession with genuinely sparse rows in a
      // bucket (e.g. few domain-specific "hard" skills) can't page forever —
      // we return what the data has and let the UI's "+5 more" top it up.
      let totalPages = 0;
      // "Load more" (a single category + an exclude set) needs to reach the
      // rows BEYOND the first batch, which are deeper in the list, so give
      // that case a bigger budget. The initial full-grid fetch stays cheap.
      const isLoadMore = Boolean(opts.category) && (opts.exclude ? Array.from(opts.exclude).length > 0 : false);
      const MAX_TOTAL_PAGES = isLoadMore ? 24 : 12;
      for (const term of cascade) {
        if (full() || totalPages >= MAX_TOTAL_PAGES) break;
        // The generic list ("") is the main source of soft/transversal
        // skills and they're spread out, so page deeper there; keyword terms
        // converge fast. full() still short-circuits the common (full) case
        // to ~1-3 calls, so this only costs more when buckets are actually
        // under-filled — exactly when the extra rows are needed.
        const maxPagesForTerm = term === "" ? (isLoadMore ? 16 : 6) : 4;
        for (let page = 1; page <= maxPagesForTerm; page += 1) {
          if (totalPages >= MAX_TOTAL_PAGES) break;
          totalPages += 1;
          const query: Record<string, string | number> = {
            // A large page is the cheapest way to give "+5 more" headroom:
            // it surfaces ~4x more distinct rows per term per request, so the
            // growing `exclude` set has far more candidates to draw the next
            // batch from before a term genuinely runs dry — WITHOUT adding
            // any extra round-trips (request count is still bounded by
            // MAX_TOTAL_PAGES, so the 55/min bucket footprint is unchanged).
            page_size: 100,
            page,
            lang: refLang(preferredLocale),
          };
          if (term) query.q = term;
          const payload = await self.request<unknown>("/resources/skill/", {
            query,
            endpointKey: "/resources/skill/",
          });
          const { rows, next } = unwrapPaginated<{
            id?: number | string;
            name?: string;
            language_code?: string;
            extra_data?: SkillExtraData;
          }>(payload);
          for (const r of rows) {
            if (locale) {
              const lc = r.language_code;
              if (typeof lc === "string" && lc.toLowerCase() !== locale) continue;
            }
            if (r.id === undefined || r.id === null) continue;
            const id = Number(r.id);
            if (!Number.isFinite(id) || seenId.has(id)) continue;
            const name = String(r.name ?? "").trim();
            const nKey = name.toLowerCase();
            if (!name || seenName.has(nKey)) continue;
            const cat = classifySkill(r.extra_data);
            // Skip buckets we don't want (category filter) or that are full.
            if (!wantSet.has(cat) || buckets[cat].length >= perBucket) continue;
            seenId.add(id);
            seenName.add(nKey);
            buckets[cat].push({ id, name });
          }
          if (full() || !next || Array.isArray(payload)) break;
        }
      }
      return buckets;
    },

    listFunctionLevels(): Promise<ReferenceItem[]> {
      return self.paginated<ReferenceItem>("/resources/function-level/");
    },

    listEducationDegrees(): Promise<ReferenceItem[]> {
      return self.paginated<ReferenceItem>("/resources/education-degree/");
    },

    listLanguages(): Promise<ReferenceItem[]> {
      return self.paginated<ReferenceItem>("/resources/language/");
    },

    /**
     * Resolve a language NAME → taxonomy id via the language reference list.
     * `/resources/language/` has no `?q=` search on the write side, so we page
     * the full (small, ~200-row) list once and match case-insensitively:
     * exact first, then a prefix fallback ("Dutch" → "Dutch (Netherlands)").
     * Returns null when nothing matches — the caller degrades gracefully.
     */
    async resolveLanguage(name: string): Promise<{ id: number; name: string } | null> {
      const q = (name ?? "").trim().toLowerCase();
      if (!q) return null;
      // Call the paginated endpoint directly (not `self.resources.listLanguages`)
      // to avoid a circular type reference into buildResources' own return type.
      const rows = await self.paginated<ReferenceItem>("/resources/language/");
      const clean = rows
        .map((r) => ({ id: Number(r.id), name: String(r.name ?? "").trim() }))
        .filter((r) => Number.isFinite(r.id) && r.id > 0 && r.name.length > 0);
      const exact = clean.find((r) => r.name.toLowerCase() === q);
      if (exact) return exact;
      const prefix = clean.find(
        (r) => r.name.toLowerCase().startsWith(q) || q.startsWith(r.name.toLowerCase()),
      );
      return prefix ?? null;
    },

    /**
     * Resolve a free-text degree label ("HBO Bachelor", "MBO 4", "BSc") → an
     * `/resources/education-degree/` taxonomy id. Unlike languages, this
     * endpoint supports `?q=` search. Match: exact phrase (ci) → startsWith →
     * first result. Returns null when nothing matches (caller degrades).
     * VERIFIED live: sending the resolved id as `degree_id` on the education
     * POST persists (the nested `degree` object 500s; PATCH is 403 for
     * client_credentials — so degree can ONLY be set at create time via id).
     */
    async resolveEducationDegree(
      phrase: string,
      lang = "nl",
    ): Promise<{ id: number; phrase: string } | null> {
      return self.resolveTaxonomyByPhrase("/resources/education-degree/", phrase, lang);
    },

    /**
     * Resolve a field-of-study label ("Informatica", "Electrical engineering")
     * → an `/resources/education-type/` taxonomy id, sent as `education_type_id`
     * on the education POST (persists live; the free-text `education_type` is
     * read-only and returns "None").
     */
    async resolveEducationType(
      phrase: string,
      lang = "nl",
    ): Promise<{ id: number; phrase: string } | null> {
      return self.resolveTaxonomyByPhrase("/resources/education-type/", phrase, lang);
    },
  };
}
