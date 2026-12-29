import {
  applyWorkspacePlaceholders,
  deriveHostFromTarget,
  extractCategoryChecklists,
  getSuggestedSeverityForPayloadCategory,
  stripInlineMarkdown,
  type BountyWorkspaceVariables,
  type MethodologyDataset,
  type VulnerabilitiesDataset,
} from '../../services/bounty/BountyDataService';
import type { PayloadNotesMap } from '../../services/bounty/payloadNotesStore';
import type {
  ChecklistDetailBlock,
  SecurityChecklistItem,
  VulnerabilityFinding,
  VulnerabilitySeverity,
} from '../../types';

const HTTP_REQUEST_LINE_RE = /^(?:GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\s+\S+\s+HTTP\/1\.[01]/im;
const HTTP_HOST_HEADER_RE = /^Host:\s+\S+/im;

export function looksLikeHttpRequest(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;
  return HTTP_REQUEST_LINE_RE.test(trimmed) || (HTTP_HOST_HEADER_RE.test(trimmed) && /^(?:GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\s+\//im.test(trimmed));
}

export function buildHttpRequestFromCodeBlock(
  code: string,
  vars: BountyWorkspaceVariables
): string {
  const resolved = applyWorkspacePlaceholders(code.trim(), vars, { replaceExampleDomains: true });
  // Strip trailing accidental backticks left inside source dataset snippets
  return resolved.replace(/`+$/g, '').trim();
}

export function getChecklistContextCount(item: SecurityChecklistItem): number {
  const detailCount = item.details?.length || 0;
  const cmdCount = item.commands?.length || 0;
  const linkCatCount = item.linkedCategories?.length || 0;
  const refCount =
    item.details?.some((d) => d.type === 'links') ? 0 : item.references?.length || 0;
  return detailCount + cmdCount + linkCatCount + refCount;
}

function summarizeDetails(details: ChecklistDetailBlock[], fallback: string): string {
  const firstText = details.find((b): b is { type: 'text'; text: string } => b.type === 'text');
  if (firstText?.text) {
    const clean = stripInlineMarkdown(firstText.text);
    return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean;
  }
  const firstList = details.find((b): b is { type: 'list'; text: string } => b.type === 'list');
  if (firstList?.text) {
    const clean = stripInlineMarkdown(firstList.text);
    return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean;
  }
  return stripInlineMarkdown(fallback);
}

export function buildMethodologyChecklistItems(dataset: MethodologyDataset): SecurityChecklistItem[] {
  const built: SecurityChecklistItem[] = [];
  dataset.phases.forEach((phase) => {
    const commands = (phase.commands || [])
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    const linkedCategories = (phase.categories || [])
      .map((c) => c.trim())
      .filter((c) => c.length > 0);

    phase.steps.forEach((step, idx) => {
      built.push({
        id: `bc-meth-${phase.id}-${idx + 1}`,
        category: `${phase.icon} ${phase.name}`,
        categoryId: phase.id,
        section: phase.name,
        code: `METH-${phase.id.toUpperCase()}-${idx + 1}`,
        title: step,
        description: phase.goal,
        commands: commands.length > 0 ? commands : undefined,
        linkedCategories: linkedCategories.length > 0 ? linkedCategories : undefined,
        status: 'untested',
      });
    });
  });
  return built;
}

export function buildTechniqueChecklistItems(
  dataset: VulnerabilitiesDataset
): SecurityChecklistItem[] {
  const built: SecurityChecklistItem[] = [];
  dataset.categories.forEach((cat) => {
    const steps = extractCategoryChecklists(cat);
    steps.forEach((step, idx) => {
      built.push({
        id: step.id,
        category: `${cat.icon} ${cat.name}`,
        categoryId: step.categoryId,
        section: step.section,
        code: `${cat.id.toUpperCase()}-${idx + 1}`,
        title: step.title,
        description: summarizeDetails(step.details, `Section: ${step.section}`),
        details: step.details.length > 0 ? step.details : undefined,
        references: step.references.length > 0 ? step.references : undefined,
        payloadCategory: step.payloadCategory,
        status: 'untested',
      });
    });
  });
  return built;
}

export function hasLegacyUnenrichedBountyItems(items: SecurityChecklistItem[]): {
  needsMethodology: boolean;
  needsTechniques: boolean;
} {
  let needsMethodology = false;
  let needsTechniques = false;
  for (const item of items) {
    if (item.id.startsWith('bc-meth-')) {
      if (!item.categoryId || !item.commands) needsMethodology = true;
    } else if (item.id.startsWith('bc-')) {
      if (!item.categoryId || (item.details === undefined && item.payloadCategory === undefined)) {
        needsTechniques = true;
      }
    }
    if (needsMethodology && needsTechniques) break;
  }
  return { needsMethodology, needsTechniques };
}

/**
 * Non-destructively fills missing details, commands, categoryId, references, and
 * payloadCategory on legacy persisted `bc-*` items without altering user status,
 * evidence, or notes.
 */
export function enrichChecklistItems(
  items: SecurityChecklistItem[],
  methodology?: MethodologyDataset | null,
  vulnerabilities?: VulnerabilitiesDataset | null
): { items: SecurityChecklistItem[]; enrichedCount: number } {
  const catalog = new Map<string, SecurityChecklistItem>();
  if (methodology) {
    for (const m of buildMethodologyChecklistItems(methodology)) {
      catalog.set(m.id, m);
    }
  }
  if (vulnerabilities) {
    for (const t of buildTechniqueChecklistItems(vulnerabilities)) {
      catalog.set(t.id, t);
    }
  }

  if (catalog.size === 0) return { items, enrichedCount: 0 };

  let enrichedCount = 0;
  const next = items.map((item) => {
    const rich = catalog.get(item.id);
    if (!rich) return item;
    const cleanTitle = stripInlineMarkdown(item.title);
    const cleanSection = (item.section || rich.section) ? stripInlineMarkdown(item.section || rich.section || '') : undefined;
    const rawDesc =
      item.description.startsWith('Section:') && rich.description && !rich.description.startsWith('Section:')
        ? rich.description
        : item.description;
    const cleanDesc = stripInlineMarkdown(rawDesc);
    const updated: SecurityChecklistItem = {
      ...item,
      title: cleanTitle,
      categoryId: item.categoryId || rich.categoryId,
      section: cleanSection,
      description: cleanDesc,
      details: item.details ?? rich.details,
      commands: item.commands ?? rich.commands,
      linkedCategories: item.linkedCategories ?? rich.linkedCategories,
      payloadCategory: item.payloadCategory ?? rich.payloadCategory,
      references: item.references ?? rich.references,
    };
    const changed =
      updated.title !== item.title ||
      updated.categoryId !== item.categoryId ||
      updated.section !== item.section ||
      updated.description !== item.description ||
      updated.details !== item.details ||
      updated.commands !== item.commands ||
      updated.linkedCategories !== item.linkedCategories ||
      updated.payloadCategory !== item.payloadCategory ||
      updated.references !== item.references;
    if (changed) enrichedCount += 1;
    return updated;
  });

  return { items: enrichedCount > 0 ? next : items, enrichedCount };
}

const CATEGORY_MATCH_PATTERNS: Array<{ match: RegExp; finding: RegExp }> = [
  { match: /authz-02|api1|bola|idor/, finding: /bola|idor|cwe-639|a01|broken object/ },
  { match: /inpv-05|sql-injection|\bsqli\b|\bsql\b/, finding: /sqli|sql injection|cwe-89|\bsql\b/ },
  { match: /nosql/, finding: /nosql|mongodb|cwe-943/ },
  { match: /inpv-07|\bxss\b|cross-site scripting/, finding: /xss|cross-site scripting|cwe-79/ },
  { match: /inpv-11|\bssrf\b|server-side request/, finding: /ssrf|server-side request|cwe-918/ },
  { match: /cryp|tls|ssl|hsts/, finding: /tls|ssl|hsts|cipher|cwe-327|a02/ },
  { match: /jwt/, finding: /jwt|json web token|cwe-347|cwe-345/ },
  { match: /oauth/, finding: /oauth|redirect_uri|pkce|cwe-601|cwe-346/ },
  { match: /saml|sso/, finding: /saml|sso|xml signature|cwe-347/ },
  { match: /2fa|mfa/, finding: /2fa|mfa|totp|otp|two-factor|cwe-308|cwe-287/ },
  { match: /csrf/, finding: /csrf|cross-site request forgery|cwe-352/ },
  { match: /cors/, finding: /cors|access-control-allow-origin|cwe-942/ },
  { match: /graphql/, finding: /graphql|introspection|batching/ },
  { match: /xxe|xml/, finding: /xxe|external entity|cwe-611/ },
  { match: /ssti|template/, finding: /ssti|template injection|cwe-1336/ },
  { match: /cmd-injection|command-injection|\brce\b|remote code/, finding: /command injection|rce|os command|cwe-78|cwe-94/ },
  { match: /path-traversal|\blfi\b|file inclusion/, finding: /path traversal|lfi|directory traversal|cwe-22|cwe-98/ },
  { match: /file-upload/, finding: /file upload|unrestricted upload|cwe-434/ },
  { match: /prototype-pollution/, finding: /prototype pollution|cwe-1321/ },
  { match: /smuggling/, finding: /request smuggling|cl\.te|te\.cl|cwe-444/ },
  { match: /open-redirect/, finding: /open redirect|url redirection|cwe-601/ },
  { match: /deserialization/, finding: /deserial|cwe-502/ },
  { match: /race/, finding: /race condition|toctou|cwe-362/ },
  { match: /mass-assignment/, finding: /mass assignment|cwe-915|bopla|api3/ },
  { match: /403-bypass|401/, finding: /403|401|access control bypass|bfla|cwe-863|cwe-285/ },
  { match: /subdomain-takeover/, finding: /subdomain takeover|dangling dns|cname/ },
  { match: /clickjack/, finding: /clickjack|x-frame-options|frame-ancestors|cwe-1021/ },
  { match: /crlf/, finding: /crlf|header injection|cwe-113|cwe-93/ },
  { match: /host-header/, finding: /host header|cwe-644/ },
  { match: /cache/, finding: /cache poison|web cache|deception/ },
  { match: /ldap/, finding: /ldap|cwe-90/ },
  { match: /xpath/, finding: /xpath|cwe-643/ },
  { match: /websocket/, finding: /websocket|cswsh/ },
  { match: /ai-llm|prompt/, finding: /prompt injection|llm|indirect prompt/ },
  { match: /api2|api3|api4|api5|api-auth/, finding: /api|rbac|auth|rate limit|cwe-285|cwe-306/ },
  { match: /reset-password|account-takeover|acount-takeover/, finding: /password reset|account takeover|ato|cwe-640/ },
];

export function matchFindingsForChecklistItem(
  item: SecurityChecklistItem,
  findings: VulnerabilityFinding[]
): VulnerabilityFinding[] {
  const keyText = `${item.code} ${item.categoryId || ''} ${item.category} ${item.title}`.toLowerCase();
  const activeRules = CATEGORY_MATCH_PATTERNS.filter((rule) => rule.match.test(keyText));
  if (activeRules.length === 0) return [];
  return findings.filter((f) => {
    const hay = `${f.title} ${f.owaspCategory || ''} ${f.cweId || ''} ${f.description}`.toLowerCase();
    return activeRules.some((rule) => rule.finding.test(hay));
  });
}

export function buildFindingDraftFromChecklistItem(
  item: SecurityChecklistItem,
  vars: BountyWorkspaceVariables
): Omit<VulnerabilityFinding, 'id'> {
  const categorySlug = item.payloadCategory || item.categoryId || item.category;
  const severity = getSuggestedSeverityForPayloadCategory(
    categorySlug
  ).toLowerCase() as VulnerabilitySeverity;
  const targetLabel = vars.target || (vars.host ? `https://${vars.host}` : undefined);
  const hostLabel = vars.host || deriveHostFromTarget(vars.target || '') || 'target';

  const contextParagraphs = (item.details || [])
    .filter((b): b is { type: 'text' | 'list'; text: string } => b.type === 'text' || b.type === 'list')
    .map((b) => (b.type === 'list' ? `- ${b.text}` : b.text));

  const codePoCs = (item.details || [])
    .filter((b): b is { type: 'code'; lang?: string; code: string } => b.type === 'code')
    .map((b) => applyWorkspacePlaceholders(b.code, vars, { replaceExampleDomains: true }));

  const cmdPoCs = (item.commands || [])
    .filter((c) => !c.startsWith('#'))
    .map((c) => applyWorkspacePlaceholders(c, vars, { replaceExampleDomains: true }));

  const references = Array.from(new Set(item.references || []));

  return {
    title: `${item.title} (${hostLabel})`,
    severity,
    owaspCategory: item.categoryId || item.code,
    targetEndpoint: targetLabel,
    description: [
      item.description,
      ...contextParagraphs.slice(0, 3),
      item.notes?.trim() ? `Hunter notes:\n${item.notes.trim()}` : '',
      'Candidate finding filed from Checklist Tracker. Attach verified HTTP request/response evidence before final submission.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    remediation: `Review and enforce defensive controls addressing ${item.code} (${item.category}). Validate fixes against the recorded reproduction steps.`,
    pocSteps: [
      `Checklist Item: [${item.code}] ${item.title}`,
      ...(targetLabel ? [`Target: ${targetLabel}`] : []),
      ...codePoCs.slice(0, 3).map((c) => `Example PoC:\n${c}`),
      ...cmdPoCs.slice(0, 2).map((c) => `CLI Check: ${c}`),
      ...(item.notes?.trim() ? [`Notes: ${item.notes.trim()}`] : []),
    ],
    references: references.length > 0 ? references : undefined,
    status: 'triaged',
    verificationStatus: 'candidate',
    sourceTool: 'checklist-tracker',
  };
}

export function buildBountyExportBundle(
  items: SecurityChecklistItem[],
  vars: BountyWorkspaceVariables,
  payloadNotes: PayloadNotesMap
) {
  const checkedMap: Record<string, Record<string, boolean>> = {};
  const methodologyMap: Record<string, Record<string, boolean>> = {};
  const itemNotes: string[] = [];

  items.forEach((item) => {
    if (item.notes?.trim()) {
      itemNotes.push(`[${item.code}] ${item.title}: ${item.notes.trim()}`);
    }
    if (item.status !== 'pass' && item.status !== 'fail') return;

    if (item.code.startsWith('METH-')) {
      const parts = item.code.split('-');
      const phaseId = (item.categoryId || parts[1] || 'recon').toLowerCase();
      const stepIdx = Math.max(0, Number(parts[2] || '1') - 1);
      if (!methodologyMap[phaseId]) methodologyMap[phaseId] = {};
      methodologyMap[phaseId][String(stepIdx)] = true;
    } else {
      const catSlug =
        item.categoryId?.trim() ||
        item.category
          .replace(/[^\w\s-]/g, '')
          .trim()
          .toLowerCase()
          .replace(/\s+/g, '-') ||
        'custom';
      if (!checkedMap[catSlug]) checkedMap[catSlug] = {};
      checkedMap[catSlug][item.title] = true;
    }
  });

  const testedCount = items.filter((i) => i.status !== 'untested').length;

  return {
    activeId: 'ws-nexus-export',
    workspaces: [
      {
        id: 'ws-nexus-export',
        name: vars.host || vars.target || 'Nexus AI Export',
        target: vars.target || '',
        host: vars.host || '',
        token: vars.token || '',
        cookie: vars.cookie || '',
        collab: vars.collab || '',
        notes: [
          `Exported from Nexus AI Checklist Tracker (${testedCount}/${items.length} tested)`,
          ...itemNotes,
        ].join('\n'),
        checked: checkedMap,
        methodology: methodologyMap,
        payloadNotes,
        updated: Date.now(),
      },
    ],
  };
}
