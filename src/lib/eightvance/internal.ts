/**
 * Internal structural view of a `VanceClient` passed to the `buildX` sub-client
 * factories as `self`.
 *
 * The factories live in `./domains/*` and only touch the low-level plumbing
 * (`request` / `paginated` / `gateCompanyId` / `resolveTaxonomyByPhrase` /
 * `listTalentIds`) plus a few sibling sub-clients. Typing `self` structurally
 * here (rather than importing the `VanceClient` class value) keeps the domain
 * modules free of a runtime import cycle back into `client.ts` — they import
 * only this TYPE. The class casts `this` to this shape when wiring the builders
 * (its `request`/`paginated`/`gate*` stay `private`, so the cast bridges the
 * private→structural gap without widening the public surface).
 */

import type { RequestOpts } from "./client-helpers";
import type { buildResources } from "./domains/resources";
import type { buildJob } from "./domains/job";
import type { buildMatch } from "./domains/match";
import type { buildMatchJobs } from "./domains/match-jobs";
import type { buildTalent } from "./domains/talent";
import type { buildFeedback } from "./domains/feedback";

export type ResourcesClient = ReturnType<typeof buildResources>;
export type JobClient = ReturnType<typeof buildJob>;
export type MatchClient = ReturnType<typeof buildMatch>;
export type MatchJobsClient = ReturnType<typeof buildMatchJobs>;
export type TalentClient = ReturnType<typeof buildTalent>;
export type FeedbackClient = ReturnType<typeof buildFeedback>;

export interface PaginatedOpts {
  query?: RequestOpts["query"];
  pageSize?: number;
  maxPages?: number;
  endpointKey?: string;
}

/** Structural `self` seen by the `buildX` factories. */
export interface VanceClientInternals {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly companyId: number;

  request<T = unknown>(path: string, opts?: RequestOpts): Promise<T>;
  paginated<T>(path: string, opts?: PaginatedOpts): Promise<T[]>;
  gateCompanyId(value: unknown, path?: string): void;
  resolveTaxonomyByPhrase(
    path: string,
    phrase: string,
    lang: string,
  ): Promise<{ id: number; phrase: string } | null>;
  listTalentIds(limit: number): Promise<number[]>;

  readonly resources: ResourcesClient;
  readonly job: JobClient;
  readonly match: MatchClient;
  readonly matchJobs: MatchJobsClient;
  readonly talent: TalentClient;
  readonly feedback: FeedbackClient;
}
