import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';

export type RewritePhase = 'request' | 'response';

export interface RewriteMatchers {
  methods?: string[];
  host?: string;
  urlRegex?: string;
  headerName?: string;
  headerValueRegex?: string;
  bodyRegex?: string;
  statusCodes?: string[];
}

export interface RewriteAction {
  type: 'set_header' | 'remove_header' | 'replace_body' | 'replace_url';
  key?: string;
  match?: string;
  value?: string;
}

export interface RewriteRule {
  id: string;
  name: string;
  enabled: boolean;
  phase: RewritePhase;
  priority: number;
  matchers: RewriteMatchers;
  actions: RewriteAction[];
  note?: string;
}

export const REWRITE_RULES_STORAGE_KEY = 'nexus_traffic_rewrite_rules_v1';

export function loadRewriteRules(projectId?: string): RewriteRule[] {
  const pid = projectId || getActiveProjectId();
  try {
    const raw =
      pid === getActiveProjectId()
        ? projectLocalStorage.getItem(REWRITE_RULES_STORAGE_KEY)
        : window.localStorage.getItem(`${REWRITE_RULES_STORAGE_KEY}__${pid}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RewriteRule[]) : [];
  } catch {
    return [];
  }
}

export function saveRewriteRules(rules: RewriteRule[], projectId?: string): void {
  const pid = projectId || getActiveProjectId();
  try {
    const json = JSON.stringify(rules);
    if (pid === getActiveProjectId()) {
      projectLocalStorage.setItem(REWRITE_RULES_STORAGE_KEY, json);
    } else {
      window.localStorage.setItem(`${REWRITE_RULES_STORAGE_KEY}__${pid}`, json);
    }
  } catch (err) {
    console.error('Failed to persist rewrite rules:', err);
  }
}

function safeRegex(pattern: string | undefined): RegExp | null {
  if (!pattern || !pattern.trim()) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function hostMatches(urlStr: string, pattern: string | undefined): boolean {
  if (!pattern || !pattern.trim()) return true;
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    const p = pattern.trim().toLowerCase();
    if (p.startsWith('*.')) {
      const root = p.slice(2);
      // Matches ARTEX spec: *.example.com matches subdomains only, not apex example.com
      return host.endsWith(`.${root}`);
    }
    return host === p;
  } catch {
    return false;
  }
}

function headerMatches(headers: Record<string, string>, name?: string, valRegex?: string): boolean {
  if (!name || !name.trim()) return true;
  const target = Object.entries(headers).find(([k]) => k.toLowerCase() === name.trim().toLowerCase());
  if (!target) return false;
  if (!valRegex || !valRegex.trim()) return true;
  const re = safeRegex(valRegex);
  return re ? re.test(target[1]) : false;
}

function statusMatches(status: number, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return true;
  const s = String(status);
  return patterns.some((p) => {
    const clean = p.trim().toLowerCase();
    if (/^\dxx$/.test(clean)) return s.startsWith(clean[0]);
    return s === clean;
  });
}

function matchCommonRequest(
  req: { url: string; method: string; headers: Record<string, string>; body?: string },
  matchers: RewriteMatchers,
  phase: RewritePhase
): boolean {
  if (matchers.methods && matchers.methods.length > 0) {
    if (!matchers.methods.some((m) => m.toLowerCase() === req.method.toLowerCase())) {
      return false;
    }
  }
  if (!hostMatches(req.url, matchers.host)) return false;
  if (matchers.urlRegex) {
    const re = safeRegex(matchers.urlRegex);
    if (!re) return false;
    try {
      const u = new URL(req.url);
      if (!re.test(`${u.pathname}${u.search}`)) return false;
    } catch {
      if (!re.test(req.url)) return false;
    }
  }
  if (phase === 'request') {
    if (!headerMatches(req.headers, matchers.headerName, matchers.headerValueRegex)) return false;
    if (matchers.bodyRegex) {
      const re = safeRegex(matchers.bodyRegex);
      if (!re || !re.test(req.body || '')) return false;
    }
  }
  return true;
}

/**
 * Applies enabled request-phase rewrite rules ascending by priority (fail-open).
 */
export function applyRequestRewriteRules(
  req: { url: string; method: string; headers: Record<string, string>; body?: string },
  rules: RewriteRule[]
): { url: string; method: string; headers: Record<string, string>; body?: string; appliedRules: string[] } {
  const ordered = rules
    .filter((r) => r.enabled && r.phase === 'request')
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  let url = req.url;
  const method = req.method;
  const headers: Record<string, string> = { ...req.headers };
  let body = req.body;
  const appliedRules: string[] = [];

  for (const rule of ordered) {
    try {
      if (!matchCommonRequest({ url, method, headers, body }, rule.matchers, 'request')) continue;
      let mutated = false;
      for (const action of rule.actions) {
        if (action.type === 'set_header' && action.key?.trim()) {
          const k = action.key.trim();
          const existingKey = Object.keys(headers).find((h) => h.toLowerCase() === k.toLowerCase());
          if (existingKey && existingKey !== k) delete headers[existingKey];
          headers[k] = action.value ?? '';
          mutated = true;
        } else if (action.type === 'remove_header' && action.key?.trim()) {
          const k = action.key.trim().toLowerCase();
          for (const h of Object.keys(headers)) {
            if (h.toLowerCase() === k) {
              delete headers[h];
              mutated = true;
            }
          }
        } else if (action.type === 'replace_body' && action.match) {
          const re = safeRegex(action.match);
          if (re && body !== undefined) {
            body = body.replace(re, action.value ?? '');
            mutated = true;
          }
        } else if (action.type === 'replace_url' && action.match) {
          const re = safeRegex(action.match);
          if (re) {
            url = url.replace(re, action.value ?? '');
            mutated = true;
          }
        }
      }
      if (mutated) appliedRules.push(rule.name);
    } catch {
      // Fail-open per ARTEX rewrite rule spec
    }
  }

  return { url, method, headers, body, appliedRules };
}

/**
 * Applies enabled response-phase rewrite rules ascending by priority (fail-open).
 */
export function applyResponseRewriteRules(
  resp: { status: number; headers: Record<string, string>; body: string },
  req: { url: string; method: string; headers: Record<string, string>; body?: string },
  rules: RewriteRule[]
): { status: number; headers: Record<string, string>; body: string; appliedRules: string[] } {
  const ordered = rules
    .filter((r) => r.enabled && r.phase === 'response')
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const status = resp.status;
  const headers: Record<string, string> = { ...resp.headers };
  let body = resp.body;
  const appliedRules: string[] = [];

  for (const rule of ordered) {
    try {
      if (!matchCommonRequest(req, rule.matchers, 'response')) continue;
      if (!statusMatches(status, rule.matchers.statusCodes)) continue;
      if (!headerMatches(headers, rule.matchers.headerName, rule.matchers.headerValueRegex)) continue;
      if (rule.matchers.bodyRegex) {
        const re = safeRegex(rule.matchers.bodyRegex);
        if (!re || !re.test(body)) continue;
      }

      let mutated = false;
      for (const action of rule.actions) {
        if (action.type === 'set_header' && action.key?.trim()) {
          headers[action.key.trim()] = action.value ?? '';
          mutated = true;
        } else if (action.type === 'remove_header' && action.key?.trim()) {
          const k = action.key.trim().toLowerCase();
          for (const h of Object.keys(headers)) {
            if (h.toLowerCase() === k) {
              delete headers[h];
              mutated = true;
            }
          }
        } else if (action.type === 'replace_body' && action.match) {
          const re = safeRegex(action.match);
          if (re) {
            body = body.replace(re, action.value ?? '');
            mutated = true;
          }
        }
      }
      if (mutated) appliedRules.push(rule.name);
    } catch {
      // Fail-open
    }
  }

  return { status, headers, body, appliedRules };
}
