import { ImageResponse } from 'next/og';

import { getBrandInitials, getBrandTheme } from '@/lib/brand/config';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

/**
 * Resolve per request, not at build time. The icon depends on BRAND_* env and
 * on the tenant's `brandConfigJson`, neither of which exists during `next
 * build` — prerendering baked the fallback initials into the image and no
 * amount of branding config could ever change the tab afterwards. Responses
 * carry their own cache headers, so this costs one cheap request per hour per
 * viewer at most.
 */
export const dynamic = 'force-dynamic';

/** Raster data URLs that satori/ImageResponse can decode for the favicon. */
const RASTER_LOGO_RE = /^data:image\/(png|jpeg|webp);base64,/;

/** Icon types we are willing to pass through from a configured URL. */
const ICON_CONTENT_TYPE_RE = /^image\/(x-icon|vnd\.microsoft\.icon|png|jpeg|gif|webp|svg\+xml)$/;

const REMOTE_ICON_TIMEOUT_MS = 4000;
const REMOTE_ICON_MAX_BYTES = 512 * 1024;

/**
 * Fetch a configured favicon and hand its bytes back as this route's response.
 *
 * Returns null — so the caller falls back to the generated icon — on anything
 * unexpected: a non-https URL, a slow or failing host, a response that isn't an
 * image, or one that is implausibly large for a favicon. A broken branding URL
 * must never take out the whole page's icon route.
 */
async function fetchRemoteIcon(url: string | undefined): Promise<Response | null> {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;

  try {
    const res = await fetch(parsed, {
      signal: AbortSignal.timeout(REMOTE_ICON_TIMEOUT_MS),
      // Branding rarely changes; let the platform cache revalidate hourly
      // instead of hitting the origin on every tab render.
      next: { revalidate: 3600 },
    });
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!ICON_CONTENT_TYPE_RE.test(contentType)) return null;

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > REMOTE_ICON_MAX_BYTES) return null;

    return new Response(bytes, {
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=3600, stale-while-revalidate=86400',
      },
    });
  } catch {
    return null;
  }
}

export default async function Icon(): Promise<Response> {
  const theme = await getBrandTheme();

  // A configured favicon URL wins over anything we can draw. BRAND_FAVICON_URL
  // was read into the brand config and then consumed by nothing, so a tenant
  // with a perfectly good icon still got generated initials in the browser tab.
  // Serving those bytes from THIS route keeps exactly one <link rel="icon"> on
  // the page — a second one competes and browsers pick unpredictably.
  const configured = await fetchRemoteIcon(theme.faviconUrl);
  if (configured) return configured;

  // Use the uploaded logo for the favicon only when it's a raster data URL.
  // (SVG/remote URLs aren't reliably decodable here, so fall back to initials.)
  if (theme.logo && RASTER_LOGO_RE.test(theme.logo)) {
    return new ImageResponse(
      (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: theme.primaryColor,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={theme.logo}
            alt={theme.name}
            width={32}
            height={32}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        </div>
      ),
      { ...size },
    );
  }

  const initials = getBrandInitials(theme.name);

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: theme.primaryColor,
          color: '#ffffff',
          fontSize: 18,
          fontWeight: 700,
          letterSpacing: -0.5,
          borderRadius: 7,
          fontFamily: 'system-ui, sans-serif',
        }}
      >
        {initials}
      </div>
    ),
    { ...size },
  );
}
