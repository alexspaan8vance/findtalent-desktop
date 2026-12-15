/**
 * ALS-226: desktop feedback must reach the central web instance.
 *
 *  - forwardFeedback → FEEDBACK_CENTRAL_URL/api/feedback/ingest (marker header,
 *    no screenshot), combined with the webhook when both are set.
 *  - POST /api/feedback (desktop) → received only when the central instance
 *    accepted it; otherwise queued, and /api/cron/feedback-flush retries it.
 *  - POST /api/feedback/ingest → header guard, validation, idempotent on the
 *    desktop row id, webhook notification.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';

const authMock = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => null));
vi.mock('@/auth', () => ({ auth: authMock, signIn: vi.fn(), signOut: vi.fn() }));

import {
  feedbackMode,
  flushUndeliveredFeedback,
  forwardFeedback,
  parseIngestBody,
  type FeedbackPayload,
} from '@/lib/feedback';
import { _resetCvRate } from '@/lib/candidate/cv-ratelimit';
import { POST as feedbackPost } from '../src/app/api/feedback/route';
import { POST as ingestPost } from '../src/app/api/feedback/ingest/route';
import { POST as flushPost } from '../src/app/api/cron/feedback-flush/route';

const prisma = new PrismaClient();
const runTag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let seq = 0;
const rand = () => `${runTag}-${seq++}`;

const CENTRAL = 'https://central.example';
const payload: FeedbackPayload = {
  id: 'fbX1',
  category: 'bug',
  message: 'knop werkt niet',
  screenshot: 'data:image/png;base64,AAAA',
  createdAt: new Date(0).toISOString(),
};

function clearEnv() {
  delete process.env.FEEDBACK_WEBHOOK_URL;
  delete process.env.FEEDBACK_CENTRAL_URL;
}

async function mkUser() {
  const user = await prisma.user.create({ data: { email: `fb-${rand()}@t.local` } });
  authMock.mockResolvedValue({ user: { id: user.id, email: user.email, role: 'CUSTOMER' } });
  return user;
}

function feedbackReq(message: string) {
  return new Request('http://127.0.0.1:3000/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000' },
    body: JSON.stringify({ category: 'bug', message, appVersion: '0.1.8' }),
  });
}

function ingestReq(body: unknown, headers: Record<string, string> = { 'x-findtalent-source': 'desktop' }) {
  return new Request('http://127.0.0.1:3000/api/feedback/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${seq % 250}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  clearEnv();
  _resetCvRate();
  process.env.NEXTAUTH_URL = 'http://127.0.0.1:3000';
});
afterEach(() => {
  clearEnv();
  vi.restoreAllMocks();
});

describe('forwardFeedback → central', () => {
  it('mode reflects configuration', () => {
    expect(feedbackMode()).toBe('local');
    process.env.FEEDBACK_WEBHOOK_URL = 'https://hook.example/x';
    expect(feedbackMode()).toBe('webhook');
    process.env.FEEDBACK_CENTRAL_URL = `${CENTRAL}/`;
    expect(feedbackMode()).toBe('central');
  });

  it('POSTs to <central>/api/feedback/ingest with the marker header and no screenshot', async () => {
    process.env.FEEDBACK_CENTRAL_URL = `${CENTRAL}/`;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const res = await forwardFeedback(payload);
    expect(res.delivered).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${CENTRAL}/api/feedback/ingest`);
    expect((init as RequestInit).headers).toMatchObject({ 'x-findtalent-source': 'desktop' });
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toMatchObject({ id: 'fbX1', message: 'knop werkt niet' });
    expect(body.screenshot).toBeUndefined();
  });

  it('is only delivered when every configured target accepts', async () => {
    process.env.FEEDBACK_CENTRAL_URL = CENTRAL;
    process.env.FEEDBACK_WEBHOOK_URL = 'https://hook.example/x';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).startsWith(CENTRAL) ? new Response('{}', { status: 200 }) : new Response(null, { status: 502 }),
    );
    const res = await forwardFeedback(payload);
    expect(res.delivered).toBe(false);
    expect(res.error).toMatch(/webhook 502/);
  });

  it('reports a network failure (offline) without throwing', async () => {
    process.env.FEEDBACK_CENTRAL_URL = CENTRAL;
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const res = await forwardFeedback(payload);
    expect(res).toEqual({ delivered: false, error: 'central fetch failed' });
  });
});

describe('parseIngestBody', () => {
  it('accepts a desktop row and clips/normalises fields', () => {
    const p = parseIngestBody({ id: 'cmabc_1', message: '  hoi  ', category: 'weird', createdAt: '2026-12-15T10:00:00Z' });
    expect(p).toMatchObject({ externalId: 'cmabc_1', message: 'hoi', category: 'bug' });
    expect(p?.createdAt?.toISOString()).toBe('2026-12-15T10:00:00.000Z');
  });
  it('rejects missing message, missing/odd id, non-objects', () => {
    expect(parseIngestBody({ id: 'a1' })).toBeNull();
    expect(parseIngestBody({ message: 'x' })).toBeNull();
    expect(parseIngestBody({ id: '../etc', message: 'x' })).toBeNull();
    expect(parseIngestBody('x')).toBeNull();
    expect(parseIngestBody(null)).toBeNull();
  });
});

describe('POST /api/feedback (desktop install)', () => {
  it('received=true when the central instance accepts', async () => {
    process.env.FEEDBACK_CENTRAL_URL = CENTRAL;
    await mkUser();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const res = await feedbackPost(feedbackReq(`ok ${rand()}`));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true, delivered: true, received: true, queued: false, mode: 'central' });
    const row = await prisma.feedback.findUnique({ where: { id: json.id } });
    expect(row?.delivered).toBe(true);
  });

  it('offline → queued, then the cron flush delivers it', async () => {
    process.env.FEEDBACK_CENTRAL_URL = CENTRAL;
    process.env.CRON_SECRET = 'test-cron-secret-123';
    await mkUser();
    // Clear older queued rows from other tests so the flush order is ours.
    await prisma.feedback.updateMany({ where: { delivered: false, source: null }, data: { delivered: true } });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const res = await feedbackPost(feedbackReq(`offline ${rand()}`));
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, delivered: false, received: false, queued: true });
    let row = await prisma.feedback.findUnique({ where: { id: json.id } });
    expect(row?.delivered).toBe(false);
    expect(row?.deliveryError).toMatch(/central fetch failed/);

    // Unauthorized flush is refused.
    const denied = await flushPost(new Request('http://x/api/cron/feedback-flush', { method: 'POST' }));
    expect(denied.status).toBe(401);

    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    const flush = await flushPost(
      new Request('http://x/api/cron/feedback-flush', {
        method: 'POST',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      }),
    );
    expect(await flush.json()).toMatchObject({ ok: true, delivered: 1 });
    row = await prisma.feedback.findUnique({ where: { id: json.id } });
    expect(row?.delivered).toBe(true);
    expect(row?.deliveryError).toBeNull();
  });

  it('desktop without a central URL: stored locally, neither received nor queued', async () => {
    process.env.FINDTALENT_DESKTOP = '1';
    try {
      await mkUser();
      const res = await feedbackPost(feedbackReq(`desk-local ${rand()}`));
      expect(await res.json()).toMatchObject({ ok: true, received: false, queued: false, mode: 'local' });
    } finally {
      delete process.env.FINDTALENT_DESKTOP;
    }
  });

  it('web deploy without forwarding: stored = received (no queue)', async () => {
    await mkUser();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const res = await feedbackPost(feedbackReq(`web ${rand()}`));
    expect(await res.json()).toMatchObject({ ok: true, received: true, queued: false, mode: 'local' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await flushUndeliveredFeedback()).toEqual({ tried: 0, delivered: 0 });
  });
});

describe('POST /api/feedback/ingest', () => {
  it('404 without the desktop marker header', async () => {
    const res = await ingestPost(ingestReq({ id: 'x1', message: 'm' }, {}));
    expect(res.status).toBe(404);
  });

  it('400 on invalid body / JSON, 413 when too large', async () => {
    expect((await ingestPost(ingestReq({ id: 'x2' }))).status).toBe(400);
    expect((await ingestPost(ingestReq('{nope'))).status).toBe(400);
    expect((await ingestPost(ingestReq({ id: 'x3', message: 'a'.repeat(70_000) }))).status).toBe(413);
  });

  it('stores a desktop row once (idempotent) and drops screenshots', async () => {
    const extId = `desk_${rand()}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const body = { id: extId, message: 'Bob: zoekknop doet niets', category: 'idea', appVersion: '0.1.8', screenshot: 'data:x' };
    const first = await ingestPost(ingestReq(body));
    const j1 = await first.json();
    expect(first.status).toBe(200);
    expect(j1).toMatchObject({ ok: true, duplicate: false });
    const second = await ingestPost(ingestReq(body));
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true, id: j1.id });

    const rows = await prisma.feedback.findMany({ where: { source: 'desktop', externalId: extId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'idea', appVersion: '0.1.8', userId: null, screenshot: null });
  });

  it('notifies via the webhook when configured', async () => {
    process.env.FEEDBACK_WEBHOOK_URL = 'https://hook.example/x';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const extId = `desk_${rand()}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const res = await ingestPost(ingestReq({ id: extId, message: 'melding graag' }));
    const j = await res.json();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://hook.example/x');
    const row = await prisma.feedback.findUnique({ where: { id: j.id } });
    expect(row?.delivered).toBe(true);
  });
});
