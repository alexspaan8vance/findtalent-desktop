import { redirect } from 'next/navigation';

const BRAND_NAME = process.env.BRAND_NAME ?? 'FindTalent';
const SUPPORT_EMAIL = process.env.BRAND_SUPPORT_EMAIL ?? 'privacy@findtalent.local';

export const metadata = { title: 'Privacy policy' };
// Read BRAND_PRIVACY_URL at request time (not baked at build) so the redirect
// target is configurable per deploy without a rebuild.
export const dynamic = 'force-dynamic';

export default function PrivacyPage() {
  // Whitelabel: when the deploy has its own legal pages elsewhere (e.g. the
  // marketing site), BRAND_PRIVACY_URL points there and every in-app link to
  // /privacy redirects to it instead of this built-in placeholder.
  const external = process.env.BRAND_PRIVACY_URL?.trim();
  if (external) redirect(external);
  return (
    <article className="mx-auto max-w-3xl px-6 py-16 prose prose-zinc">
      <h1>Privacy policy</h1>
      <p>
        This page summarises how {BRAND_NAME} processes personal data.
      </p>

      <h2>Data we process</h2>
      <ul>
        <li>Account: email, name, password hash, login timestamps.</li>
        <li>
          Billing: Stripe customer id and invoice metadata. Card data is held by Stripe,
          never by us.
        </li>
        <li>
          Talent data: skills, anonymized work history, location (province/country),
          retrieved from 8vance under your subscription. Full PII is only loaded into the
          encrypted reveal cache when you spend a credit to unlock a candidate.
        </li>
      </ul>

      <h2>How we store it</h2>
      <p>
        Tenant 8vance API secrets and reveal payloads are encrypted at rest with
        AES-256-GCM. Passwords are hashed with bcrypt.
      </p>

      <h2>Your rights</h2>
      <p>
        You can export your account data, request deletion of your profile, or correct
        any field by contacting{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
      </p>

      <h2>Sub-processors</h2>
      <ul>
        <li>Stripe (billing)</li>
        <li>Resend (transactional email)</li>
        <li>8vance (talent pool source)</li>
      </ul>
    </article>
  );
}
