/**
 * Parse a `/company/{id}/sources/` or `/talent/{id}/sources/` payload. Live
 * 8vance returns link rows: `{source: {name, display_name, accepted_types},
 * is_default}`; older/other deploys return `{name}` or plain strings. Before
 * this, the nested shape parsed to ZERO sources (seen on a real ecosystem).
 */
import { isRecord } from "./util";

export interface SourceRow {
  slug: string;
  displayName: string | null;
  isDefault: boolean;
  /** false when the source only carries jobs (a vacancy feed, e.g. JobDigger). */
  holdsTalents: boolean;
}

export function parseSourceRows(payload: unknown): SourceRow[] {
  const rows = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.results)
      ? payload.results
      : [];
  const out: SourceRow[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    let slug: string | null = null;
    let displayName: string | null = null;
    let types: unknown = null;
    let isDefault = false;
    if (typeof r === "string") slug = r;
    else if (isRecord(r)) {
      const inner = isRecord(r.source) ? r.source : null;
      if (inner && typeof inner.name === "string") {
        slug = inner.name;
        displayName = typeof inner.display_name === "string" ? inner.display_name : null;
        types = inner.accepted_types;
      } else if (typeof r.source === "string") slug = r.source;
      else if (typeof r.name === "string") {
        slug = r.name;
        displayName = typeof r.display_name === "string" ? r.display_name : null;
        types = r.accepted_types;
      }
      isDefault = r.is_default === true;
    }
    const s = slug?.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    const holdsTalents = !Array.isArray(types) || types.length === 0 || types.includes("talent");
    out.push({ slug: s, displayName, isDefault, holdsTalents });
  }
  return out;
}
