/**
 * Request rate-limiter for the unauthenticated / low-friction auth flows:
 * signup, forgot-password, resend-verification and change-password.
 *
 * `login-ratelimit.ts` counts FAILED password attempts and only guards sign-in.
 * These flows have no "failure" to count — every well-formed POST does real
 * work, and three of them SEND AN EMAIL. Unbounded, that is a mail relay
 * pointed at arbitrary inboxes from our own domain (reputation damage plus
 * unbounded User/VerificationToken rows), and on change-password it is an
 * unlimited online guessing oracle against the current password.
 *
 * Sliding window in memory, mirrored to Upstash Redis when configured so a
 * multi-instance deploy shares the counter. Same graceful-degradation contract
 * as the other limiters here: any Redis error falls back to in-memory and this
 * module never throws.
 */

import { getRedis } from '@/lib/eightvance/redis';

export type AuthRateBucket =
  | 'signup'
  | 'forgot-password'
  | 'resend-verification'
  | 'change-password'
  | 'change-email'
  | 'team-invite';

interface BucketConfig {
  /** Requests tolerated per identity inside one window. */
  max: number;
  /** Sliding window length in ms. */
  windowMs: number;
}

/**
 * Budgets are deliberately generous for a human and useless for a script: a
 * real person requests a password reset once, maybe twice, not fifty times.
 */
const BUCKETS: Record<AuthRateBucket, BucketConfig> = {
  signup: { max: 5, windowMs: 60 * 60_000 },
  'forgot-password': { max: 5, windowMs: 60 * 60_000 },
  'resend-verification': { max: 5, windowMs: 60 * 60_000 },
  'change-password': { max: 10, windowMs: 15 * 60_000 },
  'change-email': { max: 5, windowMs: 60 * 60_000 },
  'team-invite': { max: 20, windowMs: 60 * 60_000 },
};

interface Window {
  hits: number[];
}

const windows = new Map<string, Window>();

function bucketKey(bucket: AuthRateBucket, identity: string): string {
  return `${bucket}:${identity}`;
}

/** INCR a fixed-window counter; set TTL on first hit. Null on error/no-redis. */
async function redisIncrWindow(key: string, windowMs: number): Promise<number | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    const full = `rl:auth:${key}`;
    const n = await redis.incr(full);
    if (n === 1) await redis.pexpire(full, windowMs);
    return n;
  } catch {
    return null;
  }
}

export interface AuthRateResult {
  allowed: boolean;
  /** Whole-window backoff hint, in seconds. */
  retryAfterSec: number;
}

/**
 * Build a limiter identity. Email and IP are combined when both are known, so
 * neither rotating IPs nor rotating addresses alone buys a fresh budget.
 */
export function authRateIdentity(input: {
  email?: string | null;
  ip?: string | null;
  userId?: string | null;
}): string {
  if (input.userId) return `u:${input.userId}`;
  const email = (input.email ?? '').trim().toLowerCase();
  const ip = (input.ip ?? '').trim() || 'unknown';
  return email ? `e:${email}|ip:${ip}` : `ip:${ip}`;
}

/**
 * Consume one slot. When `allowed` is false the caller MUST stop before doing
 * the work — and, for the enumeration-safe flows, still return their usual
 * neutral response rather than admitting the address was rate-limited.
 */
export async function consumeAuthRate(
  bucket: AuthRateBucket,
  identity: string,
): Promise<AuthRateResult> {
  const cfg = BUCKETS[bucket];
  const key = bucketKey(bucket, identity);
  const now = Date.now();

  let w = windows.get(key);
  if (!w) {
    w = { hits: [] };
    windows.set(key, w);
  }
  const cutoff = now - cfg.windowMs;
  if (w.hits.length && w.hits[0]! < cutoff) {
    w.hits = w.hits.filter((t) => t >= cutoff);
  }
  w.hits.push(now);

  const distCount = await redisIncrWindow(key, cfg.windowMs);
  const count = distCount !== null ? Math.max(distCount, w.hits.length) : w.hits.length;

  if (count > cfg.max) {
    return { allowed: false, retryAfterSec: Math.ceil(cfg.windowMs / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Drop in-memory state. Called by tests; also keeps the map from growing
 * without bound in a long-lived process — entries whose window has fully
 * elapsed carry no information.
 */
export function _resetAuthRate(): void {
  windows.clear();
}

/** Evict fully-elapsed windows. Cheap enough to call from a scheduled sweep. */
export function pruneAuthRateWindows(now: number = Date.now()): void {
  for (const [key, w] of windows) {
    const bucket = key.slice(0, key.indexOf(':')) as AuthRateBucket;
    const cfg = BUCKETS[bucket];
    if (!cfg) continue;
    const cutoff = now - cfg.windowMs;
    if (!w.hits.some((t) => t >= cutoff)) windows.delete(key);
  }
}
