import type {
  CoverageEntry,
  CoverageLedgerSnapshot,
  TargetCoverageStatus,
} from '../../core/agents/types';
import type { VulnerabilityFinding } from '../../types';
import type { AssetGraph } from './AssetGraph';
import type { ExplorationGraph } from './ExplorationGraph';

export interface CoverageStats {
  totalInScope: number;
  untested: number;
  queued: number;
  attempted: number;
  verified: number;
  blocked: number;
  coveragePercent: number;
}

export class CoverageLedger {
  private projectId: string;
  private entries = new Map<string, CoverageEntry>();
  private updatedAt: number = Date.now();

  constructor(projectId: string = 'default') {
    this.projectId = projectId;
  }

  public syncFromGraphs(
    assetGraph: AssetGraph,
    explorationGraph?: ExplorationGraph,
    findings: VulnerabilityFinding[] = []
  ): void {
    this.projectId = assetGraph.getProjectId();
    const targetNodes = assetGraph
      .getAllNodes()
      .filter((n) =>
        ['http_endpoint', 'subdomain', 'domain', 'source_file'].includes(n.type)
      );

    for (const node of targetNodes) {
      const existing = this.entries.get(node.id);
      const anchors = explorationGraph ? explorationGraph.getAnchorsForAsset(node.id) : [];

      let nextStatus: TargetCoverageStatus = existing?.status || 'untested';
      let attemptsCount = existing?.attemptsCount || 0;
      const linkedFindingIds = new Set<string>(existing?.linkedFindingIds || []);

      if (anchors.length > 0 && explorationGraph) {
        for (const anchor of anchors) {
          const exNode = explorationGraph.getNode(anchor.explorationNodeId);
          if (!exNode) continue;
          if (exNode.type === 'verification' && exNode.status === 'verified') {
            nextStatus = 'verified';
          } else if (exNode.type === 'action') {
            attemptsCount = Math.max(attemptsCount, 1);
            if (nextStatus !== 'verified') nextStatus = 'attempted';
          } else if (exNode.type === 'intent') {
            if (exNode.status === 'cancelled' || exNode.status === 'failed') {
              if (nextStatus === 'untested' || nextStatus === 'queued') {
                nextStatus = 'blocked';
              }
            } else if (nextStatus === 'untested') {
              nextStatus = 'queued';
            }
          } else if (exNode.type === 'finding') {
            linkedFindingIds.add(exNode.id);
          }
        }
      }

      // Correlate persisted findings referencing this asset target
      for (const f of findings) {
        const endpoint = (f.targetEndpoint || '').toLowerCase();
        if (endpoint && (node.id.toLowerCase().includes(endpoint) || endpoint.includes(node.label.toLowerCase()))) {
          linkedFindingIds.add(f.id);
          if (f.verificationStatus === 'verified' || f.status === 'retested') {
            nextStatus = 'verified';
          } else if (nextStatus === 'untested') {
            nextStatus = 'attempted';
          }
        }
      }

      this.entries.set(node.id, {
        assetId: node.id,
        targetLabel: node.label,
        assetType: node.type,
        inScope: node.inScope,
        status: nextStatus,
        attemptsCount,
        lastAttemptedAt: existing?.lastAttemptedAt,
        linkedFindingIds: Array.from(linkedFindingIds),
        notes: existing?.notes,
      });
    }

    this.updatedAt = Date.now();
  }

  public recordAttempt(
    assetId: string,
    status: TargetCoverageStatus,
    notes?: string
  ): void {
    const existing = this.entries.get(assetId);
    if (!existing) return;
    this.entries.set(assetId, {
      ...existing,
      status,
      attemptsCount: status === 'attempted' || status === 'verified' ? existing.attemptsCount + 1 : existing.attemptsCount,
      lastAttemptedAt: Date.now(),
      notes: notes || existing.notes,
    });
    this.updatedAt = Date.now();
  }

  public getEntry(assetId: string): CoverageEntry | undefined {
    return this.entries.get(assetId);
  }

  public getAllEntries(): CoverageEntry[] {
    return Array.from(this.entries.values());
  }

  public getUntestedTargets(inScopeOnly = true): CoverageEntry[] {
    return this.getAllEntries().filter(
      (e) => e.status === 'untested' && (!inScopeOnly || e.inScope)
    );
  }

  public getCoverageStats(): CoverageStats {
    const inScope = this.getAllEntries().filter((e) => e.inScope);
    const totalInScope = inScope.length;
    const untested = inScope.filter((e) => e.status === 'untested').length;
    const queued = inScope.filter((e) => e.status === 'queued').length;
    const attempted = inScope.filter((e) => e.status === 'attempted').length;
    const verified = inScope.filter((e) => e.status === 'verified').length;
    const blocked = inScope.filter((e) => e.status === 'blocked').length;

    const covered = attempted + verified;
    const coveragePercent = totalInScope > 0 ? Math.round((covered / totalInScope) * 100) : 0;

    return {
      totalInScope,
      untested,
      queued,
      attempted,
      verified,
      blocked,
      coveragePercent,
    };
  }

  public toJSON(): CoverageLedgerSnapshot {
    return {
      projectId: this.projectId,
      entries: this.getAllEntries(),
      updatedAt: this.updatedAt,
    };
  }

  public fromJSON(snapshot: CoverageLedgerSnapshot): void {
    this.projectId = snapshot.projectId;
    this.entries.clear();
    snapshot.entries.forEach((e) => this.entries.set(e.assetId, e));
    this.updatedAt = snapshot.updatedAt || Date.now();
  }
}
