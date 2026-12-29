import { beforeEach, describe, expect, it } from 'vitest';
import {
  isSecurityTabId,
  readNavParam,
  readNavSnapshot,
  sanitizeNavId,
  updateNavQuery,
} from '../lib/navigation';
import { SECURITY_TAB_IDS } from '../types';

describe('Phase 1: URL-Synced Navigation & History (ARTEX pattern)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/?keep=yes#section');
  });

  it('validates allowed SecurityTab IDs and rejects unsafe IDs/credentials from URL state', () => {
    expect(isSecurityTabId('http_studio')).toBe(true);
    expect(isSecurityTabId('not_a_real_tab')).toBe(false);

    expect(sanitizeNavId('proj-acme_01')).toBe('proj-acme_01');
    expect(sanitizeNavId('eyJhbGciOiJIUzI1NiJ9.payload.sig')).toBeNull();
    expect(sanitizeNavId('sk-secretkey123456')).toBeNull();
    expect(sanitizeNavId('AKIAIOSFODNN7EXAMPLE')).toBeNull();
    expect(sanitizeNavId('<script>alert(1)</script>')).toBeNull();
    expect(sanitizeNavId('foo bar')).toBeNull();

    expect(readNavParam('?tab=bogus', 'tab', 'dashboard', SECURITY_TAB_IDS)).toBe('dashboard');
    expect(readNavParam('?tab=recon', 'tab', 'dashboard', SECURITY_TAB_IDS)).toBe('recon');
  });

  it('pushes and replaces query params while preserving unrelated params and hash', () => {
    const startLength = window.history.length;

    updateNavQuery({ tab: 'scope', p: 'acme-1', copilot: '1' }, 'replace');
    expect(window.location.search).toContain('keep=yes');
    expect(window.location.search).toContain('tab=scope');
    expect(window.location.search).toContain('p=acme-1');
    expect(window.location.search).toContain('copilot=1');
    expect(window.location.hash).toBe('#section');
    expect(window.history.length).toBe(startLength);

    // Repeating identical state must NOT push a duplicate history entry
    updateNavQuery({ tab: 'scope' }, 'push');
    expect(window.history.length).toBe(startLength);

    // Real user navigation pushes a new entry
    updateNavQuery({ tab: 'http_studio', exchange: 'http-42' }, 'push');
    expect(window.history.length).toBe(startLength + 1);
    const snap = readNavSnapshot(window.location.search);
    expect(snap).toMatchObject({
      tab: 'http_studio',
      projectId: 'acme-1',
      copilotOpen: true,
      exchangeId: 'http-42',
    });

    // Unsafe credential values are stripped instead of written to the URL
    updateNavQuery({ exchange: 'sk-live-secret999999' }, 'replace');
    expect(window.location.search).not.toContain('sk-live-secret');
  });
});
