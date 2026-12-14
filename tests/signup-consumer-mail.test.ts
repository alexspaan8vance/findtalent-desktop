import { describe, it, expect } from 'vitest';

import {
  emailDomain,
  getBlockedDomains,
  isConsumerEmailBlocked,
  isFreemailBlockEnabled,
} from '../src/lib/signup-policy';

/**
 * The portal sells to companies, so a signup must come from a company mailbox.
 * These tests pin the three behaviours that decide whether a stranger can get
 * an account: the built-in list, the operator's explicit overrides, and the
 * off-switch for whitelabel deploys that do want personal addresses.
 */
describe('consumer-mail blocking', () => {
  it('blocks the common consumer providers', () => {
    for (const email of [
      'someone@gmail.com',
      'Someone@GMAIL.com',
      'a.b@hotmail.nl',
      'x@icloud.com',
      'y@ukr.net',
      'z@mail.ru',
      'q@proton.me',
      'w@yopmail.com',
    ]) {
      expect(isConsumerEmailBlocked(email, {} as unknown as NodeJS.ProcessEnv)).toBe(true);
    }
  });

  it('allows real company domains', () => {
    for (const email of [
      'hr@acme-recruitment.nl',
      'alex.spaan@8vance.com',
      'petra@indigowebstudio.nl',
      'wingyang.li@orientalholding.com',
    ]) {
      expect(isConsumerEmailBlocked(email, {} as unknown as NodeJS.ProcessEnv)).toBe(false);
    }
  });

  it('matches the full domain, never a suffix', () => {
    // "mail.ru" is blocked; a company that merely ends in those letters is not.
    expect(isConsumerEmailBlocked('info@mail.ruimtebv.nl', {} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(isConsumerEmailBlocked('info@notgmail.com', {} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });

  it('an explicit allowlist entry overrides the blocklist', () => {
    const env = { SIGNUP_ALLOWED_DOMAINS: 'gmail.com' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('partner@gmail.com', env)).toBe(false);
    // …but only for that exact domain.
    expect(isConsumerEmailBlocked('other@hotmail.com', env)).toBe(true);
  });

  it('the "*" wildcard does not override the blocklist', () => {
    // '*' means "any company may self-register", not "any mailbox".
    const env = { SIGNUP_ALLOWED_DOMAINS: '*' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('someone@gmail.com', env)).toBe(true);
    expect(isConsumerEmailBlocked('hr@acme-recruitment.nl', env)).toBe(false);
  });

  it('SIGNUP_BLOCKED_DOMAINS adds to the list', () => {
    const env = { SIGNUP_BLOCKED_DOMAINS: 'concurrent.nl, @spam.example' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('sales@concurrent.nl', env)).toBe(true);
    expect(isConsumerEmailBlocked('x@spam.example', env)).toBe(true);
  });

  it('SIGNUP_BLOCK_FREEMAIL=false keeps only the operator list', () => {
    const env = {
      SIGNUP_BLOCK_FREEMAIL: 'false',
      SIGNUP_BLOCKED_DOMAINS: 'spam.example',
    } as unknown as NodeJS.ProcessEnv;
    expect(isFreemailBlockEnabled(env)).toBe(false);
    expect(isConsumerEmailBlocked('someone@gmail.com', env)).toBe(false);
    expect(isConsumerEmailBlocked('someone@spam.example', env)).toBe(true);
    expect(getBlockedDomains(env).size).toBe(1);
  });

  it('SIGNUP_ALLOWED_EMAILS exempts one address without opening its provider', () => {
    const env = { SIGNUP_ALLOWED_EMAILS: 'alex@gmail.com' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('alex@gmail.com', env)).toBe(false);
    expect(isConsumerEmailBlocked('someone.else@gmail.com', env)).toBe(true);
  });

  it('matches Gmail addresses through dots and +tags', () => {
    // Gmail delivers a.l.e.x+test@gmail.com to alex@gmail.com, so an exemption
    // that ignored those would be trivially bypassable — and, worse, would fail
    // to recognise the exempted person when they type their address with dots.
    const env = { SIGNUP_ALLOWED_EMAILS: 'alex@gmail.com' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('a.l.e.x@gmail.com', env)).toBe(false);
    expect(isConsumerEmailBlocked('alex+portal@gmail.com', env)).toBe(false);
    expect(isConsumerEmailBlocked('ALEX@Gmail.com', env)).toBe(false);
    // Dot-stripping is Gmail-specific: other providers treat dots as real.
    const other = { SIGNUP_ALLOWED_EMAILS: 'a.b@outlook.com' } as unknown as NodeJS.ProcessEnv;
    expect(isConsumerEmailBlocked('ab@outlook.com', other)).toBe(true);
    expect(isConsumerEmailBlocked('a.b@outlook.com', other)).toBe(false);
  });

  it('malformed input is not treated as blocked', () => {
    expect(isConsumerEmailBlocked('no-at-sign', {} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(emailDomain('no-at-sign')).toBeNull();
    expect(emailDomain('a@b.nl')).toBe('b.nl');
  });
});
