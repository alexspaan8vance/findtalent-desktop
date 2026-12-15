/**
 * Feedback delivery.
 *
 * Every submission is stored in this deploy's DB first (see the Feedback
 * model), then forwarded best-effort to whatever is configured:
 *
 *  - FEEDBACK_CENTRAL_URL (desktop installs): the hosted findtalent web
 *    instance. Rows are POSTed to `<url>/api/feedback/ingest`, which stores
 *    them centrally (idempotent on the row id). Without this, desktop feedback
 *    never left the user's Mac (ALS-226).
 *  - FEEDBACK_WEBHOOK_URL (any deploy): an n8n webhook (→ Slack/Jira), so a
 *    new row also produces a notification.
 *
 * A row counts as delivered when every configured target accepted it. Rows
 * that are not delivered stay queued (delivered=false) and are retried by
 * {@link flushUndeliveredFeedback} — after each new submission and from
 * /api/cron/feedback-flush (the desktop app calls that on start + every 10 min).
 */

import { prisma } from '@/lib/db';

export interface FeedbackPayload {
  id: string;
  category: string;
  message: string;
  pageUrl?: string | null;
  appVersion?: string | null;
  userAgent?: string | null;
  userEmail?: string | null;
  targetText?: string | null;
  targetHref?: string | null;
  targetSelector?: string | null;
  screenshot?: string | null;
  createdAt: string;
}

export type FeedbackMode = 'central' | 'webhook' | 'local';

export interface DeliveryResult {
  delivered: boolean;
  error?: string;
}

function cleanUrl(v: string | undefined): string {
  return (v || '').trim().replace(/\/+$/, '');
}

function webhookUrl(): string {
  return cleanUrl(process.env.FEEDBACK_WEBHOOK_URL);
}

function centralUrl(): string {
  return cleanUrl(process.env.FEEDBACK_CENTRAL_URL);
}

function timeoutMs(): number {
  return Number.parseInt(process.env.FEEDBACK_TIMEOUT_MS ?? '8000', 10);
}

/**
 * Where feedback from this deploy ends up, for the UI message:
 * central = a desktop install that forwards to the web instance;
 * webhook = stored here + notification; local = stored here only.
 */
export function feedbackMode(): FeedbackMode {
  if (centralUrl()) return 'central';
  if (webhookUrl()) return 'webhook';
  return 'local';
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<DeliveryResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return { delivered: false, error: `${res.status}` };
    return { delivered: true };
  } catch (err) {
    return { delivered: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** Forward to the n8n webhook only. Never throws. */
export async function forwardToWebhook(
  payload: FeedbackPayload,
  source = 'findtalent-desktop',
): Promise<DeliveryResult> {
  const url = webhookUrl();
  if (!url) return { delivered: false, error: 'no FEEDBACK_WEBHOOK_URL configured' };
  const r = await postJson(url, { source, ...payload });
  return r.delivered ? r : { delivered: false, error: `webhook ${r.error}` };
}

/** Send to the central web instance's ingest endpoint. Never throws. */
export async function forwardToCentral(payload: FeedbackPayload): Promise<DeliveryResult> {
  const url = centralUrl();
  if (!url) return { delivered: false, error: 'no FEEDBACK_CENTRAL_URL configured' };
  // No screenshot: the widget doesn't capture one, and the ingest drops it.
  const rest: FeedbackPayload = { ...payload };
  delete rest.screenshot;
  const r = await postJson(`${url}/api/feedback/ingest`, rest, { 'x-findtalent-source': 'desktop' });
  return r.delivered ? r : { delivered: false, error: `central ${r.error}` };
}

/**
 * Forward to every configured target. delivered = all configured targets
 * accepted it (and at least one is configured). Never throws.
 */
export async function forwardFeedback(payload: FeedbackPayload): Promise<DeliveryResult> {
  const hasCentral = !!centralUrl();
  const hasWebhook = !!webhookUrl();
  if (!hasCentral && !hasWebhook) {
    return { delivered: false, error: 'no FEEDBACK_CENTRAL_URL or FEEDBACK_WEBHOOK_URL configured' };
  }
  const results: DeliveryResult[] = [];
  if (hasCentral) results.push(await forwardToCentral(payload));
  if (hasWebhook) results.push(await forwardToWebhook(payload));
  const errors = results.filter((r) => !r.delivered).map((r) => r.error);
  return errors.length ? { delivered: false, error: errors.join('; ') } : { delivered: true };
}

type FeedbackRow = {
  id: string;
  category: string;
  message: string;
  pageUrl: string | null;
  appVersion: string | null;
  userAgent: string | null;
  userEmail: string | null;
  targetText: string | null;
  targetHref: string | null;
  targetSelector: string | null;
  screenshot: string | null;
  createdAt: Date;
};

export function rowToPayload(row: FeedbackRow): FeedbackPayload {
  return {
    id: row.id,
    category: row.category,
    message: row.message,
    pageUrl: row.pageUrl,
    appVersion: row.appVersion,
    userAgent: row.userAgent,
    userEmail: row.userEmail,
    targetText: row.targetText,
    targetHref: row.targetHref,
    targetSelector: row.targetSelector,
    screenshot: row.screenshot,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Forward one stored row and record the outcome on it. */
export async function deliverRow(row: FeedbackRow): Promise<DeliveryResult> {
  const result = await forwardFeedback(rowToPayload(row));
  await prisma.feedback.update({
    where: { id: row.id },
    data: {
      delivered: result.delivered,
      deliveryError: result.delivered ? null : (result.error ?? null),
    },
  });
  return result;
}

let flushing: Promise<{ tried: number; delivered: number }> | null = null;

/**
 * Retry queued rows (delivered=false), oldest first. Only rows given in THIS
 * deploy (source null) — rows received from desktops are already central; the
 * ingest attempted their webhook once. No-op when nothing is configured.
 * Single-flight: concurrent calls share one run. Stops at the first failure
 * (target down / offline) and leaves the rest for the next round.
 */
export function flushUndeliveredFeedback(
  opts: { limit?: number; excludeId?: string } = {},
): Promise<{ tried: number; delivered: number }> {
  if (feedbackMode() === 'local') return Promise.resolve({ tried: 0, delivered: 0 });
  if (flushing) return flushing;
  flushing = (async () => {
    const rows = await prisma.feedback.findMany({
      where: {
        delivered: false,
        source: null,
        ...(opts.excludeId ? { id: { not: opts.excludeId } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: opts.limit ?? 20,
    });
    let delivered = 0;
    let tried = 0;
    for (const row of rows) {
      tried++;
      const r = await deliverRow(row);
      if (!r.delivered) break;
      delivered++;
    }
    return { tried, delivered };
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

const CATEGORIES = new Set(['bug', 'idea', 'other']);

function clip(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

export interface IngestInput {
  externalId: string;
  category: string;
  message: string;
  pageUrl: string | null;
  appVersion: string | null;
  userAgent: string | null;
  userEmail: string | null;
  targetText: string | null;
  targetHref: string | null;
  targetSelector: string | null;
  createdAt: Date | null;
}

/** Validate a desktop ingest body. Returns null when unusable. Pure. */
export function parseIngestBody(body: unknown): IngestInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const externalId = clip(b.id, 64);
  const message = clip(b.message, 5000);
  if (!externalId || !/^[A-Za-z0-9_-]+$/.test(externalId) || !message) return null;
  const created = typeof b.createdAt === 'string' ? new Date(b.createdAt) : null;
  return {
    externalId,
    category: CATEGORIES.has(String(b.category)) ? String(b.category) : 'bug',
    message,
    pageUrl: clip(b.pageUrl, 1000),
    appVersion: clip(b.appVersion, 50),
    userAgent: clip(b.userAgent, 500),
    userEmail: clip(b.userEmail, 320),
    targetText: clip(b.targetText, 2000),
    targetHref: clip(b.targetHref, 1000),
    targetSelector: clip(b.targetSelector, 500),
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
  };
}
