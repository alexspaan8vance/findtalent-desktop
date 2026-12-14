'use server';

import { headers } from 'next/headers';
import { z } from 'zod';

import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { createPasswordResetToken } from '@/lib/auth-helpers';
import { sendEmail } from '@/lib/email';
import { getBrandConfig } from '@/lib/brand/config';
import { authRateIdentity, consumeAuthRate } from '@/lib/auth-ratelimit';
import { trustedClientIp } from '@/lib/client-ip';
import { reportError } from '@/lib/observability/report';

const forgotSchema = z.object({
  email: z.string().email(),
});

export type ForgotState = {
  // `done` is set once the request has been processed, regardless of whether
  // the email actually exists — the UI always shows the same neutral message
  // so an attacker can't probe which addresses have accounts.
  done: boolean;
};

export async function forgotPasswordAction(
  _prev: ForgotState,
  formData: FormData,
): Promise<ForgotState> {
  const raw = { email: String(formData.get('email') ?? '').trim().toLowerCase() };
  const parsed = forgotSchema.safeParse(raw);
  // Even on a malformed email we report success — no enumeration, no hints.
  if (!parsed.success) {
    return { done: true };
  }

  const { email } = parsed.data;

  // Every well-formed request here SENDS AN EMAIL to an address the caller
  // chose, so an unbounded endpoint is a mail relay pointed at strangers from
  // our own domain. A blocked request returns the same neutral `done` as every
  // other outcome — a distinguishable 429 would reintroduce exactly the
  // enumeration oracle this flow is built to avoid.
  const rate = await consumeAuthRate(
    'forgot-password',
    authRateIdentity({ email, ip: await clientIp() }),
  );
  if (!rate.allowed) return { done: true };

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, passwordHash: true },
  });

  // Only mint + send a link when there's a real, password-based account. We do
  // this silently — the response is identical whether or not the account
  // exists.
  if (user && user.passwordHash) {
    const token = await createPasswordResetToken(email);
    const base = env.NEXTAUTH_URL ?? 'http://localhost:3000';
    const url = `${base}/reset-password?token=${encodeURIComponent(token)}`;

    const brand = getBrandConfig().name;
    // A transport failure must not escape: sending only happens for accounts
    // that EXIST, so a thrown error tells the caller the address is real.
    try {
      await sendEmail({
        to: email,
        subject: `Reset your ${brand} password`,
        html: `
        <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 480px; margin: 0 auto;">
          <h2>Reset your password</h2>
          <p>We received a request to reset your ${brand} password. Click the link below to choose a new one. It expires in 1 hour.</p>
          <p><a href="${url}" style="display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Reset password</a></p>
          <p style="color:#666;font-size:13px">If you didn't request this, you can safely ignore this email.</p>
        </div>
      `,
      });
    } catch (err) {
      reportError(err, { scope: 'forgot-password.email' });
    }
    // Note: when email isn't configured sendEmail no-ops and returns false. We
    // intentionally don't surface that to the user (same neutral response).
  }

  return { done: true };
}

/** Trusted (rightmost) XFF hop; a rotating XFF must not mint fresh buckets. */
async function clientIp(): Promise<string> {
  try {
    return trustedClientIp(await headers()) || 'unknown';
  } catch {
    return 'unknown';
  }
}
