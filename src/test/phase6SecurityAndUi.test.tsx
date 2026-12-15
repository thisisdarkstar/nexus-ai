import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { buildEngagementBundle } from '../lib/security/engagementBundle';
import { generateMarkdownReport } from '../lib/security/reportGenerator';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { DEFAULT_PROJECT_ID, projectLocalStorage, setActiveProjectId } from '../core/storage/projectStorage';
import { ToastProvider } from '../lib/toast';
import CompanionRunnerSection from '../components/settings/CompanionRunnerSection';
import FindingDetailEditor from '../components/security/FindingDetailEditor';
import HttpStudio from '../components/security/HttpStudio';
import ScopeManager from '../components/security/ScopeManager';
import { executionPolicyGuard } from '../core/policy/ExecutionPolicyGuard';
import { replayService } from '../services/ReplayService';
import { runnerClient } from '../services/companion/RunnerClient';
import { DEFAULT_CVSS } from '../lib/security/cvss';
import type { VAPTReport, VulnerabilityFinding } from '../types';

describe('Phase 6: .nexus Bundle Redaction, Markdown Escaping & Modular UI Contracts', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('redacts Bearer tokens, cookies, API keys, and JWTs by default in buildEngagementBundle and allows raw opt-out', async () => {
    const projectId = 'eng-redact-test';
    vi.spyOn(db, 'getProjects').mockResolvedValue([
      { id: projectId, name: 'Redaction Audit', createdAt: 1000 },
    ]);
    vi.spyOn(db, 'getChats').mockResolvedValue([
      {
        id: 'c1',
        title: 'Debug Token',
        workspaceId: projectId,
        createdAt: 1000,
        updatedAt: 1000,
        messages: [
          {
            role: 'user',
            content: 'Investigate Authorization: Bearer supersecret-raw-token-999 and sk-liveSecretKey1234567890',
          },
        ],
      },
    ]);

    setActiveProjectId(projectId);
    projectLocalStorage.setItem(
      'nexus_security_http_request',
      'GET /v1/me HTTP/1.1\nHost: api.example.com\nCookie: session=abc123def456; csrf=999\n\n'
    );
    projectLocalStorage.setItem(
      'nexus_security_code_auditor_v1',
      JSON.stringify({ code: 'const apiKey = "sk-ant-api03-verysecretvalue123456";' })
    );

    const redacted = await buildEngagementBundle(projectId);
    expect(redacted.httpRequest).not.toContain('session=abc123def456');
    expect(redacted.chats?.[0].messages[0].content).not.toContain('supersecret-raw-token-999');
    expect(JSON.stringify(redacted.codeAuditor)).not.toContain('sk-ant-api03-verysecretvalue123456');

    const unredacted = await buildEngagementBundle(projectId, { redactSecrets: false });
    expect(unredacted.httpRequest).toContain('session=abc123def456');
    expect(unredacted.chats?.[0].messages[0].content).toContain('supersecret-raw-token-999');
  });

  it('escapes Markdown table/header pipe metacharacters and blocks javascript: references in generateMarkdownReport', () => {
    const report: VAPTReport = {
      id: 'rep-sec07',
      title: 'Pipe | Injection\nAttempt',
      clientName: 'Client | Name',
      targetScope: 'api.example.com',
      assessmentType: 'api',
      leadTester: 'Tester | A',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      executiveSummary: 'Summary',
      methodology: 'WSTG',
      status: 'draft',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      findings: [
        {
          id: 'F-PIPE',
          title: 'Finding | Pipe Header',
          severity: 'high',
          cweId: 'CWE-79',
          targetEndpoint: 'https://api.example.com/a|b',
          description: 'Details',
          remediation: 'Fix',
          status: 'open',
          references: ['javascript:alert(1)', 'https://owasp.org/safe|ref'],
        },
      ],
    };

    const md = generateMarkdownReport(report);
    expect(md).toContain('# Pipe \\| Injection Attempt');
    expect(md).toContain('### 1. [HIGH] Finding \\| Pipe Header');
    expect(md).not.toContain('(javascript:alert(1))');
    expect(md).toContain('- [https://owasp.org/safe\\|ref](https://owasp.org/safe|ref)');
  });

  it('validates loopback runner URLs, persists .nexus redaction toggle, and pings /health in CompanionRunnerSection', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ status: 'ok', version: '1.0.0', allowedBinaries: ['nmap', 'nuclei'] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(
      <ToastProvider>
        <CompanionRunnerSection />
      </ToastProvider>
    );

    const urlInput = screen.getByPlaceholderText('http://127.0.0.1:8787') as HTMLInputElement;
    const tokenInput = screen.getByPlaceholderText(/Paste startup token/i) as HTMLInputElement;
    const redactCheckbox = screen.getByRole('checkbox') as HTMLInputElement;
    expect(redactCheckbox.checked).toBe(true);

    fireEvent.click(redactCheckbox);
    expect(localStorage.getItem('nexus_bundle_redact_secrets')).toBe('false');

    fireEvent.change(urlInput, { target: { value: 'https://evil.remote.host:8787' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Apply Runner/i }));
    expect(globalThis.fetch).not.toHaveBeenCalled();

    fireEvent.change(urlInput, { target: { value: 'http://127.0.0.1:8787' } });
    fireEvent.change(tokenInput, { target: { value: 'tok-local-123' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Apply Runner/i }));

    await waitFor(() => {
      expect(screen.getByText('Connected (v1.0.0 • 2 bins)')).toBeTruthy();
    });
  });

  it('displays epistemic zero-evidence warning and computes SHA-256 hash inside decomposed FindingDetailEditor', async () => {
    const finding: VulnerabilityFinding = {
      id: 'FINDING-EDIT-1',
      title: 'BOLA Test',
      severity: 'high',
      cweId: 'CWE-639',
      description: 'Desc',
      remediation: 'Remediate',
      status: 'open',
      verificationStatus: 'verified',
      cvss: DEFAULT_CVSS,
    };
    const onUpdateFinding = vi.fn();

    render(
      <FindingDetailEditor
        finding={finding}
        severityOptions={[
          { value: 'high', label: 'High' },
          { value: 'medium', label: 'Medium' },
        ]}
        isCvssOpen={false}
        onToggleCvss={vi.fn()}
        activeCvss={DEFAULT_CVSS}
        onCvssMetricChange={vi.fn()}
        onApplyCvss={vi.fn()}
        onUpdateFinding={onUpdateFinding}
        onDeleteFinding={vi.fn()}
      />
    );

    expect(screen.getByText(/0 cryptographic evidence hashes attached/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /\+ Hash & Attach Evidence/i }));

    const snippetArea = screen.getByPlaceholderText(/Paste raw HTTP trace/i);
    fireEvent.change(snippetArea, { target: { value: 'HTTP/1.1 200 OK\n{"secret":"proof"}' } });
    fireEvent.click(screen.getByRole('button', { name: /Compute SHA-256 & Attach/i }));

    await waitFor(() => {
      expect(onUpdateFinding).toHaveBeenCalledWith(
        'FINDING-EDIT-1',
        expect.objectContaining({
          evidenceHashes: expect.arrayContaining([expect.stringMatching(/^[a-f0-9]{64}$/)]),
        })
      );
    });
  });

  it('supports pasting HAR 1.2 JSON, drag-dropping .har files, and jumping via dropdown inside HttpStudio History', async () => {
    render(<HttpStudio onSendToAI={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /History \(/i }));

    const harJson = JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: '2026-12-13T18:37:59.262Z',
            time: 140,
            request: {
              method: 'POST',
              url: 'https://target.example/api/beacon?v=1',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'Cookie', value: 'raw-secret-cookie' }],
              postData: { mimeType: 'application/json', text: '{"ok":true}' },
            },
            response: {
              status: 204,
              statusText: 'No Content',
              headers: [{ name: 'X-Trace', value: 'abc' }],
              content: { mimeType: 'text/plain', text: '' },
            },
          },
        ],
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Paste HAR JSON/i }));
    const pasteArea = screen.getByPlaceholderText(/Paste HAR 1\.2 JSON here/i);
    fireEvent.change(pasteArea, { target: { value: harJson } });
    fireEvent.click(screen.getByRole('button', { name: /Import Pasted HAR/i }));

    await waitFor(() => {
      expect(screen.getByText(/Imported 1 HTTP exchange\(s\)/i)).toBeTruthy();
    });

    // Drop a second .har file cleanly onto the History panel
    const secondHar = JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: '2026-12-13T18:38:05.000Z',
            time: 85,
            request: {
              method: 'GET',
              url: 'https://target.example/drop-endpoint',
              httpVersion: 'HTTP/1.1',
              headers: [],
            },
            response: { status: 200, statusText: 'OK', headers: [], content: { mimeType: 'text/plain', text: 'pong' } },
          },
        ],
      },
    });
    const dropFile = new File([secondHar], 'dropped.har', { type: 'application/json' });
    if (typeof dropFile.text !== 'function') {
      Object.defineProperty(dropFile, 'text', { value: async () => secondHar });
    }
    const dropHost = screen.getByLabelText('Filter HTTP history').closest('[tabindex="0"]')!;
    fireEvent.drop(dropHost, { dataTransfer: { files: [dropFile] } });

    await waitFor(() => {
      expect(screen.getByText(/\[GET\] https:\/\/target\.example\/drop-endpoint/i)).toBeTruthy();
    });

    // Jump via exchange selector dropdown
    fireEvent.click(screen.getByRole('button', { name: 'Select HTTP exchange from history' }));
    fireEvent.click(screen.getByText(/\[GET\] 200 https:\/\/target\.example\/drop-endpoint/i));

    await waitFor(() => {
      expect(screen.getByText(/200 Recorded/i)).toBeTruthy();
    });
  });

  it('routes authorized requests through Companion Runner /api/http-replay when configured while staying fail-closed on scope & redirects', async () => {
    executionPolicyGuard.resetSessionBudget();
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'relay-secret-token' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. OUT_OF_SCOPE must still reject BEFORE contacting companion runner
    const oosRes = await replayService.dispatchAuthorizedRequest(
      {
        id: 'relay-oos-1',
        url: 'https://unlisted.example.net/secret',
        method: 'GET',
        headers: { Cookie: 'session=abc' },
      },
      DEFAULT_PROJECT_ID
    );
    expect(oosRes.validation.allowed).toBe(false);
    expect(oosRes.validation.rejectionCode).toBe('OUT_OF_SCOPE');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Authorize target in scope and verify custom headers + body + SHA-256 come from /api/http-replay
    await storageManager.saveScope(
      [
        {
          id: 'scp-relay-1',
          target: 'relay.example.com',
          type: 'domain',
          inScope: true,
          status: 'in_progress',
        },
      ],
      DEFAULT_PROJECT_ID
    );

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json', 'set-cookie': 'sid=verified' },
          body: '{"authenticated":true}',
          timingMs: 19,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const okRes = await replayService.dispatchAuthorizedRequest(
      {
        id: 'relay-ok-1',
        url: 'https://relay.example.com/api/me',
        method: 'GET',
        headers: { Cookie: 'session=abc', Origin: 'https://relay.example.com' },
      },
      DEFAULT_PROJECT_ID
    );

    expect(okRes.success).toBe(true);
    expect(okRes.viaCompanionRunner).toBe(true);
    expect(okRes.status).toBe(200);
    expect(okRes.body).toBe('{"authenticated":true}');
    expect(okRes.responseHash).toMatch(/^[a-f0-9]{64}$/);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/api/http-replay',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer relay-secret-token',
        }),
      })
    );

    // 3. Out-of-scope 3xx redirect returned from companion runner must still be rejected by Policy Guard
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://evil-outside.example.org/collect' },
          body: '',
          timingMs: 11,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const redirRes = await replayService.dispatchAuthorizedRequest(
      {
        id: 'relay-redir-1',
        url: 'https://relay.example.com/bounce',
        method: 'GET',
      },
      DEFAULT_PROJECT_ID
    );
    expect(redirRes.success).toBe(false);
    expect(redirRes.validation.allowed).toBe(false);
    expect(redirRes.error).toContain('Redirect blocked by Policy Guard');

    // 4. Companion runner HTTP 403 SSRF rejection surfaces BLOCKED_HOST cleanly without falling back to fetch()
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: false, blocked: true, error: 'DNS-rebinding SSRF guard blocked IP.' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const ssrfRes = await replayService.dispatchAuthorizedRequest(
      {
        id: 'relay-ssrf-1',
        url: 'https://relay.example.com/ssrf-alias',
        method: 'GET',
      },
      DEFAULT_PROJECT_ID
    );
    expect(ssrfRes.success).toBe(false);
    expect(ssrfRes.validation.allowed).toBe(false);
    expect(ssrfRes.validation.rejectionCode).toBe('BLOCKED_HOST');
  });

  it('supports 1-click scope authorization and inline Companion Relay connect-and-retry after CORS block in HttpStudio', async () => {
    executionPolicyGuard.resetSessionBudget();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Call 1: browser direct fetch fails with CORS TypeError once target is authorized
    fetchSpy.mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'));
    // Call 2: after user connects Companion Runner inline, /api/http-replay succeeds
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json', 'x-relay': 'nexus-runner' },
          body: '{"user":"alice","repeater":"desktop"}',
          timingMs: 24,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<HttpStudio onSendToAI={vi.fn()} />);

    const rawEditor = screen.getByPlaceholderText(/Paste raw HTTP request/i);
    fireEvent.change(rawEditor, {
      target: {
        value: 'GET /api/profile HTTP/1.1\nHost: repeater.example.org\nCookie: sid=demo123\n\n',
      },
    });

    // Step A: Unscoped target -> Policy Guard blocks OUT_OF_SCOPE and offers explicit human authorize button
    fireEvent.click(screen.getByRole('button', { name: /Safe Policy Replay/i }));

    await waitFor(() => {
      expect(screen.getByText(/Guard Blocked: \[OUT_OF_SCOPE\]/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Authorize repeater\.example\.org in Scope/i })).toBeTruthy();
    });

    // Step B: Explicit click adds scope, saves to IDB, replays, and hits simulated browser CORS failure -> reveals Quick-Connect bar
    fireEvent.click(screen.getByRole('button', { name: /Authorize repeater\.example\.org in Scope/i }));

    await waitFor(() => {
      expect(screen.getByText(/0 CORS Blocked \/ Network Failure/i)).toBeTruthy();
      expect(screen.getByText(/Desktop Non-CORS Repeater Mode/i)).toBeTruthy();
    });

    const savedScope = await storageManager.getScope(DEFAULT_PROJECT_ID);
    expect(savedScope.some((s) => s.target === 'repeater.example.org' && s.inScope)).toBe(true);

    // Step C: Paste Bearer token and click Connect & Retry Replay
    fireEvent.change(screen.getByLabelText('Companion Bearer Token'), {
      target: { value: 'live-startup-token-99' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Connect & Retry Replay/i }));

    await waitFor(() => {
      expect(screen.getByText(/200 OK/i)).toBeTruthy();
      expect(screen.getByText(/Companion Relay \(No-CORS\)/i)).toBeTruthy();
      expect(screen.getByText(/\{"user":"alice","repeater":"desktop"\}/i)).toBeTruthy();
    });

    expect(runnerClient.getConfig().token).toBe('live-startup-token-99');
  });

  it('displays the selected ScopeManager asset type badge on added cards instead of always showing Web', async () => {
    render(<ScopeManager onSendToAI={vi.fn()} />);

    const input = screen.getByPlaceholderText(/Add Target/i);
    fireEvent.change(input, { target: { value: 'com.acme.mobilewallet' } });

    fireEvent.click(screen.getByRole('button', { name: 'Target asset type' }));
    fireEvent.click(screen.getByText('Mobile App / Binary'));
    fireEvent.click(screen.getByRole('button', { name: /Add Target/i }));

    await waitFor(() => {
      const targetTitle = screen.getByText('com.acme.mobilewallet');
      const card = targetTitle.closest('[class*="scopeCard"]');
      expect(card).toBeTruthy();
      expect(card?.textContent).toContain('Mobile App / Binary');
      expect(card?.textContent).not.toContain('Web');
    });
  });

  it('auto-pairs RunnerClient from /__nexus/companion-bootstrap while rejecting non-loopback bootstrap URLs and refreshing stale runners', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. Rejects non-loopback URL even from dev bootstrap response (SEC-06)
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ available: true, baseUrl: 'https://evil.example:8787', token: 'steal-me' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const badPaired = await runnerClient.ensureAutoConfigured({ forceInTest: true });
    expect(badPaired).toBe(false);
    expect(runnerClient.isConfigured()).toBe(false);

    // 2. Pairs valid loopback URL + ephemeral token
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ available: true, baseUrl: 'http://127.0.0.1:49152', token: 'auto-ephemeral-token' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const okPaired = await runnerClient.ensureAutoConfigured({ forceInTest: true });
    expect(okPaired).toBe(true);
    expect(runnerClient.getConfig()).toEqual({
      baseUrl: 'http://127.0.0.1:49152',
      token: 'auto-ephemeral-token',
    });

    // 3. Stale runner health check failure triggers transparent re-pair from bootstrap
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch')); // /health fails
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ available: true, baseUrl: 'http://127.0.0.1:49199', token: 'rotated-ephemeral-token' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const refreshed = await runnerClient.ensureAutoConfigured({ forceInTest: true, refreshIfOffline: true });
    expect(refreshed).toBe(true);
    expect(runnerClient.getConfig()).toEqual({
      baseUrl: 'http://127.0.0.1:49199',
      token: 'rotated-ephemeral-token',
    });
  });
});
