/**
 * `job` sub-client factory — job create + reads (+ per-pair gap analysis).
 * Extracted verbatim from `client.ts` (behaviour-preserving split).
 */

import { VanceError } from "../errors";
import { isRecord } from "../util";
import { pLimit } from "../../match/concurrency";
import type {
  JobCreatePayload,
  JobDetail,
  JobExtended,
  JobRef,
  JobSkill,
  SpecificMatch,
} from "../types";
import type { VanceClientInternals } from "../internal";
import {
  ATTACH_CONCURRENCY,
  clampLevel,
  DEFAULT_PROFICIENCY_ID,
} from "../client-helpers";

export function buildJob(self: VanceClientInternals) {
  return {
    /**
     * `POST /job/` — see `JobCreatePayload`.
     *   - Caller MUST pre-resolve function_name to an INT id (quirk #1).
     *   - lat/lon in `detailed_location` MUST be strings (quirk #4).
     *   - Job-skill rows use `skill` (singular) not `skill_id` (quirk #2).
     *   - At least 3 skills required (8vance match-completeness gate).
     */
    async create(body: JobCreatePayload): Promise<JobRef> {
      if (!body || typeof body !== "object") {
        throw new VanceError("/job/", 0, "create: body required");
      }
      // Dedupe by skill id BEFORE the gate — duplicate rows pass a naive
      // length check but 8vance dedupes on insert, which can drop the job
      // back below the 3-skill completeness wall.
      const jobSkills = Array.isArray(body.skills)
        ? Array.from(new Map(body.skills.map((s) => [Number(s.skill), s])).values())
        : [];
      if (jobSkills.length < 3) {
        throw new VanceError(
          "/job/",
          0,
          `create: at least 3 distinct skills required (got ${jobSkills.length})`,
        );
      }
      self.gateCompanyId(body.company, "/job/");

      // Force lat/lon → string (quirk #4) without mutating caller's input.
      const loc = body.detailed_location;
      const dl = {
        ...loc,
        latitude: String(loc.latitude),
        longitude: String(loc.longitude),
      };
      // Job-create body: scalars + inline detailed_location. Skills are
      // NOT accepted inline — they must be attached as sub-resources
      // (verified: inline skills are dropped, leaving the match
      // completeness gate unsatisfied). See sub-resource loop below.
      const wire: Record<string, unknown> = {
        title: body.title,
        company: body.company,
        function_name: Number(body.function_name), // quirk #1
        function_level: body.function_level,
        status: body.status ?? 1,
        detailed_location: dl,
      };

      const payload = await self.request<JobRef>("/job/", {
        method: "POST",
        body: wire,
        endpointKey: "/job/",
      });
      if (!isRecord(payload) || typeof payload.id !== "number") {
        throw new VanceError("/job/", 0, `unexpected create response: ${JSON.stringify(payload)}`);
      }
      const jobId = payload.id;

      // Attach skills as sub-resources. The completeness gate clears only
      // when at least one skill has must_have=true + experience>0, so we
      // default those. These POSTs are INDEPENDENT, so we fan them out under
      // a small concurrency cap instead of one-by-one. STRICTER handling than
      // the best-effort rows below: a skill attach must NOT be swallowed (the
      // completeness gate depends on all skill rows landing), so we
      // `Promise.all` and let any rejection propagate — same all-or-nothing
      // semantics as the original sequential `await` loop, just parallel.
      const limit = pLimit(ATTACH_CONCURRENCY);
      await Promise.all(
        jobSkills.map((sk) =>
          limit(() =>
            self.request(`/job/${jobId}/skill/`, {
              method: "POST",
              body: {
                skill: Number(sk.skill), // quirk #2: field is `skill` on jobs
                proficiency_id: Number(sk.proficiency_id ?? DEFAULT_PROFICIENCY_ID),
                must_have: sk.must_have ?? true,
                experience: Number(sk.experience ?? 5),
              },
              endpointKey: "/job/{id}/skill/",
            }),
          ),
        ),
      );

      // Attach language requirements as `/job/{id}/language/` sub-resources
      // (FLAT-array endpoint). Wire body keys on `language` + per-skill
      // levels 0..5; we expand the wizard's 1..5 proficiency onto all three
      // when explicit levels are absent (default = moderate "professional"
      // requirement so we don't over-filter the pool). Best-effort: a single
      // bad row must never orphan an otherwise-complete job, so the per-row
      // try/catch keeps a failure from rejecting the whole batch. Run in
      // parallel (independent POSTs) under the same concurrency cap.
      await Promise.all(
        (body.languages ?? []).map((lang) =>
          limit(async () => {
            const languageId = Number(lang.language);
            if (!Number.isFinite(languageId) || languageId <= 0) return;
            const level = clampLevel(lang.proficiency_id, 4);
            try {
              await self.request(`/job/${jobId}/language/`, {
                method: "POST",
                body: {
                  language: languageId,
                  read_level: lang.read_level ?? level,
                  write_level: lang.write_level ?? level,
                  speak_level: lang.speak_level ?? level,
                },
                endpointKey: "/job/{id}/language/",
              });
            } catch {
              // Non-fatal: skip this language, keep the job matchable.
            }
          }),
        ),
      );

      // Attach education-degree requirements as `/job/{id}/education_degree/`
      // sub-resources. Quirk: this endpoint uses an UNDERSCORE (most job
      // sub-resources are hyphenated). Live API keys on `degree_id`;
      // `degree_country_id` is optional and omitted (the wizard collects no
      // country). Best-effort like languages above; parallel under the cap.
      await Promise.all(
        (body.education_degrees ?? []).map((ed) =>
          limit(async () => {
            const degreeId = Number(ed.degree_id);
            if (!Number.isFinite(degreeId) || degreeId <= 0) return;
            const edBody: Record<string, unknown> = { degree_id: degreeId };
            if (ed.degree_country_id !== undefined && ed.degree_country_id !== null) {
              edBody.degree_country_id = Number(ed.degree_country_id);
            }
            try {
              await self.request(`/job/${jobId}/education_degree/`, {
                method: "POST",
                body: edBody,
                endpointKey: "/job/{id}/education_degree/",
              });
            } catch {
              // Non-fatal: skip this degree, keep the job matchable.
            }
          }),
        ),
      );

      // Put the job on the 8vance ECOSYSTEM so it's findable for talents (and
      // visible beyond the internal team). EMPIRICALLY verified against live
      // IVTA: the lever is `visibility` ("team" = internal only vs
      // "ecosystem" = shared/findable) — NOT `published` (which stays false
      // even on ecosystem jobs). New jobs default to visibility "team", so
      // without this a findtalent project is invisible to the wider pool.
      // Done AFTER the skill attaches (completeness gate). Best-effort:
      // matching still runs on a team-visibility job, so a failure here must
      // never sink the create (job + skills are already persisted).
      try {
        await self.request(`/job/${jobId}/`, {
          method: "PATCH",
          body: { visibility: "ecosystem" },
          endpointKey: "/job/{id}/",
        });
      } catch {
        // Non-fatal: the job stays team-visibility but is still matchable.
      }

      return payload as JobRef;
    },

    async get(id: number): Promise<JobDetail> {
      return self.request<JobDetail>(`/job/${id}/`, { endpointKey: "/job/{id}/" });
    },

    /**
     * `GET /job/{id}/extended/` — full job incl. `description`, `source`
     * (slug), and `hiring_company_*` (the real employer when a feed/agency
     * posts on someone's behalf = intermediary signal).
     *
     * CRITICAL for external-feed (JobDigger etc.) jobs: without `?context=`
     * this 404s ("No Job matches the given query") because the feed job
     * isn't owned by the API client's company. Passing `context=<talentId>`
     * (the talent the job was matched for) unlocks the full detail —
     * description + hiring_company + web_link — on the PUBLIC API. So the
     * candidate-match enrichment ALWAYS passes the candidate's talent id.
     */
    async getExtended(id: number, contextTalentId?: number): Promise<JobExtended> {
      return self.request<JobExtended>(`/job/${id}/extended/`, {
        query: contextTalentId ? { context: contextTalentId } : undefined,
        endpointKey: "/job/{id}/extended/",
      });
    },

    /**
     * `GET /job/{id}/skill/` — the job's REQUIRED skills (read-only). Paginated
     * `{count,results}` or flat array (gap #9). Each row carries the taxonomy id
     * on `skill`; the resolved name is usually folded in as `skill_name`/`name`.
     *
     * UNLIKE `getExtended`, `?context=` does NOT unlock this endpoint for an
     * open-market / feed job the API client's company doesn't own: VERIFIED
     * live against IVTA, `/job/{id}/skill/` returns 403 ("You do not have
     * permission to perform this action.") for a feed job WITH and WITHOUT
     * context, while own-pool jobs return their rows. Callers must therefore
     * tolerate a rejection here (the candidate-match gap analysis degrades to
     * a detail-only, skills-unavailable card). The `context` param is still
     * passed for parity / future server support, but is not relied upon.
     */
    async getSkills(id: number, contextTalentId?: number): Promise<JobSkill[]> {
      return self.paginated<JobSkill>(`/job/${id}/skill/`, {
        query: contextTalentId ? { context: contextTalentId } : undefined,
        endpointKey: "/job/{id}/skill/",
      });
    },

    /**
     * `GET /match/specific/?job_id=&talent_id=&lead=&gap_analysis=true` — the
     * per-pair gap analysis. CRUCIAL: this returns the job's required skills
     * (as `gap_score.skills[].overlapping_skills`) + the REAL graded score
     * (`match_result.score`, 0..1) EVEN FOR CROSS-COMPANY jobs the client
     * doesn't own — where `/job/{id}/skill/` 403s and the `/match/job/` list
     * hands back a degenerate `score:1`. VERIFIED live (IVTA creds, a job owned
     * by company 34395): 200 with real clusters + score 0.046. `lead` picks
     * which side is the "patient" (talent-lead = default recruiter view).
     */
    async getGapAnalysis(
      jobId: number,
      talentId: number,
      lead: "talent" | "job" = "talent",
    ): Promise<SpecificMatch> {
      return self.request<SpecificMatch>(`/match/specific/`, {
        query: { job_id: jobId, talent_id: talentId, lead, gap_analysis: "true" },
        endpointKey: "/match/specific/",
      });
    },
  };
}
