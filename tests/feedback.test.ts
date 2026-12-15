import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { forwardFeedback, type FeedbackPayload } from '@/lib/feedback';
import {
  consumeCvRate,
  cvRateKey,
  CV_RATE_MAX,
  _resetCvRate,
} from '@/lib/candidate/cv-ratelimit';

const payload: FeedbackPayload = {
  id: 'fb1',
  category: 'bug',
  message: 'link broken',
  createdAt: new Date(0).toISOString(),
};

describe('forwardFeedback', () => {
  afterEach(() => {
    delete process.env.FEEDBACK_WEBHOOK_URL;
    vi.restoreAllMocks();
  });

  it('no-ops when no webhook is configured', async () => {
    const res = await forwardFeedback(payload);
    expect(res.delivered).toBe(false);
    expect(res.error).toMatch(/no FEEDBACK_CENTRAL_URL or FEEDBACK_WEBHOOK_URL/);
  });

  it('POSTs to the webhook and reports delivered on 2xx', async () => {
    process.env.FEEDBACK_WEBHOOK_URL = 'https://hook.example/feedback';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 200 }),
    );
    const res = await forwardFeedback(payload);
    expect(res.delivered).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hook.example/feedback');
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({
      source: 'findtalent-desktop',
      id: 'fb1',
      message: 'link broken',
    });
  });

  it('reports the status on a non-2xx response', async () => {
    process.env.FEEDBACK_WEBHOOK_URL = 'https://hook.example/feedback';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
    const res = await forwardFeedback(payload);
    expect(res.delivered).toBe(false);
    expect(res.error).toMatch(/500/);
  });
});

// The feedback POST route bounds abuse with the same sliding-window limiter as
// the CV endpoints, but under its own `fb:` namespace so the two never share
// budget. These tests pin that wiring (the route itself just returns 429 when
// consumeCvRate says so).
describe('feedback rate-limit namespace', () => {
  beforeEach(() => _resetCvRate());
  afterEach(() => _resetCvRate());

  it('blocks after CV_RATE_MAX requests for one identity', async () => {
    const key = `fb:${cvRateKey({ userId: 'user-1' })}`;
    for (let i = 0; i < CV_RATE_MAX; i++) {
      expect((await consumeCvRate(key)).allowed).toBe(true);
    }
    const over = await consumeCvRate(key);
    expect(over.allowed).toBe(false);
    expect(over.retryAfterSec).toBeGreaterThan(0);
  });

  it('does not share budget with the CV endpoints for the same user', async () => {
    const fbKey = `fb:${cvRateKey({ userId: 'user-2' })}`;
    const cvKey = cvRateKey({ userId: 'user-2' });
    for (let i = 0; i < CV_RATE_MAX; i++) await consumeCvRate(fbKey);
    // Feedback bucket is now exhausted; the CV bucket must still be fresh.
    expect((await consumeCvRate(fbKey)).allowed).toBe(false);
    expect((await consumeCvRate(cvKey)).allowed).toBe(true);
  });
});
