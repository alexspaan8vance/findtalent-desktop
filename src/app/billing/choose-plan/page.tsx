import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth-helpers';
import { PLAN_TIERS, EXTRA_CREDIT_PRICE_EUR } from '@/lib/stripe/plans';
import { startCheckoutAction, startCreditPackAction } from './actions';
import { SubmitButton } from './submit-button';

export default async function ChoosePlanPage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string }>;
}) {
  const user = await requireUser();
  const isAdmin = user.role === 'ADMIN';
  const sp = searchParams ? await searchParams : undefined;
  const showError = sp?.error === 'unavailable';
  const plans = await prisma.plan.findMany({ where: { active: true } });
  const t = await getTranslations('billing');
  // Match DB rows to tiers by the STABLE tier key (persisted on
  // `featuresJson.tierKey`), never by display name — an admin can rename a plan,
  // which would leave the tier without its row and wrongly lock it even though
  // checkout (keyed on tier.key) still works.
  const planByKey = new Map(
    PLAN_TIERS.map((tier) => {
      const row = plans.find((p) => {
        const features = (p.featuresJson ?? {}) as { tierKey?: string };
        return features.tierKey === tier.key;
      });
      return [tier.key, row] as const;
    }),
  );

  const hasSeeded = plans.length > 0;
  return (
    <div className="relative mx-auto max-w-5xl px-6 py-12">
      {/* Uitweg. Deze pagina valt buiten de /app-layout en heeft dus geen
          navigatie; een net geverifieerd account landt hier direct vanuit
          /verify-email. Staat Stripe niet ingericht, dan is elke plan-knop
          disabled en is dit een doodlopende straat. Een abonnement is
          alleen nodig om contactgegevens van een kandidaat te onthullen —
          vacatures plaatsen kost niets. */}
      <Link
        href="/app/dashboard"
        aria-label={t('skipAria')}
        className="absolute right-4 top-6 inline-flex h-9 w-9 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
      >
        <span aria-hidden="true" className="text-xl leading-none">&#10005;</span>
      </Link>
      <h1 className="pr-12 text-3xl font-semibold tracking-tight text-zinc-900">{t('title')}</h1>
      <p className="mt-2 text-zinc-600">{t('subtitle')}</p>

      {showError && (
        <div className="mt-6 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {t('unavailable')}
        </div>
      )}

      {!hasSeeded && isAdmin && (
        <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Plans are not seeded yet. Run <code>npm run stripe:seed</code> on the server to
          create the Stripe products + prices.
        </div>
      )}

      <div className="mt-10 grid gap-6 sm:grid-cols-3">
        {PLAN_TIERS.map((tier) => {
          const row = planByKey.get(tier.key);
          // Show the LIVE price/credits from the DB row (an admin may have
          // edited them); fall back to the static tier constant when unseeded.
          const priceEur = row?.priceEur ?? tier.priceEur;
          const credits = row?.creditsPerPeriod ?? tier.creditsPerPeriod;
          return (
            <div
              key={tier.key}
              className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm"
            >
              <div className="text-sm font-medium uppercase tracking-wide text-zinc-500">
                {tier.name}
              </div>
              <div className="mt-3 text-3xl font-semibold text-zinc-900">
                €{priceEur}
                <span className="ml-1 text-sm font-normal text-zinc-500">{t('perPeriod')}</span>
              </div>
              <div className="mt-1 text-sm text-zinc-600">
                {credits === 1
                  ? t('revealsPerPeriodOne', { count: credits })
                  : t('revealsPerPeriodOther', { count: credits })}
              </div>
              <form action={startCheckoutAction} className="mt-6">
                <input type="hidden" name="planKey" value={tier.key} />
                <SubmitButton
                  disabled={!row}
                  className="w-full rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                  label={row ? t('subscribe') : t('notAvailable')}
                  pendingLabel={t('processing')}
                />
              </form>
            </div>
          );
        })}
      </div>

      <section className="mt-12 rounded-2xl border border-zinc-200 bg-white p-6">
        <h2 className="text-lg font-medium text-zinc-900">{t('extraTitle')}</h2>
        <p className="mt-1 text-sm text-zinc-600">
          {t('extraBody', { price: EXTRA_CREDIT_PRICE_EUR })}
        </p>
        <form action={startCreditPackAction} className="mt-4 flex items-center gap-3">
          <label htmlFor="qty" className="text-sm text-zinc-600">
            {t('quantity')}
          </label>
          <input
            id="qty"
            name="quantity"
            type="number"
            min={1}
            max={50}
            defaultValue={1}
            className="w-20 rounded-md border border-zinc-300 px-2 py-1 text-sm"
          />
          <SubmitButton
            className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
            label={t('buyCredits')}
            pendingLabel={t('processing')}
          />
        </form>
      </section>

      <p className="mt-8 text-center text-sm">
        <Link
          href="/app/dashboard"
          className="font-medium text-zinc-900 underline underline-offset-2 hover:text-zinc-600"
        >
          {t('skipLink')}
        </Link>
        <span className="mt-1 block text-zinc-500">{t('skipHint')}</span>
      </p>
    </div>
  );
}

export const metadata = { title: 'Choose plan' };
