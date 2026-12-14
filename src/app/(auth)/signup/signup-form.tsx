'use client';

import { Suspense, useActionState, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { signupAction, type SignupState } from './actions';

const initialState: SignupState = { ok: false };

export default function SignupFormShell({
  allowedDomains,
  talentPlatformUrl,
  roleNotice,
}: {
  /** Domains allowed to register (empty = no domain restriction). Hint only — the server action re-validates. */
  allowedDomains: string[];
  /** Where job seekers belong, so a refused personal address can route them. */
  talentPlatformUrl: string | null;
  /** Server-rendered audience banner: says WHICH platform this form belongs to. */
  roleNotice?: React.ReactNode;
}) {
  // useSearchParams() needs a Suspense boundary to avoid a CSR bailout at build.
  return (
    <Suspense>
      <SignupForm
        allowedDomains={allowedDomains}
        talentPlatformUrl={talentPlatformUrl}
        roleNotice={roleNotice}
      />
    </Suspense>
  );
}

function SignupForm({
  allowedDomains,
  talentPlatformUrl,
  roleNotice,
}: {
  allowedDomains: string[];
  talentPlatformUrl: string | null;
  roleNotice?: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(signupAction, initialState);
  const t = useTranslations('auth');
  // Pre-fill from a team invite link (?email=...). Read-only convenience —
  // signupAction still validates + lowercases the submitted value.
  const searchParams = useSearchParams();
  const invitedEmail = searchParams.get('email') ?? '';

  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mismatchError, setMismatchError] = useState<string | null>(null);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (password !== confirmPassword) {
      e.preventDefault();
      setMismatchError(t('passwordMismatch'));
    } else {
      setMismatchError(null);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-8 shadow-sm">
        {roleNotice}
        <h1 className="text-2xl font-semibold text-gray-900">{t('signupTitle')}</h1>
        <p className="mt-1 text-sm text-gray-500">{t('signupSubtitle')}</p>

        <form action={formAction} onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700">
              {t('emailLabel')}
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              defaultValue={invitedEmail}
              autoComplete="email"
              className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-gray-900 focus:outline-none"
            />
            {allowedDomains.length > 0 && (
              <p className="mt-1 text-xs text-gray-500">
                {t('signupAllowedDomains', {
                  domains: allowedDomains.map((d) => `@${d}`).join(', '),
                })}
              </p>
            )}
            {state.fieldErrors?.email && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {state.fieldErrors.email}
              </p>
            )}
            {/* A personal address here almost always means a job seeker at the
                wrong door. Refusing without a destination just makes them try
                another address; this hands them the right platform instead. */}
            {state.consumerEmail && talentPlatformUrl && (
              <p className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                {t('signupConsumerMailTalent')}{' '}
                <a
                  href={talentPlatformUrl}
                  className="font-medium text-gray-900 underline"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('roleTalentLink')}
                </a>
              </p>
            )}
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-gray-700">
              {t('passwordLabel')}
            </label>
            <div className="relative mt-1">
              <input
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={10}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="block w-full rounded-lg border border-gray-300 px-3 py-2 pr-16 text-sm focus:border-gray-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-xs font-medium text-gray-500 hover:text-gray-900"
              >
                {showPassword ? t('hidePassword') : t('showPassword')}
              </button>
            </div>
            <p className="mt-1 text-xs text-gray-500">{t('passwordHint')}</p>
            {state.fieldErrors?.password && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {state.fieldErrors.password}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="confirmPassword"
              className="block text-sm font-medium text-gray-700"
            >
              {t('confirmPasswordLabel')}
            </label>
            <div className="relative mt-1">
              <input
                id="confirmPassword"
                name="confirmPassword"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={10}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-gray-900 focus:outline-none"
              />
            </div>
            {mismatchError && (
              <p role="alert" className="mt-1 text-xs text-red-600">
                {mismatchError}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="consent" className="flex items-start gap-2 text-sm text-gray-700">
              <input
                id="consent"
                name="consent"
                type="checkbox"
                required
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-900"
              />
              <span>
                {t('consentPrefix')}{' '}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-gray-900 underline"
                >
                  {t('consentTerms')}
                </a>{' '}
                {t('consentAnd')}{' '}
                <a
                  href="/privacy"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-gray-900 underline"
                >
                  {t('consentPrivacy')}
                </a>
                {t('consentSuffix')}
              </span>
            </label>
            {state.fieldErrors?.consent && (
              <p className="mt-1 text-xs text-red-600">{state.fieldErrors.consent}</p>
            )}
          </div>

          {state.error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
            >
              {state.error}
            </div>
          )}

          <button
            type="submit"
            disabled={pending}
            className="w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {pending ? t('signupSubmitting') : t('signupSubmit')}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-gray-500">
          {t('signupExistingAccount')}{' '}
          <a href="/login" className="font-medium text-gray-900 hover:underline">
            {t('loginTitle')}
          </a>
        </p>
      </div>
    </main>
  );
}
