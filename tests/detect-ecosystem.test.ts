/**
 * ALS-227: credential detection with ECOSYSTEM creds (a parent company that
 * sees child companies). The old detectContext took the FIRST /company/ row
 * (often a child) and that child's first non-feed source — a parent pool got a child company +
 * that child's source instead of its own. Now: every company is listed
 * (name + id + sources) and nothing is chosen unless it is unambiguous.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { VanceClient } from '@/lib/eightvance/client';
import { OWN_SOURCE_RE } from '@/lib/eightvance/own-source';

const BASE = 'https://mock.8vance.test/public/v1';

type Route = (url: URL) => unknown;

function mockApi(routes: Record<string, Route>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const path = url.pathname.replace('/public/v1', '');
    if (path === '/auth/token/client/') {
      return new Response(JSON.stringify({ access_token: 'tok', token: 'tok', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    for (const [re, fn] of Object.entries(routes)) {
      if (new RegExp(`^${re}$`).test(path)) {
        const body = fn(url);
        if (body instanceof Response) return body;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
    }
    return new Response(JSON.stringify({ detail: 'Not found.' }), { status: 404 });
  });
}

const page = <T,>(results: T[]) => ({ count: results.length, next: null, previous: null, results });

// Parent 32675 + children; /company/ lists a CHILD first, as seen live.
const ECOSYSTEM = {
  '/company/': () =>
    page([
      { id: 32576, name: 'Child One BV' },
      { id: 32675, name: 'Parent Ecosystem BV' },
      { id: 32700, name: 'Child Two' },
    ]),
  '/company/32576/sources/': () => ['child one source'],
  '/company/32675/sources/': () => [{ name: 'parent_ecosystem' }, { name: 'OnlineVacaturesNL' }],
  '/company/32700/sources/': () => ['child_two'],
  '/talent/': () =>
    page([
      { id: 1, company_id: 32576 },
      { id: 2, company_id: 32700 },
    ]),
};

function client() {
  return VanceClient.forDetection({ clientId: 'c', clientSecret: 's', baseUrl: BASE });
}

afterEach(() => vi.restoreAllMocks());

describe('detectContext — ecosystem creds', () => {
  it('lists every company with name + sources and does NOT pick one', async () => {
    mockApi(ECOSYSTEM);
    const ctx = await client().detectContext();
    expect(ctx.companyId).toBeNull();
    expect(ctx.sources).toEqual([]);
    expect(ctx.companies.map((c) => c.id).sort()).toEqual([32576, 32675, 32700]);
    const bob = ctx.companies.find((c) => c.id === 32675);
    expect(bob).toMatchObject({ name: 'Parent Ecosystem BV', sources: ['parent_ecosystem', 'OnlineVacaturesNL'] });
    expect(ctx.companies.find((c) => c.id === 32576)?.sources).toEqual(['child one source']);
  });

  it('falls back to talent-derived companies when /company/ is unavailable — still ambiguous', async () => {
    const { ['/company/']: _drop, ...rest } = ECOSYSTEM;
    void _drop;
    mockApi(rest);
    const ctx = await client().detectContext();
    expect(ctx.companyId).toBeNull();
    expect(ctx.companies.map((c) => c.id).sort()).toEqual([32576, 32700]);
  });
});

describe('detectContext — single company', () => {
  it('auto-selects the only company and its sources', async () => {
    mockApi({
      '/company/': () => page([{ id: 990001, name: 'Solo BV' }]),
      '/company/990001/sources/': () => ['solo_pool', 'public_vacancies_nl'],
      '/talent/': () => page([{ id: 7, company_id: 990001 }]),
    });
    const ctx = await client().detectContext();
    expect(ctx.companyId).toBe(990001);
    expect(ctx.sources).toEqual(['solo_pool', 'public_vacancies_nl']);
    expect(VanceClient.suggestOwnSource(ctx.sources)).toBe('solo_pool');
  });
});

describe('suggestOwnSource', () => {
  it('only suggests when exactly one non-feed source exists', () => {
    expect(VanceClient.suggestOwnSource(['a_pool', 'OnlineVacaturesNL'])).toBe('a_pool');
    expect(VanceClient.suggestOwnSource(['a_pool', 'b_pool'])).toBeNull();
    expect(VanceClient.suggestOwnSource(['OnlineVacaturesNL'])).toBeNull();
    expect(VanceClient.suggestOwnSource([])).toBeNull();
  });
});

describe('OWN_SOURCE_RE', () => {
  it('accepts slugs and display names, rejects junk', () => {
    for (const ok of ['parent_ecosystem', 'child one source', 'OnlineVacaturesNL', 'pool-2.nl']) {
      expect(OWN_SOURCE_RE.test(ok)).toBe(true);
    }
    for (const bad of ['', ' leading', 'a/b', 'x<script>', 'a'.repeat(201)]) {
      expect(OWN_SOURCE_RE.test(bad)).toBe(false);
    }
  });
});
