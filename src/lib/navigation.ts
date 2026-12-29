import { SECURITY_TAB_IDS, type SecurityTab } from '../types';

export const NAVIGATION_EVENT = 'nexus:navigation';

export type NavQueryKey = 'tab' | 'p' | 'c' | 'copilot' | 'exchange';

const SAFE_NAV_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

/**
 * Only explicit navigation writes history. Rendering, polling, and popstate
 * handlers must never push new entries into window.history.
 */
export function isSecurityTabId(value: string | null | undefined): value is SecurityTab {
  return typeof value === 'string' && (SECURITY_TAB_IDS as readonly string[]).includes(value);
}

/**
 * Rejects payloads, credentials, whitespace, URLs, and arbitrary strings from URL query state.
 */
export function sanitizeNavId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_NAV_ID_RE.test(trimmed)) return null;
  if (/^(eyJ|AKIA|ghp_|sk-|Bearer)/i.test(trimmed)) return null;
  return trimmed;
}

export function readNavParam<T extends string>(
  search: string,
  key: NavQueryKey,
  fallback: T,
  allowed?: readonly T[]
): T {
  const value = new URLSearchParams(search).get(key);
  if (value === null) return fallback;
  if (allowed && !allowed.includes(value as T)) return fallback;
  return value as T;
}

export function updateNavQuery(
  values: Partial<Record<NavQueryKey, string | null>>,
  mode: 'push' | 'replace' = 'push'
): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  for (const [key, rawValue] of Object.entries(values) as Array<[NavQueryKey, string | null | undefined]>) {
    if (rawValue === undefined) continue;
    if (rawValue === null || rawValue === '') {
      url.searchParams.delete(key);
      continue;
    }
    if (key === 'tab') {
      if (isSecurityTabId(rawValue)) url.searchParams.set(key, rawValue);
      else url.searchParams.delete(key);
    } else if (key === 'copilot') {
      if (rawValue === '1' || rawValue === '0') url.searchParams.set(key, rawValue);
    } else {
      const safe = sanitizeNavId(rawValue);
      if (safe) url.searchParams.set(key, safe);
      else url.searchParams.delete(key);
    }
  }
  if (url.href === window.location.href) return;
  window.history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', url.toString());
  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

export interface InitialNavSnapshot {
  tab: SecurityTab | null;
  projectId: string | null;
  chatId: string | null;
  copilotOpen: boolean | null;
  exchangeId: string | null;
}

export function readNavSnapshot(search: string = typeof window !== 'undefined' ? window.location.search : ''): InitialNavSnapshot {
  const params = new URLSearchParams(search);
  const rawTab = params.get('tab');
  const copilotRaw = params.get('copilot');
  return {
    tab: isSecurityTabId(rawTab) ? rawTab : null,
    projectId: sanitizeNavId(params.get('p')),
    chatId: sanitizeNavId(params.get('c')),
    copilotOpen: copilotRaw === '1' ? true : copilotRaw === '0' ? false : null,
    exchangeId: sanitizeNavId(params.get('exchange')),
  };
}
