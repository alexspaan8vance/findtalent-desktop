/**
 * Signup gating policy — who may self-register.
 *
 * Driven by `SIGNUP_ALLOWED_DOMAINS` (comma-separated email domains, e.g.
 * "8vance.com" or "8vance.com,example.org"; a leading '@' per entry is
 * tolerated). Resolution:
 *
 *   - contains "*"         → 'open': ANY domain may self-register (public,
 *                            multi-company signup). Explicit opt-in — you must
 *                            deliberately set `SIGNUP_ALLOWED_DOMAINS=*`, it is
 *                            never the default. New accounts still land in a
 *                            projects-only workspace (candidatesEnabled=false)
 *                            with no talent-pool access until an admin grants
 *                            it, and email verification is still required.
 *   - set (non-empty)      → 'domains': only emails whose domain is in the
 *                            list (case-insensitive, trimmed) may register.
 *   - unset/empty, prod    → 'closed': self-signup is DISABLED (fail-closed —
 *                            this app fronts a public Tailscale Funnel URL).
 *   - unset/empty, non-prod→ 'open': keep local dev/test frictionless.
 *
 * On top of that allowlist sits a consumer-mail BLOCKLIST (see
 * `isConsumerEmailBlocked`): this is a B2B hiring portal, so an account must
 * represent a company. A personal or disposable mailbox is rejected even in
 * 'open' mode — unless the operator explicitly allowlisted that exact domain,
 * which always wins (deliberate intent beats a heuristic).
 *
 * Pure + dependency-free so the server action, the signup page (server
 * component) and tests can all share it. Reads env at CALL time (not import
 * time) so runtime env changes and test stubs are honoured.
 */

import { FREEMAIL_DOMAINS } from './freemail-domains';

export type SignupPolicy =
  | { mode: 'open' }
  | { mode: 'closed' }
  | { mode: 'domains'; domains: string[] };

/** Parse the raw env value into a clean, lowercase domain list. */
export function parseAllowedDomains(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter((d) => d.length > 0);
}

export function getSignupPolicy(
  source: NodeJS.ProcessEnv = process.env,
): SignupPolicy {
  const raw = source.SIGNUP_ALLOWED_DOMAINS ?? '';
  // Explicit wildcard → fully open, multi-company self-registration (even in
  // production). Must be set deliberately; "*" is never a default.
  if (raw.split(',').some((d) => d.trim() === '*')) return { mode: 'open' };
  const domains = parseAllowedDomains(raw);
  if (domains.length > 0) return { mode: 'domains', domains };
  return (source.NODE_ENV ?? 'development') === 'production'
    ? { mode: 'closed' }
    : { mode: 'open' };
}

/**
 * Whether `email`'s domain passes `policy`. The caller normalises the email
 * (the signup action lowercases + trims before validation); we re-lowercase
 * defensively. 'closed' rejects everything — the caller should surface the
 * "registration disabled" message BEFORE the per-email check.
 */
export function isEmailAllowedBySignupPolicy(
  email: string,
  policy: SignupPolicy,
): boolean {
  if (policy.mode === 'open') return true;
  if (policy.mode === 'closed') return false;
  const domain = emailDomain(email);
  if (!domain) return false;
  return policy.domains.includes(domain);
}

/** Lowercased domain part, or null when `email` has no '@'. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

/**
 * Whether consumer-mail blocking is active. On by default (B2B portal); a
 * whitelabel deploy that genuinely wants personal mailboxes sets
 * `SIGNUP_BLOCK_FREEMAIL=false`.
 */
export function isFreemailBlockEnabled(
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (source.SIGNUP_BLOCK_FREEMAIL ?? '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(raw);
}

/**
 * The effective blocklist: the built-in consumer/disposable list (unless
 * disabled) plus anything in `SIGNUP_BLOCKED_DOMAINS`. The env list applies
 * even when the built-in list is off, so an operator can block a handful of
 * domains without opting into the whole heuristic.
 */
export function getBlockedDomains(
  source: NodeJS.ProcessEnv = process.env,
): ReadonlySet<string> {
  const extra = parseAllowedDomains(source.SIGNUP_BLOCKED_DOMAINS);
  if (!isFreemailBlockEnabled(source)) return new Set(extra);
  return new Set([...FREEMAIL_DOMAINS, ...extra]);
}

/**
 * True when `email` is a personal/disposable mailbox that may not self-register.
 *
 * An explicit entry in `SIGNUP_ALLOWED_DOMAINS` overrides the blocklist: if the
 * operator listed the domain by hand, that is a decision, not an accident. The
 * '*' wildcard does NOT override — it means "any company", not "any mailbox".
 */
export function isConsumerEmailBlocked(
  email: string,
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  if (isExemptEmail(email, source)) return false;
  if (parseAllowedDomains(source.SIGNUP_ALLOWED_DOMAINS).includes(domain)) {
    return false;
  }
  return getBlockedDomains(source).has(domain);
}

/**
 * Individual addresses that may register regardless of the blocklist, from
 * `SIGNUP_ALLOWED_EMAILS` (comma-separated, full addresses).
 *
 * Domain-level allowlisting is too blunt for the common case: letting one
 * person in from a personal mailbox — a founder, an early partner, someone
 * testing the funnel — should not open that provider to everyone. Gmail
 * addresses ignore dots and +tags, so those are normalised before comparing;
 * otherwise "a.b+test@gmail.com" would sneak past an entry for "ab@gmail.com".
 */
export function isExemptEmail(
  email: string,
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  const exempt = (source.SIGNUP_ALLOWED_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));
  if (exempt.length === 0) return false;
  const candidate = canonicalEmail(email);
  return exempt.some((e) => canonicalEmail(e) === candidate);
}

/** Lowercase, strip +tags, and drop dots in the local part for Gmail-style hosts. */
function canonicalEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at < 0) return clean;
  let local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.split('.').join('');
  }
  return `${local}@${domain}`;
}
