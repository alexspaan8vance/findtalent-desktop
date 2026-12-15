import { NextResponse } from 'next/server';

import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth-helpers';
import { deliverRow, feedbackMode, flushUndeliveredFeedback } from '@/lib/feedback';
import { csrfCheck } from '@/lib/csrf';
import { consumeCvRate, cvRateKey } from '@/lib/candidate/cv-ratelimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CATEGORIES = new Set(['bug', 'idea', 'other']);
const MAX_MSG = 5000;
const MAX_TEXT = 2000;
const MAX_SHOT = 3_000_000; // ~3MB data-URL cap; larger screenshots are dropped

function clip(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

export async function POST(req: Request) {
  // CSRF: this is a mutating, cookie-authed route — enforce the Origin allowlist
  // like every other mutating /api handler before touching the DB.
  const csrf = csrfCheck(req);
  if (csrf) return csrf;

  const user = await requireUser();

  // Bound how often one identity can persist feedback rows (each may carry a
  // ~3MB screenshot). Own namespace so it never shares budget with the CV
  // endpoints, but reuses the same sliding-window limiter infra.
  const rate = await consumeCvRate(`fb:${cvRateKey({ userId: user.id })}`);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  }

  const message = clip(body.message, MAX_MSG);
  if (!message) {
    return NextResponse.json({ error: 'message required' }, { status: 400 });
  }
  const category = CATEGORIES.has(String(body.category)) ? String(body.category) : 'bug';
  const shot = typeof body.screenshot === 'string' && body.screenshot.length <= MAX_SHOT
    ? body.screenshot
    : null;

  const row = await prisma.feedback.create({
    data: {
      userId: user.id,
      userEmail: user.email ?? null,
      category,
      message,
      pageUrl: clip(body.pageUrl, 1000),
      appVersion: clip(body.appVersion, 50),
      userAgent: clip(body.userAgent, 500),
      targetText: clip(body.targetText, MAX_TEXT),
      targetHref: clip(body.targetHref, 1000),
      targetSelector: clip(body.targetSelector, 500),
      screenshot: shot,
    },
  });

  // Best-effort forward (central web instance and/or webhook); the outcome is
  // recorded on the row, never fails the request. Undelivered rows stay queued.
  const mode = feedbackMode();
  const { delivered } = mode === 'local' ? { delivered: false } : await deliverRow(row);
  console.info(`[feedback] stored id=${row.id} category=${row.category} mode=${mode} delivered=${delivered}`);
  // Opportunistically retry older queued rows (e.g. given while offline).
  if (delivered) void flushUndeliveredFeedback({ excludeId: row.id }).catch(() => {});

  // received = it reached a place we read: this server (web deploy), or the
  // central instance (desktop). queued = desktop could not reach it yet.
  // A desktop install WITHOUT a central URL keeps feedback on this computer:
  // that is neither received nor queued — say so instead of "Ontvangen".
  const isDesktop = process.env.FINDTALENT_DESKTOP === '1';
  const received = mode === 'central' ? delivered : !isDesktop;
  const queued = mode === 'central' && !delivered;
  return NextResponse.json({ ok: true, id: row.id, delivered, received, queued, mode });
}
