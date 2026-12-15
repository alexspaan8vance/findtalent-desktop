/**
 * 8vance public-API client (TypeScript port of `vance_pipeline.py`).
 *
 * Wraps native `fetch` with:
 *   - Token cache (`auth.ts`) — auto-refresh, 401 replay.
 *   - Rate limiter (`ratelimit.ts`) — 55/min per (clientId, endpointKey).
 *   - Retry policy: 401 → refresh+replay once; 429 → honour `Retry-After`
 *     + retry once (default 5s); 5xx → exp backoff 0.5/1/2s, 3 retries.
 *   - Pagination shape detection: `{count,results}` envelope OR flat array
 *     (gap #9).
 *   - Multi-tenant gate (`CompanyIdGate`) — refuses egress to
 *     non-allow-listed `company_id` (defence in depth vs prompt injection).
 *
 * Quirks ported verbatim from the Python client (see also
 * `docs/8vance-api-prod.md`, `docs/8vance-api-gaps.md`):
 *   #1 function_name int-on-write, may be string-on-read
 *   #2/#4 job-skill uses `skill`, talent-skill uses `skill_id`
 *   #4(loc) lat/lon must be strings on write
 *   #5 /resources/location/ REQUIRES a non-empty `q`
 *   #6 /match/ /search/ require `sources` body (use [] for default set)
 *   #9 pagination shape varies per endpoint
 *   #18 /feedback/ scope drift — not modelled here (caller handles)
 *
 * ---------------------------------------------------------------------------
 * MODULE LAYOUT (behaviour-preserving split of the former 2941-line god-file):
 *   - `./client-helpers` — pure, stateless helpers + constants + the public
 *     `seedTermsFromTitle` / `skillNameCandidates` / `MatchFilters` /
 *     `SkillCategory` (re-exported below so importers are unaffected).
 *   - `./domains/*`       — the `buildX` sub-client factories. Each takes the
 *     client as a structural `self` (`VanceClientInternals`, see `./internal`)
 *     and reaches the plumbing through `self.request` / `self.paginated` / etc.
 *   - this file           — the `VanceClient` class: credential detection, the
 *     CompanyIdGate, the low-level `request` / `paginated`, `resolveTaxonomyByPhrase`,
 *     `listTalentIds`, and the constructor that wires the factories in.
 */

import { getToken, invalidateToken, secretTag } from "./auth";
import {
  CompanyIdGateError,
  VanceAuthError,
  VanceError,
  VanceRateLimitError,
} from "./errors";
import { acquire, penalize } from "./ratelimit";
import type { TalentProfile } from "./types";
import { isRecord, sleep } from "./util";
import { parseSourceRows } from "./source-rows";
import { reportError } from "../observability/report";
import {
  BACKOFF_BASE_MS,
  buildUrl,
  DEFAULT_BASE_URL,
  MAX_5XX_RETRIES,
  RATE_LIMIT_DEFAULT_PENALTY_MS,
  unwrapPaginated,
  type RequestOpts,
} from "./client-helpers";
import type { VanceClientInternals } from "./internal";
import { buildResources } from "./domains/resources";
import { buildJob } from "./domains/job";
import { buildMatch } from "./domains/match";
import { buildMatchJobs } from "./domains/match-jobs";
import { buildTalent } from "./domains/talent";
import { buildFeedback } from "./domains/feedback";

// Re-export the public surface that used to be declared inline here, so every
// existing importer of `@/lib/eightvance/client` is unaffected by the split.
export {
  seedTermsFromTitle,
  skillNameCandidates,
  type MatchFilters,
  type SkillCategory,
} from "./client-helpers";

export interface VanceClientOptions {
  clientId: string;
  clientSecret: string;
  companyId: number;
  baseUrl?: string;
  /** When non-empty, only these company ids may appear in requests/responses. */
  allowedCompanyIds?: Iterable<number>;
}

/** Top-level client. */
/** Max companies / talents sampled during credential detection. */
const DETECT_MAX_COMPANIES = 50;
const DETECT_TALENT_SAMPLE = 50;

export interface DetectedCompany {
  id: number;
  name: string | null;
  /** Talent-holding source slugs (default first); job-only feeds excluded. */
  sources: string[];
  /** The source 8vance marks as this company's default, if any. */
  defaultSource?: string | null;
}

export interface DetectedContext {
  /** Set only when exactly ONE company is visible to the creds; else null. */
  companyId: number | null;
  /** Every company the creds can see (ecosystem: parent + children). */
  companies: DetectedCompany[];
  /** Sources of `companyId` (empty when ambiguous). */
  sources: string[];
}

export class VanceClient {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly companyId: number;
  private readonly clientSecret: string;
  private readonly allowedCompanyIds: ReadonlySet<number>;
  /**
   * Tenant discriminator for all cache/bucket keys (in addition to clientId).
   * The non-secret companyId when present; otherwise a non-reversible tag
   * derived from the clientSecret. NEVER the raw secret.
   */
  private readonly tenantKey: string;

  readonly resources: ReturnType<typeof buildResources>;
  readonly job: ReturnType<typeof buildJob>;
  readonly match: ReturnType<typeof buildMatch>;
  readonly matchJobs: ReturnType<typeof buildMatchJobs>;
  readonly talent: ReturnType<typeof buildTalent>;
  readonly feedback: ReturnType<typeof buildFeedback>;

  constructor(opts: VanceClientOptions) {
    if (!opts.clientId || !opts.clientSecret) {
      throw new VanceError("<init>", 0, "clientId + clientSecret are required");
    }
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.clientId = opts.clientId;
    this.clientSecret = opts.clientSecret;
    this.companyId = opts.companyId;
    const seeded = new Set<number>();
    if (opts.allowedCompanyIds) {
      for (const c of opts.allowedCompanyIds) seeded.add(c);
    }
    if (Number.isFinite(opts.companyId)) seeded.add(opts.companyId);
    this.allowedCompanyIds = seeded;
    // Prefer the non-secret companyId as the tenant discriminator; only when
    // it's absent/non-finite do we fall back to a one-way hash of the secret
    // (so two tenants that share a clientId but differ by secret still get
    // distinct cache/bucket keys). The raw secret never enters a key.
    this.tenantKey = Number.isFinite(opts.companyId)
      ? String(opts.companyId)
      : secretTag(this.clientSecret);

    // Each builder takes the client as an explicit `self` parameter (a
    // structural `VanceClientInternals` view — see ./internal). The cast
    // bridges the private→structural gap (request/paginated/gate* stay
    // `private` on the class, so the public surface is unchanged) without a
    // runtime import cycle back into the domain modules.
    const self = this as unknown as VanceClientInternals;
    this.resources = buildResources(self);
    this.job = buildJob(self);
    this.match = buildMatch(self);
    this.matchJobs = buildMatchJobs(self);
    this.talent = buildTalent(self);
    this.feedback = buildFeedback(self);
  }

  // ------------------------------------------------------------------
  // Credential detection (admin pool setup)
  // ------------------------------------------------------------------

  /**
   * Build a client suitable for DETECTING which company a credential belongs
   * to, BEFORE the company id is known. The CompanyIdGate is the company
   * allow-list; an empty/absent allow-list = no gate (see `gateCompanyId` /
   * `gateResponseShape`, both no-op when `allowedCompanyIds.size === 0`). We
   * therefore pass NO `allowedCompanyIds` and a NON-finite `companyId` so the
   * constructor seeds nothing into the allow-set and the client can read
   * whatever company the creds own. The tenantKey then falls back to a one-way
   * hash of the secret (never the raw secret) for cache/bucket scoping.
   *
   * Reuses the exact same auth + request + endpointKey plumbing as a normal
   * client — only the gate is disabled.
   */
  static forDetection(opts: {
    clientId: string;
    clientSecret: string;
    baseUrl?: string;
  }): VanceClient {
    return new VanceClient({
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      // NaN is non-finite → constructor seeds nothing into the allow-set, so
      // the gate is off and detection can read any company the creds own.
      companyId: Number.NaN,
      ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
    });
  }

  /**
   * Detect the company context for the configured credentials by making REAL
   * authed calls. Proves the creds work (any auth failure propagates as
   * `VanceAuthError`/`VanceError`) and derives:
   *
   *  - `companyId`: the numeric 8vance company id. Source of truth is the
   *    first row of `GET /talent/?page_size=1` (`company_id` on the row;
   *    `TalentProfile[extra]`). We OPTIONALLY try `GET /company/` first and use
   *    it only if it returns a sane numeric id, else fall back to the
   *    talent-derived id. `null` when the pool has zero talents (and `/company/`
   *    didn't yield one) — caller offers a manual-entry fallback for that edge.
   *  - `sources`: the real 8vance source slugs from the first talent's
   *    `GET /talent/{id}/sources/`. `[]` when there are no talents.
   *
   * MUST be called on a detection client (`VanceClient.forDetection`) — on a
   * gated client a foreign company_id in the response would throw the gate.
   */
  async detectContext(): Promise<DetectedContext> {
    // 1. Every company these creds can see. Ecosystem creds (a parent with
    //    child companies) see SEVERAL — the first row is often a child, so we
    //    never silently take row 0 (ALS-227: a parent pool got a child company instead of
    //    its own, and that child's source as "own source").
    const byId = new Map<number, { id: number; name: string | null }>();
    const addCompany = (rawId: unknown, rawName: unknown) => {
      const id = Number(rawId);
      if (!Number.isFinite(id) || id <= 0) return;
      const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : null;
      const prev = byId.get(id);
      if (!prev) byId.set(id, { id, name });
      else if (!prev.name && name) prev.name = name;
    };
    try {
      const payload = await this.request<unknown>("/company/", {
        query: { page_size: DETECT_MAX_COMPANIES },
        endpointKey: "/company/",
      });
      const single = isRecord(payload) && !Array.isArray(payload) && !("results" in payload);
      const rows = single
        ? [payload as Record<string, unknown>]
        : (unwrapPaginated<Record<string, unknown>>(payload).rows as Record<string, unknown>[]);
      for (const r of rows) {
        if (!isRecord(r)) continue;
        addCompany(r.id ?? r.company_id, r.name ?? r.company_name ?? r.title);
      }
    } catch {
      // No /company/ endpoint (or not permitted) — fall back to talent-derived.
    }

    // 2. Talent-derived company ids (every talent carries company_id): fills in
    //    when /company/ is unavailable, and keeps a talent id for the source
    //    fallback below.
    let firstTalentId: number | null = null;
    {
      const payload = await this.request<unknown>("/talent/", {
        query: { page_size: DETECT_TALENT_SAMPLE, page: 1 },
        endpointKey: "/talent/",
      });
      const { rows } = unwrapPaginated<TalentProfile>(payload);
      for (const row of rows as unknown as Record<string, unknown>[]) {
        addCompany(row.company_id, row.company_name);
        if (firstTalentId === null) {
          const tid = Number(row.id ?? row.talent_id);
          if (Number.isFinite(tid) && tid > 0) firstTalentId = tid;
        }
      }
    }

    // 3. Sources per company — canonical `GET /company/{id}/sources/`.
    const companies: DetectedCompany[] = [];
    for (const c of [...byId.values()].slice(0, DETECT_MAX_COMPANIES)) {
      let sources: string[] = [];
      let defaultSource: string | null = null;
      try {
        const payload = await this.request<unknown>(`/company/${c.id}/sources/`, {
          endpointKey: "/company/{id}/sources/",
        });
        const rows = parseSourceRows(payload).filter((r) => r.holdsTalents);
        defaultSource = rows.find((r) => r.isDefault)?.slug ?? null;
        // Default first, then 8vance's order.
        sources = [...rows.filter((r) => r.isDefault), ...rows.filter((r) => !r.isDefault)].map((r) => r.slug);
      } catch {
        // sources unavailable for this company
      }
      companies.push({ ...c, sources, defaultSource });
    }

    // Unambiguous only when exactly one company is visible.
    const companyId = companies.length === 1 ? companies[0].id : null;
    let sources = companyId !== null ? companies[0].sources : [];
    if (companyId !== null && sources.length === 0 && firstTalentId !== null) {
      try {
        sources = await this.talent.getSources(firstTalentId);
        companies[0].sources = sources;
      } catch {
        // best-effort — detection still succeeds without sources
      }
    }
    return { companyId, companies, sources };
  }

  /**
   * Suggest an own source ONLY when it is unambiguous: exactly one non-feed
   * slug for the chosen company. Otherwise null — the admin must pick (ALS-227:
   * never silently take the first).
   */
  static suggestOwnSource(sources: string[]): string | null {
    const own = (sources ?? [])
      .filter((s) => typeof s === "string" && s.trim().length > 0)
      .filter((s) => !VanceClient.FEED_SOURCE_RE.test(s));
    return own.length === 1 ? own[0] : null;
  }

  /** External-feed source slug pattern (own-pool vs open-market split). */
  static readonly FEED_SOURCE_RE = /vacatures|vacancies|jobdigger|public_|onlinevacatures|ecosystem/i;

  /**
   * Pick the most-likely "own" source slug from a detected list: the first
   * slug that does NOT look like an external feed. Falls back to the first
   * slug overall, then `null`.
   */
  static pickOwnSource(sources: string[]): string | null {
    const clean = (sources ?? []).filter((s) => typeof s === "string" && s.trim().length > 0);
    return clean.find((s) => !VanceClient.FEED_SOURCE_RE.test(s)) ?? clean[0] ?? null;
  }

  // ------------------------------------------------------------------
  // CompanyIdGate
  // ------------------------------------------------------------------

  /**
   * Throws `CompanyIdGateError` if `value` references a company outside
   * `allowedCompanyIds`. No-op when the allow-set is empty (legacy
   * callers / fully unrestricted use).
   */
  private gateCompanyId(value: unknown, path = "<pre-flight>"): void {
    if (this.allowedCompanyIds.size === 0) return;
    if (value === undefined || value === null) return;
    const n =
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
    if (!Number.isFinite(n)) return;
    if (!this.allowedCompanyIds.has(n)) {
      throw new CompanyIdGateError(n, this.allowedCompanyIds);
    }
    void path;
  }

  /**
   * Walk a response payload and throw if any `company` / `company_id`
   * field references a foreign tenant. Cheap O(n) scan, bounded depth.
   */
  private gateResponseShape(payload: unknown, path: string, depth = 0): void {
    if (this.allowedCompanyIds.size === 0) return;
    if (depth > 6 || payload === null || payload === undefined) return;
    if (Array.isArray(payload)) {
      for (const item of payload) this.gateResponseShape(item, path, depth + 1);
      return;
    }
    if (!isRecord(payload)) return;
    for (const key of ["company", "company_id"] as const) {
      if (key in payload) this.gateCompanyId(payload[key], path);
    }
    for (const v of Object.values(payload)) {
      if (typeof v === "object") this.gateResponseShape(v, path, depth + 1);
    }
  }

  // ------------------------------------------------------------------
  // Low-level request
  // ------------------------------------------------------------------

  /** One authenticated request with rate-limit + retry + gate. */
  private async request<T = unknown>(
    path: string,
    opts: RequestOpts = {},
  ): Promise<T> {
    const method = opts.method ?? "GET";
    const endpointKey = opts.endpointKey ?? path;
    // Scope the rate-limit bucket AND the token cache by a tenant discriminator
    // (the non-secret companyId) in addition to clientId. Two white-label
    // tenants can share a clientId with a different companyId/secret, so keying
    // by clientId alone would (a) let one tenant's 429 starve another and
    // (b) let one tenant's token be replayed by another. companyId is always
    // present on the request path (constructor seeds it).
    const tenantKey = this.tenantKey;
    const bucketKey = `${this.clientId}:${tenantKey}:${endpointKey}`;

    let authRetries = 1;
    let rateLimitRetries = 2;
    let netRetries = MAX_5XX_RETRIES;
    let backoffAttempt = 0;

    // Loop with bounded iterations as a paranoia stop.
    for (let i = 0; i < 16; i++) {
      await acquire(bucketKey);
      const token = await getToken(
        this.clientId,
        this.clientSecret,
        this.baseUrl,
        tenantKey,
      );
      const url = buildUrl(this.baseUrl, path, opts.query);
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      };
      const init: RequestInit = { method, headers };
      if (opts.formBody !== undefined) {
        // Multipart upload: send FormData as-is; fetch sets the multipart
        // Content-Type + boundary. Never set Content-Type ourselves here.
        init.body = opts.formBody;
      } else if (opts.body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(opts.body);
      }

      let resp: Response;
      // Bound EVERY 8vance call with an explicit timeout. Node's undici `fetch`
      // defaults to a ~300s headers/body timeout, so a connected-but-silent
      // endpoint (a busy /match/job/ feed, a slow /extended/, a hung
      // /talent/{id}/location/) would block the awaiting caller for ~5 min —
      // and with the 3× 5xx/network retry it compounds to ~20 min. During a
      // candidate match that keeps `executeMatchRun` pending so the run never
      // flips to READY/FAILED and the UI spinner hangs. An AbortController cap
      // turns a silent endpoint into a fast throw that flows through the retry/
      // VanceError path (classified per-source as `timeout`). Override via env.
      const reqTimeoutMs = Number(process.env.VANCE_REQUEST_TIMEOUT_MS) || 20_000;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), reqTimeoutMs);
      try {
        resp = await fetch(url, { ...init, signal: ac.signal });
      } catch (err) {
        if (netRetries > 0) {
          netRetries -= 1;
          await sleep(BACKOFF_BASE_MS * 2 ** backoffAttempt);
          backoffAttempt += 1;
          continue;
        }
        // Network-level failure (incl. a timeout abort) with retries exhausted —
        // report so a flaky/unreachable/slow 8vance is observable (path only,
        // never creds).
        reportError(err, { area: "eightvance.request", path });
        throw new VanceError(path, 0, String(err));
      } finally {
        clearTimeout(timer);
      }

      // 401 → refresh-once-and-replay
      if (resp.status === 401) {
        if (authRetries > 0) {
          authRetries -= 1;
          invalidateToken(this.clientId, tenantKey);
          await getToken(this.clientId, this.clientSecret, this.baseUrl, tenantKey, {
            force: true,
          });
          continue;
        }
        throw new VanceAuthError(path, 401, await safeJson(resp));
      }

      // 429 → honour Retry-After + bucket penalty
      if (resp.status === 429) {
        if (rateLimitRetries > 0) {
          rateLimitRetries -= 1;
          const ra = resp.headers.get("Retry-After");
          const parsed = ra ? Number(ra) : NaN;
          const waitMs = Number.isFinite(parsed) && parsed > 0
            ? parsed * 1_000
            : RATE_LIMIT_DEFAULT_PENALTY_MS;
          penalize(bucketKey, waitMs);
          await sleep(waitMs);
          continue;
        }
        throw new VanceRateLimitError(path, 429, await safeJson(resp));
      }

      // 5xx → exp backoff
      if (resp.status >= 500 && resp.status < 600) {
        if (netRetries > 0) {
          netRetries -= 1;
          await sleep(BACKOFF_BASE_MS * 2 ** backoffAttempt);
          backoffAttempt += 1;
          continue;
        }
        throw new VanceError(path, resp.status, await safeJson(resp));
      }

      const payload = await safeJson(resp);

      if (resp.status >= 400) {
        throw new VanceError(path, resp.status, payload);
      }

      this.gateResponseShape(payload, path);
      return payload as T;
    }

    throw new VanceError(path, 0, "request retry loop exhausted");
  }

  /**
   * Walk a paginated endpoint. Handles both `{count, next, results}` and
   * flat-array shapes (gap #9). Stops at `maxPages` (default 100).
   */
  private async paginated<T>(
    path: string,
    opts: {
      query?: RequestOpts["query"];
      pageSize?: number;
      maxPages?: number;
      endpointKey?: string;
    } = {},
  ): Promise<T[]> {
    const pageSize = opts.pageSize ?? 100;
    const maxPages = opts.maxPages ?? 100;
    const out: T[] = [];
    let page = 1;
    while (page <= maxPages) {
      const query = { ...(opts.query ?? {}), page_size: pageSize, page };
      const payload = await this.request<unknown>(path, {
        query,
        endpointKey: opts.endpointKey,
      });
      const { rows, next } = unwrapPaginated<T>(payload);
      out.push(...rows);
      if (Array.isArray(payload)) return out; // flat array → done
      if (!next) return out;
      page += 1;
    }
    return out;
  }

  /**
   * Shared `?q=`-search resolver for `phrase`-keyed reference endpoints
   * (education-degree / education-type). Exact phrase (ci) wins, then a
   * startsWith either-way, then the first row. Best-effort: any failure → null.
   */
  private async resolveTaxonomyByPhrase(
    path: string,
    phrase: string,
    lang: string,
  ): Promise<{ id: number; phrase: string } | null> {
    const q = (phrase ?? "").trim();
    if (!q) return null;
    try {
      const payload = await this.request<unknown>(path, {
        query: { q, lang },
        endpointKey: path,
      });
      const rows: Array<Record<string, unknown>> = Array.isArray(payload)
        ? (payload as Array<Record<string, unknown>>)
        : Array.isArray((payload as { results?: unknown })?.results)
          ? ((payload as { results: Array<Record<string, unknown>> }).results)
          : [];
      const clean = rows
        .map((r) => ({ id: Number(r.id), phrase: String(r.phrase ?? r.name ?? "").trim() }))
        .filter((r) => Number.isFinite(r.id) && r.id > 0 && r.phrase.length > 0);
      if (clean.length === 0) return null;
      const ql = q.toLowerCase();
      const exact = clean.find((r) => r.phrase.toLowerCase() === ql);
      if (exact) return exact;
      const prefix = clean.find(
        (r) => r.phrase.toLowerCase().startsWith(ql) || ql.startsWith(r.phrase.toLowerCase()),
      );
      return prefix ?? clean[0];
    } catch {
      return null;
    }
  }

  /**
   * Page `/talent/` and return up to `limit` talent ids from the pool.
   * Used by the local skill-overlap fallback ranker when the native
   * matcher is unavailable.
   */
  async listTalentIds(limit: number): Promise<number[]> {
    const out: number[] = [];
    const pageSize = Math.min(50, Math.max(1, limit));
    let page = 1;
    while (out.length < limit && page <= 100) {
      const payload = await this.request<unknown>("/talent/", {
        query: { page_size: pageSize, page },
        endpointKey: "/talent/",
      });
      const rows = Array.isArray(payload)
        ? payload
        : isRecord(payload) && Array.isArray(payload.results)
          ? payload.results
          : [];
      if (rows.length === 0) break;
      for (const r of rows) {
        if (isRecord(r) && typeof r.id === "number") out.push(r.id);
        if (out.length >= limit) break;
      }
      const hasNext = isRecord(payload) && typeof payload.next === "string";
      if (!hasNext) break;
      page += 1;
    }
    return out;
  }
}

/** Parse a Response body as JSON, falling back to text or null. */
async function safeJson(resp: Response): Promise<unknown> {
  const ctype = resp.headers.get("content-type") ?? "";
  try {
    if (ctype.includes("application/json")) return await resp.json();
    const text = await resp.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch {
    return null;
  }
}
