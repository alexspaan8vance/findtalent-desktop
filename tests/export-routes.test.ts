/**
 * Route-level coverage for the two GDPR data-export endpoints:
 *   - GET /api/account/export          (Art.15/20 — the caller's own account)
 *   - GET /api/candidates/{id}/export  (Art.20 — a candidate's portable data)
 *
 * Asserts:
 *   1. AUTHZ — account export with no session redirects to /login (requireUser);
 *      candidate export for a foreign org → 404 (org guard, no PII leak).
 *   2. SHAPE — an authorized export returns the documented top-level PII payload
 *      (JSON attachment, correct content-disposition), with decrypted candidate
 *      PII (the Prisma extension transparently decrypts email/phone).
 *
 * The candidate is created through the EXTENDED prisma client (@/lib/db) so its
 * PII is encrypted-at-rest exactly as production writes it, then read back and
 * decrypted by the same extension the route uses.
 *
 * Run with `npx vitest run tests/export-routes.test.ts`.
 */

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

// @/auth — controllable session (requireUser reads it).
const authMock = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => null));
vi.mock('@/auth', () => ({ auth: authMock, signIn: vi.fn(), signOut: vi.fn() }));

// requireUser calls redirect('/login') with no session — make it throw loudly
// instead of dragging in Next server internals.
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { GET as accountExport } from '../src/app/api/account/export/route';
import { GET as candidateExport } from '../src/app/api/candidates/[id]/export/route';
// Extended client so candidate PII is encrypted on write / decrypted on read.
import { prisma as extPrisma } from '../src/lib/db';

const prisma = new PrismaClient();

const runTag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let seq = 0;
const rand = () => `${runTag}-${seq++}`;

async function mkOrgUser() {
  const org = await prisma.organization.create({
    data: { name: `Org ${rand()}`, creditsBalance: 3 },
  });
  const user = await prisma.user.create({
    data: {
      email: `u-${rand()}@t.local`,
      organizationId: org.id,
      memberships: { create: { organizationId: org.id, role: 'OWNER' } },
    },
  });
  return { orgId: org.id, userId: user.id, email: user.email };
}

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

afterAll(async () => {
  await prisma.$disconnect();
  await extPrisma.$disconnect();
});

beforeEach(async () => {
  authMock.mockImplementation(async () => null);
  await prisma.candidate.deleteMany();
  await prisma.reveal.deleteMany();
  await prisma.project.deleteMany();
  await prisma.creditTransaction.deleteMany();
  await prisma.savedSearch.deleteMany();
  await prisma.organizationMember.deleteMany();
  await prisma.user.updateMany({ data: { organizationId: null } });
  await prisma.user.deleteMany();
  await prisma.organization.deleteMany();
});

describe('GET /api/account/export', () => {
  it('unauthenticated → redirects to /login (requireUser fails closed)', async () => {
    await expect(accountExport()).rejects.toThrow('redirect:/login');
  });

  it('authenticated → returns the account PII payload as a JSON attachment', async () => {
    const A = await mkOrgUser();
    await prisma.project.create({
      data: {
        userId: A.userId,
        organizationId: A.orgId,
        title: 'My project',
        locationCity: 'Eindhoven',
        locationCountry: 'NL',
        skillsJson: [],
        languagesJson: [],
      },
    });
    authMock.mockImplementation(async () => ({ user: { id: A.userId } }));

    const res = await accountExport();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const dump = JSON.parse(await res.text());
    // Documented top-level shape (GDPR subject-access export).
    expect(dump).toMatchObject({ id: A.userId, email: A.email });
    expect(Array.isArray(dump.projects)).toBe(true);
    expect(dump.projects).toHaveLength(1);
    expect(dump.projects[0]).toMatchObject({ title: 'My project' });
    // The buckets the account export is contractually required to expose.
    expect(dump).toHaveProperty('reveals');
    expect(dump).toHaveProperty('creditTx');
    expect(dump).toHaveProperty('savedSearches');
  });
});

describe('GET /api/candidates/{id}/export', () => {
  it('unauthenticated → redirects to /login', async () => {
    const A = await mkOrgUser();
    const cand = await prisma.candidate.create({
      data: { createdByUserId: A.userId, organizationId: A.orgId, name: 'X' },
    });
    await expect(
      candidateExport(new NextRequest('http://localhost/x'), ctx(cand.id)),
    ).rejects.toThrow('redirect:/login');
  });

  it('a candidate from ANOTHER org → 404 (org guard, no PII leak)', async () => {
    const owner = await mkOrgUser();
    const stranger = await mkOrgUser();
    const cand = await prisma.candidate.create({
      data: { createdByUserId: owner.userId, organizationId: owner.orgId, name: 'Secret' },
    });
    authMock.mockImplementation(async () => ({ user: { id: stranger.userId } }));

    const res = await candidateExport(new NextRequest('http://localhost/x'), ctx(cand.id));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('the owning creator → returns the portable candidate payload with DECRYPTED PII', async () => {
    const A = await mkOrgUser();
    // Write through the extended client so email/phone are encrypted-at-rest.
    const cand = await extPrisma.candidate.create({
      data: {
        createdByUserId: A.userId,
        organizationId: A.orgId,
        name: 'Jane Candidate',
        email: 'jane.candidate@example.com',
        phone: '+31600000000',
        eightvanceTalentId: 4242,
      },
    });
    authMock.mockImplementation(async () => ({ user: { id: A.userId } }));

    const res = await candidateExport(new NextRequest('http://localhost/x'), ctx(cand.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');

    const dump = JSON.parse(await res.text());
    expect(dump).toMatchObject({
      exportType: 'gdpr-article-20-data-portability',
      candidate: {
        id: cand.id,
        name: 'Jane Candidate',
        // Prisma extension decrypted these back to plaintext for the export.
        email: 'jane.candidate@example.com',
        phone: '+31600000000',
        eightvanceTalentId: 4242,
      },
    });
    expect(Array.isArray(dump.matchRuns)).toBe(true);
  });
});
