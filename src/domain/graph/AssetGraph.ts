import { ScopeEvaluator } from '../assessment/ScopeEvaluator';
import { resolveVerificationStatus } from '../../lib/security/verificationStatus';
import type { ReconAsset, ScopeItem, VulnerabilityFinding } from '../../types';
import type {
  AssetNodeType,
  AssetEdgeType,
  GraphNode,
  GraphEdge,
  GraphSerialization,
} from './types';

const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'net.uk',
  'me.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'co.in',
  'net.in',
  'org.in',
  'com.br',
  'com.sg',
  'co.nz',
  'co.za',
  'com.mx',
  'com.tw',
  'com.cn',
  'net.cn',
  'org.cn',
]);

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean) || clean.includes(':');
}

/**
 * Normalizes a hostname to its apex/registrable root domain while respecting IPs and multi-label ccTLDs.
 */
export function extractApexDomain(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '').trim();
  if (!clean || isIpLiteral(clean)) return clean;
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export class AssetGraph {
  private projectId: string;
  private nodes: Map<string, GraphNode> = new Map();
  private edges: Map<string, GraphEdge> = new Map();
  private outgoingIndex: Map<string, Set<string>> = new Map();
  private incomingIndex: Map<string, Set<string>> = new Map();

  constructor(projectId: string = 'default') {
    this.projectId = projectId;
  }

  public getProjectId(): string {
    return this.projectId;
  }

  public setProjectId(id: string): void {
    this.projectId = id;
  }

  public clear(): void {
    this.nodes.clear();
    this.edges.clear();
    this.outgoingIndex.clear();
    this.incomingIndex.clear();
  }

  public addNode(node: GraphNode): void {
    const existing = this.nodes.get(node.id);
    if (existing) {
      // Merge attributes & evidence
      existing.lastSeenAt = Math.max(existing.lastSeenAt, node.lastSeenAt);
      existing.riskScore = Math.max(existing.riskScore, node.riskScore);
      existing.attributes = { ...existing.attributes, ...node.attributes };
      existing.evidenceIds = Array.from(new Set([...existing.evidenceIds, ...node.evidenceIds]));
    } else {
      this.nodes.set(node.id, { ...node, projectId: this.projectId });
    }
  }

  public addEdge(edge: GraphEdge): void {
    const edgeKey = edge.id || `${edge.sourceId}->${edge.targetId}:${edge.relationship}`;
    const finalizedEdge: GraphEdge = {
      ...edge,
      id: edgeKey,
      projectId: this.projectId,
    };

    this.edges.set(edgeKey, finalizedEdge);

    // Update outgoing index
    if (!this.outgoingIndex.has(edge.sourceId)) {
      this.outgoingIndex.set(edge.sourceId, new Set());
    }
    this.outgoingIndex.get(edge.sourceId)!.add(edgeKey);

    // Update incoming index
    if (!this.incomingIndex.has(edge.targetId)) {
      this.incomingIndex.set(edge.targetId, new Set());
    }
    this.incomingIndex.get(edge.targetId)!.add(edgeKey);
  }

  public getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  public getAllNodes(): GraphNode[] {
    return Array.from(this.nodes.values());
  }

  public getAllEdges(): GraphEdge[] {
    return Array.from(this.edges.values());
  }

  public getStats(): { nodeCount: number; edgeCount: number } {
    return {
      nodeCount: this.nodes.size,
      edgeCount: this.edges.size,
    };
  }

  public getNodesByType(type: AssetNodeType): GraphNode[] {
    return Array.from(this.nodes.values()).filter((n) => n.type === type);
  }

  public getOutgoingEdges(nodeId: string, relationship?: AssetEdgeType): GraphEdge[] {
    const edgeIds = this.outgoingIndex.get(nodeId);
    if (!edgeIds) return [];

    const result: GraphEdge[] = [];
    for (const eid of edgeIds) {
      const edge = this.edges.get(eid);
      if (edge && (!relationship || edge.relationship === relationship)) {
        result.push(edge);
      }
    }
    return result;
  }

  public getIncomingEdges(nodeId: string, relationship?: AssetEdgeType): GraphEdge[] {
    const edgeIds = this.incomingIndex.get(nodeId);
    if (!edgeIds) return [];

    const result: GraphEdge[] = [];
    for (const eid of edgeIds) {
      const edge = this.edges.get(eid);
      if (edge && (!relationship || edge.relationship === relationship)) {
        result.push(edge);
      }
    }
    return result;
  }

  public getNeighbors(
    nodeId: string,
    direction: 'outgoing' | 'incoming' | 'both' = 'both',
    relationship?: AssetEdgeType
  ): GraphNode[] {
    const neighborIds = new Set<string>();

    if (direction === 'outgoing' || direction === 'both') {
      const outEdges = this.getOutgoingEdges(nodeId, relationship);
      outEdges.forEach((e) => neighborIds.add(e.targetId));
    }

    if (direction === 'incoming' || direction === 'both') {
      const inEdges = this.getIncomingEdges(nodeId, relationship);
      inEdges.forEach((e) => neighborIds.add(e.sourceId));
    }

    const neighbors: GraphNode[] = [];
    for (const id of neighborIds) {
      const n = this.nodes.get(id);
      if (n) neighbors.push(n);
    }
    return neighbors;
  }

  /**
   * Discovers all HTTP endpoints associated with a given technology name (e.g. "Spring Boot").
   */
  public findEndpointsForTechnology(techName: string): GraphNode[] {
    const techId = `tech:${techName.toLowerCase().trim()}`;
    const inEdges = this.getIncomingEdges(techId, 'runs_tech');
    const endpoints: GraphNode[] = [];

    for (const edge of inEdges) {
      const node = this.nodes.get(edge.sourceId);
      if (node && node.type === 'http_endpoint') {
        endpoints.push(node);
      }
    }
    return endpoints;
  }

  /**
   * Discovers all HTTP endpoints that accept a specified query/body parameter.
   */
  public findEndpointsForParameter(paramName: string): GraphNode[] {
    const paramId = `param:${paramName.toLowerCase().trim()}`;
    const inEdges = this.getIncomingEdges(paramId, 'accepts_param');
    const endpoints: GraphNode[] = [];

    for (const edge of inEdges) {
      const node = this.nodes.get(edge.sourceId);
      if (node && node.type === 'http_endpoint') {
        endpoints.push(node);
      }
    }
    return endpoints;
  }

  /**
   * Transforms flat ReconAsset records into a rich relational graph connecting
   * Domains, Subdomains, Endpoints, Parameters, and Technologies.
   */
  public buildFromFlatAssets(
    assets: ReconAsset[],
    projectId: string = this.projectId,
    scopeRules: ScopeItem[] = []
  ): void {
    this.projectId = projectId;
    const now = Date.now();

    for (const asset of assets) {
      const rawUrl = asset.url || `https://${asset.host}`;
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        continue;
      }

      const hostname = parsedUrl.hostname.toLowerCase();
      const inScope =
        scopeRules.length > 0 ? ScopeEvaluator.isTargetInScope(rawUrl, scopeRules).inScope : true;

      // 1. Apex Domain or IP Address Root Node
      const isIp = isIpLiteral(hostname);
      const apexDomain = extractApexDomain(hostname);
      const domainNodeId = isIp ? `ip:${apexDomain}` : `dom:${apexDomain}`;

      this.addNode({
        id: domainNodeId,
        projectId,
        type: isIp ? 'ip_address' : 'domain',
        label: apexDomain,
        inScope,
        riskScore: 0,
        confidence: 'confirmed',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: {},
        evidenceIds: [],
      });

      // 2. Subdomain Node (if different from apex or IP host)
      const effectivePort =
        asset.port || (parsedUrl.port ? Number(parsedUrl.port) : parsedUrl.protocol === 'https:' ? 443 : 80);
      const subNodeId = `sub:${hostname}`;
      this.addNode({
        id: subNodeId,
        projectId,
        type: 'subdomain',
        label: hostname,
        inScope,
        riskScore: asset.riskScore === 'critical' ? 90 : asset.riskScore === 'high' ? 70 : 20,
        confidence: 'confirmed',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: {
          port: effectivePort,
          webserver: asset.webserver,
        },
        evidenceIds: [],
      });

      // Connect Apex/IP -> Subdomain
      this.addEdge({
        id: `${domainNodeId}->${subNodeId}:resolves_to`,
        projectId,
        sourceId: domainNodeId,
        targetId: subNodeId,
        relationship: 'resolves_to',
      });

      // 2b. Port/Service Node
      const svcNodeId = `svc:${hostname}:${effectivePort}`;
      this.addNode({
        id: svcNodeId,
        projectId,
        type: 'port_service',
        label: `${parsedUrl.protocol.replace(':', '')}/${effectivePort}${asset.webserver ? ` (${asset.webserver})` : ''}`,
        inScope,
        riskScore: ![80, 443].includes(effectivePort) ? 35 : 5,
        confidence: 'confirmed',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: { port: effectivePort, webserver: asset.webserver },
        evidenceIds: [],
      });
      this.addEdge({
        id: `${subNodeId}->${svcNodeId}:hosts_service`,
        projectId,
        sourceId: subNodeId,
        targetId: svcNodeId,
        relationship: 'hosts_service',
      });

      // 3. HTTP Endpoint Node
      const endpointNodeId = `ep:${rawUrl}`;
      this.addNode({
        id: endpointNodeId,
        projectId,
        type: 'http_endpoint',
        label: `${parsedUrl.pathname}${parsedUrl.search}`,
        inScope,
        riskScore:
          asset.riskScore === 'critical'
            ? 95
            : asset.riskScore === 'high'
              ? 75
              : asset.riskScore === 'medium'
                ? 50
                : 15,
        confidence: 'confirmed',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: {
          statusCode: asset.statusCode,
          contentType: asset.contentType,
          title: asset.title,
          highInterestFlags: asset.highInterestFlags || [],
        },
        evidenceIds: [],
      });

      // Connect Subdomain -> Endpoint
      this.addEdge({
        id: `${subNodeId}->${endpointNodeId}:exposes_route`,
        projectId,
        sourceId: subNodeId,
        targetId: endpointNodeId,
        relationship: 'exposes_route',
      });

      // 4. Parameter Nodes
      parsedUrl.searchParams.forEach((val, paramName) => {
        const paramId = `param:${paramName.toLowerCase()}`;
        this.addNode({
          id: paramId,
          projectId,
          type: 'parameter',
          label: paramName,
          inScope,
          riskScore: ['id', 'url', 'dest', 'redirect', 'token', 'key'].includes(
            paramName.toLowerCase()
          )
            ? 70
            : 10,
          confidence: 'confirmed',
          firstSeenAt: now,
          lastSeenAt: now,
          attributes: { sampleValue: val },
          evidenceIds: [],
        });

        this.addEdge({
          id: `${endpointNodeId}->${paramId}:accepts_param`,
          projectId,
          sourceId: endpointNodeId,
          targetId: paramId,
          relationship: 'accepts_param',
        });
      });

      // 5. Technology Nodes
      const techs = asset.technologies || [];
      for (const t of techs) {
        const techId = `tech:${t.toLowerCase().trim()}`;
        this.addNode({
          id: techId,
          projectId,
          type: 'technology',
          label: t,
          inScope: true,
          riskScore: t.toLowerCase().includes('actuator') ? 85 : 0,
          confidence: 'confirmed',
          firstSeenAt: now,
          lastSeenAt: now,
          attributes: {},
          evidenceIds: [],
        });

        this.addEdge({
          id: `${endpointNodeId}->${techId}:runs_tech`,
          projectId,
          sourceId: endpointNodeId,
          targetId: techId,
          relationship: 'runs_tech',
        });
      }
    }
  }

  /**
   * Attaches persisted VulnerabilityFinding entities and links them to matching endpoints,
   * subdomains, domains, or source files with epistemic confidence indicators.
   */
  public attachFindings(findings: VulnerabilityFinding[], projectId: string = this.projectId): void {
    const now = Date.now();
    const existingNodes = this.getAllNodes();

    for (const f of findings) {
      const findNodeId = `find:${f.id}`;
      const epistemic = resolveVerificationStatus(f);
      const confidence: GraphNode['confidence'] =
        epistemic === 'verified'
          ? 'confirmed'
          : epistemic === 'candidate' || epistemic === 'remediated'
            ? 'high_confidence'
            : epistemic === 'heuristic'
              ? 'tentative'
              : 'unverified';
      const riskScore =
        f.severity === 'critical'
          ? 95
          : f.severity === 'high'
            ? 75
            : f.severity === 'medium'
              ? 50
              : f.severity === 'low'
                ? 25
                : 10;

      this.addNode({
        id: findNodeId,
        projectId,
        type: 'finding',
        label: `[${f.severity.toUpperCase()}] ${f.title}`,
        inScope: true,
        riskScore,
        confidence,
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: {
          findingId: f.id,
          severity: f.severity,
          verificationStatus: epistemic,
          cweId: f.cweId,
          targetEndpoint: f.targetEndpoint,
          file: f.file,
        },
        evidenceIds: f.evidenceHashes || [],
      });

      const target = (f.targetEndpoint || '').toLowerCase().trim();
      let linked = false;

      if (target) {
        for (const n of existingNodes) {
          if (n.type === 'http_endpoint') {
            const epRaw = n.id.slice(3).toLowerCase();
            if (epRaw === target || epRaw.includes(target) || target.includes(n.label.toLowerCase())) {
              this.addEdge({
                id: `${n.id}->${findNodeId}:exhibits_finding`,
                projectId,
                sourceId: n.id,
                targetId: findNodeId,
                relationship: 'exhibits_finding',
              });
              linked = true;
            }
          }
        }
        if (!linked) {
          for (const n of existingNodes) {
            if ((n.type === 'subdomain' || n.type === 'domain') && target.includes(n.label.toLowerCase())) {
              this.addEdge({
                id: `${n.id}->${findNodeId}:exhibits_finding`,
                projectId,
                sourceId: n.id,
                targetId: findNodeId,
                relationship: 'exhibits_finding',
              });
              linked = true;
            }
          }
        }
      }

      if (f.file) {
        const srcId = `src:${f.file}`;
        this.addNode({
          id: srcId,
          projectId,
          type: 'source_file',
          label: f.file,
          inScope: true,
          riskScore: Math.max(20, riskScore - 15),
          confidence,
          firstSeenAt: now,
          lastSeenAt: now,
          attributes: { lineStart: f.lineStart, lineEnd: f.lineEnd },
          evidenceIds: [],
        });
        this.addEdge({
          id: `${srcId}->${findNodeId}:defined_in`,
          projectId,
          sourceId: srcId,
          targetId: findNodeId,
          relationship: 'defined_in',
        });
        linked = true;
      }

      if (!linked && existingNodes[0]) {
        // Leave standalone finding node visible cleanly without artificial edges
      }
    }
  }

  /**
   * Filters nodes via simple DSL directives (`type:finding`, `inScope:true`, `minRisk:70`, or text).
   */
  public queryNodes(dsl: string): GraphNode[] {
    const tokens = dsl
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return this.getAllNodes();

    return this.getAllNodes().filter((node) => {
      for (const tok of tokens) {
        if (tok.startsWith('type:')) {
          const val = tok.slice(5);
          if (!node.type.toLowerCase().includes(val)) return false;
        } else if (tok.startsWith('inscope:')) {
          const want = tok.slice(8) === 'true';
          if (node.inScope !== want) return false;
        } else if (tok.startsWith('minrisk:')) {
          const min = Number(tok.slice(8));
          if (!Number.isNaN(min) && node.riskScore < min) return false;
        } else {
          const hay = `${node.id} ${node.label} ${node.type}`.toLowerCase();
          if (!hay.includes(tok)) return false;
        }
      }
      return true;
    });
  }

  public toJSON(): GraphSerialization {
    return {
      version: '1.0',
      projectId: this.projectId,
      nodes: this.getAllNodes(),
      edges: this.getAllEdges(),
    };
  }

  public fromJSON(data: GraphSerialization): void {
    this.clear();
    this.projectId = data.projectId;
    data.nodes.forEach((n) => this.addNode(n));
    data.edges.forEach((e) => this.addEdge(e));
  }
}
