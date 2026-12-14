'use server';

import { redirect } from 'next/navigation';

import { prisma } from '@/lib/db';
import { consumeSignupToken } from '@/lib/auth-helpers';

/**
 * Confirm an email address. POST-only on purpose: the token is spent here and
 * nowhere else, so mail scanners and link previews (which only ever issue GET)
 * can no longer burn a verification link before its owner clicks it.
 *
 * Redirect targets carry no token, so the result page is safe to reload and to
 * share in a screenshot.
 */
export async function confirmEmailAction(formData: FormData): Promise<void> {
  const token = String(formData.get('token') ?? '').trim();
  const from = String(formData.get('from') ?? '').trim();

  if (!token) redirect('/verify-email?status=invalid');

  const result = await consumeSignupToken(token);
  if (!result.ok) {
    redirect(`/verify-email?status=${result.reason === 'expired' ? 'expired' : 'invalid'}`);
  }

  await prisma.user.update({
    where: { email: result.email },
    data: { emailVerifiedAt: new Date() },
  });

  redirect(`/verify-email?status=done${from === 'signup' ? '&from=signup' : ''}`);
}
