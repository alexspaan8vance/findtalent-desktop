import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { peekSignupToken } from '@/lib/auth-helpers';
import { confirmEmailAction } from './actions';

type SearchParams = Promise<{ token?: string; from?: string; status?: string }>;

/**
 * Email verification landing page.
 *
 * The link in the email lands here with a token, and this page only READS that
 * token — confirming is a POST through `confirmEmailAction`. Mail security
 * gateways and link previews fetch every URL in a message before delivery; when
 * the GET consumed the token, the recipient's own click always arrived second
 * and showed "invalid or already used".
 *
 * `?status=` renders the outcome after the POST redirect, so the result page
 * carries no token and survives a reload.
 */
export const dynamic = 'force-dynamic';

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { token, from, status } = await searchParams;
  const t = await getTranslations('auth');

  if (status === 'done') {
    const next = from === 'signup' ? '/billing/choose-plan' : '/login';
    return (
      <Layout title={t('verifyDoneTitle')}>
        <p className="text-sm text-zinc-600">
          {next === '/billing/choose-plan'
            ? t('verifyDonePickPlan')
            : t('verifyDoneSignIn')}
        </p>
        <Link
          href={next}
          className="mt-6 inline-block rounded-lg bg-zinc-900 px-4 py-2 text-sm text-white"
        >
          {t('verifyContinue')}
        </Link>
      </Layout>
    );
  }

  if (status === 'expired' || status === 'invalid') {
    return <InvalidLink expired={status === 'expired'} t={t} />;
  }

  if (!token) {
    return (
      <Layout title={t('verifyCheckTitle')}>
        <p className="text-sm text-zinc-600">{t('verifyCheckBody')}</p>
        <p className="mt-6 text-xs text-zinc-500">
          {t('verifyWrongAccount')}{' '}
          <Link href="/signup" className="underline">
            {t('verifyStartOver')}
          </Link>
          .
        </p>
      </Layout>
    );
  }

  const peek = await peekSignupToken(token);
  if (!peek.ok) {
    return <InvalidLink expired={peek.reason === 'expired'} t={t} />;
  }

  return (
    <Layout title={t('verifyConfirmTitle')}>
      <p className="text-sm text-zinc-600">{t('verifyConfirmBody')}</p>
      <form action={confirmEmailAction} className="mt-6">
        <input type="hidden" name="token" value={token} />
        {from === 'signup' ? <input type="hidden" name="from" value="signup" /> : null}
        <button
          type="submit"
          className="inline-block rounded-lg bg-zinc-900 px-4 py-2 text-sm text-white"
        >
          {t('verifyConfirmCta')}
        </button>
      </form>
    </Layout>
  );
}

function InvalidLink({
  expired,
  t,
}: {
  expired: boolean;
  t: Awaited<ReturnType<typeof getTranslations<'auth'>>>;
}) {
  return (
    <Layout title={t('verifyInvalidTitle')}>
      <p className="text-sm text-zinc-600">
        {expired ? t('verifyInvalidExpired') : t('verifyInvalidUsed')}
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Link
          href="/login"
          className="inline-block rounded-lg bg-zinc-900 px-4 py-2 text-sm text-white"
        >
          {t('verifyInvalidSignIn')}
        </Link>
        {/* The resend form lives on /verify-email-sent (there is no standalone
            /resend-verification route — only its action + form component). */}
        <Link
          href="/verify-email-sent"
          className="inline-block rounded-lg border border-zinc-300 px-4 py-2 text-sm text-zinc-800"
        >
          {t('verifyInvalidResend')}
        </Link>
      </div>
    </Layout>
  );
}

function Layout({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col justify-center px-6">
      <h1 className="mb-4 text-2xl font-semibold text-zinc-900">{title}</h1>
      {children}
    </div>
  );
}
