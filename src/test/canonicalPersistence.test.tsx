import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider } from '../lib/toast';
import { eventBus } from '../core/bus/EventBus';
import { storageManager } from '../core/storage/StorageManager';
import { db } from '../lib/db';
import {
  DEFAULT_PROJECT_ID,
  getActiveProjectId,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { workbenchBridge } from '../lib/security/workbenchBridge';
import { evidenceVault } from '../domain/evidence/EvidenceVault';
import { exportEngagementBundle, importEngagementBundle } from '../lib/security/engagementBundle';
import ApiStudio from '../components/security/ApiStudio';
import KnowledgeBase from '../components/security/KnowledgeBase';
import RemediationHub from '../components/security/RemediationHub';
import ArtifactIngestModal from '../components/security/ArtifactIngestModal';
import { deleteEngagement } from '../core/storage/ProjectCleanup';

async function blobToFile(text: string, name: string): Promise<File> {
  return {
    name,
    type: 'application/json',
    text: async () => text,
  } as unknown as File;
}

describe('Phase 2 Canonical Persistence & Cross-Module Integration', () => {
  beforeEach(async () => {
    localStorage.clear();
    eventBus.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
  });

  it('persists checklist updates even when ChecklistTracker is unmounted and isolates IDs across projects', async () => {
    setActiveProjectId('proj-alpha');
    workbenchBridge.syncChecklistsToIndexedDB(
      [
        {
          id: 'wstg-info-01',
          category: 'Recon',
          code: 'WSTG-INFO-01',
          title: 'OSINT',
          description: 'desc',
          status: 'untested',
        },
      ],
      'proj-alpha'
    );

    // Give fire-and-forget IDB sync a beat to flush, then update status directly via bridge
    await waitFor(async () => {
      const cl = await storageManager.getChecklists('proj-alpha');
      expect(cl).toHaveLength(1);
    });

    setActiveProjectId('proj-beta');
    workbenchBridge.syncChecklistsToIndexedDB(
      [
        {
          id: 'wstg-info-01',
          category: 'Recon',
          code: 'WSTG-INFO-01',
          title: 'OSINT Beta',
          description: 'desc',
          status: 'untested',
        },
      ],
      'proj-beta'
    );
    await waitFor(async () => {
      const clBeta = await storageManager.getChecklists('proj-beta');
      expect(clBeta).toHaveLength(1);
    });

    setActiveProjectId('proj-alpha');
    workbenchBridge.updateChecklistItem('wstg-info-01', 'pass', 'Verified clean', 'proj-alpha');

    await waitFor(async () => {
      const alphaRows = await storageManager.getChecklists('proj-alpha');
      const betaRows = await storageManager.getChecklists('proj-beta');
      expect(alphaRows[0].status).toBe('pass');
      expect(alphaRows[0].evidence).toBe('Verified clean');
      expect(betaRows[0].status).toBe('untested');
    });
  });

  it('prevents ApiStudio and KnowledgeBase File Finding data loss and syncs to IndexedDB + Report + RemediationHub', async () => {
    setActiveProjectId('eng-sync');

    const apiView = render(
      <ToastProvider>
        <ApiStudio />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Sample Data/i }));
    const fileFindingBtns = await screen.findAllByRole('button', { name: /File Finding/i });
    fireEvent.click(fileFindingBtns[0]);
    apiView.unmount();

    await waitFor(async () => {
      const stored = await storageManager.getFindings('eng-sync');
      expect(stored.length).toBeGreaterThanOrEqual(1);
      expect(stored[0].verificationStatus).toBe('heuristic');
      const rawReport = JSON.parse(projectLocalStorage.getItem('nexus_security_report') || '{}');
      expect(rawReport.findings.length).toBeGreaterThanOrEqual(1);
    });

    const kbView = render(
      <ToastProvider>
        <KnowledgeBase />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /File Template/i }));
    kbView.unmount();

    await waitFor(async () => {
      const stored = await storageManager.getFindings('eng-sync');
      expect(stored.length).toBeGreaterThanOrEqual(2);
    });

    // Update status in RemediationHub and verify persistence across both IDB and localStorage
    render(<RemediationHub onSendToAI={() => {}} />);
    fireEvent.click(screen.getByText(/Status: Open/i));
    const retestedOption = await screen.findByText(/Retested & Verified/i);
    fireEvent.click(retestedOption);

    await waitFor(async () => {
      const stored = await storageManager.getFindings('eng-sync');
      expect(stored.some((f) => f.status === 'retested' && f.verificationStatus === 'verified')).toBe(
        true
      );
    });
  });

  it('does not pollute default engagement on ArtifactIngestModal cancel and commits to active engagement on confirm', async () => {
    await storageManager.clearAssets(DEFAULT_PROJECT_ID);
    await storageManager.clearFindings(DEFAULT_PROJECT_ID);

    setActiveProjectId('client-x');
    const onClose = () => {};
    render(<ArtifactIngestModal isOpen={true} onClose={onClose} />);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const sampleHttpx = JSON.stringify({
      url: 'https://portal.clientx.example/login',
      host: 'portal.clientx.example',
      port: 443,
      status_code: 200,
    });
    const file = new File([sampleHttpx], 'httpx.json', { type: 'application/json' });
    fireEvent.change(input, { target: { files: [file] } });

    await screen.findByText(/Import to Active Engagement/i);

    // Cancel before importing -> default must remain completely clean!
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    const defaultAssets = await storageManager.getAssets(DEFAULT_PROJECT_ID);
    expect(defaultAssets).toHaveLength(0);

    // Re-open, select, and confirm -> lands in client-x only
    render(<ArtifactIngestModal isOpen={true} onClose={onClose} />);
    const input2 = document.querySelectorAll('input[type="file"]')[0] as HTMLInputElement;
    fireEvent.change(input2, { target: { files: [file] } });
    const confirmBtn = await screen.findByRole('button', { name: /Import to Active Engagement/i });
    fireEvent.click(confirmBtn);

    await waitFor(async () => {
      expect(await storageManager.getAssets(DEFAULT_PROJECT_ID)).toHaveLength(0);
      const clientAssets = await storageManager.getAssets('client-x');
      expect(clientAssets.some((a) => a.host === 'portal.clientx.example')).toBe(true);
    });
  });

  it('exports and restores IndexedDB evidence alongside chats and deletes engagements atomically', async () => {
    const projectId = 'bundle-roundtrip';
    setActiveProjectId(projectId);
    await db.saveProject({ id: projectId, name: 'Roundtrip Co', createdAt: 100 });
    await db.saveChat({
      id: 'chat-rt-1',
      workspaceId: projectId,
      title: 'Test Thread',
      createdAt: 100,
      updatedAt: 200,
      messages: [{ role: 'user', content: 'Audit check' }],
    });

    const ev = await evidenceVault.recordEvidence({
      projectId,
      title: 'IDOR Proof Trace',
      type: 'http_trace',
      content: 'GET /api/v1/users/2 HTTP/1.1\n\n{"email":"victim@example.com"}',
    });

    let capturedBlobText = '';
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = ((blob: Blob) => {
      void blob.text().then((t) => {
        capturedBlobText = t;
      });
      return 'blob:test';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

    await exportEngagementBundle(projectId);
    await waitFor(() => expect(capturedBlobText.length).toBeGreaterThan(20));

    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevoke;

    await deleteEngagement(projectId);
    expect(await evidenceVault.getEvidence(projectId)).toHaveLength(0);

    setActiveProjectId(DEFAULT_PROJECT_ID);
    const bundleFile = await blobToFile(capturedBlobText, 'roundtrip.nexus');
    await importEngagementBundle(bundleFile);

    const restoredEv = await evidenceVault.getEvidence(projectId);
    expect(restoredEv).toHaveLength(1);
    expect(restoredEv[0].sha256Hash).toBe(ev.sha256Hash);
    expect(getActiveProjectId()).toBe(DEFAULT_PROJECT_ID);
  });
});
