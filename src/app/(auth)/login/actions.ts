'use server';

import { z } from 'zod';
import { AuthError } from 'next-auth';
import { signIn } from '@/auth';
import { prisma } from '@/lib/db';
import { verifyPassword } from '@/lib/auth-helpers';

const loginSchema = z.object({
  email: z.string().email('Ongeldig e-mailadres'),
  password: z.string().min(1, 'Wachtwoord is verplicht'),
  from: z.string().optional(),
});

export type LoginState = {
  ok: boolean;
  error?: string;
  // Distinct signal for "credentials are correct but the email isn't verified
  // yet", so the UI can offer a resend link instead of a generic wrong-password
  // message. `unverifiedEmail` carries the (already-authenticated) address so
  // the resend form can pre-fill it. This only ever fires when the caller
  // already proved knowledge of the password, so it's not an enumeration oracle.
  unverified?: boolean;
  unverifiedEmail?: string;
};

const DEFAULT_REDIRECT = '/app/projects';

/**
 * A safe post-login redirect target is a same-site relative path only:
 * it starts with a single '/', not '//' (protocol-relative) and not '/\'
 * (backslash trick browsers may normalise to '//'), and carries no scheme
 * or host. Anything else falls back to the default app path to prevent
 * open redirects.
 */
function safeRedirectPath(value: string | undefined): string {
  if (!value) return DEFAULT_REDIRECT;
  if (value[0] !== '/') return DEFAULT_REDIRECT;
  if (value[1] === '/' || value[1] === '\\') return DEFAULT_REDIRECT;
  // Reject backslashes (browsers may normalise '\' -> '/', re-enabling the
  // protocol-relative trick) and any whitespace/control chars that could
  // smuggle a scheme or host past us.
  if (/[\\\s]/.test(value)) return DEFAULT_REDIRECT;
  return value;
}

export async function loginAction(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const raw = {
    email: String(formData.get('email') ?? '').trim().toLowerCase(),
    password: String(formData.get('password') ?? ''),
    from: String(formData.get('from') ?? '') || undefined,
  };
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: 'Ongeldig e-mailadres of wachtwoord' };
  }

  try {
    await signIn('credentials', {
      email: parsed.data.email,
      password: parsed.data.password,
      redirectTo: safeRedirectPath(parsed.data.from),
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof AuthError) {
      // signIn() returns the same null for wrong-password AND unverified-email
      // (the authorize() path deliberately gives no oracle). Re-check here on
      // the failure path ONLY: if the credentials are actually valid but the
      // email is unverified, surface a distinct result so the UI can offer a
      // resend link. Revealing this requires a correct password, so it's not an
      // enumeration vector. Any other failure stays a generic error.
      const user = await prisma.user.findUnique({
        where: { email: parsed.data.email },
        select: { passwordHash: true, emailVerifiedAt: true },
      });
      if (
        user?.passwordHash &&
        !user.emailVerifiedAt &&
        (await verifyPassword(parsed.data.password, user.passwordHash))
      ) {
        return {
          ok: false,
          unverified: true,
          unverifiedEmail: parsed.data.email,
        };
      }
      return { ok: false, error: 'Ongeldige inloggegevens.' };
    }
    throw err;
  }
}
