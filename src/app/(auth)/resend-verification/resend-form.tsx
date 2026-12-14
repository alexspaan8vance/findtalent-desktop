'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';

import { resendVerificationAction, type ResendState } from './actions';

const initialState: ResendState = { done: false };

/**
 * Enumeration-safe "resend verification email" form. When `email` is supplied
 * (e.g. from the login unverified-account result) the address is fixed via a
 * hidden field and only a button is shown; otherwise the user types an address.
 * The action always responds neutrally, so the UI shows the same confirmation
 * regardless of whether an account exists / is already verified.
 */
export function ResendVerificationForm({ email }: { email?: string }) {
  const [state, formAction, pending] = useActionState(
    resendVerificationAction,
    initialState,
  );
  const t = useTranslations('auth');

  if (state.done) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
        {t('resendDone')}
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-3">
      {email ? (
        <input type="hidden" name="email" value={email} />
      ) : (
        <div>
          <label htmlFor="resend-email" className="block text-sm font-medium text-gray-700">
            {t('resendEmailLabel')}
          </label>
          <input
            id="resend-email"
            name="email"
            type="email"
            required
            autoComplete="email"
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-gray-900 focus:outline-none"
          />
        </div>
      )}

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
      >
        {pending ? t('resendSending') : t('resendSubmit')}
      </button>
    </form>
  );
}
