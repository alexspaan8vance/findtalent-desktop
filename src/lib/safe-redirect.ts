export const DEFAULT_REDIRECT = '/app/projects';

/**
 * A safe post-login redirect target is a same-site relative path only:
 * it starts with a single '/', not '//' (protocol-relative) and not '/\'
 * (backslash trick browsers may normalise to '//'), and carries no scheme
 * or host. Anything else falls back to the default app path to prevent
 * open redirects. `/app` itself has no page, so it maps to the default too.
 */
export function safeRedirectPath(value: string | undefined): string {
  if (!value) return DEFAULT_REDIRECT;
  if (value[0] !== '/') return DEFAULT_REDIRECT;
  if (value[1] === '/' || value[1] === '\\') return DEFAULT_REDIRECT;
  // Reject backslashes (browsers may normalise '\' -> '/', re-enabling the
  // protocol-relative trick) and any whitespace/control chars that could
  // smuggle a scheme or host past us.
  if (/[\\\s]/.test(value)) return DEFAULT_REDIRECT;
  if (/^\/app\/?(?:[?#].*)?$/.test(value)) return DEFAULT_REDIRECT;
  return value;
}
