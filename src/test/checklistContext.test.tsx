import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { eventBus } from '../core/bus/EventBus';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { ToastProvider } from '../lib/toast';
import { workbenchBridge } from '../lib/security/workbenchBridge';
import {
  bountyDataService,
  extractCategoryChecklists,
} from '../services/bounty/BountyDataService';
import {
  buildPayloadNoteKey,
  loadPayloadNotes,
  upsertPayloadNote,
} from '../services/bounty/payloadNotesStore';
import {
  buildBountyExportBundle,
  enrichChecklistItems,
  looksLikeHttpRequest,
  matchFindingsForChecklistItem,
} from '../components/security/checklistHelpers';
import ChecklistTracker from '../components/security/ChecklistTracker';
import PayloadCrafter from '../components/security/PayloadCrafter';
import type { SecurityChecklistItem, VAPTReport, VulnerabilityFinding } from '../types';

describe('Tier 1 Bug Bounty Checklist Context, Notes & Cross-Module Actions', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    eventBus.clear();
    bountyDataService.clearCache();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    bountyDataService.clearCache();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('preserves text, code, list, links, references, categoryId, and payloadCategory during extraction', () => {
    const steps = extractCategoryChecklists({
      id: '2fa-bypass',
      name: '2FA Bypass',
      icon: '🔐',
      payloadCategory: '2fa',
      items: [
        {
          id: 'sub-2fa',
          name: 'Bypassing 2FA',
          type: 'content',
          content: [
            { type: 'header', text: 'Verification Logic' },
            {
              type: 'checklist',
              text: '**Flawed two-factor verification logic**',
            },
            {
              type: 'text',
              text: 'Server relies on an unsigned `account` cookie during **step 2** ([ref](https://example.com/mfa)).',
            },
            {
              type: 'code',
              lang: 'http',
              code: 'POST /login-steps/second HTTP/1.1\nHost: vulnerable-website.com\n\ncode=123456',
            },
            {
              type: 'list',
              text: 'Check if victim account cookie can be swapped',
            },
            {
              type: 'links',
              urls: ['https://portswigger.net/web-security/authentication/multi-factor'],
            },
          ],
        },
        {
          id: 'sub-overview',
          name: 'Header Notes Only',
          type: 'content',
          content: [
            { type: 'text', text: 'Standalone overview block without checklist marker.' },
          ],
        },
      ],
    });

    expect(steps).toHaveLength(2);
    expect(steps[0].title).toBe('Flawed two-factor verification logic');
    expect(steps[0].categoryId).toBe('2fa-bypass');
    expect(steps[0].payloadCategory).toBe('2fa');
    expect(steps[0].details).toHaveLength(4);
    expect(steps[0].references).toEqual([
      'https://portswigger.net/web-security/authentication/multi-factor',
    ]);
    expect(steps[1].title).toBe('Header Notes Only');
    expect(steps[1].details[0]).toEqual({
      type: 'text',
      text: 'Standalone overview block without checklist marker.',
    });
  });

  it('detects HTTP requests, matches expanded categories, enriches legacy items, and builds lossless export bundles', () => {
    expect(
      looksLikeHttpRequest('POST /api/v1/auth HTTP/1.1\nHost: target.com\n\n{}')
    ).toBe(true);
    expect(looksLikeHttpRequest('echo hello world')).toBe(false);

    const jwtItem: SecurityChecklistItem = {
      id: 'bc-jwt-1',
      category: '🔐 JWT Testing',
      categoryId: 'jwt-testing',
      code: 'JWT-TESTING-1',
      title: 'Test alg: none confusion',
      description: 'Legacy summary',
      status: 'pass',
      notes: 'Signature rejected properly',
    };

    const jwtFinding: VulnerabilityFinding = {
      id: 'F-JWT-1',
      title: 'JWT None Algorithm Accepted',
      severity: 'critical',
      cweId: 'CWE-347',
      description: 'Token accepted without signature',
      remediation: 'Pin accepted algorithms',
    };
    expect(matchFindingsForChecklistItem(jwtItem, [jwtFinding])).toHaveLength(1);

    const legacyItem: SecurityChecklistItem = {
      id: 'bc-2fa-bypass-1',
      category: '🔐 2FA Bypass',
      code: '2FA-BYPASS-1',
      title: 'Flawed two-factor verification logic',
      description: 'Section: Verification Logic',
      status: 'fail',
      notes: 'Confirmed on /mfa/verify',
    };
    const enriched = enrichChecklistItems([legacyItem], null, {
      version: '2.3.0',
      updated: '2026-12-28',
      categories: [
        {
          id: '2fa-bypass',
          name: '2FA Bypass',
          icon: '🔐',
          payloadCategory: '2fa',
          items: [
            {
              id: 'i1',
              name: '2FA',
              type: 'content',
              content: [
                { type: 'header', text: 'Verification Logic' },
                { type: 'checklist', text: 'Flawed two-factor verification logic' },
                { type: 'text', text: 'Detailed walkthrough for flawed step 2.' },
              ],
            },
          ],
        },
      ],
    });
    expect(enriched.enrichedCount).toBe(1);
    expect(enriched.items[0].status).toBe('fail');
    expect(enriched.items[0].notes).toBe('Confirmed on /mfa/verify');
    expect(enriched.items[0].categoryId).toBe('2fa-bypass');
    expect(enriched.items[0].description).toContain('Detailed walkthrough');

    const payloadNotes = upsertPayloadNote('xss', '<svg onload=alert(1)>', {
      worked: true,
      note: 'Fired in search box',
      workspace: 'acme.test',
    });
    const bundle = buildBountyExportBundle(enriched.items, { host: 'acme.test' }, payloadNotes);
    expect(bundle.workspaces[0].checked['2fa-bypass']['Flawed two-factor verification logic']).toBe(
      true
    );
    expect(bundle.workspaces[0].payloadNotes[buildPayloadNoteKey('xss', '<svg onload=alert(1)>')]).toMatchObject(
      {
        worked: true,
        note: 'Fired in search box',
      }
    );
    expect(bundle.workspaces[0].notes).toContain('Confirmed on /mfa/verify');
  });

  it('expands rich context drawers, sends PoC HTTP to HTTP Studio, files candidate findings, supports N/A & keyboard triage, and persists hunter notes', async () => {
    bountyDataService.seedCacheForTest({
      vulnerabilities: {
        version: '2.3.0',
        updated: '2026-12-28',
        categories: [
          {
            id: '2fa-bypass',
            name: '2FA Bypass',
            icon: '🔐',
            payloadCategory: 'xss',
            items: [
              {
                id: 'sub-2fa',
                name: '2FA',
                type: 'content',
                content: [
                  { type: 'header', text: 'Verification Logic' },
                  { type: 'checklist', text: 'Flawed two-factor verification logic' },
                  { type: 'text', text: 'Swap the `account` cookie during step 2.' },
                  {
                    type: 'code',
                    lang: 'http',
                    code: 'POST /login-steps/second HTTP/1.1\nHost: vulnerable-website.com\n\ncode=123456',
                  },
                  {
                    type: 'links',
                    urls: ['https://portswigger.net/web-security/authentication/multi-factor'],
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    workbenchBridge.setBountyWorkspaceVars({
      target: 'https://app.hunter.test',
      host: 'app.hunter.test',
    });

    const httpEvents: string[] = [];
    const payloadJumpEvents: string[] = [];
    const u1 = eventBus.subscribe('workbench:load-http', ({ rawHttp }) => httpEvents.push(rawHttp));
    const u2 = eventBus.subscribe('bounty:open-payload-category', ({ category }) =>
      payloadJumpEvents.push(category)
    );

    render(
      <ToastProvider>
        <ChecklistTracker onSendToAI={vi.fn()} />
      </ToastProvider>
    );

    fireEvent.click(screen.getByText(/Load Standard Suite/i));
    fireEvent.click(await screen.findByText(/Bounty 58 Technique Suites/i));
    fireEvent.click(await screen.findByRole('button', { name: /Load 1 Checks/i }));

    await waitFor(() => {
      expect(screen.getByText('Flawed two-factor verification logic')).toBeTruthy();
    });

    // Expand rich context drawer via badge
    fireEvent.click(screen.getByRole('button', { name: /Context \(3\)/i }));
    const drawer = screen.getByTestId('checklist-context-bc-2fa-bypass-1');
    expect(within(drawer).getByText(/Swap the/i)).toBeTruthy();
    expect(within(drawer).getByText('account')).toBeTruthy();
    expect(within(drawer).getByRole('link', { name: /portswigger\.net/i })).toBeTruthy();

    // Send PoC HTTP request to HTTP Studio with workspace host substituted
    fireEvent.click(screen.getByRole('button', { name: /Send → HTTP Studio/i }));
    expect(httpEvents).toHaveLength(1);
    expect(httpEvents[0]).toContain('Host: app.hunter.test');

    // Jump to matching payload category
    fireEvent.click(screen.getByRole('button', { name: /^Payloads$/i }));
    expect(payloadJumpEvents).toEqual(['xss']);

    // Add persistent hunter note
    fireEvent.click(screen.getByRole('button', { name: /Add Note/i }));
    const noteBox = screen.getByPlaceholderText(/Record observations/i);
    fireEvent.change(noteBox, { target: { value: 'Step 2 accepts victim cookie' } });

    // File Finding produces candidate finding with note & PoC
    fireEvent.click(screen.getByRole('button', { name: /File Finding/i }));
    const savedReport = JSON.parse(
      projectLocalStorage.getItem('nexus_security_report') || '{}'
    ) as VAPTReport;
    expect(savedReport.findings[0].verificationStatus).toBe('candidate');
    expect(savedReport.findings[0].description).toContain('Step 2 accepts victim cookie');

    // Keyboard triage (ignore when focused inside textarea, apply outside)
    fireEvent.keyDown(noteBox, { key: 'n' });
    expect(screen.queryByText(/\(1 N\/A\)/i)).toBeNull();

    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'n' });
    await waitFor(() => {
      expect(screen.getByText(/\(1 N\/A\)/i)).toBeTruthy();
    });

    const persisted = JSON.parse(
      projectLocalStorage.getItem('nexus_security_checklists') || '[]'
    ) as SecurityChecklistItem[];
    expect(persisted[0].status).toBe('na');
    expect(persisted[0].notes).toBe('Step 2 accepts victim cookie');

    u1();
    u2();
  });

  it('persists worked payloads and per-payload notes across remounts and opens requested category from bridge', async () => {
    bountyDataService.seedCacheForTest({
      manifest: {
        name: 'Payloads',
        version: '2.1.0',
        updated: '2026-12-28',
        repository: 'https://github.com/example/payloads',
        baseUrl: 'https://example.com/',
        totalPayloads: 2,
        totalFiles: 2,
        files: [
          {
            file: 'xss.json',
            txt: 'txt/xss.txt',
            name: 'XSS',
            category: 'xss',
            description: 'XSS',
            version: '1.0.0',
            updated: '2026-12-28',
            count: 1,
            size: 50,
            txtSize: 25,
            kind: 'payloads',
            phase: 'client',
            cwe: ['CWE-79'],
            contexts: ['html'],
            top: [0],
          },
          {
            file: 'idor.json',
            txt: 'txt/idor.txt',
            name: 'IDOR',
            category: 'idor',
            description: 'IDOR probes',
            version: '1.0.0',
            updated: '2026-12-28',
            count: 1,
            size: 50,
            txtSize: 25,
            kind: 'payloads',
            phase: 'auth',
            cwe: ['CWE-639'],
            contexts: ['api'],
            top: [0],
          },
        ],
      },
      bundle: {
        version: '2.1.0',
        updated: '2026-12-28',
        totalPayloads: 2,
        payloads: {
          xss: ['<svg onload=alert(1)>'],
          idor: ['/api/v1/users/2'],
        },
      },
    });

    workbenchBridge.openPayloadCategory('idor');

    const { unmount } = render(
      <ToastProvider>
        <PayloadCrafter onSendToAI={vi.fn()} />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('/api/v1/users/2')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Note$/i }));
    fireEvent.change(screen.getByLabelText(/Payload note for #1/i), {
      target: { value: 'Returned user 2 email' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Worked$/i }));

    unmount();

    const stored = loadPayloadNotes();
    expect(stored[buildPayloadNoteKey('idor', '/api/v1/users/2')]).toMatchObject({
      worked: true,
      note: 'Returned user 2 email',
    });

    // Remount preserves Filed state and saved note
    render(
      <ToastProvider>
        <PayloadCrafter onSendToAI={vi.fn()} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Bounty Library \(33\.5k\+\)/i }));
    await waitFor(() => {
      expect(screen.getByText('<svg onload=alert(1)>')).toBeTruthy();
    });
    // Jump back to idor via bridge event
    act(() => {
      eventBus.publish('bounty:open-payload-category', { category: 'idor' });
    });
    await waitFor(() => {
      expect(screen.getByText('Returned user 2 email')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Filed/i })).toBeTruthy();
    });
  });
});
