import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';

export type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
};

// --------------------------------------------------------------------------
// Transport selection
// --------------------------------------------------------------------------
//
// Two ways to send, checked in order:
//   1. SMTP (preferred) — send through a real mailbox (e.g. hr@example.com
//      on the domain's own mail host). No third-party ESP needed. Enabled by
//      SMTP_HOST; auth is optional (SMTP_USER/SMTP_PASS) for hosts that need it.
//   2. Resend — transactional ESP, enabled by RESEND_API_KEY.
// MAIL_FROM is the from address either way. When neither transport is
// configured, sendEmail() logs and no-ops (returns false) instead of throwing,
// so flows like signup still run on a minimally-configured deploy.

let smtp: Transporter | null = null;
function getSmtp(): Transporter | null {
  const host = process.env.SMTP_HOST;
  if (!host) return null;
  if (!smtp) {
    const port = Number.parseInt(process.env.SMTP_PORT ?? '587', 10);
    const user = process.env.SMTP_USER;
    smtp = nodemailer.createTransport({
      host,
      port,
      // Implicit TLS on 465; STARTTLS on 587/25. Override with SMTP_SECURE.
      secure: process.env.SMTP_SECURE
        ? process.env.SMTP_SECURE === 'true'
        : port === 465,
      auth: user ? { user, pass: process.env.SMTP_PASS ?? '' } : undefined,
    });
  }
  return smtp;
}

// Lazy Resend singleton — constructing Resend with an empty key throws at
// import time, which would crash any route that transitively imports this
// module (e.g. signup) on a deploy without email configured.
let resendClient: Resend | null = null;
function getResend(): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  if (!resendClient) resendClient = new Resend(key);
  return resendClient;
}

/**
 * Whether transactional email is configured: MAIL_FROM plus at least one
 * transport (SMTP or Resend). When false, {@link sendEmail} no-ops by design —
 * callers (e.g. the notification deliver loop) use this to distinguish "email
 * intentionally off" (treat as success / skip) from a genuine send failure.
 */
export function isEmailConfigured(): boolean {
  return Boolean(
    process.env.MAIL_FROM && (process.env.SMTP_HOST || process.env.RESEND_API_KEY),
  );
}

/**
 * Send a transactional email via SMTP (preferred) or Resend. When no transport
 * is configured (no SMTP_HOST/RESEND_API_KEY, or no MAIL_FROM) we log and no-op
 * instead of throwing, so flows like signup still work on a minimally-configured
 * deploy. Returns whether the email was actually sent.
 */
export async function sendEmail({ to, subject, html }: SendEmailInput): Promise<boolean> {
  const from = process.env.MAIL_FROM;
  if (!from) {
    // eslint-disable-next-line no-console
    console.warn(`[email] MAIL_FROM missing — skipping "${subject}" to ${to}`);
    return false;
  }

  const smtpTransport = getSmtp();
  if (smtpTransport) {
    await smtpTransport.sendMail({ from, to, subject, html });
    return true;
  }

  const resend = getResend();
  if (resend) {
    const result = await resend.emails.send({ from, to, subject, html });
    if (result.error) {
      throw new Error(`Resend send failed: ${result.error.message}`);
    }
    return true;
  }

  // eslint-disable-next-line no-console
  console.warn(
    `[email] not configured (SMTP_HOST/RESEND_API_KEY missing) — skipping "${subject}" to ${to}`,
  );
  return false;
}
