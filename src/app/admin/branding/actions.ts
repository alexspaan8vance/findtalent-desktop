'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth-helpers';
import { MAX_LOGO_BYTES, safeHexColor, safeLogo } from '@/lib/brand/config';

const schema = z.object({
  accent: z.string(),
  name: z.string().optional(),
});

const PRIMARY_SLUG = process.env.TENANT_SLUG ?? 'ivta';

/** File MIME → data-URL media type we accept for logos. */
const ALLOWED_LOGO_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/svg+xml',
  'image/webp',
]);

/**
 * Persist the deploy's brand accent + display name + logo onto the primary
 * tenant's brand config. Defensive: a bad/oversized logo upload is rejected
 * and the existing logo is kept; the action never throws on user input.
 */
export async function updateBrandAccentAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  // safeParse (not parse) so a malformed accent no-ops rather than throwing to
  // the Next error boundary. This action is consumed by a plain server-component
  // <form action> (void return), so a rejected input is signalled by redirecting
  // back with an `?error=` param (the same redirect channel billing uses) — the
  // page can render it inline once it reads searchParams.
  const parsed = schema.safeParse({
    accent: formData.get('accent'),
    name: formData.get('name') ?? undefined,
  });
  if (!parsed.success) redirect('/admin/branding?error=accent');
  const accent = safeHexColor(parsed.data.accent, '#1f6f5c');

  const tenant = await prisma.tenant.findUnique({
    where: { slug: PRIMARY_SLUG },
    select: { id: true, brandConfigJson: true },
  });
  if (!tenant) redirect('/admin/branding?error=tenant');

  const cfg = (tenant.brandConfigJson ?? {}) as Record<string, unknown>;

  // Brand display name (optional). Empty input clears it (falls back to default).
  const rawName = (parsed.data.name ?? '').trim().slice(0, 80);

  // Logo upload (optional). Validate type + size, then store as a data URL.
  // A REJECTED logo (wrong MIME / too big / unreadable) must NOT be swallowed
  // with a success result — the admin would think their logo saved. We keep the
  // existing logo but return an error so the rejection is visible.
  let logo: string | undefined =
    typeof cfg.logo === 'string' ? (cfg.logo as string) : undefined;
  let logoChanged = false;
  let logoError: string | null = null;

  const file = formData.get('logo');
  if (file instanceof File && file.size > 0) {
    if (!ALLOWED_LOGO_MIME.has(file.type)) {
      logoError = 'Logo must be a PNG, JPEG, SVG, or WebP image.';
    } else if (file.size > MAX_LOGO_BYTES) {
      logoError = `Logo is too large (max ${Math.floor(MAX_LOGO_BYTES / 1024)} KB).`;
    } else {
      try {
        const bytes = Buffer.from(await file.arrayBuffer());
        const candidate = `data:${file.type};base64,${bytes.toString('base64')}`;
        const safe = safeLogo(candidate);
        if (safe) {
          logo = safe;
          logoChanged = true;
        } else {
          logoError = 'Logo could not be processed. Try a different file.';
        }
      } catch {
        logoError = 'Logo could not be read. Try a different file.';
      }
    }
  }

  // A rejected logo (wrong MIME / too big / unreadable) aborts the save and
  // redirects back with an error param, so the admin sees the problem instead of
  // a false success that silently kept the old logo. Accent/name in the same
  // submit are not persisted; the admin corrects the logo and resubmits.
  if (logoError) {
    redirect(`/admin/branding?error=logo&reason=${encodeURIComponent(logoError)}`);
  }

  const nextCfg: Record<string, unknown> = { ...cfg, accent };
  if (rawName.length > 0) nextCfg.name = rawName;
  else delete nextCfg.name;
  if (logo) nextCfg.logo = logo;
  else delete nextCfg.logo;

  await prisma.tenant.update({
    where: { id: tenant.id },
    data: { brandConfigJson: nextCfg as unknown as Prisma.InputJsonValue },
  });

  await prisma.adminAuditLog.create({
    data: {
      adminUserId: admin.id,
      action: 'brand.update',
      targetType: 'Tenant',
      targetId: tenant.id,
      // Don't store the (large) logo data URL in the audit log — just a flag.
      payloadJson: {
        accent,
        name: rawName.length > 0 ? rawName : null,
        logoChanged,
        hasLogo: Boolean(logo),
      },
    },
  });

  revalidatePath('/', 'layout');
}
