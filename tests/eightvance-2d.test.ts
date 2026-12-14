/**
 * 2D-taxonomy readiness for talent onboarding.
 *
 * The 2D axis lives on the functional-area row and nowhere else: a 2D job
 * carries a `role_field_of_work` into the match, and a talent without one
 * brings nothing to that half. Measured on 8vance ACC 2026-08-19 — adding the
 * row moved identical talents from 48.0 to 81.5 on one vacancy.
 *
 * findtalent points at company 34231, a 1D tenant, so nothing sets this today.
 * These tests pin that it is READY without changing 1D by a single byte: the
 * classification is only sent when a caller resolved one, and it must stay
 * nested — flat ids beside function_name_id answer HTTP 500 upstream.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VanceClient } from '@/lib/eightvance/client';
import { invalidateToken } from '@/lib/eightvance/auth';
import { _resetBuckets } from '@/lib/eightvance/ratelimit';

const BASE = 'https://example.test/public/v1';

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeClient() {
  return new VanceClient({
    clientId: 'test-client',
    clientSecret: 'test-secret',
    companyId: 34231,
    baseUrl: BASE,
    allowedCompanyIds: [34231],
  });
}

const RFW = {
  classifier_input: 'Senior softwareontwikkelaar',
  role_ids: [10112, 10702],
  field_of_work_ids: [50317, 50315],
  top_field_of_work_id: 50317,
  specialisation_by_fow_ids: {},
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** Record every request so we can inspect the functional-area body. */
function stubFetch(faRows: unknown[] = []): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      let body: unknown;
      if (typeof init?.body === 'string') {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      calls.push({ url, method, body });
      if (url.includes('/auth/token/client/')) {
        return json({ access: 'tok', access_token: 'tok' });
      }
      if (url.includes('/functional-area/') && method === 'GET') {
        return json({ count: faRows.length, results: faRows });
      }
      return json({ id: 42 }, 201);
    }),
  );
  return calls;
}

function faWrites(calls: Call[]): Call[] {
  return calls.filter((c) => c.url.includes('/functional-area/') && c.method !== 'GET');
}

beforeEach(() => {
  vi.unstubAllGlobals();
  invalidateToken();
  _resetBuckets();
});

describe('talent 2D taxonomy', () => {
  it('sends the classification nested under role_field_of_work', async () => {
    const calls = stubFetch();
    await makeClient().talent.create({
      full_name: 'Lars Hendriks',
      source: 'ivta',
      email: 'lars@voorbeeld.nl',
      skills: [{ skill: 111 }, { skill: 222 }, { skill: 333 }],
      functionNameId: 59358608,
      roleFieldOfWork: RFW,
    });

    const writes = faWrites(calls);
    expect(writes).toHaveLength(1);
    const body = writes[0].body as Record<string, unknown>;
    expect(body.function_name_id).toBe(59358608);
    expect(body.role_field_of_work).toEqual(RFW);
    // Flat ids beside function_name_id are what answer HTTP 500 upstream.
    expect(body.role_ids).toBeUndefined();
    expect(body.field_of_work_ids).toBeUndefined();
  });

  it('leaves a 1D onboard byte-for-byte as it was', async () => {
    const calls = stubFetch();
    await makeClient().talent.create({
      full_name: 'Lars Hendriks',
      source: 'ivta',
      email: 'lars@voorbeeld.nl',
      skills: [{ skill: 111 }, { skill: 222 }, { skill: 333 }],
      functionNameId: 59358608,
    });

    const writes = faWrites(calls);
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toEqual({ function_name_id: 59358608 });
  });

  it('patches an auto-created NULL row instead of posting a duplicate', async () => {
    // Posting job-experience makes 8vance create functional-area rows with a
    // null function_name_id; POSTing a second one answers 400 "already
    // registered".
    const calls = stubFetch([{ id: 204754, function_name_id: null }]);
    await makeClient().talent.create({
      full_name: 'Lars Hendriks',
      source: 'ivta',
      email: 'lars@voorbeeld.nl',
      skills: [{ skill: 111 }, { skill: 222 }, { skill: 333 }],
      functionNameId: 59358608,
      roleFieldOfWork: RFW,
    });

    const writes = faWrites(calls);
    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe('PATCH');
    expect(writes[0].url).toContain('/functional-area/204754/');
    expect((writes[0].body as Record<string, unknown>).role_field_of_work).toEqual(RFW);
  });

  it('never blocks onboarding when the functional-area call fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/auth/token/client/')) return json({ access: 'tok' });
        if (url.includes('/functional-area/')) return json({ detail: 'boom' }, 500);
        return json({ id: 42 }, 201);
      }),
    );

    const res = await makeClient().talent.create({
      full_name: 'Lars Hendriks',
      source: 'ivta',
      email: 'lars@voorbeeld.nl',
      skills: [{ skill: 111 }, { skill: 222 }, { skill: 333 }],
      functionNameId: 59358608,
      roleFieldOfWork: RFW,
    });

    expect(res.id).toBe(42);
  });
});

describe('resolveRoleFieldOfWork', () => {
  it('caps the classifier tail and returns the shape the endpoint wants', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/auth/token/client/')) return json({ access: 'tok' });
        return json({
          roles: [
            { role_id: 10112 },
            { role_id: 10702 },
            { role_id: 10401 },
            { role_id: 99999 },
          ],
          fields_of_work: [
            { field_of_work_id: 50317 },
            { field_of_work_id: 50315 },
            { field_of_work_id: 50999 },
          ],
        });
      }),
    );

    const got = await makeClient().resources.resolveRoleFieldOfWork('Senior softwareontwikkelaar');

    expect(got).not.toBeNull();
    // The classifier ranks best-first and its tail is noise, so it is capped.
    expect(got?.role_ids).toEqual([10112, 10702, 10401]);
    expect(got?.field_of_work_ids).toEqual([50317, 50315]);
    expect(got?.top_field_of_work_id).toBe(50317);
    expect(got?.classifier_input).toBe('Senior softwareontwikkelaar');
  });

  it('returns null when the classifier gives nothing usable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/auth/token/client/')) return json({ access: 'tok' });
        return json({ roles: [], fields_of_work: [] });
      }),
    );

    expect(await makeClient().resources.resolveRoleFieldOfWork('onzin')).toBeNull();
  });

  it('returns null on an empty query without calling the classifier', async () => {
    const fetchMock = vi.fn(async () => json({ access: 'tok' }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await makeClient().resources.resolveRoleFieldOfWork('   ')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
