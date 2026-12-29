import type { ReconAsset, ScopeItem } from '../../types';

export interface TechChecklistRecommendation {
  categoryId: string;
  label: string;
  matchedTech: string[];
  reason: string;
}

interface TechRule {
  pattern: RegExp;
  categoryId: string;
  label: string;
  reason: string;
}

const TECH_RULES: TechRule[] = [
  {
    pattern: /\bgraphql\b/i,
    categoryId: 'graphql',
    label: 'GraphQL',
    reason: 'Check introspection, batching, nested query DoS, and field-level auth.',
  },
  {
    pattern: /\bjwt\b|\bjose\b|\bauth0\b|\bokta\b/i,
    categoryId: 'jwt-testing',
    label: 'JWT / Token Auth',
    reason: 'Test alg:none, weak HS256 secrets, kid/jku spoofing, and expiry bypass.',
  },
  {
    pattern: /\boauth\b|\boidc\b|\bopenid\b|\bsso\b/i,
    categoryId: 'oauth-vulnerabilities',
    label: 'OAuth / OIDC',
    reason: 'Check redirect_uri validation, missing state (CSRF), and PKCE downgrade.',
  },
  {
    pattern: /\bsaml\b/i,
    categoryId: 'saml-sso',
    label: 'SAML SSO',
    reason: 'Audit XML signature wrapping, XXE, and assertion replay.',
  },
  {
    pattern: /\baws\b|\bs3\b|\bamazon\b|\bcloudfront\b|\bcloud\b|\bazure\b|\bgcp\b/i,
    categoryId: 'ssrf',
    label: 'Cloud / SSRF',
    reason: 'Test metadata endpoints, presigned URLs, and bucket ACL misconfigs.',
  },
  {
    pattern: /\bnext\.?js\b|\bgatsby\b|\breact\b|\bvue\b|\bangular\b|\bnode\b|\bexpress\b|\bjavascript\b/i,
    categoryId: 'prototype-pollution',
    label: 'JS / Node / SPA',
    reason: 'Check DOM XSS, prototype pollution, source maps, and SSRF in SSR routes.',
  },
  {
    pattern: /\bruby\b|\brails\b/i,
    categoryId: 'mass-assignment',
    label: 'Ruby / Rails',
    reason: 'Test mass assignment, ERB SSTI, and YAML deserialization.',
  },
  {
    pattern: /\bwordpress\b|\bwp-content\b/i,
    categoryId: 'sensitive-endpoints',
    label: 'WordPress',
    reason: 'Check xmlrpc.php, exposed REST users, plugins, and backup archives.',
  },
  {
    pattern: /\bphp\b|\blaravel\b|\bsymfony\b/i,
    categoryId: 'lfi',
    label: 'PHP / LFI',
    reason: 'Check file inclusion, type juggling, and unsafe unserialize paths.',
  },
  {
    pattern: /\bjava\b|\bspring\b|\btomcat\b|\bstruts\b/i,
    categoryId: 'deserialization',
    label: 'Java / Spring',
    reason: 'Audit actuator endpoints, SpEL SSTI, and deserialization gadgets.',
  },
  {
    pattern: /\bpython\b|\bdjango\b|\bflask\b|\bjinja\b|\bfastapi\b/i,
    categoryId: 'ssti',
    label: 'Python / SSTI',
    reason: 'Test template injection, debug consoles, and pickle deserialization.',
  },
  {
    pattern: /\bmongo\b|\bnosql\b|\bcouchdb\b/i,
    categoryId: 'nosql-injection',
    label: 'NoSQL',
    reason: 'Test $ne / $gt / $regex operator injection and JSON body coercion.',
  },
  {
    pattern: /\bpostgres\b|\bmysql\b|\bmssql\b|\bsqlite\b|\boracle\b|\bsql\b/i,
    categoryId: 'sql-injection',
    label: 'SQL Database',
    reason: 'Evaluate query, filter, sort, and JSON parameters for SQLi.',
  },
  {
    pattern: /\bapi\b|\brest\b|\bswagger\b|\bopenapi\b/i,
    categoryId: 'idor-vulnerability',
    label: 'REST API / IDOR',
    reason: 'Compare object IDs across Account A, Account B, and Unauthenticated.',
  },
  {
    pattern: /\bvarnish\b|\bnginx\b|\bcloudflare\b|\bfastly\b|\bakamai\b|\bcdn\b/i,
    categoryId: 'http-smuggling',
    label: 'Reverse Proxy / CDN',
    reason: 'Test cache poisoning, web cache deception, and HTTP request smuggling.',
  },
  {
    pattern: /\bwebsocket\b|\bsocket\.io\b|\bwss?\b/i,
    categoryId: 'websocket',
    label: 'WebSocket',
    reason: 'Check CSWSH Origin validation, authz on messages, and XSS sinks.',
  },
  {
    pattern: /\bllm\b|\bopenai\b|\bgemini\b|\banthropic\b|\bai\b/i,
    categoryId: 'ai-llm-security',
    label: 'AI / LLM',
    reason: 'Test indirect prompt injection, tool abuse, and data exfiltration.',
  },
];

/**
 * Deterministically maps discovered scope/recon technologies to prioritized
 * BountyChecklist technique categories.
 */
export function buildTechChecklistRecommendations(
  scopeItems: ScopeItem[],
  reconAssets: ReconAsset[]
): TechChecklistRecommendation[] {
  const tokenSet = new Set<string>();
  for (const s of scopeItems) {
    if (!s.inScope) continue;
    for (const t of s.techStack || []) {
      const clean = t.trim();
      if (clean) tokenSet.add(clean);
    }
    if (s.type === 'api') tokenSet.add('API');
    if (s.type === 'cloud_resource') tokenSet.add('Cloud');
  }
  for (const a of reconAssets) {
    for (const t of a.technologies || []) {
      const clean = t.trim();
      if (clean) tokenSet.add(clean);
    }
    if (a.webserver?.trim()) tokenSet.add(a.webserver.trim());
    if (/graphql/i.test(a.url)) tokenSet.add('GraphQL');
    if (/swagger|openapi/i.test(a.url)) tokenSet.add('OpenAPI');
    if (/wp-content|wp-json/i.test(a.url)) tokenSet.add('WordPress');
  }

  const tokens = Array.from(tokenSet);
  if (tokens.length === 0) return [];

  const recs: TechChecklistRecommendation[] = [];
  for (const rule of TECH_RULES) {
    const matched = tokens.filter((tok) => rule.pattern.test(tok));
    if (matched.length > 0) {
      recs.push({
        categoryId: rule.categoryId,
        label: rule.label,
        matchedTech: matched.slice(0, 4),
        reason: rule.reason,
      });
    }
  }
  return recs;
}
