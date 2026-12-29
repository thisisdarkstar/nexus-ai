import { storageManager } from '../../core/storage/StorageManager';
import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { evidenceVault } from '../../domain/evidence/EvidenceVault';
import { estimateTokens } from '../tokens';
import { SECURITY_TAB_META } from './tabRegistry';
import { redactSensitiveContextText, securityFocusStore, type ModuleFocusSnapshot } from './securityFocusStore';
import { resolveVerificationStatus } from './verificationStatus';
import {
  extractLessonsFromFindings,
  formatLessonsPromptBlock,
  getLessonsMode,
  loadLessons,
  saveLessons,
} from '../../services/lessons/lessonsStore';
import type {
  ReconAsset,
  ScopeItem,
  SecurityChecklistItem,
  SecurityTab,
  VAPTReport,
  VulnerabilityFinding,
} from '../../types';

export type CopilotWorkflowKind =
  | 'explain_selected_finding'
  | 'analyze_http_exchange'
  | 'correlate_findings'
  | 'coverage_gaps'
  | 'executive_summary'
  | 'compare_findings';

export interface EngagementContextSnapshot {
  projectId: string;
  engagementName: string;
  activeTab: SecurityTab;
  activeFocus?: ModuleFocusSnapshot;
  scopeIn: ScopeItem[];
  scopeExcluded: ScopeItem[];
  findings: VulnerabilityFinding[];
  checklistItems: SecurityChecklistItem[];
  assetCount: number;
  evidenceCount: number;
  counts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
    verified: number;
    remediated: number;
    unverified: number;
    checklistPass: number;
    checklistFail: number;
    checklistUntested: number;
  };
}

export interface BuildContextOptions {
  projectId?: string;
  engagementName?: string;
  activeTab: SecurityTab;
  maxTokens?: number;
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = projectLocalStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function severityRank(sev: VulnerabilityFinding['severity']): number {
  switch (sev) {
    case 'critical':
      return 0;
    case 'high':
      return 1;
    case 'medium':
      return 2;
    case 'low':
      return 3;
    default:
      return 4;
  }
}

export class SecurityContextBuilder {
  public async collectSnapshot(options: {
    projectId?: string;
    engagementName?: string;
    activeTab: SecurityTab;
  }): Promise<EngagementContextSnapshot> {
    const projectId = options.projectId || getActiveProjectId();
    const isActiveProject = projectId === getActiveProjectId();

    const [idbFindings, idbScope, idbChecklists, idbAssets, idbEvidence] = await Promise.all([
      storageManager.getFindings(projectId).catch(() => []),
      storageManager.getScope(projectId).catch(() => []),
      storageManager.getChecklists(projectId).catch(() => []),
      storageManager.getAssets(projectId).catch(() => []),
      evidenceVault.getEvidence(projectId).catch(() => []),
    ]);

    // Merge canonical IDB + active projectLocalStorage caches cleanly without duplicates
    const findingMap = new Map<string, VulnerabilityFinding>();
    for (const f of idbFindings) {
      findingMap.set(f.id, f as unknown as VulnerabilityFinding);
    }
    if (isActiveProject) {
      const localReport = readLocalJson<Partial<VAPTReport> | null>('nexus_security_report', null);
      if (localReport && Array.isArray(localReport.findings)) {
        for (const f of localReport.findings) {
          if (f && f.id) {
            findingMap.set(f.id, { ...findingMap.get(f.id), ...f });
          }
        }
      }
    }
    const findings = Array.from(findingMap.values()).sort(
      (a, b) => severityRank(a.severity) - severityRank(b.severity)
    );

    const scopeMap = new Map<string, ScopeItem>();
    for (const s of idbScope) {
      scopeMap.set(s.target.toLowerCase(), s as unknown as ScopeItem);
    }
    if (isActiveProject) {
      const localScope = readLocalJson<ScopeItem[]>('nexus_security_scope', []);
      if (Array.isArray(localScope)) {
        for (const s of localScope) {
          if (s && s.target) {
            scopeMap.set(s.target.toLowerCase(), { ...scopeMap.get(s.target.toLowerCase()), ...s });
          }
        }
      }
    }
    const allScope = Array.from(scopeMap.values());
    const scopeIn = allScope.filter((s) => s.inScope);
    const scopeExcluded = allScope.filter((s) => !s.inScope);

    const checkMap = new Map<string, SecurityChecklistItem>();
    for (const c of idbChecklists) {
      checkMap.set(c.id, {
        id: c.id,
        category: c.category,
        code: c.code,
        title: c.title,
        description: c.description,
        status: c.status,
        evidence: c.evidence,
      });
    }
    if (isActiveProject) {
      const localPlural = readLocalJson<SecurityChecklistItem[]>('nexus_security_checklists', []);
      const localSingular = readLocalJson<SecurityChecklistItem[]>('nexus_security_checklist', []);
      const localChecks = localPlural.length > 0 ? localPlural : localSingular;
      if (Array.isArray(localChecks)) {
        for (const c of localChecks) {
          if (c && c.id) {
            checkMap.set(c.id, { ...checkMap.get(c.id), ...c });
          }
        }
      }
    }
    const checklistItems = Array.from(checkMap.values());

    let assetCount = idbAssets.length;
    if (assetCount === 0 && isActiveProject) {
      const localAssets = readLocalJson<ReconAsset[]>('nexus_security_recon_assets', []);
      if (Array.isArray(localAssets)) assetCount = localAssets.length;
    }

    let critical = 0;
    let high = 0;
    let medium = 0;
    let low = 0;
    let info = 0;
    let verified = 0;
    let remediated = 0;
    let unverified = 0;

    for (const f of findings) {
      if (f.severity === 'critical') critical++;
      else if (f.severity === 'high') high++;
      else if (f.severity === 'medium') medium++;
      else if (f.severity === 'low') low++;
      else info++;

      const epistemic = resolveVerificationStatus(f);
      if (epistemic === 'verified') {
        verified++;
      } else if (
        epistemic === 'remediated' ||
        f.status === 'fixed' ||
        f.status === 'remediated'
      ) {
        remediated++;
      } else if (epistemic !== 'false_positive') {
        unverified++;
      }
    }

    const checklistPass = checklistItems.filter((c) => c.status === 'pass').length;
    const checklistFail = checklistItems.filter((c) => c.status === 'fail').length;
    const checklistUntested = checklistItems.filter((c) => c.status === 'untested').length;

    return {
      projectId,
      engagementName: options.engagementName || (projectId === 'default' ? 'Default Engagement' : projectId),
      activeTab: options.activeTab,
      activeFocus: securityFocusStore.getFocus(options.activeTab, projectId),
      scopeIn,
      scopeExcluded,
      findings,
      checklistItems,
      assetCount,
      evidenceCount: idbEvidence.length,
      counts: {
        critical,
        high,
        medium,
        low,
        info,
        verified,
        remediated,
        unverified,
        checklistPass,
        checklistFail,
        checklistUntested,
      },
    };
  }

  public async buildContextBlock(options: BuildContextOptions): Promise<{
    promptBlock: string;
    snapshot: EngagementContextSnapshot;
    estimatedTokens: number;
  }> {
    const maxTokens = Math.max(350, options.maxTokens ?? 1100);
    const snapshot = await this.collectSnapshot(options);
    const tabMeta = SECURITY_TAB_META[snapshot.activeTab];

    const scopeInList =
      snapshot.scopeIn.length > 0
        ? snapshot.scopeIn
          .slice(0, 10)
          .map((s) => `${s.target} (${s.type})`)
          .join(', ') + (snapshot.scopeIn.length > 10 ? ` (+${snapshot.scopeIn.length - 10} more)` : '')
        : 'NONE - Fail-Closed (active replay/scanning blocked until targets are added)';

    const scopeExList =
      snapshot.scopeExcluded.length > 0
        ? snapshot.scopeExcluded
          .slice(0, 6)
          .map((s) => s.target)
          .join(', ')
        : 'None';

    // P0 - Ground truth & strict epistemic boundary (always included)
    const headerLines = [
      `=== NEXUS AI ENGAGEMENT TELEMETRY (${snapshot.engagementName}) ===`,
      `Active Module: ${tabMeta.name} (${snapshot.activeTab})`,
      `Authorized Scope Targets (${snapshot.scopeIn.length}): ${scopeInList}`,
      `Excluded Targets (${snapshot.scopeExcluded.length}): ${scopeExList}`,
      `Epistemic Totals: ${snapshot.findings.length} total findings [${snapshot.counts.verified} VERIFIED, ${snapshot.counts.remediated} REMEDIATED, ${snapshot.counts.unverified} UNVERIFIED (candidate/heuristic/ai_hypothesis)] | Critical:${snapshot.counts.critical} High:${snapshot.counts.high} Medium:${snapshot.counts.medium} Low:${snapshot.counts.low}`,
      `Inventory: ${snapshot.assetCount} recon assets | ${snapshot.evidenceCount} SHA-256 evidence records | Checklist: ${snapshot.counts.checklistPass} pass, ${snapshot.counts.checklistFail} fail, ${snapshot.counts.checklistUntested} untested`,
      `EPISTEMIC GUARDRAIL: Strictly separate VERIFIED findings/evidence above from HEURISTIC, CANDIDATE, or AI_HYPOTHESIS items. Never claim an unverified finding is confirmed or fabricate HTTP requests, responses, tool execution results, or non-existent CVEs.`,
    ];

    const parts: string[] = [headerLines.join('\n')];
    let usedTokens = estimateTokens(parts[0]);

    // P1 - Active Workbench Module Focus (redacted)
    if (snapshot.activeFocus && snapshot.activeFocus.summary.trim()) {
      const focusSection = [
        `--- Active Module Focus (${snapshot.activeFocus.itemLabel || tabMeta.name}) ---`,
        redactSensitiveContextText(snapshot.activeFocus.summary),
      ].join('\n');
      const focusTokens = estimateTokens(focusSection);
      if (usedTokens + focusTokens <= maxTokens) {
        parts.push(focusSection);
        usedTokens += focusTokens;
      }
    }

    // P2 - Prioritized Persisted Findings with explicit verification labels
    if (snapshot.findings.length > 0 && usedTokens + 45 <= maxTokens) {
      const findingLines: string[] = ['--- Persisted Findings (Ordered by Severity) ---'];
      for (const f of snapshot.findings.slice(0, 10)) {
        const epistemic = resolveVerificationStatus(f).toUpperCase();
        const endpoint = f.targetEndpoint || f.file || 'unscoped';
        const cwe = f.cweId ? ` ${f.cweId}` : '';
        const evidenceTag = f.evidenceHashes?.length ? ` evidence:${f.evidenceHashes.length}` : ' evidence:0';
        const line = `- [${f.id}] [${f.severity.toUpperCase()}] [${epistemic}]${cwe}${evidenceTag} ${f.title} -> ${redactSensitiveContextText(endpoint)}`;
        const lineTokens = estimateTokens(line);
        if (usedTokens + estimateTokens(findingLines.join('\n')) + lineTokens > maxTokens) {
          break;
        }
        findingLines.push(line);
      }
      if (findingLines.length > 1) {
        const block = findingLines.join('\n');
        parts.push(block);
        usedTokens += estimateTokens(block);
      }
    }

    // P3 - Checklist gaps / failures when room remains
    if (snapshot.checklistItems.length > 0 && usedTokens + 45 <= maxTokens) {
      const failedOrUntested = snapshot.checklistItems.filter(
        (c) => c.status === 'fail' || c.status === 'untested'
      );
      if (failedOrUntested.length > 0) {
        const summaryLine = `--- OWASP Checklist Highlights (${failedOrUntested.length} failed/untested) ---\n${failedOrUntested
          .slice(0, 8)
          .map((c) => `- [${c.status.toUpperCase()}] ${c.code}: ${c.title}`)
          .join('\n')}`;
        if (usedTokens + estimateTokens(summaryLine) <= maxTokens) {
          parts.push(summaryLine);
          usedTokens += estimateTokens(summaryLine);
        }
      }
    }

    // P4 - Evidence-Gated Lessons Learned (ARTEX rsi-lessons pattern)
    const lessonsMode = getLessonsMode();
    if (lessonsMode !== 'off' && snapshot.findings.length > 0) {
      const updatedLessons = extractLessonsFromFindings(loadLessons(), snapshot.findings);
      saveLessons(updatedLessons);
      const lessonBlock = formatLessonsPromptBlock(updatedLessons);
      if (lessonBlock && lessonsMode === 'inject' && usedTokens + estimateTokens(lessonBlock) <= maxTokens) {
        parts.push(lessonBlock);
        usedTokens += estimateTokens(lessonBlock);
      } else if (lessonBlock && lessonsMode === 'shadow') {
        console.debug('[LessonsShadow] Would inject:', lessonBlock);
      }
    }

    parts.push('=== END ENGAGEMENT TELEMETRY ===');
    const promptBlock = parts.join('\n');

    return {
      promptBlock,
      snapshot,
      estimatedTokens: estimateTokens(promptBlock),
    };
  }
}

export const securityContextBuilder = new SecurityContextBuilder();

/**
 * Structured workflow prompts leveraging live engagement context cleanly.
 */
export function buildCopilotWorkflowPrompt(
  kind: CopilotWorkflowKind,
  snapshot: EngagementContextSnapshot
): string {
  switch (kind) {
    case 'explain_selected_finding': {
      const focusId = snapshot.activeFocus?.itemId;
      const selected =
        (focusId ? snapshot.findings.find((f) => f.id === focusId) : undefined) ||
        snapshot.findings[0];
      if (!selected) {
        return 'Review my current engagement telemetry and explain how to structure root-cause analysis and non-destructive verification evidence for a new finding.';
      }
      const epistemic = resolveVerificationStatus(selected);
      return `Analyze persisted finding **${selected.id}: ${selected.title}** (${selected.severity.toUpperCase()}, epistemic status: \`${epistemic}\`, endpoint: \`${selected.targetEndpoint || selected.file || 'N/A'}\`).\n\nExplain:\n1. Root cause & trust boundary breakdown\n2. Safe verification checks needed (or note existing evidence coverage: ${selected.evidenceHashes?.length || 0} hashes)\n3. Concrete remediation & regression test assertions.`;
    }

    case 'analyze_http_exchange':
      if (snapshot.activeFocus?.tab === 'http_studio' && snapshot.activeFocus.summary) {
        return `Inspect the currently loaded HTTP request/response in HTTP Studio (credentials masked in context telemetry). Identify BOLA/IDOR, auth bypass, injection, SSRF, and missing security header risks, and suggest bounded in-scope verification steps without claiming any finding as verified before testing.`;
      }
      return 'Analyze the active request or HTTP attack surface in scope. Outline auth, parameter, BOLA/IDOR, and response-header checks tailored to my authorized scope targets.';

    case 'correlate_findings':
      return `Correlate all persisted findings (${snapshot.findings.length} total: ${snapshot.counts.verified} verified, ${snapshot.counts.unverified} unverified) and ${snapshot.assetCount} discovered assets in this engagement. Identify multi-step attack chains, shared root causes, and highest-risk pivot paths - clearly labeling which links rely on unverified heuristics vs confirmed findings.`;

    case 'coverage_gaps':
      return `Compare my authorized scope (${snapshot.scopeIn.length} targets), ${snapshot.assetCount} recon assets, and OWASP checklist (${snapshot.counts.checklistUntested} untested, ${snapshot.counts.checklistFail} failed, ${snapshot.counts.checklistPass} passed). List the top untested attack classes and high-priority verification tasks next.`;

    case 'executive_summary':
      return `Draft an honest VAPT Executive Summary for engagement "${snapshot.engagementName}" strictly grounded in persisted telemetry (${snapshot.counts.critical} Critical, ${snapshot.counts.high} High, ${snapshot.counts.medium} Medium, ${snapshot.counts.low} Low; ${snapshot.counts.verified} verified, ${snapshot.counts.remediated} remediated, ${snapshot.counts.unverified} unverified candidates/heuristics). Explicitly distinguish verified risks from unverified hypotheses.`;

    case 'compare_findings':
      return `Compare VERIFIED (${snapshot.counts.verified}), REMEDIATED (${snapshot.counts.remediated}), and UNVERIFIED (${snapshot.counts.unverified}) findings in "${snapshot.engagementName}". Highlight what remediation verification or retesting is still required before sign-off.`;
  }
}
