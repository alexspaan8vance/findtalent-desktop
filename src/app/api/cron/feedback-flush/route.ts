/**
 * Retry queued feedback (ALS-226). Guarded by the shared CRON_SECRET bearer
 * (see authorizeCron). The desktop app calls this on start and every 10 min so
 * feedback given while offline still reaches the central instance; a hosted
 * deploy can schedule it to retry failed webhook deliveries.
 */

import { NextResponse } from 'next/server';

import { flushUndeliveredFeedback } from '@/lib/feedback';
import { authorizeCron } from '@/lib/observability/cron-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handle(req: Request): Promise<NextResponse> {
  const auth = authorizeCron(req);
  if (!auth.ok) return auth.response;
  const result = await flushUndeliveredFeedback({ limit: 50 });
  return NextResponse.json({ ok: true, ...result });
}

export const GET = handle;
export const POST = handle;
