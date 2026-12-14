import { getLocale, getTranslations } from 'next-intl/server';

import { getBrandConfig } from '@/lib/brand/config';
import { getTalentPlatformUrl } from '@/lib/talent-platform';

/**
 * Says, on every auth screen, WHICH of the two platforms this is — and offers
 * the other one to whoever is at the wrong door.
 *
 * Without this the sign-in and sign-up screens are indistinguishable from the
 * candidate platform's: same brand, same fields, no statement of audience. The
 * result was people creating employer accounts to look for work.
 */
export async function RoleNotice() {
  const t = await getTranslations('auth');
  const locale = await getLocale();
  const talentUrl = getTalentPlatformUrl(locale);
  const brand = getBrandConfig().name;

  return (
    <div className="mb-5">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        {brand} · {t('roleEmployerBadge')}
      </p>
      {talentUrl ? (
        <p className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
          {t('roleTalentPrompt')}{' '}
          <a
            href={talentUrl}
            className="font-medium text-gray-900 underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('roleTalentLink')}
          </a>
        </p>
      ) : null}
    </div>
  );
}
