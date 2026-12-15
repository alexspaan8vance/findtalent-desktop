import { describe, expect, it } from 'vitest';

import { DEFAULT_REDIRECT, safeRedirectPath } from '@/lib/safe-redirect';

describe('safeRedirectPath', () => {
  it('maps /app (no page) to the projects list', () => {
    expect(DEFAULT_REDIRECT).toBe('/app/projects');
    for (const v of ['/app', '/app/', '/app?x=1']) expect(safeRedirectPath(v)).toBe('/app/projects');
  });
  it('keeps real same-site paths', () => {
    expect(safeRedirectPath('/app/projects/abc')).toBe('/app/projects/abc');
    expect(safeRedirectPath('/admin/companies')).toBe('/admin/companies');
    expect(safeRedirectPath('/apply')).toBe('/apply');
  });
  it('defaults when empty or unsafe', () => {
    for (const v of [undefined, '', 'https://evil.example', '//evil', '/\\evil', '/a b']) {
      expect(safeRedirectPath(v)).toBe('/app/projects');
    }
  });
});
