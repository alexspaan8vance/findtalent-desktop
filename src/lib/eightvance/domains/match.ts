/**
 * `match` sub-client factory — job→talent (reverse) matching.
 * Extracted verbatim from `client.ts` (behaviour-preserving split).
 */

import { VanceError } from "../errors";
import { isRecord } from "../util";
import { sleep } from "../util";
import type {
  MatchResult,
  MatchStatus,
  MatchTaskHandle,
  PaginatedResponse,
} from "../types";
import type { VanceClientInternals } from "../internal";
import {
  extractMatchRows,
  MATCH_PAGE_SIZE,
  MATCH_POLL_INTERVAL_MS,
  MATCH_POLL_MAX_ATTEMPTS,
  matchAllPages,
  withTalentIds,
  type MatchRunToCompletionOpts,
} from "../client-helpers";

export function buildMatch(self: VanceClientInternals) {
  return {
    /**
     * `POST /async/talent/match/?job_id=<id>` body `{sources: []}`.
     * Gap #6: `sources` is required; `[]` = "no filter, let backend
     * pick default source set".
     */
    async startAsync(
      jobId: number,
      // `sources` are SOURCE SLUG STRINGS (e.g. "instituut_voor_twijfelachtig_advies"),
      // NOT numeric ids and NOT empty. VERIFIED live: `{"sources":[]}` and numeric
      // ids both 401 "Found invalid sources or not enough privileges"; the own-source
      // SLUG returns 200 + talents. Pass the pool's ownSourceSlug.
      sources: string[] = [],
    ): Promise<MatchTaskHandle> {
      const payload = await self.request<unknown>("/async/talent/match/", {
        method: "POST",
        query: { job_id: jobId },
        body: { sources },
        endpointKey: "/async/talent/match/",
      });
      if (!isRecord(payload)) {
        throw new VanceError("/async/talent/match/", 0, `unexpected: ${JSON.stringify(payload)}`);
      }
      const taskId = payload.task_id ?? payload.id;
      if (taskId === undefined || taskId === null) {
        throw new VanceError("/async/talent/match/", 0, `no task_id in ${JSON.stringify(payload)}`);
      }
      return { task_id: String(taskId) };
    },

    /**
     * `POST /match/talent/?job_id=<id>` body `{sources: [<slug>]}` —
     * synchronous match. Returns the result rows inline (no task). This is the
     * working path for IVTA/BCC (their creds HAVE match scope; the async API
     * just isn't granted), and returns 200 with real 8vance match scores when
     * passed the pool's own-source slug.
     */
    async matchSync(
      jobId: number,
      // `sources` are SOURCE SLUG STRINGS (e.g. "instituut_voor_twijfelachtig_advies"),
      // NOT numeric ids and NOT empty. VERIFIED live: `{"sources":[]}` and numeric
      // ids both 401 "Found invalid sources or not enough privileges"; the own-source
      // SLUG returns 200 + talents. Pass the pool's ownSourceSlug.
      sources: string[] = [],
    ): Promise<MatchResult[]> {
      const fetchPage = async (page = 1): Promise<{ rows: MatchResult[]; count: number }> => {
        const payload = await self.request<unknown>("/match/talent/", {
          method: "POST",
          // Without page_size the API returns a small default page; request a
          // full window so the shortlist gets a useful candidate set (deduped +
          // capped downstream at SHORTLIST_CAP). 8vance returned 733 total for a
          // real IVTA job, so 100 is a sensible ceiling on rows we hydrate.
          query: { job_id: jobId, page_size: MATCH_PAGE_SIZE, page },
          body: { sources },
          endpointKey: "/match/talent/",
        });
        const { rows, count } = extractMatchRows<MatchResult>(payload);
        // CRITICAL: reverse-match rows carry the talent id on `id`, not
        // `talent_id` — normalize or hydrate drops every row (see withTalentIds).
        return { rows: withTalentIds(rows), count };
      };
      // UNDER-DELIVERY RETRY: 8vance's reverse-match intermittently returns a
      // near-empty page (e.g. 2 rows) while reporting count=733 — verified live:
      // the same job swings between 2 and 733. When the page is short of what
      // `count` promises, retry once after a short delay to ride out the blip.
      return matchAllPages(fetchPage, (r) => r.talent_id);
    },

    /**
     * Start matching with graceful degradation: try the async task API,
     * and on a 403 (credential without async scope) fall back to the
     * synchronous endpoint, returning the results inline.
     */
    async start(
      jobId: number,
      // `sources` are SOURCE SLUG STRINGS (e.g. "instituut_voor_twijfelachtig_advies"),
      // NOT numeric ids and NOT empty. VERIFIED live: `{"sources":[]}` and numeric
      // ids both 401 "Found invalid sources or not enough privileges"; the own-source
      // SLUG returns 200 + talents. Pass the pool's ownSourceSlug.
      sources: string[] = [],
    ): Promise<
      | { mode: "async"; taskId: string }
      | { mode: "sync"; results: MatchResult[] }
      | { mode: "fallback" }
    > {
      // SYNC-FIRST. The synchronous `/match/talent/` endpoint returns the full
      // ranked result set in ~2s and is reliable. The async task API, when the
      // credential DOES have async scope, frequently HANGS in "processing"
      // forever (no completion, no failure) — which left projects stuck
      // "matching" with 0 results indefinitely, even though the sync match
      // would have returned hundreds of talents in ~2s (verified live on IVTA:
      // sync → 200 + 733 talents in 1.8s while the async task never settled).
      // So sync is the primary path; we no longer wait on the async task.
      try {
        const results = await self.match.matchSync(jobId, sources);
        return { mode: "sync", results };
      } catch (err) {
        // Sync rejected (a pool whose ownSourceSlug is missing/wrong, or a
        // genuinely scope-less credential) → degrade to the local ranker so
        // the project gets a clearly-tagged 'fallback' shortlist instead of a
        // dead "Match task failed". Any non-auth error is surfaced loudly.
        if (
          err instanceof VanceError &&
          [401, 403, 404, 422, 400].includes(err.status)
        ) {
          return { mode: "fallback" };
        }
        throw err;
      }
    },

    async pollStatus(taskId: string): Promise<MatchStatus> {
      const payload = await self.request<unknown>("/async/task-status/", {
        query: { task_id: taskId },
        endpointKey: "/async/task-status/",
      });
      if (!isRecord(payload)) {
        return { status: "queued" };
      }
      const rawState = String(payload.status ?? payload.state ?? "").toLowerCase();
      const normalised: MatchStatus["status"] =
        rawState === "success" || rawState === "succeeded" || rawState === "done" || rawState === "completed"
          ? "completed"
          : rawState === "failure" || rawState === "failed" || rawState === "error"
          ? "failed"
          : rawState === "processing" || rawState === "running" || rawState === "started"
          ? "processing"
          : "queued";
      return { ...payload, status: normalised };
    },

    async getResults(
      taskId: string,
      jobId: number,
      page = 1,
      pageSize = 25,
    ): Promise<PaginatedResponse<MatchResult>> {
      const payload = await self.request<unknown>("/async/talent/results/", {
        query: { task_id: taskId, job_id: jobId, page, page_size: pageSize },
        endpointKey: "/async/talent/results/",
      });
      if (Array.isArray(payload)) {
        return {
          count: payload.length,
          next: null,
          previous: null,
          // Reverse-match rows carry the talent id on `id` — normalize (see withTalentIds).
          results: withTalentIds(payload as MatchResult[]),
        };
      }
      if (isRecord(payload)) {
        return {
          count: typeof payload.count === "number" ? payload.count : (Array.isArray(payload.results) ? payload.results.length : 0),
          next: typeof payload.next === "string" ? payload.next : null,
          previous: typeof payload.previous === "string" ? payload.previous : null,
          results: Array.isArray(payload.results) ? withTalentIds(payload.results as MatchResult[]) : [],
        };
      }
      return { count: 0, next: null, previous: null, results: [] };
    },

    /**
     * Convenience: submit, poll until `completed`/`failed` (default 60
     * attempts × 2s = 120s wall budget), then fetch all result pages.
     */
    async runToCompletion(
      jobId: number,
      opts: MatchRunToCompletionOpts = {},
    ): Promise<MatchResult[]> {
      const interval = opts.pollIntervalMs ?? MATCH_POLL_INTERVAL_MS;
      const maxAttempts = opts.maxAttempts ?? MATCH_POLL_MAX_ATTEMPTS;
      const pageSize = opts.pageSize ?? 25;
      const handle = await self.match.startAsync(jobId, opts.sources ?? []);
      let attempt = 0;
      while (attempt < maxAttempts) {
        const status = await self.match.pollStatus(handle.task_id);
        if (status.status === "completed") break;
        if (status.status === "failed") {
          throw new VanceError("/async/task-status/", 0, status, "match task failed");
        }
        await sleep(interval);
        attempt += 1;
      }
      if (attempt >= maxAttempts) {
        throw new VanceError(
          "/async/task-status/",
          0,
          `task ${handle.task_id} did not complete in ${(maxAttempts * interval) / 1000}s`,
        );
      }
      // Fetch all pages.
      const all: MatchResult[] = [];
      let page = 1;
      while (page <= 100) {
        const r = await self.match.getResults(handle.task_id, jobId, page, pageSize);
        all.push(...r.results);
        if (!r.next) break;
        page += 1;
      }
      return all;
    },
  };
}
