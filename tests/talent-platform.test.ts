import { describe, it, expect } from 'vitest';

import { getTalentPlatformUrl } from '../src/lib/talent-platform';

/**
 * The auth screens use this to route job seekers to the other platform. A bad
 * value must degrade to "no suggestion" rather than rendering a broken or
 * attacker-supplied link next to a login form.
 */
describe('talent platform url', () => {
  const withUrl = (url: string) => ({ TALENT_PLATFORM_URL: url }) as unknown as NodeJS.ProcessEnv;

  it('is absent until configured', () => {
    expect(getTalentPlatformUrl('nl', {} as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(getTalentPlatformUrl('nl', withUrl('  '))).toBeNull();
  });

  it('carries the reader language over', () => {
    expect(getTalentPlatformUrl('nl', withUrl('https://talent.example.com/'))).toContain(
      'language=nl',
    );
    expect(getTalentPlatformUrl('de', withUrl('https://talent.example.com/'))).toContain(
      'language=eng',
    );
  });

  it('never overrides a language the operator pinned', () => {
    const url = getTalentPlatformUrl('nl', withUrl('https://talent.example.com/?language=eng'));
    expect(url).toContain('language=eng');
    expect(url).not.toContain('language=nl');
  });

  it('keeps existing query parameters', () => {
    const url = getTalentPlatformUrl('nl', withUrl('https://talent.example.com/?authState=login'));
    expect(url).toContain('authState=login');
  });

  it('refuses anything that is not a web URL', () => {
    expect(getTalentPlatformUrl('nl', withUrl('javascript:alert(1)'))).toBeNull();
    expect(getTalentPlatformUrl('nl', withUrl('not a url'))).toBeNull();
    expect(getTalentPlatformUrl('nl', withUrl('ftp://talent.example.com'))).toBeNull();
  });
});
