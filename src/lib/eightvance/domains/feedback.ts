/**
 * `feedback` sub-client factory — inbound interest signals on a job.
 *
 * `/feedback/` (gap #18: scope drift, so we read the rows defensively).
 * `direction = 1` is the Applicant-to-project direction: the talent
 * liked/applied to OUR published job via the 8vance career portal. One of
 * company_id/job_id/talent_id is required; `job_id` works with our `feedback`
 * client scope. Extracted verbatim from `client.ts` (behaviour-preserving).
 */

import { isRecord } from "../util";
import type { FeedbackApplicant, FeedbackRow } from "../types";
import type { VanceClientInternals } from "../internal";

export function buildFeedback(self: VanceClientInternals) {
  return {
    /**
     * List the talents who applied to / liked the given job (`direction=1`).
     * Paginates the `{count,next,results}` envelope (or flat array, gap #9)
     * and returns one normalized row per applicant with a USABLE talent id —
     * rows without a numeric talent id are dropped. No lang param (this is a
     * relational read, not taxonomy). De-duped on talentId, keeping the first
     * (most-recent-first as 8vance returns) occurrence.
     */
    async listApplicants(jobId: number): Promise<FeedbackApplicant[]> {
      if (!Number.isFinite(jobId) || jobId <= 0) return [];
      const rows = await self.paginated<FeedbackRow>("/feedback/", {
        query: { job_id: jobId, direction: 1 },
        endpointKey: "/feedback/",
      });
      const out: FeedbackApplicant[] = [];
      const seen = new Set<number>();
      for (const r of rows) {
        if (!isRecord(r)) continue;
        // The talent id arrives on `talent_id` or `talent` depending on deploy.
        const rawId = r.talent_id ?? r.talent;
        const talentId = Number(rawId);
        if (!Number.isFinite(talentId) || talentId <= 0) continue;
        if (seen.has(talentId)) continue;
        seen.add(talentId);
        const appliedAt =
          typeof r.added_at === "string" && r.added_at.trim()
            ? r.added_at
            : typeof r.updated_at === "string" && r.updated_at.trim()
              ? r.updated_at
              : null;
        out.push({ talentId, appliedAt, applied: r.applied === true });
      }
      return out;
    },
  };
}
