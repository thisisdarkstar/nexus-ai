import type { ScannerAdapter, ScanParseContext, ParsedScanOutput } from '../ScannerAdapter';
import type { GraphNode, GraphEdge } from '../../domain/graph/types';
import type { VulnerabilityFinding } from '../../types';

interface GitleaksReportEntry {
  RuleID?: string;
  Description?: string;
  File?: string;
  StartLine?: number;
  EndLine?: number;
  Match?: string;
  Secret?: string;
  Commit?: string;
  Author?: string;
  Entropy?: number;
}

function maskSecretPreview(secret?: string): string {
  const raw = String(secret || '').trim();
  if (raw.length <= 6) return '***[REDACTED]***';
  return `${raw.slice(0, 4)}***[REDACTED]***${raw.slice(-2)}`;
}

export class GitleaksAdapter implements ScannerAdapter {
  public id = 'gitleaks-adapter';
  public name = 'Gitleaks Secret Scanner (JSON)';
  public format = 'gitleaks_json' as const;

  public canParse(content: string, filename?: string): boolean {
    if (filename && filename.toLowerCase().includes('gitleaks')) return true;
    const trimmed = content.trim();
    return (
      trimmed.startsWith('[') &&
      trimmed.includes('"RuleID"') &&
      (trimmed.includes('"Secret"') || trimmed.includes('"Match"'))
    );
  }

  public async parse(content: string, context: ScanParseContext): Promise<ParsedScanOutput> {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const findings: VulnerabilityFinding[] = [];
    const now = Date.now();

    let entries: GitleaksReportEntry[] = [];
    try {
      const parsed = JSON.parse(content) as unknown;
      if (Array.isArray(parsed)) {
        entries = parsed as GitleaksReportEntry[];
      }
    } catch (err) {
      throw new Error(`Invalid Gitleaks JSON syntax: ${err instanceof Error ? err.message : String(err)}`);
    }

    entries.forEach((entry, idx) => {
      const ruleId = entry.RuleID || `gitleaks-rule-${idx + 1}`;
      const filePath = entry.File || 'unknown-file';
      const lineStart = entry.StartLine || 1;
      const lineEnd = entry.EndLine || lineStart;
      const maskedPreview = maskSecretPreview(entry.Secret || entry.Match);

      const fileNodeId = `file:${filePath}`;
      nodes.push({
        id: fileNodeId,
        projectId: context.projectId,
        type: 'source_file',
        label: filePath,
        inScope: true,
        riskScore: 85,
        confidence: 'tentative',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: { lineStart, lineEnd, ruleId },
        evidenceIds: [],
      });

      const findingId = `GITLEAKS-${ruleId}-${idx + 1}`;
      findings.push({
        id: findingId,
        title: `[Secret Leak] ${entry.Description || ruleId}`,
        severity: 'high',
        cweId: 'CWE-798',
        owaspCategory: 'A07:2021-Identification and Authentication Failures',
        file: filePath,
        lineStart,
        lineEnd,
        description: `Gitleaks detected hardcoded credential (${ruleId}) in \`${filePath}:${lineStart}\`.\n\nMasked Preview: \`${maskedPreview}\`${
          entry.Entropy !== undefined ? `\nShannon Entropy: ${entry.Entropy}` : ''
        }`,
        remediation: 'Revoke/rotate the exposed secret immediately, remove it from git history, and store via secure secret management.',
        status: 'open',
        verificationStatus: 'candidate',
        sourceTool: 'gitleaks',
      });

      const findingNodeId = `find:${findingId}`;
      nodes.push({
        id: findingNodeId,
        projectId: context.projectId,
        type: 'finding',
        label: ruleId,
        inScope: true,
        riskScore: 85,
        confidence: 'tentative',
        firstSeenAt: now,
        lastSeenAt: now,
        attributes: { ruleId, filePath, lineStart },
        evidenceIds: [],
      });

      edges.push({
        id: `${fileNodeId}->${findingNodeId}:defined_in`,
        projectId: context.projectId,
        sourceId: fileNodeId,
        targetId: findingNodeId,
        relationship: 'defined_in',
      });
    });

    return { nodes, edges, findings };
  }
}
