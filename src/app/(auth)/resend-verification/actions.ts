'use server';

import { headers } from 'next/headers';
import { z } from 'zod';

import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { createSignupToken } from '@/lib/auth-helpers';
import { sendEmail } from '@/lib/email';
import { getBrandConfig } from '@/lib/brand/config';
import { authRateIdentity, consumeAuthRate } from '@/lib/auth-ratelimit';
import { trustedClientIp } from '@/lib/client-ip';
import { reportError } from '@/lib/observability/report';

const resendSchema = z.object({
  email: z.string().email(),
});

export type ResendState = {
  // `done` is set once the request has been processed, regardless of whether an
  // account exists or is already verified — the UI always shows the same
  // neutral message so an attacker can't probe which addresses have (unverified)
  // accounts. Mirrors the enumeration-safe forgot-password flow.
  done: boolean;
};

export async function resendVerificationAction(
  _prev: ResendState,
  formData: FormData,
): Promise<ResendState> {
  const raw = { email: String(formData.get('email') ?? '').trim().toLowerCase() };
  const parsed = resendSchema.safeParse(raw);
  // Even on a malformed email we report success — no enumeration, no hints.
  if (!parsed.success) {
    return { done: true };
  }

  const { email } = parsed.data;

  // Bounded for the same reason as forgot-password: this endpoint mails an
  // address the caller picked. Blocked requests keep the neutral response.
  const rate = await consumeAuthRate(
    'resend-verification',
    authRateIdentity({ email, ip: await clientIp() }),
  );
  if (!rate.allowed) return { done: true };

  const user = await prisma.user.findUnique({
    where: { email },
    select: { passwordHash: true, emailVerifiedAt: true },
  });

  // Only mint + send a fresh verification link for a real, password-based
  // account that is NOT yet verified. Done silently — the response is identical
  // whether the account is missing, already verified, or genuinely pending.
  if (user && user.passwordHash && !user.emailVerifiedAt) {
    const token = await createSignupToken(email);
    const base = env.NEXTAUTH_URL ?? 'http://localhost:3000';
    const url = `${base}/verify-email?token=${encodeURIComponent(token)}&from=signup`;

    // Mirrors the signup verification email exactly (same subject/body/link).
    const brand = getBrandConfig().name;
    // A transport failure must not escape: sending only happens for accounts
    // that exist and are unverified, so a thrown error would tell the caller
    // exactly that about the address they typed.
    try {
      await sendEmail({
        to: email,
        subject: `Verify your ${brand} account`,
        html: `
        <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 480px; margin: 0 auto;">
          <h2>Welcome to ${brand}</h2>
          <p>Please verify your email by clicking the link below. It expires in 24 hours.</p>
          <p><a href="${url}" style="display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Verify email</a></p>
        </div>
      `,
      });
    } catch (err) {
      reportError(err, { scope: 'resend-verification.email' });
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
