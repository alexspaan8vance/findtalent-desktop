import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MATCH_MAX_PAGES,
  MATCH_PAGE_SIZE,
  matchAllPages,
  matchSyncMaxPages,
} from '../src/lib/eightvance/client-helpers';

type Row = { id: number };
const rows = (from: number, n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: from + i }));

describe('matchAllPages', () => {
  it('pages with page=N until count is reached', async () => {
    const fetchPage = vi.fn(async (page: number) => {
      const start = (page - 1) * MATCH_PAGE_SIZE;
      return { rows: rows(start, Math.min(MATCH_PAGE_SIZE, 250 - start)), count: 250 };
    });
    const out = await matchAllPages<Row>(fetchPage, (r) => r.id, 10);
    expect(out).toHaveLength(250);
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
  });

  it('stops when the endpoint ignores page (no new rows)', async () => {
    const fetchPage = vi.fn(async () => ({ rows: rows(0, MATCH_PAGE_SIZE), count: 733 }));
    const out = await matchAllPages<Row>(fetchPage, (r) => r.id, 10);
    expect(out).toHaveLength(MATCH_PAGE_SIZE);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('keeps page 1 when a later page throws', async () => {
    const fetchPage = vi.fn(async (page: number) => {
      if (page > 1) throw new Error('boom');
      return { rows: rows(0, MATCH_PAGE_SIZE), count: 300 };
    });
    expect(await matchAllPages<Row>(fetchPage, (r) => r.id, 10)).toHaveLength(MATCH_PAGE_SIZE);
  });

  it('does not page a short first page', async () => {
    const fetchPage = vi.fn(async () => ({ rows: rows(0, 40), count: 40 }));
    expect(await matchAllPages<Row>(fetchPage, (r) => r.id, 10)).toHaveLength(40);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  describe('limit (MATCH_SYNC_MAX_PAGES)', () => {
    afterEach(() => {
      delete process.env.MATCH_SYNC_MAX_PAGES;
    });

    it('defaults to ONE page: old behaviour, no extra hydration', async () => {
      const fetchPage = vi.fn(async () => ({ rows: rows(0, MATCH_PAGE_SIZE), count: 733 }));
      expect(await matchAllPages<Row>(fetchPage, (r) => r.id)).toHaveLength(MATCH_PAGE_SIZE);
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(matchSyncMaxPages()).toBe(1);
    });

    it('reads the env, clamps to MATCH_MAX_PAGES and ignores junk', () => {
      process.env.MATCH_SYNC_MAX_PAGES = '3';
      expect(matchSyncMaxPages()).toBe(3);
      process.env.MATCH_SYNC_MAX_PAGES = '999';
      expect(matchSyncMaxPages()).toBe(MATCH_MAX_PAGES);
      for (const junk of ['', '0', '-2', '2.5', 'veel']) {
        process.env.MATCH_SYNC_MAX_PAGES = junk;
        expect(matchSyncMaxPages()).toBe(1);
      }
    });

    it('stops at the configured number of pages', async () => {
      process.env.MATCH_SYNC_MAX_PAGES = '2';
      const fetchPage = vi.fn(async (page: number) => ({
        rows: rows((page - 1) * MATCH_PAGE_SIZE, MATCH_PAGE_SIZE),
        count: 733,
      }));
      expect(await matchAllPages<Row>(fetchPage, (r) => r.id)).toHaveLength(2 * MATCH_PAGE_SIZE);
      expect(fetchPage).toHaveBeenCalledTimes(2);
    });
  });
});
