import type { ScopeItem } from '../../types';

export type SmartScopeMode = 'auto' | 'in' | 'out';

export interface SmartScopeParseResult {
  items: ScopeItem[];
  inScopeCount: number;
  outOfScopeCount: number;
  rawLineCount: number;
}

const OUT_OF_SCOPE_HEADING_RX =
  /^\s*(?:[#>* -]+\s*)?(?:out[- ]of[- ]scope(?:\s+(?:targets?|assets?|domains?|urls?|vulnerabilities?))?|non[- ]qualifying(?:\s+(?:targets?|assets?|vulnerabilities?))?|excluded(?:\s+(?:targets?|assets?|domains?|scope))?|ineligible(?:\s+(?:targets?|assets?|domains?))?|targets?\s+out\s+of\s+scope)\s*:?\s*$/i;

const IN_SCOPE_HEADING_RX =
  /^\s*(?:[#>* -]+\s*)?(?:in[- ]scope(?:\s+(?:targets?|assets?|domains?|urls?))?|primary\s+targets?|secondary\s+targets?|eligible(?:\s+(?:targets?|assets?|scope))?|qualified\s+targets?|target\s+scope)\s*:?\s*$/i;

const TYPE_HINT_LABELS: Array<{ rx: RegExp; type: ScopeItem['type'] }> = [
  { rx: /^(?:website|web(?:\s+app(?:lication)?)?|wildcard|domain(?:\s+name)?)$/i, type: 'domain' },
  { rx: /^(?:api(?:\s+endpoint)?|rest(?:\s+api)?|graphql|source\s*code\s*\/\s*api)$/i, type: 'api' },
  {
    rx: /^(?:android(?:\s+app)?|ios(?:\s+app)?|mobile(?:\s+app)?|apk|ipa|binary|executable|downloadable|other(?:\s+mobile)?)$/i,
    type: 'mobile_app',
  },
  { rx: /^(?:cidr|ip(?:\s+address|\s+range)?|network|subnet)$/i, type: 'ip_range' },
  { rx: /^(?:cloud(?:\s+resource)?|aws|azure|gcp|s3|arn|infrastructure)$/i, type: 'cloud_resource' },
];

const UI_NOISE_EXACT = new Set([
  'primary targets',
  'secondary targets',
  'in scope',
  'out of scope',
  'payment reward chart',
  'reward chart',
  'name / location',
  'name/location',
  'asset name',
  'identifier',
  'type',
  'tags',
  'known issues',
  'bounty',
  'severity',
  'eligibility',
  'eligible',
  'ineligible',
  'bounty eligible',
  'excluded from bounty',
  'website testing',
  'api testing',
  'android testing',
  'ios testing',
  'mobile testing',
  'hardware testing',
  'source code',
  'show more',
  'view more',
  'load more',
  'other',
  'critical',
  'high',
  'medium',
  'low',
  'informational',
  'none',
]);

const CODE_OR_FILE_EXTENSIONS = new Set([
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'less',
  'html',
  'htm',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'xml',
  'md',
  'txt',
  'csv',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'pdf',
  'zip',
  'tar',
  'gz',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'php',
  'asp',
  'aspx',
  'jsp',
  'exe',
  'dll',
  'so',
  'dylib',
  'lock',
  'map',
]);

function isUiNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (UI_NOISE_EXACT.has(lower)) return true;
  // Reward tiers like P1..P5, $5000 - $7500, Up to $10,000, +1, 183, percentages
  if (/^p[1-5](?:\s*[-–:]\s*(?:critical|high|medium|low|informational))?$/i.test(trimmed)) return true;
  if (/^(?:up\s+to\s+)?\$[\d,]+(?:\s*[–\-—~to]+\s*\$?[\d,]+)?$/i.test(trimmed)) return true;
  if (/^[+-]?\d+(?:\.\d+)?%?$/.test(trimmed)) return true;
  if (/^\d+\s+(?:known\s+issues?|reports?|submissions?)$/i.test(trimmed)) return true;
  if (/^(?:max\s+severity|min\s+bounty|updated|added)\b/i.test(trimmed)) return true;
  if (/^(?:yes|no|n\/a|tbd)$/i.test(trimmed)) return true;
  return false;
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function isValidCidr(candidate: string): boolean {
  const [ip, bitsRaw] = candidate.split('/');
  if (!bitsRaw || !isValidIpv4(ip)) return false;
  if (!/^\d{1,2}$/.test(bitsRaw)) return false;
  const bits = Number(bitsRaw);
  return bits >= 0 && bits <= 32;
}

function normalizeUrlHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 's3:') {
      return null;
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isLikelyDomainOrWildcard(token: string, allowReverseDnsAppId: boolean): boolean {
  const cleaned = token
    .trim()
    .replace(/^[(!\s]+/, '')
    .replace(/[),.;:!?\]]+$/, '');

  if (!cleaned || cleaned.length > 253) return false;
  if (/\s/.test(cleaned)) return false;
  // Version numbers like v1.2.3 or 1.2.3.4 without CIDR are handled separately
  if (/^v?\d+(?:\.\d+)+$/i.test(cleaned)) return false;
  if (isValidIpv4(cleaned)) return false;

  const isWildcard = cleaned.startsWith('*.');
  const hostBody = isWildcard ? cleaned.slice(2) : cleaned;
  if (!hostBody || !hostBody.includes('.')) return false;

  const labels = hostBody.split('.');
  if (labels.length < 2) return false;

  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (label === '*' && isWildcard) continue;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label) && label !== '*') {
      return false;
    }
  }

  const lastLabel = labels[labels.length - 1].toLowerCase();
  if (!/^[a-z]{2,24}$/.test(lastLabel)) return false;

  // Avoid turning Node.js / Next.js / style.css / app.py into domains when un-prefixed
  if (!isWildcard && CODE_OR_FILE_EXTENSIONS.has(lastLabel)) {
    return false;
  }

  // Avoid matching reverse-DNS app IDs (com.company.app) as domains unless mobile context
  const firstLabel = labels[0].toLowerCase();
  const knownReverseDnsRoots = new Set(['com', 'org', 'net', 'io', 'co']);
  if (!isWildcard && labels.length >= 3 && knownReverseDnsRoots.has(firstLabel)) {
    return allowReverseDnsAppId;
  }

  return true;
}

interface ExtractedCandidate {
  target: string;
  type: ScopeItem['type'];
  explicitInScope?: boolean;
}

function classifyCandidate(
  rawTarget: string,
  typeHint: ScopeItem['type'] | null
): { target: string; type: ScopeItem['type'] } {
  const trimmed = rawTarget.trim().replace(/[),.;]+$/, '');

  if (/^arn:aws:/i.test(trimmed) || /^s3:\/\//i.test(trimmed)) {
    return { target: trimmed, type: 'cloud_resource' };
  }

  if (isValidCidr(trimmed) || isValidIpv4(trimmed)) {
    return { target: trimmed, type: 'ip_range' };
  }

  if (trimmed.startsWith('/')) {
    return { target: trimmed, type: 'api' };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const lowerUrl = trimmed.toLowerCase();
      if (
        typeHint === 'mobile_app' ||
        parsed.hostname === 'play.google.com' ||
        parsed.hostname === 'apps.apple.com' ||
        parsed.hostname === 'itunes.apple.com'
      ) {
        return { target: trimmed, type: 'mobile_app' };
      }
      if (
        typeHint === 'cloud_resource' ||
        /\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(parsed.hostname)
      ) {
        return { target: trimmed, type: 'cloud_resource' };
      }
      const hasNonTrivialPath = parsed.pathname && parsed.pathname !== '/' && parsed.pathname.length > 1;
      if (typeHint === 'api' || hasNonTrivialPath || parsed.hostname.startsWith('api.')) {
        return {
          target: hasNonTrivialPath ? `${parsed.origin}${parsed.pathname}${parsed.search}` : parsed.hostname.toLowerCase(),
          type: typeHint === 'api' || lowerUrl.includes('/api') || lowerUrl.includes('graphql') || parsed.hostname.startsWith('api.')
            ? 'api'
            : 'domain',
        };
      }
      return { target: parsed.hostname.toLowerCase(), type: typeHint || 'domain' };
    } catch {
      return { target: trimmed, type: typeHint || 'domain' };
    }
  }

  const lower = trimmed.toLowerCase();
  if (
    typeHint === 'mobile_app' ||
    /^(?:com|org|net|io)\.[a-z0-9_-]+\.[a-z0-9_.-]+$/i.test(lower)
  ) {
    return { target: trimmed, type: 'mobile_app' };
  }

  if (
    typeHint === 'cloud_resource' ||
    /\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(lower) ||
    lower.endsWith('.azurewebsites.net') ||
    lower.endsWith('.appspot.com')
  ) {
    return { target: lower, type: 'cloud_resource' };
  }

  if (
    typeHint === 'api' ||
    lower.includes('/api') ||
    lower.includes('graphql') ||
    lower.startsWith('api.')
  ) {
    return { target: lower, type: 'api' };
  }

  return { target: lower, type: typeHint || 'domain' };
}

function extractTargetsFromLine(
  rawLine: string,
  typeHint: ScopeItem['type'] | null
): ExtractedCandidate[] {
  const candidates: ExtractedCandidate[] = [];
  const seenLocal = new Set<string>();
  const suppressedHosts = new Set<string>();

  let line = rawLine.trim();
  if (!line) return candidates;

  // Check inline per-line scope overrides
  let inlineOverride: boolean | undefined;
  if (/\((?:out[- ]of[- ]scope|excluded|ineligible)\)|\[(?:out[- ]of[- ]scope|excluded)\]/i.test(line)) {
    inlineOverride = false;
  } else if (/\((?:in[- ]scope|eligible)\)|\[(?:in[- ]scope)\]/i.test(line)) {
    inlineOverride = true;
  }
  if (/^!\s*[a-z0-9*./:_-]+/i.test(line)) {
    inlineOverride = false;
    line = line.replace(/^!\s*/, '');
  }

  const pushCandidate = (targetStr: string, explicitType?: ScopeItem['type']) => {
    const classified = classifyCandidate(targetStr, explicitType || typeHint);
    const key = classified.target.toLowerCase();
    if (!key || seenLocal.has(key)) return;
    seenLocal.add(key);
    candidates.push({
      target: classified.target,
      type: explicitType || classified.type,
      explicitInScope: inlineOverride,
    });
  };

  // 1. Parse Markdown links like [*.linktr.ee](https://linktr.ee)https://linktr.ee
  const mdLinkRx = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
  let workingLine = line;
  const mdMatches = Array.from(line.matchAll(mdLinkRx));
  for (const m of mdMatches) {
    const label = m[1].trim();
    const href = m[2].trim();
    const hrefHost = normalizeUrlHost(href);
    const cleanLabel = label.replace(/^https?:\/\//i, '').replace(/\/+$/, '');

    const labelIsTarget =
      isValidCidr(label) ||
      isValidIpv4(label) ||
      /^arn:aws:/i.test(label) ||
      /^https?:\/\//i.test(label) ||
      label.startsWith('/') ||
      isLikelyDomainOrWildcard(label, typeHint === 'mobile_app') ||
      (hrefHost !== null && cleanLabel.toLowerCase().includes(hrefHost));

    if (labelIsTarget) {
      pushCandidate(label);
      if (hrefHost) {
        suppressedHosts.add(hrefHost);
        suppressedHosts.add(href.toLowerCase().replace(/\/+$/, ''));
      }
    } else {
      pushCandidate(href);
    }
  }
  workingLine = workingLine.replace(mdLinkRx, ' ');

  // 2. AWS ARNs / S3 URIs
  const arnRx = /\b(?:arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d*:[^\s,;]+|s3:\/\/[a-z0-9._-]+)/gi;
  for (const m of workingLine.matchAll(arnRx)) {
    pushCandidate(m[0], 'cloud_resource');
  }
  workingLine = workingLine.replace(arnRx, ' ');

  // 3. Explicit URLs (http/https)
  const urlRx = /https?:\/\/[^\s"'<>\]()]+/gi;
  for (const m of workingLine.matchAll(urlRx)) {
    const rawUrl = m[0].replace(/[),.;!?]+$/, '');
    const normalizedUrl = rawUrl.toLowerCase().replace(/\/+$/, '');
    const host = normalizeUrlHost(rawUrl);
    if (
      suppressedHosts.has(normalizedUrl) ||
      (host && suppressedHosts.has(host) && normalizedUrl === `https://${host}`) ||
      (host && suppressedHosts.has(host) && normalizedUrl === `http://${host}`)
    ) {
      continue;
    }
    let pathIsEmpty = false;
    try {
      pathIsEmpty = new URL(rawUrl).pathname.replace(/\//g, '') === '';
    } catch {
      pathIsEmpty = false;
    }
    if (host && suppressedHosts.has(host) && pathIsEmpty) {
      continue;
    }
    pushCandidate(rawUrl);
  }
  workingLine = workingLine.replace(urlRx, ' ');

  // 4. CIDR ranges and IPv4 addresses
  const cidrOrIpRx = /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g;
  for (const m of workingLine.matchAll(cidrOrIpRx)) {
    const tok = m[0];
    if (isValidCidr(tok) || isValidIpv4(tok)) {
      pushCandidate(tok, 'ip_range');
    }
  }
  workingLine = workingLine.replace(cidrOrIpRx, ' ');

  // 5. Wildcard domains, subdomains, or API paths (delimited by whitespace/commas/pipes)
  const splitTokens = workingLine
    .split(/[\s,|;]+/)
    .map((t) =>
      t
        .replace(/^\*{2,}|[*_`]+$/g, '')
        .replace(/^[-•\u2022]+(?=[a-z0-9/*])/i, '')
    )
    .filter(Boolean);

  for (const rawTok of splitTokens) {
    const cleaned = rawTok.trim().replace(/^["'`(<[]+|[)"'`>\],;!?]+$/g, '');
    if (!cleaned) continue;

    // Relative API endpoints like /api/v2/* or /graphql
    if (/^\/(?:api|v\d+|graphql|rest|oauth|auth|admin)[a-z0-9/_*.-]*$/i.test(cleaned)) {
      pushCandidate(cleaned, 'api');
      continue;
    }

    // Check wildcards or bare hostnames (optionally with :port or /path)
    const hostOnly = cleaned.split('/')[0].split(':')[0];
    if (isLikelyDomainOrWildcard(hostOnly, typeHint === 'mobile_app')) {
      if (suppressedHosts.has(hostOnly.toLowerCase()) && cleaned === hostOnly) {
        continue;
      }
      const hasApiPath = cleaned.includes('/') && !cleaned.endsWith('/');
      pushCandidate(hasApiPath ? cleaned : hostOnly);
    }
  }

  return candidates;
}

function isEligibleTechTagLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 36 || trimmed.length < 2) return false;
  if (isUiNoiseLine(trimmed)) return false;
  // Exclude prose sentences or headings
  if (trimmed.split(/\s+/).length > 4) return false;
  if (/[.!?:]$/.test(trimmed)) return false;
  if (/^[•\-*]/.test(trimmed)) return false;
  // Must start with alphanumeric (covers "Amazon S3", "Ruby", "C#", "Next.js", "Gatsby", "Varnish")
  return /^[a-z0-9][a-z0-9 .+#/-]*$/i.test(trimmed);
}

/**
 * Parses messy multi-line copied scope dumps (Bugcrowd, HackerOne, Intigriti,
 * Markdown tables, mixed URLs/CIDRs/wildcards) into structured ScopeItem entries
 * with automatic In-Scope / Out-of-Scope section tracking and tech-stack extraction.
 */
export function parseSmartScopeText(
  rawText: string,
  options: { mode?: SmartScopeMode } = {}
): SmartScopeParseResult {
  const mode: SmartScopeMode = options.mode || 'auto';
  const lines = rawText.split(/\r?\n/);

  let sectionInScope = true;
  let activeTypeHint: ScopeItem['type'] | null = null;
  const itemMap = new Map<string, ScopeItem>();
  let lastAddedKey: string | null = null;
  let tagsCollectedSinceTarget = 0;

  lines.forEach((rawLine, lineIdx) => {
    const line = rawLine.trim();
    if (!line) return;

    // 1. Section headers (In-Scope / Out-of-Scope)
    if (OUT_OF_SCOPE_HEADING_RX.test(line)) {
      sectionInScope = false;
      activeTypeHint = null;
      lastAddedKey = null;
      return;
    }
    if (IN_SCOPE_HEADING_RX.test(line)) {
      sectionInScope = true;
      activeTypeHint = null;
      lastAddedKey = null;
      return;
    }

    // 2. Type hint badges ("website", "api", "android", "ios", "cidr", etc.)
    const hintMatch = TYPE_HINT_LABELS.find((h) => h.rx.test(line));
    if (hintMatch) {
      activeTypeHint = hintMatch.type;
      lastAddedKey = null;
      tagsCollectedSinceTarget = 0;
      return;
    }

    // 3. Extract target candidates from line
    const candidates = extractTargetsFromLine(line, activeTypeHint);
    if (candidates.length > 0) {
      candidates.forEach((cand, idx) => {
        const key = cand.target.toLowerCase();
        const effectiveInScope =
          mode === 'in'
            ? true
            : mode === 'out'
              ? false
              : cand.explicitInScope !== undefined
                ? cand.explicitInScope
                : sectionInScope;

        const existing = itemMap.get(key);
        if (existing) {
          // Out-of-scope explicit rule wins if duplicate found inside out-of-scope section
          if (cand.explicitInScope === false || !effectiveInScope) {
            existing.inScope = effectiveInScope;
          }
          lastAddedKey = key;
        } else {
          const item: ScopeItem = {
            id: `scope-paste-${Date.now()}-${lineIdx}-${idx}`,
            target: cand.target,
            type: cand.type,
            inScope: effectiveInScope,
            techStack: [],
            notes: effectiveInScope
              ? 'Imported via Smart Scope Paste'
              : 'Excluded / Out-of-Scope via Smart Scope Paste',
            status: 'untested',
          };
          itemMap.set(key, item);
          lastAddedKey = key;
        }
      });
      tagsCollectedSinceTarget = 0;
      activeTypeHint = null;
      return;
    }

    // 4. Skip UI chrome / bounty numbers / column labels
    if (isUiNoiseLine(line)) {
      return;
    }

    // 5. Attach short tech stack tag lines immediately following a parsed target
    if (lastAddedKey && tagsCollectedSinceTarget < 6 && isEligibleTechTagLine(line)) {
      const targetItem = itemMap.get(lastAddedKey);
      if (targetItem) {
        const stack = targetItem.techStack || [];
        if (!stack.some((t) => t.toLowerCase() === line.toLowerCase())) {
          targetItem.techStack = [...stack, line];
        }
        tagsCollectedSinceTarget += 1;
      }
    }
  });

  const items = Array.from(itemMap.values());
  const inScopeCount = items.filter((i) => i.inScope).length;
  const outOfScopeCount = items.length - inScopeCount;

  return {
    items,
    inScopeCount,
    outOfScopeCount,
    rawLineCount: lines.length,
  };
}
