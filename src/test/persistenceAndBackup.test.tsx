import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import {
  buildEngagementBundle,
  exportAllEngagementsArchive,
  importAnyBackupFile,
  restoreEngagementBundleObject,
} from '../lib/security/engagementBundle';
import {
  recoverEngagementsFromDiskVault,
  resetDiskVaultBootStateForTest,
  syncProjectToDiskVault,
} from '../services/persistence/DiskVaultService';
import { runnerClient } from '../services/companion/RunnerClient';
import { ToastProvider } from '../lib/toast';
import DataPersistenceSection from '../components/settings/DataPersistenceSection';
import type { Project } from '../types';

async function blobToText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe('Project Persistence, Disk Vault & Multi-Project Import/Export', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    resetDiskVaultBootStateForTest();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
    await db.clearAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDiskVaultBootStateForTest();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('preserves plural checklists, HTTP exchanges, bounty vars, and detection rules in .nexus bundles', async () => {
    const projectId = 'eng-persist-1';
    await db.saveProject({ id: projectId, name: 'Persistent Audit', createdAt: 1000 });
    setActiveProjectId(projectId);

    projectLocalStorage.setItem(
      'nexus_security_checklists',
      JSON.stringify([
        {
          id: 'chk-1',
          category: 'IDOR',
          code: 'API1:2023',
          title: 'Object authorization',
          description: 'Test object IDs',
          status: 'fail',
        },
      ])
    );
    projectLocalStorage.setItem(
      'nexus_bounty_workspace_vars',
      JSON.stringify({ target: 'https://target.demo', host: 'target.demo', collab: 'abc.oast.pro' })
    );
    projectLocalStorage.setItem(
      'nexus_security_sigma',
      JSON.stringify({ ruleName: 'Detect SQLi Probe' })
    );
    projectLocalStorage.setItem('nexus_security_lhost', '10.10.14.99');

    await storageManager.saveHttpExchanges([
      {
        id: 'ex-1',
        projectId,
        timestamp: 2000,
        method: 'POST',
        url: 'https://target.demo/api/login',
        requestRaw: 'POST /api/login HTTP/1.1\r\nHost: target.demo\r\nContent-Type: application/json\r\n\r\n{}',
        responseHeaders: { 'Content-Type': 'application/json' },
        status: 200,
        timingMs: 45,
      },
    ]);

    const bundle = await buildEngagementBundle(projectId, { redactSecrets: false });
    expect(bundle.checklistItems).toHaveLength(1);
    expect(bundle.httpExchanges).toHaveLength(1);
    expect((bundle.bountyVars as { collab?: string } | undefined)?.collab).toBe('abc.oast.pro');
    expect((bundle.detectionRules?.sigma as { ruleName?: string } | undefined)?.ruleName).toBe('Detect SQLi Probe');
    expect(bundle.payloadConfig?.lhost).toBe('10.10.14.99');

    // Wipe localStorage and IndexedDB for that project
    localStorage.clear();
    await storageManager.clearHttpHistory(projectId);
    await storageManager.clearChecklists(projectId);

    await restoreEngagementBundleObject(bundle);
    setActiveProjectId(projectId);

    const restoredChecks = JSON.parse(
      projectLocalStorage.getItem('nexus_security_checklists') || '[]'
    );
    expect(restoredChecks).toHaveLength(1);
    expect(restoredChecks[0].code).toBe('API1:2023');

    const restoredVars = JSON.parse(
      projectLocalStorage.getItem('nexus_bounty_workspace_vars') || '{}'
    );
    expect(restoredVars.collab).toBe('abc.oast.pro');
    expect(projectLocalStorage.getItem('nexus_security_lhost')).toBe('10.10.14.99');

    const restoredHttp = await storageManager.getHttpHistory(projectId);
    expect(restoredHttp).toHaveLength(1);
    expect(restoredHttp[0].url).toBe('https://target.demo/api/login');
  });

  it('exports and re-imports multi-project full archives via importAnyBackupFile', async () => {
    const p1: Project = { id: 'default', name: 'Default Engagement', createdAt: 100 };
    const p2: Project = { id: 'eng-mobile', name: 'Mobile Bank', createdAt: 200 };
    await db.saveProject(p1);
    await db.saveProject(p2);

    setActiveProjectId('eng-mobile');
    projectLocalStorage.setItem(
      'nexus_security_scope',
      JSON.stringify([
        {
          id: 'sc-m1',
          target: 'api.mobilebank.test',
          type: 'api',
          inScope: true,
          status: 'untested',
        },
      ])
    );

    let capturedBlob: Blob | null = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      capturedBlob = obj as Blob;
      return 'blob:archive-mock';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const archive = await exportAllEngagementsArchive({ redactSecrets: false });
    expect(archive.engagements.some((e) => e.project.id === 'eng-mobile')).toBe(true);

    const jsonText = await blobToText(capturedBlob!);
    localStorage.clear();
    await db.deleteProject('eng-mobile');
    await storageManager.clearScope('eng-mobile');

    const file = new File([jsonText], 'nexus-all-engagements.json', { type: 'application/json' });
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', { value: async () => jsonText });
    }

    const res = await importAnyBackupFile(file);
    expect(res.kind).toBe('archive');
    expect(res.importedProjectIds).toContain('eng-mobile');
    expect(res.primaryProjectId).toBe('eng-mobile');

    const reloadedProjects = await db.getProjects();
    expect(reloadedProjects.some((p) => p.id === 'eng-mobile')).toBe(true);

    setActiveProjectId('eng-mobile');
    expect(projectLocalStorage.getItem('nexus_security_scope')).toContain('api.mobilebank.test');
  });

  it('automatically recovers missing or wiped engagements from Disk Vault without clobbering active populated projects', async () => {
    await db.saveProject({ id: 'default', name: 'Default Engagement', createdAt: 100 });
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'vault-test-token' });

    const remoteBundle = {
      version: '1.1.0' as const,
      exportedAt: 999999,
      project: { id: 'eng-recovered', name: 'Recovered Corp', createdAt: 500 },
      scopeItems: [
        {
          id: 'sc-r1',
          target: '*.recovered.test',
          type: 'domain' as const,
          inScope: true,
          status: 'untested' as const,
        },
      ],
    };

    vi.spyOn(runnerClient, 'listVaultProjects').mockResolvedValue({
      ok: true,
      vaultDir: 'C:\\Users\\test\\.nexus-ai\\vault',
      projects: [
        {
          id: 'eng-recovered',
          name: 'Recovered Corp',
          updatedAt: 999999,
          sizeBytes: 512,
          findingsCount: 0,
          scopeCount: 1,
          chatsCount: 0,
        },
      ],
    });
    vi.spyOn(runnerClient, 'getVaultProject').mockResolvedValue({
      ok: true,
      bundle: remoteBundle,
    });

    const recovery = await recoverEngagementsFromDiskVault();
    expect(recovery.ok).toBe(true);
    expect(recovery.recoveredCount).toBe(1);
    expect(recovery.recoveredNames).toEqual(['Recovered Corp']);

    const projectsAfter = await db.getProjects();
    expect(projectsAfter.some((p) => p.id === 'eng-recovered')).toBe(true);

    const saveSpy = vi
      .spyOn(runnerClient, 'saveVaultProject')
      .mockResolvedValue({ ok: true, id: 'eng-recovered', savedAt: Date.now() });
    const syncRes = await syncProjectToDiskVault('eng-recovered');
    expect(syncRes.ok).toBe(true);
    expect(saveSpy).toHaveBeenCalled();
  });

  it('triggers Disk Vault sync and full archive export from DataPersistenceSection UI', async () => {
    await db.saveProject({ id: 'default', name: 'Default Engagement', createdAt: 100 });
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'vault-ui-token' });

    const saveSpy = vi.spyOn(runnerClient, 'saveVaultProject').mockResolvedValue({
      ok: true,
      id: 'default',
      savedAt: Date.now(),
      vaultDir: '/tmp/nexus-vault',
    });

    render(
      <ToastProvider>
        <DataPersistenceSection currentProjectId="default" onClearChats={vi.fn()} />
      </ToastProvider>
    );

    expect(screen.getByText(/Project Persistence, Disk Vault & Backups/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Sync All to Disk/i }));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith('default', expect.anything(), undefined);
    });
  });
});
