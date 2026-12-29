/**
 * BountyDataService — Lazy-loaded offline dataset service synced from
 * BugBountyChecklist (7 phases / 44 methodology steps, 58 vulnerability
 * technique suites, 34 payload categories totaling 33,589 payloads, and
 * 23 curated external cheat-sheet & wordlist repositories).
 */

export interface MethodologyPhase {
  id: string;
  icon: string;
  name: string;
  goal: string;
  steps: string[];
  categories: string[];
  commands: string[];
}

export interface MethodologyDataset {
  version: string;
  updated: string;
  title: string;
  subtitle: string;
  phases: MethodologyPhase[];
}

export type VulnerabilityContentBlock =
  | { type: 'header'; level?: number; text: string }
  | { type: 'checklist'; text: string; checked?: boolean }
  | { type: 'text'; text: string }
  | { type: 'code'; lang?: string; code: string }
  | { type: 'links'; urls: string[] }
  | { type: 'list'; text: string }
  | { type: 'technique'; title: string; description: string };

export interface VulnerabilityItem {
  id: string;
  name: string;
  type: string;
  content?: VulnerabilityContentBlock[];
}

export interface VulnerabilityCategory {
  id: string;
  name: string;
  icon: string;
  payloadCategory?: string | null;
  items: VulnerabilityItem[];
}

export interface VulnerabilitiesDataset {
  version: string;
  updated: string;
  categories: VulnerabilityCategory[];
}

export interface PayloadFileMeta {
  file: string;
  txt: string;
  shortTxt?: string;
  name: string;
  category: string;
  description: string;
  version: string;
  updated: string;
  count: number;
  size: number;
  txtSize: number;
  kind: string;
  phase: string;
  cwe: string[];
  contexts: string[];
  deprecated?: boolean;
  top?: number[];
}

export interface PayloadManifestDataset {
  name: string;
  version: string;
  updated: string;
  repository: string;
  baseUrl: string;
  totalPayloads: number;
  totalFiles: number;
  files: PayloadFileMeta[];
}

export interface PayloadBundleDataset {
  version: string;
  updated: string;
  totalPayloads: number;
  payloads: Record<string, string[]>;
}

export interface ExternalSourceLink {
  label: string;
  path?: string;
  raw?: string;
  url?: string;
}

export interface ExternalSourceItem {
  id: string;
  name: string;
  repo: string;
  url: string;
  branch?: string;
  rawBase?: string;
  category: string;
  description: string;
  tags: string[];
  stars?: number;
  updated?: string;
  featured?: boolean;
  links: ExternalSourceLink[];
}

export interface ExternalSourcesDataset {
  name: string;
  version: string;
  lastChecked: string;
  note?: string;
  sources: ExternalSourceItem[];
}

export interface BountyWorkspaceVariables {
  target?: string;
  host?: string;
  token?: string;
  cookie?: string;
  collab?: string;
  user?: string;
}

export type PayloadTransformMode =
  | 'raw'
  | 'url'
  | 'double-url'
  | 'base64'
  | 'html'
  | 'hex'
  | 'json'
  | 'unicode';

export interface ExtractedChecklistStep {
  id: string;
  title: string;
  section: string;
  category: string;
  categoryId: string;
  details: Exclude<VulnerabilityContentBlock, { type: 'header' | 'checklist' | 'technique' }>[];
  references: string[];
  payloadCategory?: string;
}

interface BountyDataCache {
  methodology?: Promise<MethodologyDataset>;
  vulnerabilities?: Promise<VulnerabilitiesDataset>;
  manifest?: Promise<PayloadManifestDataset>;
  bundle?: Promise<PayloadBundleDataset>;
  externalSources?: Promise<ExternalSourcesDataset>;
}

const cache: BountyDataCache = {};

function resolveDataUrl(filename: string): string {
  const base =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.BASE_URL === 'string'
      ? import.meta.env.BASE_URL
      : '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}data/bounty/${filename}`;
}

async function fetchJsonDataset<T>(filename: string): Promise<T> {
  const url = resolveDataUrl(filename);
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`Failed to load ${filename} (${response.status} ${response.statusText})`);
  }
  return (await response.json()) as T;
}

export const bountyDataService = {
  loadMethodology(): Promise<MethodologyDataset> {
    if (!cache.methodology) {
      cache.methodology = fetchJsonDataset<MethodologyDataset>('methodology.json').catch((err) => {
        delete cache.methodology;
        throw err;
      });
    }
    return cache.methodology;
  },

  loadVulnerabilities(): Promise<VulnerabilitiesDataset> {
    if (!cache.vulnerabilities) {
      cache.vulnerabilities = fetchJsonDataset<VulnerabilitiesDataset>('vulnerabilities.json').catch(
        (err) => {
          delete cache.vulnerabilities;
          throw err;
        }
      );
    }
    return cache.vulnerabilities;
  },

  loadPayloadManifest(): Promise<PayloadManifestDataset> {
    if (!cache.manifest) {
      cache.manifest = fetchJsonDataset<PayloadManifestDataset>('payloads-manifest.json').catch(
        (err) => {
          delete cache.manifest;
          throw err;
        }
      );
    }
    return cache.manifest;
  },

  loadPayloadBundle(): Promise<PayloadBundleDataset> {
    if (!cache.bundle) {
      cache.bundle = fetchJsonDataset<PayloadBundleDataset>('payloads-bundle.json').catch((err) => {
        delete cache.bundle;
        throw err;
      });
    }
    return cache.bundle;
  },

  loadExternalSources(): Promise<ExternalSourcesDataset> {
    if (!cache.externalSources) {
      cache.externalSources = fetchJsonDataset<ExternalSourcesDataset>('external-sources.json').catch(
        (err) => {
          delete cache.externalSources;
          throw err;
        }
      );
    }
    return cache.externalSources;
  },

  clearCache(): void {
    delete cache.methodology;
    delete cache.vulnerabilities;
    delete cache.manifest;
    delete cache.bundle;
    delete cache.externalSources;
  },

  seedCacheForTest(partial: {
    methodology?: MethodologyDataset;
    vulnerabilities?: VulnerabilitiesDataset;
    manifest?: PayloadManifestDataset;
    bundle?: PayloadBundleDataset;
    externalSources?: ExternalSourcesDataset;
  }): void {
    if (partial.methodology) cache.methodology = Promise.resolve(partial.methodology);
    if (partial.vulnerabilities) cache.vulnerabilities = Promise.resolve(partial.vulnerabilities);
    if (partial.manifest) cache.manifest = Promise.resolve(partial.manifest);
    if (partial.bundle) cache.bundle = Promise.resolve(partial.bundle);
    if (partial.externalSources) cache.externalSources = Promise.resolve(partial.externalSources);
  },
};

export function deriveHostFromTarget(target: string): string {
  const trimmed = target.trim();
  if (!trimmed) return '';
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).hostname;
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, '')
      .replace(/^\*\./, '')
      .split('/')[0]
      .split(':')[0]
      .trim();
  }
}

export function applyWorkspacePlaceholders(
  raw: string,
  vars: BountyWorkspaceVariables,
  options: { replaceExampleDomains?: boolean } = {}
): string {
  if (!raw) return raw;
  const replaceExamples = options.replaceExampleDomains !== false;
  const target = (vars.target || '').trim();
  const host = (vars.host || '').trim() || deriveHostFromTarget(target);
  const resolvedTarget = target || (host ? `https://${host}` : '');
  const token = (vars.token || '').trim();
  const cookie = (vars.cookie || '').trim();
  const collab = (vars.collab || '').trim();
  const user = (vars.user || '').trim();

  let out = raw;

  if (resolvedTarget) out = out.replace(/\{\{TARGET\}\}/g, resolvedTarget);
  if (host) out = out.replace(/\{\{HOST\}\}/g, host);
  if (token) out = out.replace(/\{\{TOKEN\}\}/g, token);
  if (cookie) out = out.replace(/\{\{COOKIE\}\}/g, cookie);
  if (collab) out = out.replace(/\{\{COLLAB\}\}/g, collab);
  if (user) out = out.replace(/\{\{USER\}\}/g, user);

  if (replaceExamples) {
    if (resolvedTarget) {
      out = out.replace(/https?:\/\/target\.com(?=\/|"|'|\s|$|\?|#)/gi, resolvedTarget);
      out = out.replace(/https?:\/\/target\.example(?=\/|"|'|\s|$|\?|#)/gi, resolvedTarget);
    }
    if (host) {
      out = out.replace(/\btarget\.com\b/gi, host);
      out = out.replace(/\btarget\.example\b/gi, host);
      out = out.replace(/\bvulnerable-website\.com\b/gi, host);
    }
    if (collab) {
      const collabHost = deriveHostFromTarget(collab) || collab;
      const collabUrl = /^https?:\/\//i.test(collab) ? collab : `https://${collabHost}`;
      out = out.replace(/https?:\/\/attacker\.com(?=\/|"|'|\s|$|\?|#)/gi, collabUrl);
      out = out.replace(/\battacker\.com\b/gi, collabHost);
      out = out.replace(/\bspoofed\.burpcollaborator\.net\b/gi, collabHost);
      out = out.replace(/\bevil\.com\b/gi, collabHost);
    }
  }

  return out;
}

export function findUnresolvedPlaceholders(text: string): string[] {
  const matches = text.match(/\{\{[A-Z0-9_]+\}\}/g);
  return matches ? Array.from(new Set(matches)) : [];
}

function toBase64Utf8(input: string): string {
  try {
    const bytes = new TextEncoder().encode(input);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  } catch {
    return btoa(unescape(encodeURIComponent(input)));
  }
}

export function applyPayloadTransform(text: string, mode: PayloadTransformMode): string {
  switch (mode) {
    case 'raw':
      return text;
    case 'url':
      return encodeURIComponent(text);
    case 'double-url':
      return encodeURIComponent(encodeURIComponent(text));
    case 'base64':
      return toBase64Utf8(text);
    case 'html':
      return text.replace(
        /[<>&"'`]/g,
        (ch) =>
          ({
            '<': '&lt;',
            '>': '&gt;',
            '&': '&amp;',
            '"': '&quot;',
            "'": '&#39;',
            '`': '&#96;',
          })[ch] || ch
      );
    case 'hex':
      return Array.from(new TextEncoder().encode(text))
        .map((b) => `\\x${b.toString(16).padStart(2, '0')}`)
        .join('');
    case 'json':
      return JSON.stringify(text).slice(1, -1);
    case 'unicode':
      return Array.from(text)
        .map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
        .join('');
    default:
      return text;
  }
}

/**
 * Strips inline Markdown wrappers (`**bold**`, `__bold__`, `*italic*`, `[label](url)`,
 * leading `#` heading markers, and backticks) for clean single-line checklist titles/summaries.
 */
export function stripInlineMarkdown(raw: string): string {
  if (!raw) return raw;
  return raw
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)\*([^*\s][^*]*?)\*(?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function isDetailBlock(
  block: VulnerabilityContentBlock
): block is Exclude<VulnerabilityContentBlock, { type: 'header' | 'checklist' | 'technique' }> {
  return (
    block.type === 'text' ||
    block.type === 'code' ||
    block.type === 'list' ||
    block.type === 'links'
  );
}

function appendDetailBlock(step: ExtractedChecklistStep, block: VulnerabilityContentBlock): void {
  if (!isDetailBlock(block)) return;
  if (block.type === 'text' && !block.text.trim()) return;
  if (block.type === 'code' && !block.code.trim()) return;
  if (block.type === 'list' && !block.text.trim()) return;
  if (block.type === 'links') {
    const cleanUrls = (block.urls || []).map((u) => u.trim()).filter(Boolean);
    if (cleanUrls.length === 0) return;
    step.details.push({ type: 'links', urls: cleanUrls });
    for (const url of cleanUrls) {
      if (!step.references.includes(url)) {
        step.references.push(url);
      }
    }
    return;
  }
  if (block.type === 'text') {
    step.details.push({ type: 'text', text: block.text.trim() });
  } else if (block.type === 'code') {
    step.details.push({ type: 'code', lang: block.lang, code: block.code.trim() });
  } else if (block.type === 'list') {
    step.details.push({ type: 'list', text: block.text.trim() });
  }
}

export function extractCategoryChecklists(category: VulnerabilityCategory): ExtractedChecklistStep[] {
  const results: ExtractedChecklistStep[] = [];
  const byDedupKey = new Map<string, ExtractedChecklistStep>();

  for (const item of category.items || []) {
    let currentHeader = item.name || category.name;
    let activeStep: ExtractedChecklistStep | null = null;
    let introBlocks: VulnerabilityContentBlock[] = [];
    let emittedInItem = false;

    const flushIntroInto = (target: ExtractedChecklistStep) => {
      if (introBlocks.length === 0) return;
      const existing = target.details;
      const introStep: ExtractedChecklistStep = {
        ...target,
        details: [],
        references: [...target.references],
      };
      for (const b of introBlocks) {
        appendDetailBlock(introStep, b);
      }
      target.details = [...introStep.details, ...existing];
      target.references = introStep.references;
      introBlocks = [];
    };

    for (const block of item.content || []) {
      if (block.type === 'header' && block.text) {
        currentHeader = stripInlineMarkdown(block.text);
        activeStep = null;
        introBlocks = [];
        continue;
      }

      if (block.type === 'checklist' && block.text) {
        const text = stripInlineMarkdown(block.text);
        if (!text) continue;
        const dedupKey = `${category.id}::${text}`;
        const existing = byDedupKey.get(dedupKey);
        if (existing) {
          activeStep = existing;
          emittedInItem = true;
          flushIntroInto(existing);
          continue;
        }
        const created: ExtractedChecklistStep = {
          id: `bc-${category.id}-${results.length + 1}`,
          title: text,
          section: currentHeader,
          category: category.name,
          categoryId: category.id,
          details: [],
          references: [],
          payloadCategory: category.payloadCategory || undefined,
        };
        flushIntroInto(created);
        byDedupKey.set(dedupKey, created);
        results.push(created);
        activeStep = created;
        emittedInItem = true;
      } else if (block.type === 'technique' && block.title) {
        const title = stripInlineMarkdown(block.title);
        const desc = block.description?.trim() || '';
        const label = desc ? `${title}: ${stripInlineMarkdown(desc)}` : title;
        if (!label) continue;
        const dedupKey = `${category.id}::${label}`;
        const existing = byDedupKey.get(dedupKey);
        if (existing) {
          activeStep = existing;
          emittedInItem = true;
          flushIntroInto(existing);
          continue;
        }
        const created: ExtractedChecklistStep = {
          id: `bc-${category.id}-${results.length + 1}`,
          title: label,
          section: currentHeader,
          category: category.name,
          categoryId: category.id,
          details: desc ? [{ type: 'text', text: desc }] : [],
          references: [],
          payloadCategory: category.payloadCategory || undefined,
        };
        flushIntroInto(created);
        byDedupKey.set(dedupKey, created);
        results.push(created);
        activeStep = created;
        emittedInItem = true;
      } else if (isDetailBlock(block)) {
        if (activeStep) {
          appendDetailBlock(activeStep, block);
        } else {
          introBlocks.push(block);
        }
      }
    }

    // If a subsection contained only rich reference/code/text blocks with no checklist marker,
    // preserve it as an overview item so no guidance from the extension is silently lost.
    if (!emittedInItem && introBlocks.length > 0) {
      const fallbackTitle = (item.name || currentHeader || category.name).trim();
      const dedupKey = `${category.id}::${fallbackTitle}`;
      if (!byDedupKey.has(dedupKey)) {
        const overview: ExtractedChecklistStep = {
          id: `bc-${category.id}-${results.length + 1}`,
          title: fallbackTitle,
          section: currentHeader,
          category: category.name,
          categoryId: category.id,
          details: [],
          references: [],
          payloadCategory: category.payloadCategory || undefined,
        };
        flushIntroInto(overview);
        if (overview.details.length > 0) {
          byDedupKey.set(dedupKey, overview);
          results.push(overview);
        }
      }
    }
  }

  return results;
}

export function extractTopPayloads(
  file: PayloadFileMeta,
  payloads: string[]
): { topPayloads: string[]; allPayloads: string[] } {
  const allPayloads = Array.isArray(payloads) ? payloads : [];
  if (!Array.isArray(file.top) || file.top.length === 0) {
    return { topPayloads: allPayloads.slice(0, 20), allPayloads };
  }
  const topPayloads: string[] = [];
  for (const idx of file.top) {
    if (typeof idx === 'number' && idx >= 0 && idx < allPayloads.length) {
      topPayloads.push(allPayloads[idx]);
    }
  }
  return {
    topPayloads: topPayloads.length > 0 ? topPayloads : allPayloads.slice(0, 20),
    allPayloads,
  };
}

export function getSuggestedSeverityForPayloadCategory(
  category: string
): 'Critical' | 'High' | 'Medium' | 'Low' {
  const lower = category.toLowerCase();
  if (
    lower.includes('sqli') ||
    lower.includes('command-injection') ||
    lower.includes('ssti') ||
    lower.includes('deserialization') ||
    lower.includes('xxe') ||
    lower.includes('ssrf') ||
    lower.includes('rce') ||
    lower.includes('file-upload')
  ) {
    return 'Critical';
  }
  if (
    lower.includes('xss') ||
    lower.includes('idor') ||
    lower.includes('403') ||
    lower.includes('jwt') ||
    lower.includes('oauth') ||
    lower.includes('saml') ||
    lower.includes('prototype') ||
    lower.includes('smuggling') ||
    lower.includes('lfi') ||
    lower.includes('path-traversal') ||
    lower.includes('nosql') ||
    lower.includes('graphql') ||
    lower.includes('race')
  ) {
    return 'High';
  }
  if (
    lower.includes('csrf') ||
    lower.includes('cors') ||
    lower.includes('open-redirect') ||
    lower.includes('crlf') ||
    lower.includes('host-header')
  ) {
    return 'Medium';
  }
  return 'Low';
}
