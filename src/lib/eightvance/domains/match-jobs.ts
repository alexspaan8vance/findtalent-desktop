/**
 * `matchJobs` sub-client factory — talent→jobs (forward/inverse) matching.
 *   - async:  `POST /async/job/match/?talent_id=` → poll → `GET /async/job/results/`
 *   - sync:   `POST /match/job/?talent_id=` (fallback when no async scope)
 * `sources` here is a STRING list of source slugs (e.g. ["jobdigger"] or the
 * own-pool source label) — unlike talent-match which takes numeric ids.
 * Extracted verbatim from `client.ts` (behaviour-preserving split).
 */

import { VanceError } from "../errors";
import { isRecord } from "../util";
import type {
  JobMatchResult,
  MatchTaskHandle,
  PaginatedResponse,
} from "../types";
import type { VanceClientInternals } from "../internal";
import {
  buildMatchBody,
  extractMatchRows,
  MATCH_PAGE_SIZE,
  MATCH_POLL_INTERVAL_MS,
  MATCH_POLL_MAX_ATTEMPTS,
  matchAllPages,
  type MatchFilters,
} from "../client-helpers";

export function buildMatchJobs(self: VanceClientInternals) {
  return {
    async startAsync(talentId: number, sources: string[] = []): Promise<MatchTaskHandle> {
      const payload = await self.request<unknown>("/async/job/match/", {
        method: "POST",
        query: { talent_id: talentId },
        body: { sources },
        endpointKey: "/async/job/match/",
      });
      if (!isRecord(payload)) {
        throw new VanceError("/async/job/match/", 0, `unexpected: ${JSON.stringify(payload)}`);
      }
      const taskId = payload.task_id ?? payload.id;
      if (taskId === undefined || taskId === null) {
        throw new VanceError("/async/job/match/", 0, `no task_id in ${JSON.stringify(payload)}`);
      }
      return { task_id: String(taskId) };
    },

    async matchSync(
      talentId: number,
      sources: string[] = [],
      filters?: MatchFilters,
    ): Promise<JobMatchResult[]> {
      const fetchPage = async (page = 1): Promise<{ rows: JobMatchResult[]; count: number }> => {
        const payload = await self.request<unknown>("/match/job/", {
          method: "POST",
          query: { talent_id: talentId, page_size: MATCH_PAGE_SIZE, page },
          body: buildMatchBody(sources, filters),
          endpointKey: "/match/job/",
        });
        return extractMatchRows<JobMatchResult>(payload);
      };
      // Same under-delivery retry as the reverse match (a freshly-onboarded
      // talent's forward match returns 0 then 181 a moment later).
      return matchAllPages(fetchPage, (r) => r.job_id ?? r.id);
    },

    async getResults(
      taskId: string,
      talentId: number,
      page = 1,
      pageSize = 50,
    ): Promise<PaginatedResponse<JobMatchResult>> {
      const payload = await self.request<unknown>("/async/job/results/", {
        query: { task_id: taskId, talent_id: talentId, page, page_size: pageSize },
        endpointKey: "/async/job/results/",
      });
      if (Array.isArray(payload)) {
        return { count: payload.length, next: null, previous: null, results: payload as JobMatchResult[] };
      }
      if (isRecord(payload)) {
        return {
          count: typeof payload.count === "number" ? payload.count : (Array.isArray(payload.results) ? payload.results.length : 0),
          next: typeof payload.next === "string" ? payload.next : null,
          previous: typeof payload.previous === "string" ? payload.previous : null,
          results: Array.isArray(payload.results) ? (payload.results as JobMatchResult[]) : [],
        };
      }
      return { count: 0, next: null, previous: null, results: [] };
    },

    /**
     * Run the talent→jobs match for one source set and return the rows.
     *
     * ERRORS THROW — deliberately. This used to map 400/401/403/404/422 to
     * `[]` ("credential can't match this source → pretend no jobs"), which
     * made a source-level failure indistinguishable from a genuinely empty
     * feed. Verified live 2026-07-08: `/match/job/` rejected a talent's own
     * listed feed source with 401 "Found invalid sources or not enough
     * privileges" → every re-match silently "found" 0 open-market jobs, a
     * 106-job shortlist was superseded by 6 own-pool rows, and the run
     * recorded NO skip reason. The only caller (service.executeMatchRun)
     * catches PER SOURCE and records `{slug, reason}` onto the run, so
     * throwing turns a broken feed into an explainable "skipped (error)"
     * instead of an honest-looking zero.
     */
    async runToCompletion(
      talentId: number,
      sources: string[] = [],
      opts: { pollIntervalMs?: number; maxAttempts?: number; pageSize?: number; filters?: MatchFilters } = {},
    ): Promise<JobMatchResult[]> {
      const interval = opts.pollIntervalMs ?? MATCH_POLL_INTERVAL_MS;
      const maxAttempts = opts.maxAttempts ?? MATCH_POLL_MAX_ATTEMPTS;
      const pageSize = opts.pageSize ?? 50;
      // SYNC-FIRST (same reasoning as match.start): the synchronous
      // `/match/job/` endpoint returns ranked jobs in ~2s. The async job-match
      // task frequently HANGS in "processing" — the old code then polled to
      // maxAttempts and threw "did not complete in Ns", which is exactly the
      // "candidate match keeps searching forever" symptom. Prefer sync.
      void interval; void maxAttempts; void pageSize;
      return await self.matchJobs.matchSync(talentId, sources, opts.filters);
    },
  };
}
