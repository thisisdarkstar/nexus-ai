import type { ScannerAdapter, ScanParseContext, ParsedScanOutput } from '../ScannerAdapter';
import { isHarJsonContent, parseHarToExchanges } from '../../services/traffic/HarService';
import type { GraphNode } from '../../domain/graph/types';

export class HarAdapter implements ScannerAdapter {
  public id = 'har-adapter';
  public name = 'HTTP Archive (HAR 1.2)';
  public format = 'har_1_2' as const;

  public canParse(content: string, filename?: string): boolean {
    if (filename && filename.toLowerCase().endsWith('.har')) return true;
    return isHarJsonContent(content.trim());
  }

  public async parse(content: string, context: ScanParseContext): Promise<ParsedScanOutput> {
    const imported = parseHarToExchanges(content, context.projectId, { maskCredentials: false });
    const now = Date.now();
    const nodes: GraphNode[] = imported.exchanges.slice(0, 100).map((ex) => ({
      id: `ep:${ex.url}`,
      projectId: context.projectId,
      type: 'http_endpoint',
      label: ex.url,
      inScope: true,
      riskScore: ex.status && ex.status >= 500 ? 60 : 25,
      confidence: 'confirmed',
      firstSeenAt: ex.timestamp || now,
      lastSeenAt: ex.timestamp || now,
      attributes: { method: ex.method, statusCode: ex.status },
      evidenceIds: [],
    }));

    return {
      nodes,
      edges: [],
      findings: [],
      scopeItems: imported.scopeItems,
      reconAssets: imported.reconAssets,
      rawRequests: imported.rawRequests,
      httpExchanges: imported.exchanges,
    };
  }
}
