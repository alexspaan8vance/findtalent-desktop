/**
 * POST /api/feedback/ingest — receives feedback from desktop installs (ALS-226).
 *
 * Desktop users have no account on this instance, so this route is
 * deliberately unauthenticated (no cookies are read, hence no CSRF surface).
 * Abuse is bounded instead: a marker header, strict body validation and size
 * caps, no screenshots, and the per-IP sliding-window limiter (own `fbi:`
 * namespace). Idempotent on (source, externalId): a desktop retrying a row it
 * already delivered gets 200 without creating a duplicate.
 *
 * Each new row is logged (no PII) and forwarded to FEEDBACK_WEBHOOK_URL when
 * that is configured, so it produces a notification.
 */

import { NextResponse } from 'next/server';

import { prisma } from '@/lib/db';
import { forwardToWebhook, parseIngestBody, rowToPayload } from '@/lib/feedback';
import { consumeCvRate, cvRateKey } from '@/lib/candidate/cv-ratelimit';
import { trustedClientIp } from '@/lib/client-ip';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY = 64_000;
const SOURCE = 'desktop';

export async function POST(req: Request) {
  if (req.headers.get('x-findtalent-source') !== SOURCE) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const rate = await consumeCvRate(`fbi:${cvRateKey({ ip: trustedClientIp(req.headers) })}`);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
    );
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) {
    return NextResponse.json({ error: 'too_large' }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  }
  const input = parseIngestBody(body);
  if (!input) {
    return NextResponse.json({ error: 'invalid feedback' }, { status: 400 });
  }

  const existing = await prisma.feedback.findUnique({
    where: { source_externalId: { source: SOURCE, externalId: input.externalId } },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json({ ok: true, id: existing.id, duplicate: true });
  }

  let row;
  try {
    row = await prisma.feedback.create({
      data: {
        source: SOURCE,
        externalId: input.externalId,
        userId: null,
        userEmail: input.userEmail,
        category: input.category,
        message: input.message,
        pageUrl: input.pageUrl,
        appVersion: input.appVersion,
        userAgent: input.userAgent,
        targetText: input.targetText,
        targetHref: input.targetHref,
        targetSelector: input.targetSelector,
        screenshot: null,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      },
    });
  } catch (err) {
    // Unique race: a concurrent retry created it first.
    if ((err as { code?: string }).code === 'P2002') {
      return NextResponse.json({ ok: true, duplicate: true });
    }
    throw err;
  }

  console.info(
    `[feedback] received id=${row.id} source=${SOURCE} category=${row.category} appVersion=${row.appVersion ?? '-'}`,
  );

  const hook = await forwardToWebhook(rowToPayload(row), 'findtalent-desktop');
  await prisma.feedback.update({
    where: { id: row.id },
    data: { delivered: hook.delivered, deliveryError: hook.delivered ? null : (hook.error ?? null) },
  });

  return NextResponse.json({ ok: true, id: row.id, duplicate: false });
}
