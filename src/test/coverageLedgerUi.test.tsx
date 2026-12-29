import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_PROJECT_ID, setActiveProjectId } from '../core/storage/projectStorage';
import {
  syncCoverageWithEngagement,
  transitionCoverageOutcome,
} from '../services/security/coverageLedgerStore';
import CoverageLedgerPanel from '../components/security/CoverageLedgerPanel';

describe('Phase 2: Strix-style Negative-Space Coverage Ledger UI', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
  });

  it('syncs scope/assets/findings and retains outcome history trails across transitions', () => {
    const synced = syncCoverageWithEngagement(
      [],
      [{ id: 's1', target: '*.acme.test', type: 'domain', inScope: true, status: 'untested' }],
      [{ id: 'a1', url: 'https://api.acme.test/users', host: 'api.acme.test', technologies: ['GraphQL'] }],
      [
        {
          id: 'F-1',
          title: 'IDOR in Users API',
          severity: 'high',
          targetEndpoint: 'https://api.acme.test/users',
          description: 'desc',
          remediation: 'fix',
          verificationStatus: 'verified',
        },
      ]
    );
    expect(synced.find((r) => r.surface === 'https://api.acme.test/users')?.outcome).toBe('reported');

    const firstStep = transitionCoverageOutcome(synced, 'cov-scope-*.acme.test', 'needs_follow_up');
    const secondStep = transitionCoverageOutcome(firstStep, 'cov-scope-*.acme.test', 'ruled_out');
    const rec = secondStep.find((r) => r.id === 'cov-scope-*.acme.test');
    expect(rec?.outcome).toBe('ruled_out');
    expect(rec?.previousOutcomes).toEqual(['unrecorded', 'needs_follow_up']);
  });

  it('renders filter pills, tracks new surface, and displays transition history', async () => {
    render(
      <CoverageLedgerPanel
        projectId={DEFAULT_PROJECT_ID}
        scope={[{ id: 's1', target: 'app.acme.test', type: 'domain', inScope: true, status: 'untested' }]}
        assets={[]}
        findings={[]}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('app.acme.test')).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText(/Surface \/ endpoint/i), {
      target: { value: 'POST /api/refund' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Track Surface/i }));
    expect(screen.getByText('POST /api/refund')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Coverage outcome for POST /api/refund'));
    fireEvent.click(await screen.findByText('Ruled Out'));

    await waitFor(() => {
      expect(screen.getByText(/was needs follow-up/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Remove coverage entry for POST /api/refund'));
    await waitFor(() => {
      expect(screen.queryByText('POST /api/refund')).toBeNull();
    });
  });

  it('prunes the orphaned legacy SAMPLE_VAPT_REPORT coverage row when not in active findings', () => {
    const legacy = [
      {
        id: 'cov-finding-FINDING-001',
        surface: 'GET /api/v2/transactions/{transaction_id}',
        riskArea: 'CWE-639',
        outcome: 'unrecorded' as const,
        recordedBy: 'you' as const,
        previousOutcomes: ['reported' as const],
        updatedAt: Date.now(),
      },
      {
        id: 'cov-scope-*.artist.link',
        surface: '*.artist.link',
        riskArea: 'domain',
        outcome: 'unrecorded' as const,
        recordedBy: 'you' as const,
        previousOutcomes: [],
        updatedAt: Date.now(),
      },
    ];

    const pruned = syncCoverageWithEngagement(legacy, [], [], []);
    expect(pruned.map((r) => r.surface)).toEqual(['*.artist.link']);

    const keptWhenFindingExists = syncCoverageWithEngagement(
      legacy,
      [],
      [],
      [
        {
          id: 'FINDING-001',
          title: 'BOLA',
          severity: 'high',
          targetEndpoint: 'GET /api/v2/transactions/{transaction_id}',
          description: 'desc',
          remediation: 'fix',
        },
      ]
    );
    expect(keptWhenFindingExists.map((r) => r.surface)).toContain(
      'GET /api/v2/transactions/{transaction_id}'
    );
  });
});
