import { describe, expect, it } from 'vitest';

import { parseSourceRows } from '@/lib/eightvance/source-rows';

// Shape as returned by live 8vance /company/{id}/sources/ (neutral names).
const live = [
  { id: 1, source: { id: 771, name: 'child_one', display_name: 'Child One', accepted_types: ['talent', 'job'] }, company: 1, is_default: false },
  { id: 2, source: { id: 7, name: 'OnlineVacaturesNL', display_name: 'Online Vacatures NL', accepted_types: ['job'] }, company: 1, is_default: false },
  { id: 3, source: { id: 9, name: 'default', display_name: '8vance Talents', accepted_types: ['talent'] }, company: 1, is_default: false },
  { id: 4, source: { id: 800, name: 'parent_ecosystem', display_name: 'Parent Ecosystem', accepted_types: ['talent', 'job'] }, company: 1, is_default: true },
];

describe('parseSourceRows', () => {
  it('reads the live nested link rows (was parsed as zero sources)', () => {
    const rows = parseSourceRows(live);
    expect(rows.map((r) => r.slug)).toEqual(['child_one', 'OnlineVacaturesNL', 'default', 'parent_ecosystem']);
    expect(rows.find((r) => r.isDefault)?.slug).toBe('parent_ecosystem');
    expect(rows.find((r) => r.slug === 'OnlineVacaturesNL')?.holdsTalents).toBe(false);
    expect(rows.find((r) => r.slug === 'default')?.holdsTalents).toBe(true);
  });
  it('still reads the older shapes and a {results} envelope', () => {
    expect(parseSourceRows(['a', ' b ', 'a']).map((r) => r.slug)).toEqual(['a', 'b']);
    expect(parseSourceRows({ results: [{ name: 'x' }, { source: 'y' }] }).map((r) => r.slug)).toEqual(['x', 'y']);
    expect(parseSourceRows(null)).toEqual([]);
  });
});
