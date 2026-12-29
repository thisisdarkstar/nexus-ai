import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import type { ReconAsset, ScopeItem, VulnerabilityFinding } from '../../types';

export type CoverageOutcome =
  | 'reported'
  | 'needs_follow_up'
  | 'no_issue_found'
  | 'ruled_out'
  | 'not_applicable'
  | 'unrecorded';

export interface SurfaceCoverageRecord {
  id: string;
  surface: string;
  riskArea: string;
  outcome: CoverageOutcome;
  evidence?: string;
  recordedBy: 'you' | 'agent';
  previousOutcomes: CoverageOutcome[];
  updatedAt: number;
}

export const COVERAGE_LEDGER_STORAGE_KEY = 'nexus_strix_coverage_ledger_v1';

export function loadCoverageRecords(projectId?: string): SurfaceCoverageRecord[] {
  const pid = projectId || getActiveProjectId();
  try {
    const raw =
      pid === getActiveProjectId()
        ? projectLocalStorage.getItem(COVERAGE_LEDGER_STORAGE_KEY)
        : window.localStorage.getItem(`${COVERAGE_LEDGER_STORAGE_KEY}__${pid}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SurfaceCoverageRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveCoverageRecords(
  records: SurfaceCoverageRecord[],
  projectId?: string
): void {
  const pid = projectId || getActiveProjectId();
  try {
    const json = JSON.stringify(records);
    if (pid === getActiveProjectId()) {
      projectLocalStorage.setItem(COVERAGE_LEDGER_STORAGE_KEY, json);
    } else {
      window.localStorage.setItem(`${COVERAGE_LEDGER_STORAGE_KEY}__${pid}`, json);
    }
  } catch (err) {
    console.error('Failed to persist coverage ledger:', err);
  }
}

/**
 * Transitions a record's outcome while retaining the chronological trail of prior outcomes
 * (Strix pattern: `was needs follow-up -> ruled out`).
 */
export function transitionCoverageOutcome(
  records: SurfaceCoverageRecord[],
  id: string,
  nextOutcome: CoverageOutcome,
  options?: { evidence?: string; recordedBy?: 'you' | 'agent' }
): SurfaceCoverageRecord[] {
  return records.map((rec) => {
    if (rec.id !== id) return rec;
    const changed = rec.outcome !== nextOutcome;
    return {
      ...rec,
      outcome: nextOutcome,
      evidence: options?.evidence !== undefined ? options.evidence : rec.evidence,
      recordedBy: options?.recordedBy || 'you',
      previousOutcomes: changed
        ? [...rec.previousOutcomes.slice(-4), rec.outcome]
        : rec.previousOutcomes,
      updatedAt: Date.now(),
    };
  });
}

export function removeCoverageRecord(
  records: SurfaceCoverageRecord[],
  id: string
): SurfaceCoverageRecord[] {
  return records.filter((rec) => rec.id !== id);
}

const LEGACY_SAMPLE_FINDING_ID = 'cov-finding-FINDING-001';
const LEGACY_SAMPLE_SURFACE = 'get /api/v2/transactions/{transaction_id}';

/**
 * Seeds missing surfaces from Scope, Recon Assets, and Findings without overwriting
 * operator-recorded outcomes or history trails. Also prunes the orphaned legacy
 * SAMPLE_VAPT_REPORT finding row when it is no longer present in active findings.
 */
export function syncCoverageWithEngagement(
  existing: SurfaceCoverageRecord[],
  scope: ScopeItem[],
  assets: ReconAsset[],
  findings: VulnerabilityFinding[]
): SurfaceCoverageRecord[] {
  const activeFindingSurfaces = new Set(
    findings
      .map((f) => (f.targetEndpoint || f.file || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const bySurface = new Map<string, SurfaceCoverageRecord>();
  for (const r of existing) {
    const surfaceKey = r.surface.toLowerCase();
    const isOrphanedLegacySample =
      r.id === LEGACY_SAMPLE_FINDING_ID &&
      surfaceKey === LEGACY_SAMPLE_SURFACE &&
      !activeFindingSurfaces.has(LEGACY_SAMPLE_SURFACE);
    if (isOrphanedLegacySample) continue;
    bySurface.set(surfaceKey, r);
  }

  for (const s of scope) {
    if (!s.inScope) continue;
    const key = s.target.toLowerCase();
    if (!bySurface.has(key)) {
      bySurface.set(key, {
        id: `cov-scope-${key}`,
        surface: s.target,
        riskArea: s.techStack?.[0] || s.type,
        outcome: s.status === 'vulnerable' ? 'reported' : s.status === 'verified_clean' ? 'no_issue_found' : 'unrecorded',
        recordedBy: 'you',
        previousOutcomes: [],
        updatedAt: Date.now(),
      });
    }
  }

  for (const a of assets.slice(0, 40)) {
    const key = a.url.toLowerCase();
    if (!bySurface.has(key)) {
      bySurface.set(key, {
        id: `cov-asset-${a.id || key}`,
        surface: a.url,
        riskArea: a.technologies?.[0] || 'HTTP Endpoint',
        outcome: 'unrecorded',
        recordedBy: 'agent',
        previousOutcomes: [],
        updatedAt: Date.now(),
      });
    }
  }

  for (const f of findings) {
    const target = (f.targetEndpoint || f.file || '').trim();
    if (!target) continue;
    const key = target.toLowerCase();
    const current = bySurface.get(key);
    if (!current) {
      bySurface.set(key, {
        id: `cov-finding-${f.id}`,
        surface: target,
        riskArea: f.cweId || f.owaspCategory || f.severity.toUpperCase(),
        outcome: f.verificationStatus === 'false_positive' ? 'ruled_out' : 'reported',
        evidence: `${f.id}: ${f.title}`,
        recordedBy: f.sourceTool ? 'agent' : 'you',
        previousOutcomes: [],
        updatedAt: Date.now(),
      });
    } else if (current.outcome === 'unrecorded') {
      bySurface.set(key, {
        ...current,
        outcome: f.verificationStatus === 'false_positive' ? 'ruled_out' : 'reported',
        evidence: current.evidence || `${f.id}: ${f.title}`,
        previousOutcomes: ['unrecorded'],
        updatedAt: Date.now(),
      });
    }
  }

  return Array.from(bySurface.values());
}
