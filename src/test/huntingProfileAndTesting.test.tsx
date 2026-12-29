import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { eventBus } from '../core/bus/EventBus';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { ToastProvider } from '../lib/toast';
import {
  applyAccountToHeaders,
  applyMandatoryHeaders,
  createEmptyHuntingProfile,
  HUNTING_PROFILE_STORAGE_KEY,
  loadHuntingProfile,
  saveHuntingProfile,
} from '../services/bounty/huntingProfileStore';
import {
  clampFuzzBatch,
  detectFuzzSignals,
  ensureFuzzMarker,
  evaluateAuthDiffSlot,
  injectPayloadIntoRawHttp,
  MAX_FUZZ_BATCH,
} from '../lib/security/httpTestingEngines';
import { buildEngagementBundle } from '../lib/security/engagementBundle';
import { replayService, type ReplayDispatchResponse } from '../services/ReplayService';
import ScopeManager from '../components/security/ScopeManager';
import HttpStudio from '../components/security/HttpStudio';
import type { VAPTReport } from '../types';

describe('Tier 2 Hunting Profile, Auth Diff & Dynamic Fuzz Matrix', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    eventBus.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('stores session-only auth credentials out of localStorage, merges headers safely, and redacts .nexus exports', async () => {
    const profile = {
      ...createEmptyHuntingProfile(),
      programName: 'Acme BB',
      oobDomain: 'hunt.oast.pro',
      keepAuthSessionOnly: true,
      mandatoryHeaders: [{ name: 'X-Bug-Bounty', value: 'darkstar', enabled: true }],
      accountA: { label: 'Account A', authorization: 'jwt-a-secret', cookie: 'sid=aaa' },
      accountB: { label: 'Account B', authorization: 'jwt-b-secret', cookie: 'sid=bbb' },
    };

    saveHuntingProfile(profile);

    // localStorage must NOT contain tokens when keepAuthSessionOnly is true
    const rawStored = projectLocalStorage.getItem(HUNTING_PROFILE_STORAGE_KEY) || '';
    expect(rawStored).not.toContain('jwt-a-secret');
    expect(rawStored).not.toContain('sid=bbb');

    // loadHuntingProfile restores them seamlessly from sessionStorage
    const loaded = loadHuntingProfile();
    expect(loaded.accountA.authorization).toBe('jwt-a-secret');
    expect(loaded.accountB.cookie).toBe('sid=bbb');
    expect(loaded.oobDomain).toBe('hunt.oast.pro');

    // OOB mirrored into workspace vars
    const vars = JSON.parse(projectLocalStorage.getItem('nexus_bounty_workspace_vars') || '{}') as {
      collab?: string;
    };
    expect(vars.collab).toBe('hunt.oast.pro');

    // Header merge preserves explicit non-empty headers
    const merged = applyMandatoryHeaders({ 'X-Custom': '1' }, loaded);
    expect(merged.injectedCount).toBe(1);
    expect(merged.headers['X-Bug-Bounty']).toBe('darkstar');

    // Unauthenticated header strip removes auth headers
    const stripped = applyAccountToHeaders(
      { Authorization: 'Bearer x', Cookie: 's=1', 'X-API-Key': 'k', Accept: 'application/json' },
      { stripAuth: true }
    );
    expect(stripped).toEqual({ Accept: 'application/json' });

    // Non-session-only profile tokens are redacted in .nexus bundle export
    saveHuntingProfile({ ...profile, keepAuthSessionOnly: false });
    const redactedBundle = await buildEngagementBundle(DEFAULT_PROJECT_ID, { redactSecrets: true });
    const json = JSON.stringify(redactedBundle.huntingProfile);
    expect(json).not.toContain('jwt-a-secret');
    expect(json).not.toContain('sid=bbb');
  });

  it('evaluates Auth Diff verdicts, §marker§ injection, batch cap, and fuzz signals accurately', () => {
    const baseline = {
      allowed: true,
      status: 200,
      body: JSON.stringify({ id: 42, email: 'victim@example.com', plan: 'pro' }),
    };

    const bola = evaluateAuthDiffSlot(baseline, {
      roleKey: 'accountB',
      label: 'Account B',
      allowed: true,
      status: 200,
      statusText: 'OK',
      sizeBytes: baseline.body.length,
      timeMs: 45,
      body: JSON.stringify({ id: 42, email: 'victim@example.com', plan: 'pro' }),
    });
    expect(bola.verdict).toBe('potential_bola');
    expect(bola.jsonKeysOverlap).toBe(3);

    const denied = evaluateAuthDiffSlot(baseline, {
      roleKey: 'unauth',
      label: 'Unauthenticated',
      allowed: true,
      status: 403,
      statusText: 'Forbidden',
      sizeBytes: 20,
      timeMs: 30,
      body: '{"error":"denied"}',
    });
    expect(denied.verdict).toBe('blocked_properly');

    const withMarker = ensureFuzzMarker('GET /search?q=hello HTTP/1.1\nHost: example.com');
    expect(withMarker).toContain('?q=§hello§');
    const injected = injectPayloadIntoRawHttp(withMarker, '<svg>', 'url');
    expect(injected.injectedVia).toBe('marker');
    expect(injected.rawHttp).toContain('?q=%3Csvg%3E');

    expect(clampFuzzBatch(Array.from({ length: 120 }, (_, i) => `p${i}`), 999)).toHaveLength(
      MAX_FUZZ_BATCH
    );

    const signals = detectFuzzSignals({
      payload: "' OR 1=1",
      transformed: "' OR 1=1",
      status: 500,
      sizeBytes: 500,
      timeMs: 2100,
      body: "You have an error in your SQL syntax near '' OR 1=1'",
      baselineStatus: 200,
      baselineSizeBytes: 100,
      baselineTimeMs: 100,
    });
    expect(signals).toEqual(
      expect.arrayContaining(['REFLECTED', 'SQL_ERR', 'STATUS_DIFF', 'SIZE_DELTA', 'SLOW'])
    );
  });

  it('configures Hunting Profile in ScopeManager and runs Auth Diff + dynamic Fuzz Matrix + live payload inject in HttpStudio', async () => {
    const { unmount: unmountScope } = render(
      <ToastProvider>
        <ScopeManager />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Hunting Profile/i }));
    fireEvent.change(screen.getByPlaceholderText(/Header \(e\.g\. X-Bug-Bounty\)/i), {
      target: { value: 'X-Bug-Bounty' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Value \(e\.g\. researcher-handle\)/i), {
      target: { value: 'darkstar' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add Header/i }));
    fireEvent.change(screen.getByLabelText(/Account A \(Primary \/ Victim\) Authorization/i), {
      target: { value: 'token-a' },
    });
    fireEvent.change(screen.getByLabelText(/Account B \(Secondary \/ Attacker\) Authorization/i), {
      target: { value: 'token-b' },
    });
    unmountScope();

    const capturedHeaders: Array<Record<string, string> | undefined> = [];
    const replaySpy = vi
      .spyOn(replayService, 'dispatchAuthorizedRequest')
      .mockImplementation(async (req): Promise<ReplayDispatchResponse> => {
        capturedHeaders.push(req.headers);
        if (req.initiator === 'HttpStudio.AuthDiff') {
          if (req.headers?.Authorization === 'Bearer token-a' || req.headers?.Authorization === 'Bearer token-b') {
            return {
              success: true,
              status: 200,
              statusText: 'OK',
              headers: { 'content-type': 'application/json' },
              body: '{"id":42,"email":"victim@acme.test"}',
              timingMs: 35,
              responseHash: 'abc123hash',
              validation: { allowed: true, reason: 'ok' },
            };
          }
          return {
            success: true,
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            body: '{"error":"unauthorized"}',
            timingMs: 25,
            responseHash: 'unauthhash',
            validation: { allowed: true, reason: 'ok' },
          };
        }
        return {
          success: true,
          status: 500,
          statusText: 'Internal Server Error',
          headers: {},
          body: `SQL syntax error near ${req.url}`,
          timingMs: 40,
          responseHash: 'fuzzhash',
          validation: { allowed: true, reason: 'ok' },
        };
      });

    render(
      <ToastProvider>
        <HttpStudio onSendToAI={vi.fn()} />
      </ToastProvider>
    );

    // Load sample request before running Auth Diff
    fireEvent.click(screen.getByRole('button', { name: /Sample Data/i }));

    // Run Auth Diff
    fireEvent.click(screen.getByRole('button', { name: /Auth Diff/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Auth Diff/i }));

    await waitFor(() => {
      expect(screen.getByText(/POTENTIAL BOLA \/ IDOR/i)).toBeTruthy();
      expect(screen.getByText(/DENIED \(OK\)/i)).toBeTruthy();
    });
    // Mandatory X-Bug-Bounty header was automatically injected
    expect(capturedHeaders[0]?.['X-Bug-Bounty']).toBe('darkstar');

    // File Candidate Finding from Auth Diff
    fireEvent.click(screen.getByRole('button', { name: /File Candidate Finding/i }));
    const report = JSON.parse(
      projectLocalStorage.getItem('nexus_security_report') || '{}'
    ) as VAPTReport;
    expect(report.findings[0].verificationStatus).toBe('candidate');
    expect(report.findings[0].cweId).toBe('CWE-639');

    // Inject payload live into active HTTP request via eventBus
    act(() => {
      eventBus.publish('workbench:inject-http-payload', { payload: 'marker-check' });
    });
    const rawEditor = screen.getByPlaceholderText(/Paste raw HTTP request/i) as HTMLTextAreaElement;
    expect(rawEditor.value).toContain('payload=marker-check');

    // Dynamic Fuzz Matrix: insert §marker§ and run custom 2-payload batch
    fireEvent.click(screen.getByRole('button', { name: /Fuzz Matrix/i }));
    fireEvent.click(screen.getByRole('button', { name: /Insert §marker§/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Custom$/i }));
    fireEvent.change(screen.getByPlaceholderText(/One payload per line/i), {
      target: { value: 'probe-one' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Run Fuzz Batch/i }));

    await waitFor(() => {
      expect(screen.getAllByText('SQL_ERR').length).toBeGreaterThanOrEqual(1);
    });
    expect(replaySpy).toHaveBeenCalled();
  });
});
