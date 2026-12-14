/**
 * Route-level coverage for the /api/refdata/* proxy routes.
 *
 * These routes gate on `requireApiUser` (session + fresh DB user + a `tenantId`
 * the caller is authorized to target) and normalize the 8vance response to
 * `{ results }`, behind a tenant-scoped LRU. We assert:
 *
 *   1. GATING (skill route, representative of every requireApiUser route):
 *        - no session               → 401 { error: 'unauthorized' }
 *        - session, no ?tenantId     → 400 { error: 'tenantId query param required' }
 *        - session, unknown tenant   → 404 { error: 'unknown tenant' }
 *        - authorized                → 200 { results }
 *   2. SHAPE + CACHE (skill): the 8vance call is made once, then served from the
 *      LRU on a repeat (same tenant+q+locale) — no second client call.
 *   3. location route (NOT a requireApiUser route — it uses auth() + Nominatim):
 *        - no session → 401; authorized → normalized {city,country,province,...}.
 *
 * The 8vance client is mocked via vanceClientForTenant (same seam the
 * tenant-isolation + eightvance suites use); location's Nominatim fetch is
 * stubbed with vi.stubGlobal('fetch', ...). No network is ever touched.
 *
 * Run with `npx vitest run tests/refdata-routes.test.ts`.
 */

import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest';

import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

// @/auth — controllable session.
const authMock = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => null));
vi.mock('@/auth', () => ({ auth: authMock, signIn: vi.fn(), signOut: vi.fn() }));

// 8vance tenant client — resources.searchSkills is the only method the skill
// route calls. Returns a fixed normalized list; we spy on the call count.
const searchSkills = vi.hoisted(() =>
  vi.fn(async (_q: string, _limit: number, _locale: string) => [
    { id: 1, name: 'TypeScript' },
    { id: 2, name: 'React' },
  ]),
);
vi.mock('@/lib/eightvance/tenant-client', () => ({
  vanceClientForTenant: vi.fn(async () => ({ resources: { searchSkills } })),
}));

import { GET as skill } from '../src/app/api/refdata/skill/route';
import { GET as location } from '../src/app/api/refdata/location/route';

const prisma = new PrismaClient();

const runTag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let seq = 0;
const rand = () => `${runTag}-${seq++}`;

// ADMIN user → getAllowedTenantIds returns every tenant, so we skip org-owner
// wiring and focus these tests on the gating + cache + shape contract.
async function mkAdmin() {
  const user = await prisma.user.create({
    data: { email: `admin-${rand()}@t.local`, role: 'ADMIN' },
  });
  return user.id;
}

async function mkTenant() {
  return prisma.tenant.create({
    data: {
      slug: `t-${rand()}`,
      name: `Pool ${rand()}`,
      eightvanceClientId: 'cid',
      eightvanceClientSecretEnc: 'x',
      eightvanceCompanyId: 34231,
      brandConfigJson: {},
    },
  });
}

function skillReq(params: Record<string, string>) {
  const u = new URL('http://localhost/api/refdata/skill');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return new NextRequest(u);
}

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(async () => {
  authMock.mockImplementation(async () => null);
  searchSkills.mockClear();
  await prisma.candidate.deleteMany();
  await prisma.organizationMember.deleteMany();
  await prisma.user.updateMany({ data: { organizationId: null } });
  await prisma.user.deleteMany();
  await prisma.tenant.deleteMany();
  await prisma.organization.deleteMany();
});

describe('/api/refdata/skill — requireApiUser gating', () => {
  it('no session → 401 unauthorized', async () => {
    const res = await skill(skillReq({ q: 'type', tenantId: 'x' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(searchSkills).not.toHaveBeenCalled();
  });

  it('session but no tenantId → 400 with the documented error', async () => {
    const id = await mkAdmin();
    authMock.mockImplementation(async () => ({ user: { id } }));
    const res = await skill(skillReq({ q: 'type' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'tenantId query param required' });
    expect(searchSkills).not.toHaveBeenCalled();
  });

  it('session with an unknown tenant → 404', async () => {
    const id = await mkAdmin();
    authMock.mockImplementation(async () => ({ user: { id } }));
    const res = await skill(skillReq({ q: 'type', tenantId: 'nope-does-not-exist' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown tenant' });
  });
});

describe('/api/refdata/skill — shape + tenant-scoped cache', () => {
  it('authorized → 200 { results } and caches the 8vance call', async () => {
    const id = await mkAdmin();
    const tenant = await mkTenant();
    authMock.mockImplementation(async () => ({ user: { id } }));

    // Use a distinct query so the module-level LRU is cold for this key.
    const q = `typescript-${rand()}`;
    const res1 = await skill(skillReq({ q, tenantId: tenant.id, locale: 'en' }));
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({
      results: [
        { id: 1, name: 'TypeScript' },
        { id: 2, name: 'React' },
      ],
    });
    expect(searchSkills).toHaveBeenCalledTimes(1);

    // Repeat with the SAME tenant+q+locale → served from the LRU, no 2nd call.
    const res2 = await skill(skillReq({ q, tenantId: tenant.id, locale: 'en' }));
    expect(res2.status).toBe(200);
    expect(searchSkills).toHaveBeenCalledTimes(1);
  });

  it('a single-char query short-circuits to empty results without a lookup', async () => {
    const id = await mkAdmin();
    const tenant = await mkTenant();
    authMock.mockImplementation(async () => ({ user: { id } }));
    const res = await skill(skillReq({ q: 't', tenantId: tenant.id }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [] });
    expect(searchSkills).not.toHaveBeenCalled();
  });
});

describe('/api/refdata/location — auth + normalization', () => {
  function locReq(params: Record<string, string>) {
    const u = new URL('http://localhost/api/refdata/location');
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return new NextRequest(u);
  }

  it('no session → 401', async () => {
    const res = await location(locReq({ q: 'Eindhoven' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('authorized forward geocode → normalized {city,country,province,lat,lon}', async () => {
    const id = await mkAdmin();
    authMock.mockImplementation(async () => ({ user: { id } }));

    // Stub Nominatim: one in-country hit (so the worldwide fallback isn't hit).
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            lat: '51.4416321',
            lon: '5.4697225',
            display_name: 'Eindhoven, Noord-Brabant, Nederland',
            address: {
              city: 'Eindhoven',
              state: 'Noord-Brabant',
              country: 'Nederland',
            },
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await location(locReq({ q: 'Eindhoven' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<Record<string, string>> };
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({
      city: 'Eindhoven',
      country: 'Nederland',
      province: 'Noord-Brabant',
      // Coordinates clamped to 4 decimals by the route.
      latitude: '51.4416',
      longitude: '5.4697',
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it('a query shorter than 2 chars short-circuits to empty results (no fetch)', async () => {
    const id = await mkAdmin();
    authMock.mockImplementation(async () => ({ user: { id } }));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await location(locReq({ q: 'a' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
