import {
  getActiveProjectId,
  projectLocalStorage,
  setActiveProjectId,
} from '../../core/storage/projectStorage';
import { db } from '../db';
import { workbenchBridge } from './workbenchBridge';
import { storageManager } from '../../core/storage/StorageManager';
import { evidenceVault } from '../../domain/evidence/EvidenceVault';
import { eventBus } from '../../core/bus/EventBus';
import { vaultStore } from '../rag/vaultStore';
import { redactSensitiveContextText } from './securityFocusStore';
import type { StorageHttpExchange, StorageMission } from '../../core/storage/schema';
import type {
  Chat,
  Project,
  ScopeItem,
  SecurityChecklistItem,
  VAPTReport,
  ReconAsset,
  VulnerabilityFinding,
} from '../../types';

export interface NexusEngagementBundle {
  version: '1.0.0' | '1.1.0';
  exportedAt: number;
  project: Project;
  report?: VAPTReport;
  scopeItems?: ScopeItem[];
  checklistItems?: SecurityChecklistItem[];
  chats?: Chat[];
  httpRequest?: string;
  httpExchanges?: StorageHttpExchange[];
  missions?: StorageMission[];
  reconAssets?: ReconAsset[];
  evidence?: unknown[];
  notemap?: unknown;
  apiStudio?: unknown;
  codeAuditor?: unknown;
  sandbox?: unknown;
  knowledgeBase?: unknown;
  vaultDocs?: unknown[];
  bountyVars?: unknown;
  huntingProfile?: unknown;
  payloadNotes?: unknown;
  reconTarget?: string;
  nucleiPreset?: unknown;
  detectionRules?: { sigma?: unknown; yara?: unknown };
  payloadConfig?: { lhost?: string; lport?: string };
  decoderInput?: string;
  sandboxHistory?: unknown;
}

export interface NexusFullArchive {
  format: 'nexus-full-archive';
  version: '1.1.0';
  exportedAt: number;
  activeProjectId?: string;
  engagements: NexusEngagementBundle[];
}

export interface ImportBackupResult {
  kind: 'engagement' | 'archive' | 'legacy_chats';
  projectName: string;
  importedProjectIds: string[];
  primaryProjectId?: string;
  chatsCount: number;
  findingsCount: number;
  scopeCount: number;
}

function mergeFindingsById(
  primary: VulnerabilityFinding[],
  secondary: VulnerabilityFinding[]
): VulnerabilityFinding[] {
  const map = new Map<string, VulnerabilityFinding>();
  for (const f of secondary) {
    map.set(f.id, f);
  }
  for (const f of primary) {
    map.set(f.id, f);
  }
  return Array.from(map.values());
}

function redactUnknownSecrets(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactSensitiveContextText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownSecrets(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (
        typeof v === 'string' &&
        v.trim().length > 0 &&
        (k.toLowerCase() === 'authorization' || k.toLowerCase() === 'cookie')
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknownSecrets(v);
      }
    }
    return out;
  }
  return value;
}

export interface BundleExportOptions {
  /** Redact Authorization headers, cookies, API keys, and JWTs before exporting (default: true). */
  redactSecrets?: boolean;
}

/**
 * Builds the portable .nexus bundle payload for an engagement, merging canonical
 * IndexedDB records with project-scoped localStorage state.
 */
export async function buildEngagementBundle(
  currentProjectId: string = 'default',
  options: BundleExportOptions = {}
): Promise<NexusEngagementBundle> {
  const redactSecrets = options.redactSecrets !== false;
  const projects = await db.getProjects();
  const project = projects.find((p) => p.id === currentProjectId) || {
    id: currentProjectId,
    name: 'Default Engagement',
    createdAt: Date.now(),
  };

  const allChats = await db.getChats();
  const workspaceChats = allChats.filter((c) => (c.workspaceId || 'default') === currentProjectId);

  const previousProjectId = getActiveProjectId();
  setActiveProjectId(currentProjectId);
  try {
    let report: VAPTReport | undefined;
    try {
      const raw = projectLocalStorage.getItem('nexus_security_report');
      if (raw) report = JSON.parse(raw) as VAPTReport;
    } catch {
      // ignore
    }

    // Merge canonical IndexedDB findings & report metadata
    try {
      const [idbFindings, idbMeta] = await Promise.all([
        typeof storageManager.getFindings === 'function'
          ? storageManager.getFindings(currentProjectId)
          : Promise.resolve([]),
        typeof storageManager.getReportMeta === 'function'
          ? storageManager.getReportMeta(currentProjectId)
          : Promise.resolve(null),
      ]);
      if (idbFindings.length > 0 || idbMeta) {
        const mergedFindings = mergeFindingsById(
          report?.findings || [],
          idbFindings as unknown as VulnerabilityFinding[]
        );
        if (report) {
          report = { ...report, findings: mergedFindings };
        } else if (idbMeta) {
          report = { ...idbMeta, findings: mergedFindings };
        } else {
          report = {
            id: `rep-${currentProjectId}`,
            title: `${project.name} Security Report`,
            clientName: project.name,
            targetScope: '',
            assessmentType: 'web',
            leadTester: 'Senior Penetration Tester',
            startDate: '',
            endDate: '',
            executiveSummary: '',
            methodology: '',
            findings: mergedFindings,
            status: 'draft',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
        }
      }
    } catch {
      // ignore IDB read fallback
    }

    let scopeItems: ScopeItem[] | undefined;
    try {
      const raw = projectLocalStorage.getItem('nexus_security_scope');
      const localScope: ScopeItem[] = raw ? JSON.parse(raw) : [];
      const idbScope =
        typeof storageManager.getScope === 'function'
          ? await storageManager.getScope(currentProjectId)
          : [];
      const merged = [...idbScope];
      for (const s of localScope) {
        if (!merged.some((m) => m.target.toLowerCase() === s.target.toLowerCase())) {
          merged.push(s);
        }
      }
      if (merged.length > 0) scopeItems = merged;
    } catch {
      // ignore
    }

    let checklistItems: SecurityChecklistItem[] | undefined;
    try {
      const rawPlural = projectLocalStorage.getItem('nexus_security_checklists');
      const rawSingular = projectLocalStorage.getItem('nexus_security_checklist');
      const rawCl = rawPlural || rawSingular;
      const parsedCl = rawCl ? (JSON.parse(rawCl) as unknown) : [];
      const localCl: SecurityChecklistItem[] = Array.isArray(parsedCl)
        ? (parsedCl as SecurityChecklistItem[])
        : [];
      const idbCl =
        typeof storageManager.getChecklists === 'function'
          ? await storageManager.getChecklists(currentProjectId)
          : [];
      if (localCl.length > 0) {
        checklistItems = localCl;
      } else if (idbCl.length > 0) {
        checklistItems = idbCl as SecurityChecklistItem[];
      } else if (rawCl && !Array.isArray(parsedCl)) {
        checklistItems = parsedCl as SecurityChecklistItem[];
      }
    } catch {
      // ignore
    }

    let reconAssets: ReconAsset[] | undefined;
    try {
      const idbAssets = await storageManager.getAssets(currentProjectId);
      if (idbAssets && idbAssets.length > 0) {
        reconAssets = idbAssets as unknown as ReconAsset[];
      } else {
        const raw = projectLocalStorage.getItem('nexus_security_recon_assets');
        if (raw) reconAssets = JSON.parse(raw);
      }
    } catch {
      // ignore
    }

    let evidence: unknown[] | undefined;
    try {
      evidence = await evidenceVault.getEvidence(currentProjectId);
    } catch {
      // ignore
    }

    let httpExchanges: StorageHttpExchange[] | undefined;
    try {
      if (typeof storageManager.getHttpHistory === 'function') {
        const list = await storageManager.getHttpHistory(currentProjectId);
        if (list.length > 0) httpExchanges = list;
      }
    } catch {
      // ignore
    }

    let missions: StorageMission[] | undefined;
    try {
      if (typeof storageManager.getMissions === 'function') {
        const list = await storageManager.getMissions(currentProjectId);
        if (list.length > 0) missions = list;
      }
    } catch {
      // ignore
    }

    const httpRequest = projectLocalStorage.getItem('nexus_security_http_request') || undefined;

    const readJson = (key: string) => {
      try {
        const raw = projectLocalStorage.getItem(key);
        return raw ? JSON.parse(raw) : undefined;
      } catch {
        return undefined;
      }
    };

    const sigma = readJson('nexus_security_sigma');
    const yara = readJson('nexus_security_yara');
    const lhost = projectLocalStorage.getItem('nexus_security_lhost') || undefined;
    const lport = projectLocalStorage.getItem('nexus_security_lport') || undefined;

    const rawBundle: NexusEngagementBundle = {
      version: '1.1.0',
      exportedAt: Date.now(),
      project,
      report,
      scopeItems,
      checklistItems,
      chats: workspaceChats,
      httpRequest,
      httpExchanges,
      missions,
      reconAssets,
      evidence,
      notemap: readJson('nexus_security_notemap_v1'),
      apiStudio: readJson('nexus_security_api_studio_v1'),
      codeAuditor: readJson('nexus_security_code_auditor_v1'),
      sandbox: readJson('nexus_security_sandbox_v1'),
      knowledgeBase: readJson('nexus_security_kb_v1'),
      vaultDocs: readJson('nexus_copilot_vault_docs_v1'),
      bountyVars: readJson('nexus_bounty_workspace_vars'),
      huntingProfile: readJson('nexus_bounty_hunting_profile_v1'),
      payloadNotes: readJson('nexus_bounty_payload_notes_v1'),
      reconTarget: projectLocalStorage.getItem('nexus_security_recon_target') || undefined,
      nucleiPreset: readJson('nexus_security_nuclei_preset'),
      detectionRules: sigma || yara ? { sigma, yara } : undefined,
      payloadConfig: lhost || lport ? { lhost, lport } : undefined,
      decoderInput: projectLocalStorage.getItem('nexus_security_decoder_input') || undefined,
      sandboxHistory: readJson('nexus_security_sandbox_history_v1'),
    };

    if (!redactSecrets) {
      return rawBundle;
    }

    return redactUnknownSecrets(rawBundle) as NexusEngagementBundle;
  } finally {
    setActiveProjectId(previousProjectId);
  }
}

/**
 * Export current workspace/engagement as a downloadable portable .nexus file.
 * Redacts credentials (Bearer tokens, cookies, API keys, JWTs) by default (`SEC-07`).
 */
export async function exportEngagementBundle(
  currentProjectId: string = 'default',
  options: BundleExportOptions = {}
): Promise<void> {
  const bundle = await buildEngagementBundle(currentProjectId, options);
  const json = JSON.stringify(bundle, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = bundle.project.name.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
  a.href = url;
  a.download = `engagement-${safeName}-${new Date().toISOString().slice(0, 10)}.bodkin`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Restores a parsed NexusEngagementBundle object into IndexedDB and scoped localStorage
 * cleanly without triggering side-effect tab switches.
 */
export async function restoreEngagementBundleObject(bundle: NexusEngagementBundle): Promise<{
  projectName: string;
  projectId: string;
  chatsCount: number;
  findingsCount: number;
  scopeCount: number;
}> {
  if (!bundle.project || !bundle.project.id || !bundle.project.name) {
    throw new Error('Invalid .bodkin bundle: Missing project metadata.');
  }

  await db.saveProject(bundle.project);

  const previousProjectId = getActiveProjectId();
  setActiveProjectId(bundle.project.id);
  try {
    let chatsCount = 0;
    if (bundle.chats && Array.isArray(bundle.chats)) {
      for (const chat of bundle.chats) {
        await db.saveChat({ ...chat, workspaceId: chat.workspaceId || bundle.project.id });
        chatsCount++;
      }
    }

    let scopeCount = 0;
    if (bundle.scopeItems && Array.isArray(bundle.scopeItems)) {
      await workbenchBridge.addScopeItems(bundle.scopeItems, bundle.project.id);
      scopeCount = bundle.scopeItems.length;
    }

    let findingsCount = 0;
    if (bundle.report) {
      projectLocalStorage.setItem('nexus_security_report', JSON.stringify(bundle.report));
      if (bundle.report.findings) {
        findingsCount = bundle.report.findings.length;
        bundle.report.findings.forEach((f) => workbenchBridge.addFinding(f, bundle.project.id));
      }
      workbenchBridge.syncReportToIndexedDB(bundle.report, bundle.project.id);
    }

    if (bundle.checklistItems) {
      projectLocalStorage.setItem('nexus_security_checklists', JSON.stringify(bundle.checklistItems));
      projectLocalStorage.setItem('nexus_security_checklist', JSON.stringify(bundle.checklistItems));
      if (Array.isArray(bundle.checklistItems)) {
        await storageManager.replaceChecklists(bundle.checklistItems, bundle.project.id).catch(() => {});
      }
    }

    if (bundle.httpRequest) {
      workbenchBridge.loadHttp(bundle.httpRequest, false);
    }

    if (bundle.httpExchanges && Array.isArray(bundle.httpExchanges) && bundle.httpExchanges.length > 0) {
      await storageManager
        .saveHttpExchanges(
          bundle.httpExchanges.map((ex) => ({ ...ex, projectId: bundle.project.id }))
        )
        .catch(() => {});
    }

    if (bundle.missions && Array.isArray(bundle.missions) && bundle.missions.length > 0) {
      for (const m of bundle.missions) {
        await storageManager.saveMission({ ...m, projectId: bundle.project.id }).catch(() => {});
      }
    }

    const restoreJson = (key: string, value: unknown) => {
      if (value !== undefined) {
        projectLocalStorage.setItem(key, JSON.stringify(value));
      }
    };
    restoreJson('nexus_security_notemap_v1', bundle.notemap);
    restoreJson('nexus_security_api_studio_v1', bundle.apiStudio);
    restoreJson('nexus_security_code_auditor_v1', bundle.codeAuditor);
    restoreJson('nexus_security_sandbox_v1', bundle.sandbox);
    restoreJson('nexus_security_kb_v1', bundle.knowledgeBase);
    restoreJson('nexus_copilot_vault_docs_v1', bundle.vaultDocs);
    restoreJson('nexus_bounty_workspace_vars', bundle.bountyVars);
    restoreJson('nexus_security_nuclei_preset', bundle.nucleiPreset);
    restoreJson('nexus_security_sandbox_history_v1', bundle.sandboxHistory);
    if (bundle.detectionRules?.sigma !== undefined) {
      restoreJson('nexus_security_sigma', bundle.detectionRules.sigma);
    }
    if (bundle.detectionRules?.yara !== undefined) {
      restoreJson('nexus_security_yara', bundle.detectionRules.yara);
    }
    if (bundle.reconTarget !== undefined) {
      projectLocalStorage.setItem('nexus_security_recon_target', bundle.reconTarget);
    }
    if (bundle.decoderInput !== undefined) {
      projectLocalStorage.setItem('nexus_security_decoder_input', bundle.decoderInput);
    }
    if (bundle.payloadConfig?.lhost) {
      projectLocalStorage.setItem('nexus_security_lhost', bundle.payloadConfig.lhost);
    }
    if (bundle.payloadConfig?.lport) {
      projectLocalStorage.setItem('nexus_security_lport', bundle.payloadConfig.lport);
    }
    if (bundle.huntingProfile !== undefined) {
      restoreJson('nexus_bounty_hunting_profile_v1', bundle.huntingProfile);
    }
    if (bundle.payloadNotes !== undefined) {
      restoreJson('nexus_bounty_payload_notes_v1', bundle.payloadNotes);
    }

    if (bundle.vaultDocs !== undefined) {
      vaultStore.reloadForProject();
    }

    if (bundle.evidence && Array.isArray(bundle.evidence) && bundle.evidence.length > 0) {
      try {
        await evidenceVault.restoreEvidence(
          bundle.evidence as Array<{
            id?: string;
            title?: string;
            type?: 'http_trace' | 'source_snippet' | 'screenshot' | 'log_output' | 'raw_record';
            sha256Hash?: string;
            timestamp?: number;
            content?: string;
          }>,
          bundle.project.id
        );
      } catch (err) {
        console.error('Failed to restore bundle evidence into IndexedDB:', err);
      }
    }

    if (bundle.reconAssets && Array.isArray(bundle.reconAssets)) {
      try {
        await storageManager.saveAssets(
          bundle.reconAssets.map((a) => ({
            ...a,
            createdAt: a.createdAt || Date.now(),
            projectId: bundle.project.id,
          }))
        );
        eventBus.publish('recon:assets-added', {
          assets: bundle.reconAssets,
          projectId: bundle.project.id,
        });
      } catch {
        // ignore
      }
    }

    eventBus.publish('engagement:imported', { projectId: bundle.project.id });

    return {
      projectName: bundle.project.name,
      projectId: bundle.project.id,
      chatsCount,
      findingsCount,
      scopeCount,
    };
  } finally {
    setActiveProjectId(previousProjectId);
  }
}

/**
 * Import a .nexus bundle file and restore the engagement cleanly into IndexedDB and scoped storage.
 */
export async function importEngagementBundle(file: File): Promise<{
  projectName: string;
  chatsCount: number;
  findingsCount: number;
  scopeCount: number;
}> {
  const text = await file.text();
  const bundle = JSON.parse(text) as NexusEngagementBundle;
  const restored = await restoreEngagementBundleObject(bundle);
  return {
    projectName: restored.projectName,
    chatsCount: restored.chatsCount,
    findingsCount: restored.findingsCount,
    scopeCount: restored.scopeCount,
  };
}

export async function exportAllEngagementsArchive(
  options: BundleExportOptions = {}
): Promise<NexusFullArchive> {
  const projects = await db.getProjects();
  const list =
    projects.length > 0
      ? projects
      : [{ id: 'default', name: 'Default Engagement', createdAt: Date.now() }];
  const engagements: NexusEngagementBundle[] = [];
  for (const proj of list) {
    engagements.push(await buildEngagementBundle(proj.id, options));
  }
  const archive: NexusFullArchive = {
    format: 'nexus-full-archive',
    version: '1.1.0',
    exportedAt: Date.now(),
    activeProjectId: getActiveProjectId(),
    engagements,
  };
  const json = JSON.stringify(archive, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bodkin-all-engagements-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return archive;
}

export async function importAnyBackupFile(file: File): Promise<ImportBackupResult> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Record<string, unknown>;

  if (parsed && parsed.format === 'nexus-full-archive' && Array.isArray(parsed.engagements)) {
    let chatsCount = 0;
    let findingsCount = 0;
    let scopeCount = 0;
    const importedProjectIds: string[] = [];
    const names: string[] = [];

    for (const rawBundle of parsed.engagements as NexusEngagementBundle[]) {
      if (!rawBundle?.project?.id) continue;
      const res = await restoreEngagementBundleObject(rawBundle);
      importedProjectIds.push(res.projectId);
      names.push(res.projectName);
      chatsCount += res.chatsCount;
      findingsCount += res.findingsCount;
      scopeCount += res.scopeCount;
    }

    const activeFromArchive =
      typeof parsed.activeProjectId === 'string' && importedProjectIds.includes(parsed.activeProjectId)
        ? parsed.activeProjectId
        : importedProjectIds[0];

    return {
      kind: 'archive',
      projectName: `${importedProjectIds.length} engagements (${names.slice(0, 3).join(', ')})`,
      importedProjectIds,
      primaryProjectId: activeFromArchive,
      chatsCount,
      findingsCount,
      scopeCount,
    };
  }

  if (parsed && typeof parsed.project === 'object' && parsed.project !== null) {
    const res = await restoreEngagementBundleObject(parsed as unknown as NexusEngagementBundle);
    return {
      kind: 'engagement',
      projectName: res.projectName,
      importedProjectIds: [res.projectId],
      primaryProjectId: res.projectId,
      chatsCount: res.chatsCount,
      findingsCount: res.findingsCount,
      scopeCount: res.scopeCount,
    };
  }

  // Legacy nexus_backup.json chat/project export
  await db.importData(text);
  return {
    kind: 'legacy_chats',
    projectName: 'Legacy Chats & Projects',
    importedProjectIds: [],
    chatsCount: Array.isArray(parsed.chats) ? parsed.chats.length : Array.isArray(parsed) ? parsed.length : 0,
    findingsCount: 0,
    scopeCount: 0,
  };
}
