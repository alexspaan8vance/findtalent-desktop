'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { loginAction, type LoginState } from './actions';
import { ResendVerificationForm } from '../resend-verification/resend-form';

const initialState: LoginState = { ok: false };

export function LoginForm({
  from,
  verified,
  reset,
}: {
  from: string;
  verified?: boolean;
  reset?: boolean;
}) {
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  const t = useTranslations('auth');

  // Credentials are valid but the email isn't verified: swap the generic error
  // for a dedicated notice + resend form. Rendered OUTSIDE the login <form> to
  // avoid nesting forms (the resend control is its own <form>).
  if (state.unverified) {
    return (
      <div className="mt-6 space-y-4">
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
        >
          {t('loginUnverified')}
        </div>
        <ResendVerificationForm email={state.unverifiedEmail} />
      </div>
    );
  }

  return (
    <form action={formAction} className="mt-6 space-y-4">
      <input type="hidden" name="from" value={from} />

      {verified && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {t('loginVerifiedBanner')}
        </div>
      )}

      {reset && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {t('loginResetBanner')}
        </div>
      )}

      <div>
        <label htmlFor="email" className="block text-sm font-medium text-gray-700">
          {t('emailLabel')}
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-gray-900 focus:outline-none"
        />
      </div>

      <div>
        <label htmlFor="password" className="block text-sm font-medium text-gray-700">
          {t('passwordLabel')}
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-gray-900 focus:outline-none"
        />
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
        {pending ? t('loginSubmitting') : t('loginSubmit')}
      </button>
    </form>
  );
}
