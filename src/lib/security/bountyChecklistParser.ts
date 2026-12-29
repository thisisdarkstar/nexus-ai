import { calculateCVSS31 } from './cvss';
import {
  deriveHostFromTarget,
  getSuggestedSeverityForPayloadCategory,
  type BountyWorkspaceVariables,
} from '../../services/bounty/BountyDataService';
import type {
  CVSSMetrics,
  ReconAsset,
  ScopeItem,
  SecurityChecklistItem,
  VulnerabilityFinding,
  VulnerabilitySeverity,
} from '../../types';
import type { ParsedArtifactResult } from './artifactParsers';

export interface BountyChecklistReportCvss {
  AV?: string;
  AC?: string;
  PR?: string;
  UI?: string;
  S?: string;
  C?: string;
  I?: string;
  A?: string;
}

export interface BountyChecklistReportDraft {
  template?: string;
  title?: string;
  asset?: string;
  summary?: string;
  impact?: string;
  steps?: string;
  poc?: string;
  remediation?: string;
  references?: string;
  cvss?: BountyChecklistReportCvss;
}

export interface BountyChecklistPayloadNote {
  note?: string;
  worked?: boolean;
  workspace?: string;
  updated?: number;
}

export interface BountyChecklistWorkspaceRaw {
  id?: string;
  name?: string;
  target?: string;
  host?: string;
  token?: string;
  cookie?: string;
  collab?: string;
  notes?: string;
  checked?: Record<string, Record<string, boolean>>;
  methodology?: Record<string, Record<string, boolean>>;
  payloadNotes?: Record<string, BountyChecklistPayloadNote>;
  report?: BountyChecklistReportDraft;
  updated?: number;
}

export interface BountyChecklistExportBundle {
  activeId?: string;
  workspaces?: BountyChecklistWorkspaceRaw[];
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looksLikeWorkspace(obj: unknown): obj is BountyChecklistWorkspaceRaw {
  if (!isObjectRecord(obj)) return false;
  return (
    typeof obj.target === 'string' ||
    typeof obj.host === 'string' ||
    isObjectRecord(obj.checked) ||
    isObjectRecord(obj.methodology) ||
    isObjectRecord(obj.payloadNotes) ||
    isObjectRecord(obj.report)
  );
}

export function isBountyChecklistJson(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isObjectRecord(parsed)) return false;
    if (Array.isArray(parsed.workspaces)) {
      return parsed.workspaces.some((w) => looksLikeWorkspace(w));
    }
    if (parsed.kind === 'workspace' && looksLikeWorkspace(parsed.workspace)) {
      return true;
    }
    if (
      typeof parsed.id === 'string' &&
      looksLikeWorkspace(parsed) &&
      ('methodology' in parsed || 'payloadNotes' in parsed || 'checked' in parsed || 'collab' in parsed)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function parseCvss31FromDraft(cvss?: BountyChecklistReportCvss): CVSSMetrics | undefined {
  if (!cvss || typeof cvss !== 'object') return undefined;
  const avMap = new Set(['N', 'A', 'L', 'P']);
  const acMap = new Set(['L', 'H']);
  const prMap = new Set(['N', 'L', 'H']);
  const uiMap = new Set(['N', 'R']);
  const sMap = new Set(['U', 'C']);
  const ciaMap = new Set(['H', 'L', 'N']);

  const av = avMap.has(String(cvss.AV)) ? (cvss.AV as CVSSMetrics['av']) : 'N';
  const ac = acMap.has(String(cvss.AC)) ? (cvss.AC as CVSSMetrics['ac']) : 'L';
  const pr = prMap.has(String(cvss.PR)) ? (cvss.PR as CVSSMetrics['pr']) : 'N';
  const ui = uiMap.has(String(cvss.UI)) ? (cvss.UI as CVSSMetrics['ui']) : 'N';
  const s = sMap.has(String(cvss.S)) ? (cvss.S as CVSSMetrics['s']) : 'U';
  const c = ciaMap.has(String(cvss.C)) ? (cvss.C as CVSSMetrics['c']) : 'N';
  const i = ciaMap.has(String(cvss.I)) ? (cvss.I as CVSSMetrics['i']) : 'N';
  const a = ciaMap.has(String(cvss.A)) ? (cvss.A as CVSSMetrics['a']) : 'N';

  return calculateCVSS31({ version: '3.1', av, ac, pr, ui, s, c, i, a });
}

function mapTitleSeverity(val: string): VulnerabilitySeverity {
  const lower = val.toLowerCase();
  if (lower === 'critical') return 'critical';
  if (lower === 'high') return 'high';
  if (lower === 'medium') return 'medium';
  if (lower === 'low') return 'low';
  return 'info';
}

function buildHttpSeedForWorkspace(ws: BountyChecklistWorkspaceRaw): string | null {
  const targetRaw = (ws.target || '').trim();
  const host = (ws.host || '').trim() || deriveHostFromTarget(targetRaw);
  if (!host && !targetRaw) return null;

  let pathAndQuery = '/';
  if (targetRaw) {
    try {
      const url = new URL(/^https?:\/\//i.test(targetRaw) ? targetRaw : `https://${targetRaw}`);
      pathAndQuery = `${url.pathname || '/'}${url.search || ''}`;
    } catch {
      pathAndQuery = targetRaw.startsWith('/') ? targetRaw : '/';
    }
  }

  const lines = [
    `GET ${pathAndQuery} HTTP/1.1`,
    `Host: ${host || targetRaw}`,
    'User-Agent: NexusAI-Workbench/1.0 (Authorized Security Assessment)',
    'Accept: application/json, text/html, */*',
  ];

  const token = (ws.token || '').trim();
  if (token) {
    lines.push(`Authorization: ${/^bearer\s+/i.test(token) ? token : `Bearer ${token}`}`);
  }
  const cookie = (ws.cookie || '').trim();
  if (cookie) {
    lines.push(`Cookie: ${cookie}`);
  }
  if (ws.name) {
    lines.push(`X-Bounty-Workspace: ${ws.name.replace(/[\r\n]+/g, ' ')}`);
  }
  lines.push('');
  lines.push('');
  return lines.join('\r\n');
}

export function parseBountyChecklistWorkspace(
  content: string,
  fileName: string
): ParsedArtifactResult {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(content.trim());
  } catch (err) {
    return {
      sourceType: 'unknown',
      summary: `Invalid JSON in ${fileName}: ${err instanceof Error ? err.message : String(err)}`,
      findings: [],
      scopeItems: [],
      reconAssets: [],
      rawRequests: [],
    };
  }

  const workspaces: BountyChecklistWorkspaceRaw[] = [];
  let activeId: string | undefined;

  if (isObjectRecord(rawParsed) && Array.isArray(rawParsed.workspaces)) {
    activeId = typeof rawParsed.activeId === 'string' ? rawParsed.activeId : undefined;
    for (const entry of rawParsed.workspaces) {
      if (looksLikeWorkspace(entry)) workspaces.push(entry);
    }
  } else if (
    isObjectRecord(rawParsed) &&
    rawParsed.kind === 'workspace' &&
    looksLikeWorkspace(rawParsed.workspace)
  ) {
    workspaces.push(rawParsed.workspace);
    activeId = rawParsed.workspace.id;
  } else if (looksLikeWorkspace(rawParsed)) {
    workspaces.push(rawParsed);
    activeId = rawParsed.id;
  }

  if (workspaces.length === 0) {
    return {
      sourceType: 'unknown',
      summary: `No valid BountyChecklist workspace objects found in ${fileName}.`,
      findings: [],
      scopeItems: [],
      reconAssets: [],
      rawRequests: [],
    };
  }

  const scopeMap = new Map<string, ScopeItem>();
  const reconAssets: ReconAsset[] = [];
  const findings: VulnerabilityFinding[] = [];
  const checklists: SecurityChecklistItem[] = [];
  const rawRequests: string[] = [];
  const checklistDedup = new Set<string>();

  const activeWs =
    workspaces.find((w) => activeId && w.id === activeId) || workspaces[0];

  const workspaceVars: BountyWorkspaceVariables = {
    target: (activeWs.target || '').trim(),
    host: (activeWs.host || '').trim() || deriveHostFromTarget(activeWs.target || ''),
    token: (activeWs.token || '').trim(),
    cookie: (activeWs.cookie || '').trim(),
    collab: (activeWs.collab || '').trim(),
  };

  workspaces.forEach((ws, wsIdx) => {
    const wsLabel = (ws.name || `Workspace ${wsIdx + 1}`).trim();
    const targetRaw = (ws.target || '').trim();
    const host = (ws.host || '').trim() || deriveHostFromTarget(targetRaw);
    const scopeTarget = host || targetRaw;

    if (scopeTarget) {
      const key = scopeTarget.toLowerCase();
      if (!scopeMap.has(key)) {
        scopeMap.set(key, {
          id: `bc-scope-${wsIdx + 1}-${key.replace(/[^a-z0-9]/g, '').slice(0, 12)}`,
          target: scopeTarget,
          type: targetRaw.includes('/api') ? 'api' : 'domain',
          inScope: true,
          notes: `[BountyChecklist: ${wsLabel}]${ws.notes ? ` ${ws.notes.slice(0, 240)}` : ''}`,
          status: 'in_progress',
        });
      }

      const fullUrl = /^https?:\/\//i.test(targetRaw)
        ? targetRaw
        : `https://${host || scopeTarget}`;
      reconAssets.push({
        id: `bc-asset-${wsIdx + 1}`,
        url: fullUrl,
        host: host || scopeTarget,
        protocol: fullUrl.startsWith('http://') ? 'http' : 'https',
        title: `BountyChecklist Target (${wsLabel})`,
        source: 'manual',
        riskScore: 'medium',
        highInterestFlags: ws.collab ? [`Collab: ${ws.collab}`] : undefined,
        createdAt: Date.now(),
      });
    }

    const seed = buildHttpSeedForWorkspace(ws);
    if (seed) {
      rawRequests.push(seed);
    }

    // Methodology phase progress
    if (isObjectRecord(ws.methodology)) {
      for (const [phaseId, stepMap] of Object.entries(ws.methodology)) {
        if (!isObjectRecord(stepMap)) continue;
        for (const [stepIdx, isChecked] of Object.entries(stepMap)) {
          if (!isChecked) continue;
          const code = `BC-METH-${phaseId.toUpperCase()}-${Number(stepIdx) + 1}`;
          const dedup = `${code}::${phaseId}`;
          if (checklistDedup.has(dedup)) continue;
          checklistDedup.add(dedup);
          checklists.push({
            id: `bc-meth-${phaseId}-${stepIdx}-${wsIdx}`,
            category: `Bounty Methodology (${phaseId})`,
            code,
            title: `Phase "${phaseId}" step #${Number(stepIdx) + 1}`,
            description: `Checked in BountyChecklist workspace "${wsLabel}".`,
            status: 'pass',
            evidence: `Imported from BountyChecklist (${wsLabel})`,
          });
        }
      }
    }

    // Technique category checklists
    if (isObjectRecord(ws.checked)) {
      for (const [catId, itemsMap] of Object.entries(ws.checked)) {
        if (!isObjectRecord(itemsMap)) continue;
        let idx = 0;
        for (const [itemText, isChecked] of Object.entries(itemsMap)) {
          if (!isChecked) continue;
          idx += 1;
          const normalizedTitle = itemText.trim();
          const dedup = `${catId.toLowerCase()}::${normalizedTitle.toLowerCase()}`;
          if (!normalizedTitle || checklistDedup.has(dedup)) continue;
          checklistDedup.add(dedup);
          checklists.push({
            id: `bc-chk-${catId}-${idx}-${wsIdx}`,
            category: catId,
            code: `BC-${catId.toUpperCase().slice(0, 14)}-${idx}`,
            title: normalizedTitle,
            description: `Completed check under ${catId} in workspace "${wsLabel}".`,
            status: 'pass',
            evidence: `Imported from BountyChecklist (${wsLabel})`,
          });
        }
      }
    }

    // Worked payload findings
    if (isObjectRecord(ws.payloadNotes)) {
      let workedIdx = 0;
      for (const [compositeKey, entry] of Object.entries(ws.payloadNotes)) {
        if (!isObjectRecord(entry) || entry.worked !== true) continue;
        workedIdx += 1;
        const sepIdx = compositeKey.indexOf('\u0000');
        const catId = sepIdx >= 0 ? compositeKey.slice(0, sepIdx) : 'custom';
        const payload = sepIdx >= 0 ? compositeKey.slice(sepIdx + 1) : compositeKey;
        const noteText = typeof entry.note === 'string' ? entry.note.trim() : '';
        const suggested = mapTitleSeverity(getSuggestedSeverityForPayloadCategory(catId));

        findings.push({
          id: `bc-payload-${wsIdx}-${workedIdx}-${Date.now()}`,
          title: `Confirmed ${catId} payload on ${host || scopeTarget || wsLabel}`,
          severity: suggested,
          owaspCategory: catId,
          targetEndpoint: targetRaw || (host ? `https://${host}` : undefined),
          description: noteText
            ? `Tester-marked worked payload in BountyChecklist (${catId}):\n\n${noteText}`
            : `Tester-marked worked payload in BountyChecklist (${catId}) for workspace "${wsLabel}".`,
          remediation:
            'Validate and sanitize all untrusted inputs contextually, enforce strict server-side authorization checks, and retest with the captured PoC payload.',
          pocSteps: [
            `Workspace: ${wsLabel}`,
            `Category: ${catId}`,
            `Payload: ${payload}`,
            ...(noteText ? [`Tester Note: ${noteText}`] : []),
          ],
          status: 'triaged',
          verificationStatus: 'verified',
          sourceTool: 'bountychecklist',
        });
      }
    }

    // Report draft + CVSS v3.1
    if (isObjectRecord(ws.report)) {
      const report = ws.report as BountyChecklistReportDraft;
      const title = (report.title || '').trim();
      const summary = (report.summary || '').trim();
      const poc = (report.poc || '').trim();
      const steps = (report.steps || '').trim();
      if (title || summary || poc || steps) {
        const cvss = parseCvss31FromDraft(report.cvss);
        const derivedSeverity = cvss ? cvss.severity : 'medium';
        const refLines = (report.references || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^https?:\/\//i.test(l));

        const descriptionParts = [
          summary,
          report.impact ? `Impact:\n${report.impact.trim()}` : '',
        ].filter(Boolean);

        const pocSteps = [
          ...(steps ? steps.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : []),
          ...(poc ? [`PoC:\n${poc}`] : []),
        ];

        findings.push({
          id: `bc-report-${wsIdx}-${Date.now()}`,
          title: title || `BountyChecklist Finding Draft (${wsLabel})`,
          severity: derivedSeverity,
          targetEndpoint: (report.asset || '').trim() || targetRaw || undefined,
          description:
            descriptionParts.join('\n\n') ||
            `Imported draft report from BountyChecklist workspace "${wsLabel}".`,
          remediation:
            (report.remediation || '').trim() ||
            'Apply vendor-recommended remediation and re-verify against the documented reproduction steps.',
          pocSteps: pocSteps.length > 0 ? pocSteps : undefined,
          references: refLines.length > 0 ? refLines : undefined,
          cvss,
          status: 'open',
          verificationStatus: poc || steps ? 'verified' : 'candidate',
          sourceTool: 'bountychecklist-report',
        });
      }
    }
  });

  const parts: string[] = [];
  parts.push(`${workspaces.length} workspace${workspaces.length === 1 ? '' : 's'}`);
  if (scopeMap.size > 0) parts.push(`${scopeMap.size} scope target${scopeMap.size === 1 ? '' : 's'}`);
  if (findings.length > 0) parts.push(`${findings.length} finding${findings.length === 1 ? '' : 's'}`);
  if (checklists.length > 0) parts.push(`${checklists.length} completed checks`);
  if (rawRequests.length > 0) parts.push(`${rawRequests.length} HTTP seed${rawRequests.length === 1 ? '' : 's'}`);

  return {
    sourceType: 'bountychecklist',
    summary: `BountyChecklist Workspace Bundle: Parsed ${parts.join(', ')} from ${fileName}.`,
    findings,
    scopeItems: Array.from(scopeMap.values()),
    reconAssets,
    rawRequests,
    checklists,
    workspaceVars,
  };
}
