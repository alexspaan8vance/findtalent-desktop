/**
 * Where people who are looking for WORK should go.
 *
 * This deploy is the employer side of a two-platform product: companies post
 * vacancies here, candidates keep their profile somewhere else. Anyone who
 * lands on this portal looking for a job is at the wrong door, and the only
 * useful thing we can do is point at the right one — a plain "you may not
 * register" leaves them stuck, and they will try again with another address.
 *
 * Configured with `TALENT_PLATFORM_URL`; unset means there is no other
 * platform to point at, and the UI simply omits the suggestion rather than
 * inventing a destination.
 */

export function getTalentPlatformUrl(
  locale?: string,
  source: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = (source.TALENT_PLATFORM_URL ?? '').trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  // Carry the reader's language over when the target understands one and the
  // operator hasn't pinned it themselves.
  if (locale && !url.searchParams.has('language')) {
    url.searchParams.set('language', locale === 'nl' ? 'nl' : 'eng');
  }
  return url.toString();
}
