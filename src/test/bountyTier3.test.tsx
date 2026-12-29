import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { eventBus } from '../core/bus/EventBus';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { ToastProvider } from '../lib/toast';
import { buildTechChecklistRecommendations } from '../lib/security/techPrioritizer';
import {
  diffReconAssets,
  extractHighValueParams,
  saveReconSnapshot,
} from '../lib/security/reconDiffAndParams';
import {
  generateChainedReportMarkdown,
  generatePlatformReportMarkdown,
  mapFindingToBugcrowdVrt,
} from '../lib/security/reportTemplates';
import { lintFindingForSubmission, scrubReportSecrets } from '../lib/security/reportLinter';
import { createEmptyHuntingProfile, saveHuntingProfile } from '../services/bounty/huntingProfileStore';
import ChecklistTracker from '../components/security/ChecklistTracker';
import ReportStudio from '../components/security/ReportStudio';
import type { ReconAsset, ScopeItem, VAPTReport, VulnerabilityFinding } from '../types';

describe('Tier 3 Tech Prioritizer, Recon Diff, High-Value Params & Platform Reporting', () => {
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

  it('maps discovered scope and recon technologies to prioritized checklist categories', () => {
    const scope: ScopeItem[] = [
      {
        id: 's1',
        target: '*.acme.test',
        type: 'domain',
        inScope: true,
        techStack: ['Ruby', 'Amazon S3', 'Gatsby'],
        status: 'untested',
      },
      {
        id: 's2',
        target: 'excluded.acme.test',
        type: 'domain',
        inScope: false,
        techStack: ['WordPress'],
        status: 'untested',
      },
    ];
    const assets: ReconAsset[] = [
      {
        id: 'a1',
        url: 'https://api.acme.test/graphql',
        host: 'api.acme.test',
        technologies: ['GraphQL'],
      },
    ];

    const recs = buildTechChecklistRecommendations(scope, assets);
    const ids = recs.map((r) => r.categoryId);
    expect(ids).toEqual(
      expect.arrayContaining(['graphql', 'ssrf', 'prototype-pollution', 'mass-assignment'])
    );
    // Out-of-scope WordPress target must not drive priority recommendations
    expect(ids).not.toContain('sensitive-endpoints');
  });

  it('diffs recon snapshots accurately and highlights high-value bounty parameters', () => {
    const initial: ReconAsset[] = [
      {
        id: '1',
        url: 'https://app.acme.test/admin',
        host: 'app.acme.test',
        statusCode: 403,
        technologies: ['Nginx'],
      },
    ];
    const snap = saveReconSnapshot(initial);

    const updated: ReconAsset[] = [
      {
        id: '1',
        url: 'https://app.acme.test/admin',
        host: 'app.acme.test',
        statusCode: 200,
        technologies: ['Nginx', 'GraphQL'],
      },
      {
        id: '2',
        url: 'https://beta.acme.test/api',
        host: 'beta.acme.test',
        statusCode: 200,
        technologies: [],
      },
    ];

    const diff = diffReconAssets(snap, updated);
    expect(diff?.newUrls).toEqual(['https://beta.acme.test/api']);
    expect(diff?.statusFlipped).toEqual([
      { url: 'https://app.acme.test/admin', from: 403, to: 200 },
    ]);
    expect(diff?.newTechByUrl).toEqual([
      { url: 'https://app.acme.test/admin', addedTech: ['GraphQL'] },
    ]);

    const params = extractHighValueParams([
      'https://app.acme.test/oauth?redirect_url=https://example.com&user_id=42',
      'https://app.acme.test/render?template=welcome',
    ]);
    expect(params.map((p) => p.param)).toEqual(
      expect.arrayContaining(['redirect_url', 'user_id', 'template'])
    );
    expect(params.find((p) => p.param === 'user_id')?.bugClass).toBe('IDOR / BOLA');
    expect(params.find((p) => p.param === 'template')?.bugClass).toBe('SSTI / Code Injection');
  });

  it('formats platform templates with Bugcrowd VRT, chains findings, lints secrets/exclusions/scope, and scrubs secrets', () => {
    const f1: VulnerabilityFinding = {
      id: 'F-1',
      title: 'IDOR exposes user invoices via /api/invoices/42',
      severity: 'high',
      cweId: 'CWE-639',
      targetEndpoint: 'https://oos.other.example/api/invoices/42',
      description: 'Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123 leaks invoice; also mentions login rate limiting.',
      remediation: 'Check ownership on server.',
      pocSteps: ['1. Auth as user B'],
      verificationStatus: 'candidate',
    };
    const f2: VulnerabilityFinding = {
      id: 'F-2',
      title: 'Open Redirect on OAuth callback',
      severity: 'medium',
      cweId: 'CWE-601',
      targetEndpoint: 'https://app.acme.test/oauth',
      description: 'Unvalidated redirect_uri leaks code.',
      remediation: 'Allowlist redirect URIs.',
      pocSteps: ['1. Send evil redirect_uri', '2. Observe code leak'],
      verificationStatus: 'verified',
    };

    expect(mapFindingToBugcrowdVrt(f1)).toContain('Insecure Direct Object References (IDOR)');
    expect(generatePlatformReportMarkdown(f1, '*.acme.test', 'bugcrowd')).toContain('VRT Category');
    expect(generatePlatformReportMarkdown(f1, '*.acme.test', 'immunefi')).toContain('## Brief/Intro');
    expect(generatePlatformReportMarkdown(f1, '*.acme.test', 'intigriti')).toContain('## Reproduction Steps');
    expect(generateChainedReportMarkdown([f1, f2], '*.acme.test')).toContain('Stage 2:');

    const profile = {
      ...createEmptyHuntingProfile(),
      excludedVulnClasses: ['Login Rate Limiting'],
    };
    const scope: ScopeItem[] = [
      { id: 's1', target: '*.acme.test', type: 'domain', inScope: true, status: 'untested' },
    ];
    const rendered = generatePlatformReportMarkdown(f1, '*.acme.test', 'hackerone');
    const issues = lintFindingForSubmission({
      finding: f1,
      renderedContent: rendered,
      scopeItems: scope,
      huntingProfile: profile,
    });
    const codes = issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'LEAKED_JWT',
        'OUT_OF_SCOPE',
        'PROGRAM_EXCLUSION',
        'UNVERIFIED_STATUS',
        'THIN_POC',
      ])
    );

    const scrubbed = scrubReportSecrets(rendered);
    expect(scrubbed).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(scrubbed).toContain('[REDACTED');
  });

  it('shows Tech Prioritizer chips in ChecklistTracker and Platform Templates + Linter + Scrubber + Chaining in ReportStudio', async () => {
    projectLocalStorage.setItem(
      'nexus_security_scope',
      JSON.stringify([
        {
          id: 's1',
          target: '*.acme.test',
          type: 'domain',
          inScope: true,
          techStack: ['GraphQL', 'Amazon S3'],
          status: 'untested',
        },
      ])
    );
    saveHuntingProfile({
      ...createEmptyHuntingProfile(),
      excludedVulnClasses: ['Self-XSS'],
    });

    const reportData: VAPTReport = {
      id: 'rep-t3',
      title: 'Tier 3 Report',
      clientName: 'Acme',
      targetScope: '*.acme.test',
      assessmentType: 'bug_bounty',
      leadTester: 'Tester',
      startDate: '2026-12-28',
      endDate: '2026-12-28',
      executiveSummary: 'Summary',
      methodology: 'OWASP',
      status: 'draft',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      findings: [
        {
          id: 'F-A',
          title: 'IDOR in Orders API',
          severity: 'high',
          cweId: 'CWE-639',
          targetEndpoint: 'https://api.acme.test/orders/1',
          description: 'Leaked JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI5ODc2NTQzMjEwIn0.sigvalabcdef',
          remediation: 'Enforce ownership',
          pocSteps: ['Step 1', 'Step 2'],
          verificationStatus: 'verified',
        },
        {
          id: 'F-B',
          title: 'CORS Misconfiguration on API',
          severity: 'medium',
          cweId: 'CWE-942',
          targetEndpoint: 'https://api.acme.test',
          description: 'Reflects arbitrary Origin with credentials.',
          remediation: 'Allowlist trusted origins.',
          pocSteps: ['Step 1', 'Step 2'],
          verificationStatus: 'verified',
        },
      ],
    };
    projectLocalStorage.setItem('nexus_security_report', JSON.stringify(reportData));

    render(
      <ToastProvider>
        <ChecklistTracker onSendToAI={vi.fn()} />
        <ReportStudio />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('tech-prioritizer-strip')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'GraphQL' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cloud / SSRF' })).toBeTruthy();
    });

    // Open Bug Bounty Format tab in ReportStudio
    fireEvent.click(screen.getByRole('button', { name: /Bug Bounty Format/i }));
    await waitFor(() => {
      expect(screen.getByTestId('report-linter-banner')).toBeTruthy();
      expect(screen.getByText(/LEAKED_JWT/i)).toBeTruthy();
    });

    // Scrub secrets clears the JWT error
    fireEvent.click(screen.getByRole('button', { name: /Scrub Secrets/i }));
    await waitFor(() => {
      expect(screen.queryByText(/LEAKED_JWT/i)).toBeNull();
    });

    // Switch to Bugcrowd template (shows VRT badge)
    fireEvent.click(screen.getByRole('button', { name: /Bug bounty platform template/i }));
    fireEvent.click(await screen.findByText(/Bugcrowd Format \(with VRT\)/i));
    await waitFor(() => {
      expect(screen.getByText(/VRT: Broken Access Control/i)).toBeTruthy();
    });

    // Chain both findings
    fireEvent.click(screen.getByRole('button', { name: /Chain Findings/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ F-A:/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ F-B:/i }));
    await waitFor(() => {
      expect(screen.getByText(/Chained Attack:/i)).toBeTruthy();
    });
  });
});
