import { useEffect, useState } from 'react';
import { eventBus } from '../../core/bus/EventBus';
import {
  DEFAULT_PROJECT_ID,
  getActiveProjectId,
  projectLocalStorage,
  setActiveProjectId,
  subscribeProjectWrites,
} from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { db } from '../../lib/db';
import {
  buildEngagementBundle,
  restoreEngagementBundleObject,
  type NexusEngagementBundle,
} from '../../lib/security/engagementBundle';
import { runnerClient, type VaultProjectSummary } from '../companion/RunnerClient';

export interface DiskVaultStatus {
  state: 'unknown' | 'synced' | 'syncing' | 'offline';
  vaultDir?: string;
  lastSyncedAt?: number;
  projectCount?: number;
  error?: string;
}

const listeners = new Set<(status: DiskVaultStatus) => void>();
let currentStatus: DiskVaultStatus = { state: 'unknown' };
let hasRecoveredOnBoot = false;

function updateStatus(next: DiskVaultStatus) {
  currentStatus = next;
  listeners.forEach((cb) => cb(currentStatus));
}

export function getDiskVaultStatusSnapshot(): DiskVaultStatus {
  return currentStatus;
}

export function subscribeDiskVaultStatus(cb: (status: DiskVaultStatus) => void): () => void {
  listeners.add(cb);
  cb(currentStatus);
  return () => {
    listeners.delete(cb);
  };
}

export async function isLocalEngagementEmpty(projectId: string): Promise<boolean> {
  const previous = getActiveProjectId();
  setActiveProjectId(projectId);
  try {
    const [chats, findings, scope, assets, exchanges] = await Promise.all([
      db.getChats().then((all) => all.filter((c) => (c.workspaceId || DEFAULT_PROJECT_ID) === projectId)),
      storageManager.getFindings(projectId).catch(() => []),
      storageManager.getScope(projectId).catch(() => []),
      storageManager.getAssets(projectId).catch(() => []),
      storageManager.getHttpHistory(projectId).catch(() => []),
    ]);

    if (chats.length > 0 || findings.length > 0 || assets.length > 0 || exchanges.length > 0) {
      return false;
    }

    const nonStarterScope = scope.filter((s) => s.id !== 'scope-1' && s.target !== '*.targetapp.com');
    if (nonStarterScope.length > 0) return false;

    const rawReport = projectLocalStorage.getItem('nexus_security_report');
    if (rawReport) {
      try {
        const parsed = JSON.parse(rawReport) as { findings?: unknown[] };
        if (Array.isArray(parsed.findings) && parsed.findings.length > 0) return false;
      } catch {
        // ignore
      }
    }

    const rawScope = projectLocalStorage.getItem('nexus_security_scope');
    if (rawScope) {
      try {
        const parsed = JSON.parse(rawScope) as Array<{ id?: string; target?: string }>;
        if (
          Array.isArray(parsed) &&
          parsed.some((s) => s.id !== 'scope-1' && s.target !== '*.targetapp.com')
        ) {
          return false;
        }
      } catch {
        // ignore
      }
    }

    const rawNoteMap = projectLocalStorage.getItem('nexus_security_notemap_v1');
    if (rawNoteMap) {
      try {
        const nm = JSON.parse(rawNoteMap) as { notes?: unknown[]; nodes?: unknown[] };
        if (
          (Array.isArray(nm.notes) && nm.notes.length > 0) ||
          (Array.isArray(nm.nodes) && nm.nodes.length > 0)
        ) {
          return false;
        }
      } catch {
        // ignore
      }
    }

    return true;
  } finally {
    setActiveProjectId(previous);
  }
}

export async function syncProjectToDiskVault(
  projectId: string,
  options?: { keepalive?: boolean }
): Promise<{ ok: boolean; vaultDir?: string; error?: string }> {
  updateStatus({ ...currentStatus, state: 'syncing' });
  try {
    const bundle = await buildEngagementBundle(projectId, { redactSecrets: false });
    const res = await runnerClient.saveVaultProject(projectId, bundle, options);
    if (!res.ok) {
      updateStatus({
        state: 'offline',
        vaultDir: currentStatus.vaultDir,
        lastSyncedAt: currentStatus.lastSyncedAt,
        error: res.error,
      });
      return { ok: false, error: res.error };
    }
    updateStatus({
      state: 'synced',
      vaultDir: res.vaultDir || currentStatus.vaultDir,
      lastSyncedAt: res.savedAt || Date.now(),
      projectCount: currentStatus.projectCount,
    });
    return { ok: true, vaultDir: res.vaultDir };
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Disk vault sync error';
    updateStatus({ ...currentStatus, state: 'offline', error });
    return { ok: false, error };
  }
}

export async function syncAllProjectsToDiskVault(): Promise<{
  ok: boolean;
  syncedCount: number;
  vaultDir?: string;
  error?: string;
}> {
  const projects = await db.getProjects();
  const list =
    projects.length > 0
      ? projects
      : [{ id: DEFAULT_PROJECT_ID, name: 'Default Engagement', createdAt: Date.now() }];
  let syncedCount = 0;
  let lastDir: string | undefined;
  let lastErr: string | undefined;

  for (const proj of list) {
    const res = await syncProjectToDiskVault(proj.id);
    if (res.ok) {
      syncedCount += 1;
      if (res.vaultDir) lastDir = res.vaultDir;
    } else {
      lastErr = res.error;
    }
  }

  return {
    ok: syncedCount > 0,
    syncedCount,
    vaultDir: lastDir,
    error: syncedCount === 0 ? lastErr : undefined,
  };
}

function vaultHasMeaningfulData(v: VaultProjectSummary): boolean {
  return v.findingsCount > 0 || v.scopeCount > 1 || v.chatsCount > 0 || v.id !== DEFAULT_PROJECT_ID;
}

export async function recoverEngagementsFromDiskVault(options?: {
  forceRestoreExisting?: boolean;
}): Promise<{
  ok: boolean;
  recoveredCount: number;
  recoveredNames: string[];
  vaultDir?: string;
  error?: string;
}> {
  const listRes = await runnerClient.listVaultProjects(2500);
  if (!listRes.ok) {
    hasRecoveredOnBoot = true;
    updateStatus({ state: 'offline', error: listRes.error });
    return { ok: false, recoveredCount: 0, recoveredNames: [], error: listRes.error };
  }

  const diskProjects = listRes.projects;
  const localProjects = await db.getProjects();
  const localIds = new Set(localProjects.map((p) => p.id));
  const defaultIsEmpty = await isLocalEngagementEmpty(DEFAULT_PROJECT_ID);

  const recoveredNames: string[] = [];

  for (const entry of diskProjects) {
    const missingLocally = !localIds.has(entry.id);
    const shouldRecoverDefault =
      entry.id === DEFAULT_PROJECT_ID && defaultIsEmpty && vaultHasMeaningfulData(entry);

    if (options?.forceRestoreExisting || missingLocally || shouldRecoverDefault) {
      const fetchRes = await runnerClient.getVaultProject<NexusEngagementBundle>(entry.id);
      if (fetchRes.ok && fetchRes.bundle?.project) {
        await restoreEngagementBundleObject(fetchRes.bundle);
        recoveredNames.push(fetchRes.bundle.project.name);
      }
    }
  }

  hasRecoveredOnBoot = true;
  updateStatus({
    state: 'synced',
    vaultDir: listRes.vaultDir,
    lastSyncedAt: Date.now(),
    projectCount: diskProjects.length,
  });

  return {
    ok: true,
    recoveredCount: recoveredNames.length,
    recoveredNames,
    vaultDir: listRes.vaultDir,
  };
}

export function resetDiskVaultBootStateForTest(): void {
  hasRecoveredOnBoot = false;
  updateStatus({ state: 'unknown' });
}

/**
 * Keeps the active engagement continuously backed up to `~/.nexus-ai/vault/`
 * so browser cache clears, port changes, or origin switches never lose work.
 */
export function useDiskVaultAutoSync(currentProjectId: string, enabled = true): DiskVaultStatus {
  const [status, setStatus] = useState<DiskVaultStatus>(() => getDiskVaultStatusSnapshot());

  useEffect(() => subscribeDiskVaultStatus(setStatus), []);

  useEffect(() => {
    if (!enabled) return;
    if (typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test') return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirtyProjectId: string | null = null;
    let inFlight = false;

    const flushDirty = async (options?: { keepalive?: boolean }) => {
      if (!hasRecoveredOnBoot || !dirtyProjectId || inFlight) return;
      const targetId = dirtyProjectId;
      dirtyProjectId = null;
      inFlight = true;
      try {
        await syncProjectToDiskVault(targetId, options);
      } finally {
        inFlight = false;
        // If new mutations happened while saving, schedule follow-up flush
        if (dirtyProjectId) {
          scheduleSync(dirtyProjectId);
        }
      }
    };

    const scheduleSync = (projectId?: string) => {
      if (!hasRecoveredOnBoot) return;
      dirtyProjectId = projectId || getActiveProjectId();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void flushDirty();
      }, 2200);
    };

    const unsubs = [
      subscribeProjectWrites((pid) => scheduleSync(pid)),
      eventBus.subscribe('finding:added', () => scheduleSync()),
      eventBus.subscribe('finding:updated', () => scheduleSync()),
      eventBus.subscribe('finding:deleted', () => scheduleSync()),
      eventBus.subscribe('scope:changed', () => scheduleSync()),
      eventBus.subscribe('scope:added', () => scheduleSync()),
      eventBus.subscribe('checklist:imported', () => scheduleSync()),
      eventBus.subscribe('checklist:updated', () => scheduleSync()),
      eventBus.subscribe('recon:assets-added', () => scheduleSync()),
      eventBus.subscribe('engagement:imported', ({ projectId }) => scheduleSync(projectId)),
      eventBus.subscribe('bounty:workspace-vars', () => scheduleSync()),
      eventBus.subscribe('notemap:add-node', () => scheduleSync()),
    ];

    const flushOnHide = () => {
      if (document.visibilityState === 'hidden' && dirtyProjectId) {
        void flushDirty({ keepalive: true });
      }
    };
    const flushBeforeUnload = () => {
      if (dirtyProjectId) {
        void flushDirty({ keepalive: true });
      }
    };

    document.addEventListener('visibilitychange', flushOnHide);
    window.addEventListener('beforeunload', flushBeforeUnload);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', flushOnHide);
      window.removeEventListener('beforeunload', flushBeforeUnload);
      unsubs.forEach((u) => u());
    };
  }, [currentProjectId, enabled]);

  return status;
}
