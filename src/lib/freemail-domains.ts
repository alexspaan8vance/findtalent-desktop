/**
 * Consumer ("freemail") and disposable email domains.
 *
 * This app is a B2B hiring portal: an account represents a COMPANY, not a
 * person. Self-registration from a personal mailbox (gmail, hotmail, ukr.net,
 * …) or a throwaway inbox is therefore rejected — see `src/lib/signup-policy`.
 *
 * Kept as a plain sorted list (not a regex) so it stays greppable and trivially
 * extendable, and exported as a Set for O(1) lookups. Matching is on the FULL
 * domain, never a suffix: blocking "mail.ru" must not block "mail.ruimtebv.nl",
 * and a company that happens to host on a listed provider's *own* domain is a
 * deliberate operator decision (add it to SIGNUP_ALLOWED_DOMAINS).
 *
 * Extend at runtime with SIGNUP_BLOCKED_DOMAINS (comma-separated) rather than
 * editing this file for a one-off.
 */

const DOMAINS = [
  // Google
  'gmail.com',
  'googlemail.com',
  // Microsoft
  'hotmail.be',
  'hotmail.co.uk',
  'hotmail.com',
  'hotmail.de',
  'hotmail.fr',
  'hotmail.it',
  'hotmail.nl',
  'live.be',
  'live.co.uk',
  'live.com',
  'live.de',
  'live.nl',
  'msn.com',
  'outlook.be',
  'outlook.com',
  'outlook.de',
  'outlook.es',
  'outlook.fr',
  'outlook.it',
  'outlook.nl',
  // Apple
  'icloud.com',
  'mac.com',
  'me.com',
  // Yahoo / AOL
  'aol.com',
  'rocketmail.com',
  'yahoo.co.uk',
  'yahoo.com',
  'yahoo.de',
  'yahoo.fr',
  'yahoo.it',
  'yahoo.nl',
  'ymail.com',
  // Privacy-focused consumer mail
  'hushmail.com',
  'pm.me',
  'proton.me',
  'protonmail.ch',
  'protonmail.com',
  'tuta.io',
  'tutanota.com',
  // German / Austrian / Swiss consumer mail
  'freenet.de',
  'gmx.at',
  'gmx.ch',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  't-online.de',
  'web.de',
  // Generic consumer mail
  'fastmail.com',
  'mail.com',
  'zoho.com',
  'zohomail.com',
  // Dutch ISP mailboxes
  'casema.nl',
  'chello.nl',
  'hetnet.nl',
  'home.nl',
  'kpnmail.nl',
  'planet.nl',
  'quicknet.nl',
  'solcon.nl',
  'tele2.nl',
  'telfort.nl',
  'upcmail.nl',
  'versatel.nl',
  'xs4all.nl',
  'ziggo.nl',
  'zonnet.nl',
  // Belgian / French ISP mailboxes
  'free.fr',
  'laposte.net',
  'orange.fr',
  'scarlet.be',
  'skynet.be',
  'telenet.be',
  'wanadoo.fr',
  // Ukrainian / Russian consumer mail (relevant for this tenant's traffic)
  'bigmir.net',
  'bk.ru',
  'i.ua',
  'inbox.ru',
  'list.ru',
  'mail.ru',
  'meta.ua',
  'rambler.ru',
  'ukr.net',
  'ya.ru',
  'yandex.com',
  'yandex.ru',
  // Central / Eastern European consumer mail
  'abv.bg',
  'azet.sk',
  'centrum.cz',
  'email.cz',
  'gazeta.pl',
  'interia.pl',
  'mail.bg',
  'o2.pl',
  'onet.pl',
  'op.pl',
  'seznam.cz',
  'wp.pl',
  // Southern European consumer mail
  'alice.it',
  'libero.it',
  'sapo.pt',
  'terra.es',
  'tin.it',
  'virgilio.it',
  // Disposable / throwaway
  '10minutemail.com',
  'cock.li',
  'dispostable.com',
  'emailondeck.com',
  'getnada.com',
  'guerrillamail.com',
  'maildrop.cc',
  'mailinator.com',
  'mohmal.com',
  'sharklasers.com',
  'temp-mail.org',
  'tempmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
  // Example/reserved domains (RFC 2606) — never a real company
  'example.com',
  'example.net',
  'example.org',
] as const;

/** Full-domain lookup set. Lowercase, no leading '@'. */
export const FREEMAIL_DOMAINS: ReadonlySet<string> = new Set(DOMAINS);
