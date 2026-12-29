import { eventBus } from '../../core/bus/EventBus';
import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import type { StorageFinding } from '../../core/storage/schema';
import type { ParsedArtifactResult } from './artifactParsers';
import type { BountyWorkspaceVariables } from '../../services/bounty/BountyDataService';
import { resolveVerificationStatus } from './verificationStatus';
import {
  appendNodeToWorkspace,
  loadNoteMapWorkspace,
} from '../notemap/storage';
import type {
  VulnerabilityFinding,
  ScopeItem,
  SecurityChecklistItem,
  SecurityTab,
  ReconAsset,
  VAPTReport,
} from '../../types';

function toStorageFinding(finding: VulnerabilityFinding, projectId: string): StorageFinding {
  const now = Date.now();
  return {
    id: finding.id,
    projectId,
    title: finding.title || 'Untitled Finding',
    severity: finding.severity || 'medium',
    cweId: finding.cweId,
    owaspCategory: finding.owaspCategory,
    targetEndpoint: finding.targetEndpoint,
    file: finding.file,
    lineStart: finding.lineStart,
    lineEnd: finding.lineEnd,
    description: finding.description || '',
    remediation: finding.remediation || '',
    pocSteps: finding.pocSteps,
    references: finding.references,
    evidenceHashes: finding.evidenceHashes,
    patchDiff: finding.patchDiff,
    verificationStatus: finding.verificationStatus,
    sourceTool: finding.sourceTool,
    status: finding.status || 'open',
    cvss: finding.cvss,
    createdAt: now,
    updatedAt: now,
  };
}

class WorkbenchBridge {
  private static instance: WorkbenchBridge;
  private pendingPayloadCategory: string | null = null;

  private constructor() {}

  public static getInstance(): WorkbenchBridge {
    if (!WorkbenchBridge.instance) {
      WorkbenchBridge.instance = new WorkbenchBridge();
    }
    return WorkbenchBridge.instance;
  }

  /**
   * Adds or updates a vulnerability finding canonically across IndexedDB and Report storage.
   */
  public addFinding(
    finding: Omit<VulnerabilityFinding, 'id'> & { id?: string },
    explicitProjectId?: string
  ): VulnerabilityFinding {
    const projectId = explicitProjectId || getActiveProjectId();
    const uniqueFinding: VulnerabilityFinding = {
      ...finding,
      id: finding.id || `f-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      status: finding.status || 'open',
      verificationStatus: resolveVerificationStatus(finding),
    };

    try {
      const REPORT_STORAGE_KEY = 'nexus_security_report';
      const saved = projectLocalStorage.getItem(REPORT_STORAGE_KEY);
      const parsed = saved ? (JSON.parse(saved) as Partial<VAPTReport>) : {};
      const now = Date.now();
      const report: VAPTReport = {
        id: parsed.id || `rep-${projectId}`,
        title: parsed.title || 'Vulnerability Assessment & Penetration Testing Report',
        clientName: parsed.clientName || (projectId === 'default' ? 'Engagement Client' : projectId),
        targetScope: parsed.targetScope || 'Authorized Engagement Scope',
        assessmentType: parsed.assessmentType || 'web',
        leadTester: parsed.leadTester || 'Bodkin Security Workbench',
        startDate: parsed.startDate || new Date(now).toISOString().slice(0, 10),
        endDate: parsed.endDate || new Date(now).toISOString().slice(0, 10),
        executiveSummary:
          parsed.executiveSummary ||
          'Findings documented during active assessment. Verify all candidate/heuristic detections before sign-off.',
        methodology: parsed.methodology || 'OWASP WSTG v4.2 / API Security Top 10',
        status: parsed.status || 'draft',
        createdAt: parsed.createdAt || now,
        updatedAt: now,
        findings: Array.isArray(parsed.findings) ? [...parsed.findings] : [],
      };
      const existingList = report.findings;

      const existingIndex = existingList.findIndex(
        (f) => f.id === uniqueFinding.id || f.title.toLowerCase() === uniqueFinding.title.toLowerCase()
      );
      if (existingIndex >= 0) {
        existingList[existingIndex] = { ...existingList[existingIndex], ...uniqueFinding };
      } else {
        existingList.unshift(uniqueFinding);
      }
      report.findings = existingList;

      if (projectId === getActiveProjectId()) {
        projectLocalStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(report));
      }

      void storageManager.saveFinding(toStorageFinding(uniqueFinding, projectId)).catch((err) => {
        console.error('Failed to mirror finding to IndexedDB:', err);
      });

      eventBus.publish('workbench:add-finding', uniqueFinding);
      eventBus.publish('finding:added', { finding: uniqueFinding, projectId });
    } catch (e) {
      console.error('Failed to save finding via workbenchBridge:', e);
    }

    return uniqueFinding;
  }

  /**
   * Updates an existing finding cleanly across both Report localStorage and IndexedDB.
   */
  public updateFinding(
    findingId: string,
    patch: Partial<VulnerabilityFinding>,
    explicitProjectId?: string
  ): void {
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const REPORT_STORAGE_KEY = 'nexus_security_report';
      const saved = projectLocalStorage.getItem(REPORT_STORAGE_KEY);
      if (saved && projectId === getActiveProjectId()) {
        const report = JSON.parse(saved) as Partial<VAPTReport>;
        if (Array.isArray(report.findings)) {
          report.findings = report.findings.map((f) =>
            f.id === findingId ? { ...f, ...patch } : f
          );
          projectLocalStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(report));
        }
      }

      void storageManager
        .getFindings(projectId)
        .then((existing) => {
          const match = existing.find((f) => f.id === findingId);
          if (match) {
            return storageManager.saveFinding({
              ...match,
              ...patch,
              id: findingId,
              projectId,
              updatedAt: Date.now(),
            });
          }
          return undefined;
        })
        .catch((err) => console.error('Failed to update finding in IndexedDB:', err));

      eventBus.publish('finding:updated', { findingId, patch });
    } catch (e) {
      console.error('Failed to update finding via workbenchBridge:', e);
    }
  }

  /**
   * Synchronizes ReportStudio edits directly into IndexedDB without re-emitting add-finding loops.
   */
  public syncReportToIndexedDB(report: VAPTReport, explicitProjectId?: string): void {
    const projectId = explicitProjectId || getActiveProjectId();
    void storageManager
      .saveReportMeta({
        projectId,
        id: report.id,
        title: report.title,
        clientName: report.clientName,
        targetScope: report.targetScope,
        assessmentType: report.assessmentType,
        leadTester: report.leadTester,
        startDate: report.startDate,
        endDate: report.endDate,
        executiveSummary: report.executiveSummary,
        methodology: report.methodology,
        status: report.status,
        createdAt: report.createdAt,
        updatedAt: Date.now(),
      })
      .then(() =>
        storageManager.replaceFindings(
          report.findings.map((f) => toStorageFinding(f, projectId)),
          projectId
        )
      )
      .then(() => {
        eventBus.publish('finding:updated', { findingId: '*', patch: {} });
      })
      .catch((err) => console.error('Failed to sync report to IndexedDB:', err));
  }

  /**
   * Add scope targets to ScopeManager and canonical IndexedDB storage.
   */
  public addScopeItems(items: ScopeItem[], explicitProjectId?: string): Promise<void> {
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const SCOPE_STORAGE_KEY = 'nexus_security_scope';
      const saved = projectLocalStorage.getItem(SCOPE_STORAGE_KEY);
      const existing: ScopeItem[] = saved ? JSON.parse(saved) : [];

      const updated = [...existing];
      const normalizedNew: ScopeItem[] = [];
      items.forEach((item) => {
        const idx = updated.findIndex((s) => s.target.toLowerCase() === item.target.toLowerCase());
        const scopedItem: ScopeItem = {
          ...item,
          id: item.id || (idx >= 0 ? updated[idx].id : `scope-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`),
        };
        normalizedNew.push(scopedItem);
        if (idx >= 0) {
          updated[idx] = { ...updated[idx], ...scopedItem };
        } else {
          updated.push(scopedItem);
        }
      });

      if (projectId === getActiveProjectId()) {
        projectLocalStorage.setItem(SCOPE_STORAGE_KEY, JSON.stringify(updated));
      }

      const idbPromise = storageManager.saveScope(normalizedNew, projectId).catch((err) => {
        console.error('Failed to mirror scope items to IndexedDB:', err);
      });

      eventBus.publish('workbench:add-scope', normalizedNew);
      eventBus.publish('scope:added', { items: normalizedNew, projectId });
      eventBus.publish('scope:changed', { items: updated, projectId });
      return idbPromise;
    } catch (e) {
      console.error('Failed to save scope items via workbenchBridge:', e);
      return Promise.resolve();
    }
  }

  public syncScopeToIndexedDB(items: ScopeItem[], explicitProjectId?: string): void {
    const projectId = explicitProjectId || getActiveProjectId();
    void storageManager
      .replaceScope(items, projectId)
      .then(() => {
        eventBus.publish('scope:added', { items, projectId });
        eventBus.publish('scope:changed', { items, projectId });
      })
      .catch((err) => console.error('Failed to sync scope items to IndexedDB:', err));
  }

  /**
   * Add recon assets to canonical storage and notify listeners.
   */
  public addReconAssets(assets: ReconAsset[], explicitProjectId?: string): void {
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const RECON_STORAGE_KEY = 'nexus_security_recon_assets';
      const saved = projectLocalStorage.getItem(RECON_STORAGE_KEY);
      const existing: ReconAsset[] = saved ? JSON.parse(saved) : [];

      const updated = [...existing];
      const normalizedAssets: ReconAsset[] = [];
      assets.forEach((asset) => {
        const normalized: ReconAsset = {
          ...asset,
          id: asset.id || `asset-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          createdAt: asset.createdAt || Date.now(),
        };
        normalizedAssets.push(normalized);
        const idx = updated.findIndex((a) => a.url.toLowerCase() === asset.url.toLowerCase());
        if (idx >= 0) {
          updated[idx] = { ...updated[idx], ...normalized };
        } else {
          updated.push(normalized);
        }
      });

      if (projectId === getActiveProjectId()) {
        projectLocalStorage.setItem(RECON_STORAGE_KEY, JSON.stringify(updated));
      }

      void storageManager
        .saveAssets(
          normalizedAssets.map((a) => ({
            ...a,
            projectId,
            createdAt: a.createdAt || Date.now(),
          }))
        )
        .catch((err) => console.error('Failed to mirror recon assets to IndexedDB:', err));

      eventBus.publish('workbench:add-recon-assets', normalizedAssets);
      eventBus.publish('recon:assets-added', { assets: normalizedAssets, projectId });
    } catch (e) {
      console.error('Failed to save recon assets via workbenchBridge:', e);
    }
  }

  /**
   * Retrieve stored recon assets
   */
  public getReconAssets(): ReconAsset[] {
    try {
      const RECON_STORAGE_KEY = 'nexus_security_recon_assets';
      const saved = projectLocalStorage.getItem(RECON_STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }

  /**
   * Persists and broadcasts an OWASP checklist item status update even when ChecklistTracker is unmounted.
   */
  public updateChecklistItem(
    testId: string,
    status: 'pass' | 'fail' | 'untested' | 'na',
    evidence?: string,
    explicitProjectId?: string
  ): void {
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const CL_STORAGE_KEY = 'nexus_security_checklist';
      if (projectId === getActiveProjectId()) {
        const raw = projectLocalStorage.getItem(CL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as SecurityChecklistItem[];
          if (Array.isArray(parsed)) {
            const updated = parsed.map((item) =>
              item.id === testId || item.code === testId
                ? { ...item, status, ...(evidence !== undefined ? { evidence } : {}) }
                : item
            );
            projectLocalStorage.setItem(CL_STORAGE_KEY, JSON.stringify(updated));
          }
        }
      }

      void storageManager
        .getChecklists(projectId)
        .then((items) => {
          if (items.length === 0) return;
          const updated = items.map((item) =>
            item.id === testId || item.code === testId
              ? { ...item, status, ...(evidence !== undefined ? { evidence } : {}) }
              : item
          );
          return storageManager.replaceChecklists(updated, projectId);
        })
        .catch((err) => console.error('Failed to mirror checklist update to IndexedDB:', err));

      eventBus.publish('workbench:update-checklist', { testId, status, evidence });
      eventBus.publish('checklist:updated', { testId, status, evidence });
    } catch (e) {
      console.error('Failed to update checklist item via workbenchBridge:', e);
    }
  }

  public syncChecklistsToIndexedDB(
    items: SecurityChecklistItem[],
    explicitProjectId?: string
  ): void {
    const projectId = explicitProjectId || getActiveProjectId();
    void storageManager.replaceChecklists(items, projectId).catch((err) => {
      console.error('Failed to sync checklists to IndexedDB:', err);
    });
  }

  /**
   * Merge or replace checklist items across both localStorage ('nexus_security_checklists')
   * and IndexedDB, notifying ChecklistTracker even when mounted later.
   */
  public addChecklists(
    items: SecurityChecklistItem[],
    explicitProjectId?: string,
    replace: boolean = false
  ): SecurityChecklistItem[] {
    if (!items || items.length === 0) return [];
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const KEY = 'nexus_security_checklists';
      let merged: SecurityChecklistItem[] = items;
      if (!replace && projectId === getActiveProjectId()) {
        const raw = projectLocalStorage.getItem(KEY);
        const existing: SecurityChecklistItem[] = raw ? JSON.parse(raw) : [];
        const map = new Map<string, SecurityChecklistItem>();
        existing.forEach((it) => map.set(it.code.toLowerCase(), it));
        items.forEach((it) => {
          const key = it.code.toLowerCase();
          const prev = map.get(key);
          map.set(key, prev ? { ...prev, ...it, id: prev.id } : it);
        });
        merged = Array.from(map.values());
      }

      if (projectId === getActiveProjectId()) {
        projectLocalStorage.setItem(KEY, JSON.stringify(merged));
      }

      void storageManager.replaceChecklists(merged, projectId).catch((err) => {
        console.error('Failed to save checklists to IndexedDB:', err);
      });

      eventBus.publish('checklist:imported', { items: merged, projectId });
      return merged;
    } catch (e) {
      console.error('Failed to add checklists via workbenchBridge:', e);
      return [];
    }
  }

  /**
   * Persist & broadcast BountyChecklist workspace placeholders ({{TARGET}}, {{HOST}}, {{TOKEN}}, {{COOKIE}}, {{COLLAB}}).
   */
  public setBountyWorkspaceVars(
    vars: BountyWorkspaceVariables,
    explicitProjectId?: string
  ): void {
    const projectId = explicitProjectId || getActiveProjectId();
    try {
      const KEY = 'nexus_bounty_workspace_vars';
      const cleaned: BountyWorkspaceVariables = {
        target: vars.target?.trim() || '',
        host: vars.host?.trim() || '',
        token: vars.token?.trim() || '',
        cookie: vars.cookie?.trim() || '',
        collab: vars.collab?.trim() || '',
        user: vars.user?.trim() || '',
      };
      if (projectId === getActiveProjectId()) {
        projectLocalStorage.setItem(KEY, JSON.stringify(cleaned));
      }
      eventBus.publish('bounty:workspace-vars', { vars: cleaned, projectId });
    } catch (e) {
      console.error('Failed to store workspace vars via workbenchBridge:', e);
    }
  }

  public getBountyWorkspaceVars(): BountyWorkspaceVariables {
    try {
      const raw = projectLocalStorage.getItem('nexus_bounty_workspace_vars');
      if (!raw) return {};
      return JSON.parse(raw) as BountyWorkspaceVariables;
    } catch {
      return {};
    }
  }

  /**
   * Shared ingestion helper used by both ArtifactIngestModal and the live Extension Bridge.
   */
  public ingestParsedArtifact(
    result: ParsedArtifactResult,
    options?: { projectId?: string; switchToHttpTab?: boolean }
  ): {
    scopeCount: number;
    findingsCount: number;
    assetCount: number;
    checklistCount: number;
    httpCount: number;
  } {
    const projectId = options?.projectId || getActiveProjectId();

    if (result.scopeItems.length > 0) {
      void this.addScopeItems(result.scopeItems, projectId);
    }
    if (result.findings.length > 0) {
      result.findings.forEach((f) =>
        this.addFinding(
          {
            ...f,
            verificationStatus: f.verificationStatus || 'candidate',
            sourceTool: f.sourceTool || result.sourceType,
          },
          projectId
        )
      );
    }
    if (result.reconAssets && result.reconAssets.length > 0) {
      this.addReconAssets(result.reconAssets, projectId);
    }
    if (result.checklists && result.checklists.length > 0) {
      this.addChecklists(result.checklists, projectId, false);
    }
    if (result.workspaceVars) {
      this.setBountyWorkspaceVars(result.workspaceVars, projectId);
    }
    if (result.httpExchanges && result.httpExchanges.length > 0) {
      void storageManager
        .saveHttpExchanges(result.httpExchanges.map((ex) => ({ ...ex, projectId })))
        .catch((err) => console.error('Failed to mirror HAR exchanges:', err));
    }
    if (result.rawRequests.length > 0) {
      this.loadHttp(result.rawRequests[0], options?.switchToHttpTab !== false);
    }

    eventBus.publish('engagement:imported', { projectId });

    return {
      scopeCount: result.scopeItems.length,
      findingsCount: result.findings.length,
      assetCount: result.reconAssets?.length || 0,
      checklistCount: result.checklists?.length || 0,
      httpCount: result.httpExchanges?.length || result.rawRequests.length,
    };
  }

  /**
   * Load raw HTTP request into HTTP Studio (optionally switching tab).
   */
  public loadHttp(rawHttp: string, switchToTab: boolean = true): void {
    try {
      projectLocalStorage.setItem('nexus_security_http_request', rawHttp);
      eventBus.publish('workbench:load-http', { rawHttp });
      if (switchToTab) {
        eventBus.publish('open-security', { tab: 'http_studio' });
      }
    } catch (e) {
      console.error('Failed to load HTTP snippet via workbenchBridge:', e);
    }
  }

  /**
   * Load Nuclei template into Nuclei Studio and switch tab
   */
  public loadNuclei(template: {
    templateId?: string;
    name?: string;
    path?: string;
    severity?: 'critical' | 'high' | 'medium' | 'low' | 'info';
    tags?: string;
    description?: string;
    method?: string;
    matcherWords?: string;
  }): void {
    try {
      projectLocalStorage.setItem('nexus_security_nuclei_preset', JSON.stringify(template));
      eventBus.publish('workbench:load-nuclei', template);
      this.switchTab('nuclei');
    } catch (e) {
      console.error('Failed to load nuclei template via workbenchBridge:', e);
    }
  }

  /**
   * Switch to Payload Crafter → Bounty Library and focus a specific payload category.
   */
  public openPayloadCategory(category: string): void {
    const clean = category.trim();
    if (!clean) return;
    this.pendingPayloadCategory = clean;
    eventBus.publish('bounty:open-payload-category', { category: clean });
    this.switchTab('payloads');
  }

  public peekPendingPayloadCategory(): string | null {
    return this.pendingPayloadCategory;
  }

  public consumePendingPayloadCategory(): string | null {
    const next = this.pendingPayloadCategory;
    this.pendingPayloadCategory = null;
    return next;
  }

  /**
   * Switch the active security workbench tab
   */
  public switchTab(tab: SecurityTab, extra?: { code?: string; input?: string }): void {
    eventBus.publish('open-security', { tab, ...extra });
  }

  /**
   * Open the floating Notes & Attack Mindmap Studio
   */
  public openNoteMap(options?: {
    mode?: 'mindmap' | 'note' | 'split';
    createMode?: 'mindmap' | 'note';
  }): void {
    eventBus.publish('notemap:open', options);
  }

  /**
   * Open the persistent floating sandbox terminal window
   */
  public openTerminal(): void {
    eventBus.publish('terminal:open', undefined);
  }

  /**
   * Add a security finding, asset, or payload directly into the active engagement Mindmap
   */
  public addNodeToMindmap(payload: {
    text: string;
    tag?: string;
    notes?: string;
    accent?: 'slate' | 'emerald' | 'sky' | 'amber' | 'rose' | 'violet';
  }): void {
    try {
      const current = loadNoteMapWorkspace();
      appendNodeToWorkspace(current, payload);
      eventBus.publish('notemap:add-node', payload);
    } catch (e) {
      console.error('Failed to add node to mindmap via workbenchBridge:', e);
    }
  }
}

export const workbenchBridge = WorkbenchBridge.getInstance();
