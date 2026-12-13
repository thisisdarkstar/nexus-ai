function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 31 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Validates and normalizes an external HTTP/HTTPS URL, rejecting
 * javascript:, data:, vbscript:, file:, blob:, and malformed URIs.
 * Returns normalized URL string if safe, or null otherwise.
 */
export function sanitizeHttpUrl(rawUrl: string | undefined | null): string | null {
  if (typeof rawUrl !== 'string') return null;

  // Browsers strip ASCII control chars (tabs/newlines) before parsing URL schemes,
  // so strip them first before validating to prevent `java\nscript:` bypasses.
  const trimmed = stripControlChars(rawUrl).trim();
  if (!trimmed) return null;

  // Reject protocol-relative URLs (`//evil.example`) unless explicitly prefixed with http(s):
  if (trimmed.startsWith('//')) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Sanitizes markdown/HTML href targets, permitting safe same-document hash fragments
 * (`#section`) alongside strict `http:` / `https:` URLs.
 */
export function sanitizeMarkdownHref(rawHref: string | undefined | null): string | null {
  if (typeof rawHref !== 'string') return null;
  const trimmed = stripControlChars(rawHref).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#') && !trimmed.includes(':')) {
    return trimmed;
  }
  return sanitizeHttpUrl(trimmed);
}

/**
 * Validates a CSS/class identifier against an explicit allowlist.
 */
export function pickAllowedToken<T extends string>(
  value: string | undefined | null,
  allowed: readonly T[],
  fallback: T
): T {
  if (typeof value === 'string') {
    const normalized = value.toLowerCase().trim() as T;
    if ((allowed as readonly string[]).includes(normalized)) {
      return normalized;
    }
  }
  return fallback;
}
