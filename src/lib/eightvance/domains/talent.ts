/**
 * `talent` sub-client factory — talent create + sub-resource writes + reads.
 * Extracted verbatim from `client.ts` (behaviour-preserving split).
 */

import { VanceError } from "../errors";
import { isRecord } from "../util";
import { reportError } from "../../observability/report";
import { pLimit } from "../../match/concurrency";
import type {
  TalentCreatePayload,
  TalentEducation,
  TalentEducationInput,
  TalentExperience,
  TalentExperienceInput,
  TalentLanguage,
  TalentLocation,
  TalentProfile,
  TalentSkill,
  TalentSkillAddInput,
  TalentUpdateInput,
} from "../types";
import type { VanceClientInternals } from "../internal";
import {
  ATTACH_CONCURRENCY,
  clampLevel,
  DEFAULT_PROFICIENCY_ID,
  unwrapPaginated,
  yearToDate,
} from "../client-helpers";

export function buildTalent(self: VanceClientInternals) {
  return {
    /**
     * `POST /talent/` + skill/language/location sub-resources, mirroring
     * `job.create`. Caller pre-resolves skill/language ids. ≥3 skills keeps
     * the match-completeness gate satisfied (same gate as jobs).
     */
    async create(body: TalentCreatePayload): Promise<{ id: number }> {
      if (!body || typeof body !== "object" || !body.full_name) {
        throw new VanceError("/talent/", 0, "create: full_name required");
      }
      const talentSkills = Array.isArray(body.skills)
        ? Array.from(new Map(body.skills.map((s) => [Number(s.skill), s])).values())
        : [];
      if (talentSkills.length < 3) {
        throw new VanceError("/talent/", 0, `create: at least 3 distinct skills required (got ${talentSkills.length})`);
      }
      if (body.company !== undefined) self.gateCompanyId(body.company, "/talent/");

      // 8vance stores the name as first_name/last_name — `full_name` alone is
      // NOT split server-side, so a talent created with only full_name ends up
      // NAMELESS (verified live on ACC). Split it so the name actually lands.
      const nameParts = body.full_name.trim().split(/\s+/);
      const firstName = nameParts[0] ?? body.full_name.trim();
      const lastName = nameParts.length > 1 ? nameParts.slice(1).join(" ") : "";

      const wire: Record<string, unknown> = {
        full_name: body.full_name,
        first_name: firstName,
        last_name: lastName,
        source: body.source,
        // Without this the talent is created with participate_in_matching=false
        // and is INVISIBLE to job→talent matching (verified live) — so a synced
        // candidate would never surface in any recruiter shortlist. The other
        // visibility/completeness flags (data_ownership/available/job_status/
        // availability_start_date) are set via a best-effort PATCH AFTER create
        // (see below) — kept off the POST so an unexpected field rejection can
        // never 400 the whole talent create.
        participate_in_matching: true,
      };
      if (body.company !== undefined) wire.company = body.company;
      if (body.email) wire.email = body.email;
      if (body.phone) wire.phone = body.phone;
      if (body.about_me) wire.about_me = body.about_me;

      // POST the talent. 8vance REQUIRES `source` to be a source that already
      // exists on the company (a non-existent slug → 400 "Object with name=X
      // does not exist"). A mis-/un-configured tenant.ownSourceSlug is the #1
      // cause of candidate sync failures, so on that specific 400 we discover
      // a real source for the company (from an existing talent's /sources/)
      // and retry ONCE — making sync robust to a bad pool source config.
      const postTalent = async (): Promise<unknown> =>
        self.request<unknown>("/talent/", { method: "POST", body: wire, endpointKey: "/talent/" });

      const isSourceError = (err: unknown): boolean => {
        if (!(err instanceof VanceError) || err.status !== 400) return false;
        // Must specifically implicate the `source` field — the 400 body is
        // `{"source":["Object with name=X does not exist."]}`. Requiring the
        // word "source" avoids retrying an unrelated 400 (e.g. another field
        // that also says "does not exist").
        const blob = `${err.message} ${JSON.stringify(err.body ?? "")}`.toLowerCase();
        return blob.includes("source");
      };

      let payload: unknown;
      try {
        payload = await postTalent();
      } catch (err) {
        if (!isSourceError(err)) throw err;
        // Discover a valid source from an existing talent of this company.
        // #12 fix: the old code took the FIRST non-empty slug, which on a
        // tenant with external feeds enabled (JobDigger / public_vacancies_*)
        // could be an open-market FEED slug — labelling our own talent with a
        // feed source corrupts pool ownership. Prefer the tenant's OWN talent
        // pool: (a) the originally-requested slug if it surfaces in the list,
        // else (b) the first slug that does NOT look like an external feed.
        // Only as a last resort fall back to any non-empty slug.
        const FEED_SLUG = /vacatures|vacancies|jobdigger|public_|onlinevacatures|ecosystem/i;
        const wanted = typeof wire.source === "string" ? wire.source : null;
        let recovered: string | null = null;
        try {
          const ids = await self.listTalentIds(1);
          if (ids[0] !== undefined) {
            const sources = (await self.talent.getSources(ids[0])).filter(
              (s) => typeof s === "string" && s.trim().length > 0,
            );
            const ownLike = sources.filter((s) => !FEED_SLUG.test(s));
            recovered =
              (wanted && sources.includes(wanted) ? wanted : null) ??
              ownLike[0] ??
              sources[0] ??
              null;
            // Substituting a source is a config-quality signal worth surfacing
            // (the tenant's ownSourceSlug didn't validate). Slugs are non-secret.
            if (recovered && recovered !== wanted) {
              reportError(
                new VanceError("/talent/", 0, "source auto-recovery substituted slug"),
                {
                  area: "eightvance.talent.create.source-recovery",
                  requested: wanted ?? null,
                  recovered,
                  candidates: sources,
                },
              );
            }
          }
        } catch {
          /* discovery failed — fall through to rethrow the original error */
        }
        if (!recovered || recovered === wire.source) throw err;
        wire.source = recovered;
        payload = await postTalent();
      }
      if (!isRecord(payload) || typeof payload.id !== "number") {
        throw new VanceError("/talent/", 0, `unexpected create response: ${JSON.stringify(payload)}`);
      }
      const talentId = payload.id;

      // Completeness / visibility flags via a best-effort PATCH (kept OFF the
      // create POST so a field rejection can't 400 the whole talent). Without
      // these a synced talent stays data_ownership=0 (PRIVATE): 8vance filters
      // it out of public (client_credentials) GET-by-id once its index settles
      // — verified live, a fresh talent returned 200 then 404 ~15min later —
      // and it's under-discoverable in reverse matching. Set discoverable +
      // actively-looking + available-now. Non-fatal: the talent already exists,
      // so a PATCH failure just leaves the (pre-existing) defaults.
      try {
        await self.request(`/talent/${talentId}/`, {
          method: "PATCH",
          body: {
            participate_in_matching: true,
            data_ownership: 1,
            available: true,
            job_status: 1,
            availability_start_date: new Date().toISOString().slice(0, 10),
          },
          endpointKey: "/talent/{id}/",
        });
      } catch (err) {
        console.error(`[8vance] talent ${talentId} visibility PATCH failed`, err);
      }

      // Skills as sub-resources. Talent-skill rows accept ONLY
      // {skill_id, proficiency_id} — sending job-skill fields (must_have /
      // experience) makes the endpoint 500 (verified on ACC).
      //
      // Per-skill try/catch (same best-effort posture as languages/education):
      // the talent row is ALREADY created above, so letting one skill POST
      // throw would abort the function before `talentId` is returned/stored —
      // leaving an orphaned talent in 8vance and causing a duplicate on retry.
      // We instead keep the talent and surface a warning if too few skills land.
      // Sub-resource attaches are INDEPENDENT POSTs, so fan them out under a
      // small concurrency cap (skills + languages + location + education +
      // job-experience all share the same limiter) instead of one-by-one.
      // Each row keeps its own try/catch — a bad row must NOT reject the
      // batch and orphan the already-created talent. Skill count is tracked
      // for the <3 match-gate warning (Promise.all preserves all rows).
      const limit = pLimit(ATTACH_CONCURRENCY);
      let skillsCreated = 0;
      await Promise.all(
        talentSkills.map((sk) =>
          limit(async () => {
            try {
              await self.request(`/talent/${talentId}/skill/`, {
                method: "POST",
                body: {
                  skill_id: Number(sk.skill),
                  proficiency_id: Number(sk.proficiency_id ?? DEFAULT_PROFICIENCY_ID),
                },
                endpointKey: "/talent/{id}/skill/",
              });
              skillsCreated += 1;
            } catch (err) {
              console.error(`[8vance] talent ${talentId} skill ${sk.skill} create failed`, err);
            }
          }),
        ),
      );
      if (skillsCreated < 3) {
        console.error(
          `[8vance] talent ${talentId} created with only ${skillsCreated} skills (<3 match gate) — check skill ids/proficiency`,
        );
      }

      await Promise.all(
        (body.languages ?? []).map((lang) =>
          limit(async () => {
            const languageId = Number(lang.language);
            if (!Number.isFinite(languageId) || languageId <= 0) return;
            const level = clampLevel(lang.proficiency_id, 4);
            try {
              await self.request(`/talent/${talentId}/language/`, {
                method: "POST",
                body: {
                  language: languageId,
                  read_level: lang.read_level ?? level,
                  write_level: lang.write_level ?? level,
                  speak_level: lang.speak_level ?? level,
                },
                endpointKey: "/talent/{id}/language/",
              });
            } catch {
              // Non-fatal: keep the talent matchable.
            }
          }),
        ),
      );

      if (body.detailed_location && (body.detailed_location.city || body.detailed_location.latitude)) {
        const loc = body.detailed_location;
        try {
          await self.request(`/talent/${talentId}/location/`, {
            method: "POST",
            body: {
              ...loc,
              latitude: loc.latitude !== undefined ? String(loc.latitude) : undefined,
              longitude: loc.longitude !== undefined ? String(loc.longitude) : undefined,
            },
            endpointKey: "/talent/{id}/location/",
          });
        } catch {
          // Non-fatal.
        }
      }

      // Education sub-resources (`/talent/{id}/education/`). WRITE contract
      // (re-verified live 2026-07-01): `school` + `start_date` + `end_date`
      // persist, AND — crucially — the RESOLVED taxonomy ids `degree_id` +
      // `education_type_id` persist ON CREATE (readback shows the real degree
      // phrase + education_type). What does NOT work: the nested `degree`
      // object {phrase,...} → 500, and PATCHing the row later → 403 for
      // client_credentials. So degree/field can only be set here, at POST
      // time, via resolved ids — which is why earlier onboarded talents show
      // "None". Resolve the free-text degree/field to ids first (best-effort;
      // an unresolved label just omits that id, never blocks the row).
      await Promise.all(
        (body.education ?? []).map((ed) =>
          limit(async () => {
            const edBody: Record<string, unknown> = {};
            if (ed.institution) edBody.school = ed.institution;
            const eduStart = yearToDate(ed.startYear);
            const eduEnd = yearToDate(ed.endYear);
            if (eduStart) edBody.start_date = eduStart;
            if (eduEnd) edBody.end_date = eduEnd;
            if (ed.degree && ed.degree.trim()) {
              const d = await self.resources.resolveEducationDegree(ed.degree).catch(() => null);
              if (d) edBody.degree_id = d.id;
            }
            if (ed.field && ed.field.trim()) {
              const f = await self.resources.resolveEducationType(ed.field).catch(() => null);
              if (f) edBody.education_type_id = f.id;
            }
            // Skip an entirely empty row (nothing mappable the API accepts).
            if (Object.keys(edBody).length === 0) return;
            try {
              await self.request(`/talent/${talentId}/education/`, {
                method: "POST",
                body: edBody,
                endpointKey: "/talent/{id}/education/",
              });
            } catch {
              // Non-fatal: skip this education row, keep the talent matchable.
            }
          }),
        ),
      );

      // Work-experience sub-resources (`/talent/{id}/job-experience/`). WRITE
      // contract VERIFIED LIVE on ACC (2026-06-17): `function_title`,
      // `company_name`, `current_job`, `description`, `start_date`/`end_date`
      // all persist (round-tripped via GET). Try-per-row, same posture as above.
      await Promise.all(
        (body.experience ?? []).map((ex) =>
          limit(async () => {
            const exBody: Record<string, unknown> = {};
            if (ex.title) exBody.function_title = ex.title;
            if (ex.company) exBody.company_name = ex.company;
            if (ex.current !== undefined && ex.current !== null) exBody.current_job = Boolean(ex.current);
            if (ex.description) exBody.description = ex.description;
            const exStart = yearToDate(ex.startYear);
            const exEnd = yearToDate(ex.endYear);
            if (exStart) exBody.start_date = exStart;
            if (exEnd) exBody.end_date = exEnd;
            if (Object.keys(exBody).length === 0) return;
            try {
              await self.request(`/talent/${talentId}/job-experience/`, {
                method: "POST",
                body: exBody,
                endpointKey: "/talent/{id}/job-experience/",
              });
            } catch {
              // Non-fatal: skip this experience row, keep the talent matchable.
            }
          }),
        ),
      );

      // Link the talent's primary FUNCTION (function_name). 8vance hides a
      // talent from reverse (job→talent) matching entirely when it has no
      // linked function_name — so without this, every onboarded candidate is
      // invisible to project shortlists regardless of skill overlap. Posting
      // job-experience above auto-creates functional-area rows with a NULL
      // function_name_id; we PATCH one of those with the resolved id (POST a
      // fresh row only if none exist). VERIFIED live on PROD: PATCH
      // {function_name_id} → 200; POSTing a duplicate function → 400
      // "already registered". Best-effort: a failure never orphans the talent.
      if (body.functionNameId != null && Number.isFinite(body.functionNameId)) {
        try {
          const faPayload = await self.request<unknown>(
            `/talent/${talentId}/functional-area/`,
            { endpointKey: "/talent/{id}/functional-area/" },
          );
          const { rows: faRows } = unwrapPaginated<{
            id?: number | string;
            function_name_id?: number | null;
          }>(faPayload);
          const slot = faRows.find((r) => r.function_name_id == null && r.id != null);
          // The 2D axis rides on this same row. It MUST stay nested under
          // `role_field_of_work`; flat ids beside function_name_id — the shape
          // 8vance's own MCP tooling documents — answer HTTP 500. Omitted
          // entirely when the caller resolved nothing, which is the case on a
          // 1D tenant and leaves the request byte-for-byte as it was.
          const faBody: Record<string, unknown> = {
            function_name_id: body.functionNameId,
          };
          if (body.roleFieldOfWork) {
            faBody.role_field_of_work = body.roleFieldOfWork;
          }
          if (slot) {
            await self.request(
              `/talent/${talentId}/functional-area/${slot.id}/`,
              {
                method: "PATCH",
                body: faBody,
                endpointKey: "/talent/{id}/functional-area/{fa_id}/",
              },
            );
          } else {
            await self.request(`/talent/${talentId}/functional-area/`, {
              method: "POST",
              body: faBody,
              endpointKey: "/talent/{id}/functional-area/",
            });
          }
        } catch {
          // Non-fatal: talent created; just not reverse-matchable until linked.
        }
      }

      return { id: talentId };
    },

    /**
     * `PATCH /talent/{id}/` — partial update of the talent's main record.
     * Used by the candidate-edit flow to write the recruiter-authored
     * `about_me` (verified-writable free-text field; see TalentCreatePayload).
     * Only sends keys that are present so we never clobber other fields.
     */
    async update(id: number, body: TalentUpdateInput): Promise<TalentProfile> {
      const wire: Record<string, unknown> = {};
      if (body.about_me !== undefined) wire.about_me = body.about_me;
      if (body.email !== undefined) wire.email = body.email;
      if (body.phone !== undefined) wire.phone = body.phone;
      if (Object.keys(wire).length === 0) {
        // Nothing to change — return the current record without a write.
        return self.talent.getProfile(id);
      }
      return self.request<TalentProfile>(`/talent/${id}/`, {
        method: "PATCH",
        body: wire,
        endpointKey: "/talent/{id}/",
      });
    },

    /**
     * `POST /talent/{id}/skill/` — attach ONE skill to an existing talent.
     * Talent-skill rows key on `skill_id` (gap #4) and accept only
     * `{skill_id, proficiency_id}` (job-skill fields like must_have/experience
     * 500 the endpoint — verified on ACC; mirrors the create() skill loop).
     * Caller pre-resolves the skill NAME→id via `resources.resolveSkills`.
     */
    async addSkill(id: number, skill: TalentSkillAddInput): Promise<void> {
      const skillId = Number(skill.skill_id);
      if (!Number.isFinite(skillId) || skillId <= 0) {
        throw new VanceError("/talent/{id}/skill/", 0, "addSkill: skill_id required");
      }
      await self.request(`/talent/${id}/skill/`, {
        method: "POST",
        body: {
          skill_id: skillId,
          proficiency_id: Number(skill.proficiency_id ?? DEFAULT_PROFICIENCY_ID),
        },
        endpointKey: "/talent/{id}/skill/",
      });
    },

    /**
     * `PATCH /talent/{id}/skill/{rowId}/` body `{proficiency_id}` — change an
     * EXISTING talent-skill row's proficiency level without touching the skill
     * itself. `rowId` is the JUNCTION-record id (the `id` on a GET
     * `/talent/{id}/skill/` row), NOT the skill taxonomy id. `proficiency_id`
     * is on the 23..27 scale (1..5 stars; see DEFAULT_PROFICIENCY_ID + the
     * wizard's levelToProficiencyId).
     *
     * 8vance ASSUMPTION (could not be live-tested): the talent-skill
     * sub-resource is a standard DRF nested route, so it accepts PATCH on the
     * row exactly like the POST that created it accepts `{skill_id,
     * proficiency_id}`. PATCH carries ONLY `proficiency_id` so we never
     * re-send `skill_id` (which on POST 500s when paired with job-skill
     * fields). If a deploy rejects PATCH on the row (405/404/400), the caller
     * (updateTalentSkillAction) falls back to remove-then-add: DELETE the row
     * via {@link removeSkill} + re-POST via {@link addSkill} with the new
     * proficiency — same net effect, new junction-row id.
     */
    async updateSkill(
      id: number,
      rowId: number,
      body: { proficiency_id: number },
    ): Promise<void> {
      const junctionId = Number(rowId);
      if (!Number.isFinite(junctionId) || junctionId <= 0) {
        throw new VanceError("/talent/{id}/skill/{rowId}/", 0, "updateSkill: rowId required");
      }
      const proficiencyId = Number(body?.proficiency_id);
      if (!Number.isFinite(proficiencyId) || proficiencyId <= 0) {
        throw new VanceError("/talent/{id}/skill/{rowId}/", 0, "updateSkill: proficiency_id required");
      }
      await self.request(`/talent/${id}/skill/${junctionId}/`, {
        method: "PATCH",
        body: { proficiency_id: proficiencyId },
        endpointKey: "/talent/{id}/skill/{rowId}/",
      });
    },

    /**
     * `DELETE /talent/{id}/skill/{rowId}/` — detach a skill from a talent.
     * `rowId` is the JUNCTION-record id (the `id` field on a GET
     * `/talent/{id}/skill/` row, documented as the DELETE target on
     * {@link TalentSkill}), NOT the skill taxonomy id. Standard DRF
     * sub-resource delete pattern (same shape as the POST above).
     */
    async removeSkill(id: number, rowId: number): Promise<void> {
      const junctionId = Number(rowId);
      if (!Number.isFinite(junctionId) || junctionId <= 0) {
        throw new VanceError("/talent/{id}/skill/{rowId}/", 0, "removeSkill: rowId required");
      }
      await self.request(`/talent/${id}/skill/${junctionId}/`, {
        method: "DELETE",
        endpointKey: "/talent/{id}/skill/{rowId}/",
      });
    },

    /**
     * `POST /talent/{id}/job-experience/` — attach ONE work-experience row.
     * FULL write contract is supported (verified live on ACC, see create()):
     * function_title / company_name / current_job / description / start_date /
     * end_date all persist. Years are coerced to `YYYY-01-01`.
     */
    async addExperience(id: number, ex: TalentExperienceInput): Promise<void> {
      const exBody: Record<string, unknown> = {};
      if (ex.title) exBody.function_title = ex.title;
      if (ex.company) exBody.company_name = ex.company;
      if (ex.current !== undefined && ex.current !== null) {
        exBody.current_job = Boolean(ex.current);
      }
      if (ex.description) exBody.description = ex.description;
      const exStart = yearToDate(ex.startYear);
      const exEnd = yearToDate(ex.endYear);
      if (exStart) exBody.start_date = exStart;
      if (exEnd) exBody.end_date = exEnd;
      if (Object.keys(exBody).length === 0) {
        throw new VanceError("/talent/{id}/job-experience/", 0, "addExperience: empty row");
      }
      await self.request(`/talent/${id}/job-experience/`, {
        method: "POST",
        body: exBody,
        endpointKey: "/talent/{id}/job-experience/",
      });
    },

    /**
     * `POST /talent/{id}/education/` — attach ONE education row. 8vance API
     * GAP (verified live on ACC 2026-06-17): only `school` + `start_date` +
     * `end_date` persist here. The free-text `degree`/`field` map onto a
     * nested degree object / read-only `education_type` that 500 on write, so
     * we send school + dates ONLY (sending degree would 400 the whole row).
     */
    async addEducation(id: number, ed: TalentEducationInput): Promise<void> {
      const edBody: Record<string, unknown> = {};
      if (ed.institution) edBody.school = ed.institution;
      const eduStart = yearToDate(ed.startYear);
      const eduEnd = yearToDate(ed.endYear);
      if (eduStart) edBody.start_date = eduStart;
      if (eduEnd) edBody.end_date = eduEnd;
      // degree / field-of-study DO persist when sent as RESOLVED taxonomy ids
      // (`degree_id` / `education_type_id`) at create time — the nested object
      // 500s and a later PATCH is 403, so this POST is the only window.
      if (ed.degree && ed.degree.trim()) {
        const d = await self.resources.resolveEducationDegree(ed.degree).catch(() => null);
        if (d) edBody.degree_id = d.id;
      }
      if (ed.field && ed.field.trim()) {
        const f = await self.resources.resolveEducationType(ed.field).catch(() => null);
        if (f) edBody.education_type_id = f.id;
      }
      if (Object.keys(edBody).length === 0) {
        throw new VanceError("/talent/{id}/education/", 0, "addEducation: school required");
      }
      await self.request(`/talent/${id}/education/`, {
        method: "POST",
        body: edBody,
        endpointKey: "/talent/{id}/education/",
      });
    },

    /**
     * `POST /talent/{id}/language/` — attach ONE spoken/written language to an
     * existing talent. Mirrors the create() language loop: the row keys on the
     * numeric `language` taxonomy id and carries read/write/speak levels (a
     * single 1..5 `level`, clamped, applied to all three when a per-skill
     * breakdown isn't known). Caller pre-resolves the language NAME→id via
     * `resources.resolveLanguage`.
     */
    async addLanguage(
      id: number,
      lang: { language: number; level?: number | null },
    ): Promise<void> {
      const languageId = Number(lang.language);
      if (!Number.isFinite(languageId) || languageId <= 0) {
        throw new VanceError("/talent/{id}/language/", 0, "addLanguage: language id required");
      }
      const level = clampLevel(lang.level ?? undefined, 4);
      await self.request(`/talent/${id}/language/`, {
        method: "POST",
        body: {
          language: languageId,
          read_level: level,
          write_level: level,
          speak_level: level,
        },
        endpointKey: "/talent/{id}/language/",
      });
    },

    /**
     * Link a resolved primary FUNCTION (`function_name_id`) onto the talent so
     * it stays visible to reverse (job→talent) matching — mirrors the create()
     * functional-area step. Posting a job-experience auto-creates a
     * functional-area row with a NULL `function_name_id`; we PATCH one of those
     * with the resolved id (POST a fresh row only if none exist). VERIFIED live
     * on PROD in create(): PATCH {function_name_id} → 200; POSTing a duplicate
     * function → 400 "already registered". Caller wraps best-effort.
     */
    async linkFunctionName(id: number, functionNameId: number): Promise<void> {
      const fnId = Number(functionNameId);
      if (!Number.isFinite(fnId) || fnId <= 0) {
        throw new VanceError(
          "/talent/{id}/functional-area/",
          0,
          "linkFunctionName: function_name_id required",
        );
      }
      const faPayload = await self.request<unknown>(
        `/talent/${id}/functional-area/`,
        { endpointKey: "/talent/{id}/functional-area/" },
      );
      const { rows: faRows } = unwrapPaginated<{
        id?: number | string;
        function_name_id?: number | null;
      }>(faPayload);
      const slot = faRows.find((r) => r.function_name_id == null && r.id != null);
      if (slot) {
        await self.request(`/talent/${id}/functional-area/${slot.id}/`, {
          method: "PATCH",
          body: { function_name_id: fnId },
          endpointKey: "/talent/{id}/functional-area/{fa_id}/",
        });
      } else {
        await self.request(`/talent/${id}/functional-area/`, {
          method: "POST",
          body: { function_name_id: fnId },
          endpointKey: "/talent/{id}/functional-area/",
        });
      }
    },

    getProfile(id: number): Promise<TalentProfile> {
      return self.request<TalentProfile>(`/talent/${id}/`, {
        endpointKey: "/talent/{id}/",
      });
    },

    /**
     * Upload a CV document to a talent via `POST /talent/{id}/cv-upload/`
     * (multipart, field `cv_file`; verified live → 202 with client_credentials).
     * `reparse=true` (8vance default) re-runs 8vance's own CV parser on the file
     * to enrich the talent server-side. Accepted extensions: doc/docx/txt/pdf/
     * rtf/odt — so we can attach the extracted CV TEXT as a `.txt` when the
     * original file bytes aren't retained. Returns nothing (202 Accepted; the
     * parse runs async — poll /cv-upload-status/ if needed). Throws VanceError
     * on a non-2xx so the caller can decide (sync treats it best-effort).
     */
    async uploadCv(
      id: number,
      bytes: Uint8Array,
      filename: string,
      opts: { reparse?: boolean; contentType?: string } = {},
    ): Promise<void> {
      const fd = new FormData();
      fd.append(
        "cv_file",
        new Blob([bytes as unknown as BlobPart], {
          type: opts.contentType ?? "application/octet-stream",
        }),
        filename,
      );
      fd.append("reparse", String(opts.reparse ?? true));
      await self.request(`/talent/${id}/cv-upload/`, {
        method: "POST",
        formBody: fd,
        endpointKey: "/talent/{id}/cv-upload/",
      });
    },

    /**
     * `GET /talent/?page=&page_size=[&q=]` — ONE page of the company's talent
     * pool, WITH names. The `/talent/` list row is shaped like
     * {@link TalentProfile} (id + first_name/last_name/full_name + email), so
     * we read the name straight off the row — no per-row getProfile fan-out
     * (that would burn the 55/min bucket on a ~1000-talent pool).
     *
     * Returns the page rows plus `total` (the envelope `count` when present)
     * and `hasNext` (true when 8vance returns a `next` cursor) so the caller
     * can drive server-side pagination without fetching the whole pool.
     *
     * Search: when `q` is set we pass it through as `?q=` (8vance's own talent
     * search). 8vance may or may not honour `q` on `/talent/` depending on the
     * deploy; the caller should treat the rows as best-effort and (if needed)
     * additionally name-filter client-side. We do NOT page past the requested
     * page here — one page per call, by design.
     */
    async listPage(opts: {
      page?: number;
      pageSize?: number;
      q?: string | null;
    } = {}): Promise<{
      rows: Array<{ id: number; name: string; email: string | null }>;
      total: number | null;
      hasNext: boolean;
    }> {
      const page = Math.max(1, Math.floor(opts.page ?? 1));
      const pageSize = Math.min(100, Math.max(1, Math.floor(opts.pageSize ?? 25)));
      const q = (opts.q ?? "").trim();
      const query: Record<string, string | number> = { page, page_size: pageSize };
      if (q) query.q = q;
      const payload = await self.request<unknown>("/talent/", {
        query,
        endpointKey: "/talent/",
      });
      const { rows: rawRows, next } = unwrapPaginated<TalentProfile>(payload);
      // Total pool size: DRF `count`, with fallbacks for other envelope
      // shapes (`total`, `total_count`). null when the endpoint returns a
      // flat array / cursor with no count.
      const countField = (k: string): number | null =>
        isRecord(payload) && typeof payload[k] === "number" ? (payload[k] as number) : null;
      const total = countField("count") ?? countField("total") ?? countField("total_count");
      const rows = rawRows
        .map((r) => {
          const rec = r as Record<string, unknown>;
          const id = typeof rec.id === "number" ? rec.id : Number(rec.id);
          if (!Number.isFinite(id)) return null;
          const full =
            (typeof rec.full_name === "string" && rec.full_name.trim()) || "";
          const first =
            (typeof rec.first_name === "string" && rec.first_name.trim()) || "";
          const last =
            (typeof rec.last_name === "string" && rec.last_name.trim()) || "";
          const name = (full || `${first} ${last}`.trim() || `#${id}`).trim();
          const email =
            typeof rec.email === "string" && rec.email.trim().length > 0
              ? rec.email.trim()
              : null;
          return { id, name, email };
        })
        .filter((r): r is { id: number; name: string; email: string | null } => r !== null);
      // hasNext: prefer the explicit DRF `next` link; else derive from the
      // total when known; else fall back to "the page came back full" (a full
      // raw page ⇒ there's very likely another). This keeps Next working even
      // when 8vance returns a flat array / cursor with no `next` + no `count`
      // (otherwise the browser would be stuck on page 1 of a 20k pool).
      const hasNext = next
        ? true
        : total != null
          ? page * pageSize < total
          : rawRows.length >= pageSize;
      return { rows, total, hasNext };
    },

    /**
     * Async generator that walks the WHOLE `/talent/` pool one page at a time,
     * yielding each page's rows (id + name + email) WITHOUT a per-talent
     * getProfile fan-out — reuses {@link listPage}, so the names come straight
     * off the list rows. Backs server-side bulk operations (e.g. "import all
     * 20k") that must never enumerate the pool in the browser.
     *
     * Pages at `pageSize` (capped 1..100, default 100 — the biggest page the
     * API allows, to minimise round-trips against the 55/min bucket). Stops on
     * the first page that has no `hasNext`, or after `maxPages` (default 1000 =
     * up to 100k talents at pageSize 100) as a runaway guard. The shared rate
     * limiter in `request` already throttles each page, so callers don't add
     * their own sleeps.
     */
    async *iterateAllPagesNames(opts: {
      pageSize?: number;
      q?: string | null;
      maxPages?: number;
    } = {}): AsyncGenerator<
      Array<{ id: number; name: string; email: string | null }>,
      void,
      void
    > {
      const pageSize = Math.min(100, Math.max(1, Math.floor(opts.pageSize ?? 100)));
      const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 1000));
      let page = 1;
      while (page <= maxPages) {
        const res = await self.talent.listPage({ page, pageSize, q: opts.q });
        if (res.rows.length > 0) yield res.rows;
        if (!res.hasNext || res.rows.length === 0) return;
        page += 1;
      }
    },

    /**
     * `GET /talent/{id}/sources/` — the match sources this talent has access
     * to (own pool + enabled external feeds like OnlineVacaturesNL /
     * public_vacancies_de + ecosystem). Each row is `{name: slug}`. This is
     * the only reliable way to enumerate a company's real source slugs (the
     * public API has no source catalog). Returns the slug strings.
     */
    async getSources(id: number): Promise<string[]> {
      const payload = await self.request<unknown>(`/talent/${id}/sources/`, {
        endpointKey: "/talent/{id}/sources/",
      });
      const rows = Array.isArray(payload)
        ? payload
        : isRecord(payload) && Array.isArray(payload.results)
          ? payload.results
          : [];
      const out: string[] = [];
      for (const r of rows) {
        if (typeof r === "string") out.push(r);
        else if (isRecord(r) && typeof r.name === "string") out.push(r.name);
      }
      return out;
    },

    /**
     * `GET /talent/{id}/functional-area/` → the primary function name (e.g.
     * "Accountmanager"), used as a `keywords.include` term to further shrink the
     * ES candidate set on large feeds. Null when the talent has no function.
     */
    async getPrimaryFunction(id: number): Promise<string | null> {
      const payload = await self.request<unknown>(`/talent/${id}/functional-area/`, {
        endpointKey: "/talent/{id}/functional-area/",
      });
      const rows = Array.isArray(payload)
        ? payload
        : isRecord(payload) && Array.isArray(payload.results)
          ? payload.results
          : [];
      for (const r of rows) {
        if (isRecord(r) && typeof r.function_name === "string" && r.function_name.trim()) {
          return r.function_name.trim();
        }
      }
      return null;
    },

    getSkills(id: number): Promise<TalentSkill[]> {
      return self.paginated<TalentSkill>(`/talent/${id}/skill/`, {
        endpointKey: "/talent/{id}/skill/",
      });
    },

    getEducation(id: number): Promise<TalentEducation[]> {
      return self.paginated<TalentEducation>(`/talent/${id}/education/`, {
        endpointKey: "/talent/{id}/education/",
      });
    },

    getExperience(id: number): Promise<TalentExperience[]> {
      return self.paginated<TalentExperience>(`/talent/${id}/job-experience/`, {
        endpointKey: "/talent/{id}/job-experience/",
      });
    },

    getLanguages(id: number): Promise<TalentLanguage[]> {
      return self.paginated<TalentLanguage>(`/talent/${id}/language/`, {
        endpointKey: "/talent/{id}/language/",
      });
    },

    /**
     * `/talent/{id}/location/` returns a single object (not a list) —
     * gap #9 / quirk noted in `8vance-api-prod.md` section 6.
     */
    async getLocation(id: number): Promise<TalentLocation | null> {
      const payload = await self.request<unknown>(`/talent/${id}/location/`, {
        endpointKey: "/talent/{id}/location/",
      });
      if (Array.isArray(payload)) {
        return (payload[0] as TalentLocation) ?? null;
      }
      if (isRecord(payload)) return payload as TalentLocation;
      return null;
    },
  };
}
