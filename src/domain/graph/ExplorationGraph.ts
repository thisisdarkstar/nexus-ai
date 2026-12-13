import type {
  ExplorationAnchor,
  ExplorationEdge,
  ExplorationEdgeType,
  ExplorationGraphSnapshot,
  ExplorationNode,
  ExplorationNodeType,
} from '../../core/agents/types';

export class ExplorationGraph {
  private missionId: string;
  private nodes = new Map<string, ExplorationNode>();
  private edges = new Map<string, ExplorationEdge>();
  private anchors = new Map<string, ExplorationAnchor>();

  constructor(missionId: string = `mission-${Date.now()}`) {
    this.missionId = missionId;
  }

  public getMissionId(): string {
    return this.missionId;
  }

  public clear(): void {
    this.nodes.clear();
    this.edges.clear();
    this.anchors.clear();
  }

  public addNode(node: Omit<ExplorationNode, 'missionId' | 'createdAt'> & { createdAt?: number }): ExplorationNode {
    const existing = this.nodes.get(node.id);
    const merged: ExplorationNode = existing
      ? {
          ...existing,
          ...node,
          missionId: this.missionId,
          assetIds: Array.from(new Set([...(existing.assetIds || []), ...(node.assetIds || [])])),
          evidenceIds: Array.from(new Set([...(existing.evidenceIds || []), ...(node.evidenceIds || [])])),
          metadata: { ...existing.metadata, ...node.metadata },
          createdAt: existing.createdAt,
        }
      : {
          ...node,
          missionId: this.missionId,
          createdAt: node.createdAt ?? Date.now(),
        };
    this.nodes.set(merged.id, merged);

    for (const assetId of merged.assetIds || []) {
      this.anchorToAsset(merged.id, assetId, merged.evidenceIds || []);
    }
    return merged;
  }

  public addEdge(
    sourceId: string,
    targetId: string,
    relationship: ExplorationEdgeType
  ): ExplorationEdge {
    const id = `${sourceId}->${targetId}:${relationship}`;
    const edge: ExplorationEdge = {
      id,
      missionId: this.missionId,
      sourceId,
      targetId,
      relationship,
      createdAt: Date.now(),
    };
    this.edges.set(id, edge);
    return edge;
  }

  public anchorToAsset(
    explorationNodeId: string,
    assetId: string,
    evidenceIds: string[] = []
  ): ExplorationAnchor {
    const id = `${explorationNodeId}@${assetId}`;
    const existing = this.anchors.get(id);
    const anchor: ExplorationAnchor = existing
      ? {
          ...existing,
          evidenceIds: Array.from(new Set([...existing.evidenceIds, ...evidenceIds])),
        }
      : {
          id,
          explorationNodeId,
          assetId,
          evidenceIds: [...evidenceIds],
          createdAt: Date.now(),
        };
    this.anchors.set(id, anchor);
    return anchor;
  }

  public getNode(id: string): ExplorationNode | undefined {
    return this.nodes.get(id);
  }

  public getAllNodes(): ExplorationNode[] {
    return Array.from(this.nodes.values());
  }

  public getAllEdges(): ExplorationEdge[] {
    return Array.from(this.edges.values());
  }

  public getAllAnchors(): ExplorationAnchor[] {
    return Array.from(this.anchors.values());
  }

  public getNodesByType(type: ExplorationNodeType): ExplorationNode[] {
    return this.getAllNodes().filter((n) => n.type === type);
  }

  public getAnchorsForAsset(assetId: string): ExplorationAnchor[] {
    return this.getAllAnchors().filter((a) => a.assetId === assetId);
  }

  public getLineageChain(nodeId: string): ExplorationNode[] {
    const chain: ExplorationNode[] = [];
    const visited = new Set<string>();
    let currentId: string | undefined = nodeId;

    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const node = this.nodes.get(currentId);
      if (!node) break;
      chain.unshift(node);
      const incoming = Array.from(this.edges.values()).find((e) => e.targetId === currentId);
      currentId = incoming?.sourceId;
    }

    return chain;
  }

  public getSummaryCounts(): Record<ExplorationNodeType, number> {
    const counts: Record<ExplorationNodeType, number> = {
      goal: 0,
      intent: 0,
      action: 0,
      fact: 0,
      finding: 0,
      hint: 0,
      verification: 0,
    };
    for (const node of this.nodes.values()) {
      counts[node.type] += 1;
    }
    return counts;
  }

  public toJSON(): ExplorationGraphSnapshot {
    return {
      version: '1.0',
      missionId: this.missionId,
      nodes: this.getAllNodes(),
      edges: this.getAllEdges(),
      anchors: this.getAllAnchors(),
    };
  }

  public fromJSON(snapshot: ExplorationGraphSnapshot): void {
    this.clear();
    this.missionId = snapshot.missionId || this.missionId;
    snapshot.nodes.forEach((n) => this.nodes.set(n.id, n));
    snapshot.edges.forEach((e) => this.edges.set(e.id, e));
    snapshot.anchors.forEach((a) => this.anchors.set(a.id, a));
  }
}
