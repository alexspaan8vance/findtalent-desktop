/**
 * Pure seed helpers for the match view's filter defaults. Extracted from
 * match-client (behaviour unchanged) so the filter hook can import them without
 * pulling the component's server-action import graph.
 */

import type { JobRow } from './match-types';

/**
 * Seed the contract-type filter from the candidate's captured preference,
 * keeping ONLY values that actually occur on the loaded rows (case-insensitive,
 * mapped to the row's exact casing so `Set.has(row.contractType)` matches and
 * the facet chip renders as selected).
 *
 * WHY: preferences store wizard vocabulary SLUGS ('permanent', 'temporary',
 * 'uitzend', 'interim') while rows carry raw feed strings ('Vast', …) — and the
 * contract facet only renders row-derived values. Seeding the raw slugs used to
 * create an INVISIBLE, un-clearable active filter that zeroed the entire list.
 */
export function seedContractSelection(
  prefContracts: readonly string[] | null | undefined,
  rows: ReadonlyArray<Pick<JobRow, 'contractType'>>,
): Set<string> {
  const out = new Set<string>();
  if (!prefContracts || prefContracts.length === 0) return out;
  const byLower = new Map<string, string>();
  for (const r of rows) {
    if (r.contractType) byLower.set(r.contractType.toLowerCase(), r.contractType);
  }
  for (const p of prefContracts) {
    const hit = byLower.get(p.toLowerCase());
    if (hit !== undefined) out.add(hit);
  }
  return out;
}

/**
 * Seed the remote-only toggle from the captured work-mode preference — but only
 * when at least one loaded row is actually remote. The checkbox itself only
 * renders when a remote row exists (`hasRemote`), so seeding true without one
 * used to activate a HIDDEN filter that dropped every row (`remote !== true`)
 * with no way to see or clear it.
 */
export function seedRemoteOnly(
  workMode: string | null | undefined,
  rows: ReadonlyArray<Pick<JobRow, 'remote'>>,
): boolean {
  return workMode === 'remote' && rows.some((r) => r.remote === true);
}
