import {
  applyPayloadTransform,
  type PayloadTransformMode,
} from '../../services/bounty/BountyDataService';

export const MAX_FUZZ_BATCH = 50;
export const FUZZ_MARKER_RE = /§([^§]*)§/;

export type AuthDiffVerdict =
  | 'baseline'
  | 'potential_bola'
  | 'missing_auth'
  | 'blocked_properly'
  | 'different_response'
  | 'policy_blocked'
  | 'error';

export interface AuthDiffSlotResult {
  roleKey: 'accountA' | 'accountB' | 'admin' | 'unauth';
  label: string;
  allowed: boolean;
  status: number;
  statusText: string;
  sizeBytes: number;
  timeMs: number;
  body: string;
  responseHash?: string;
  error?: string;
  similarityToA?: number;
  jsonKeysOverlap?: number;
  jsonKeysTotalA?: number;
  verdict: AuthDiffVerdict;
  reason: string;
}

export interface FuzzResultRow {
  id: string;
  payload: string;
  transformed: string;
  allowed: boolean;
  status: number;
  statusText: string;
  sizeBytes: number;
  sizeDelta: number;
  timeMs: number;
  signals: string[];
  body: string;
  headers: Record<string, string>;
  responseHash?: string;
  requestRaw: string;
  error?: string;
}

export function extractJsonTopLevelKeys(body: string): string[] {
  const trimmed = (body || '').trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const first = parsed[0];
      if (first && typeof first === 'object' && !Array.isArray(first)) {
        return Object.keys(first as Record<string, unknown>).sort();
      }
      return [];
    }
    if (parsed && typeof parsed === 'object') {
      return Object.keys(parsed as Record<string, unknown>).sort();
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Fast normalized similarity ratio in [0, 1] comparing two HTTP response bodies.
 */
export function computeBodySimilarity(bodyA: string, bodyB: string): number {
  const a = (bodyA || '').trim();
  const b = (bodyB || '').trim();
  if (a === b) return 1;
  if (!a || !b) return 0;

  const tokensA = new Set(a.split(/\s+/).filter(Boolean).slice(0, 400));
  const tokensB = new Set(b.split(/\s+/).filter(Boolean).slice(0, 400));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap += 1;
  }
  const jaccard = overlap / (tokensA.size + tokensB.size - overlap);
  const lengthRatio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
  return Math.round((jaccard * 0.7 + lengthRatio * 0.3) * 100) / 100;
}

export function evaluateAuthDiffSlot(
  baseline: Pick<AuthDiffSlotResult, 'status' | 'body' | 'allowed'>,
  candidate: Omit<
    AuthDiffSlotResult,
    'verdict' | 'reason' | 'similarityToA' | 'jsonKeysOverlap' | 'jsonKeysTotalA'
  >
): AuthDiffSlotResult {
  if (!candidate.allowed) {
    return {
      ...candidate,
      verdict: 'policy_blocked',
      reason: candidate.error || 'Blocked by Execution Policy Guard',
    };
  }
  if (candidate.status === 0) {
    return {
      ...candidate,
      verdict: 'error',
      reason: candidate.error || 'Request failed or blocked by CORS/network',
    };
  }

  const keysA = extractJsonTopLevelKeys(baseline.body);
  const keysC = extractJsonTopLevelKeys(candidate.body);
  const keyOverlap =
    keysA.length > 0 && keysC.length > 0
      ? keysA.filter((k) => keysC.includes(k)).length
      : undefined;
  const similarity = computeBodySimilarity(baseline.body, candidate.body);

  const isAuthRejected = [401, 403, 404].includes(candidate.status);
  const baselineOk = baseline.allowed && baseline.status >= 200 && baseline.status < 300;
  const candidateOk = candidate.status >= 200 && candidate.status < 300;

  if (isAuthRejected) {
    return {
      ...candidate,
      similarityToA: similarity,
      jsonKeysOverlap: keyOverlap,
      jsonKeysTotalA: keysA.length || undefined,
      verdict: 'blocked_properly',
      reason: `Properly denied with HTTP ${candidate.status}`,
    };
  }

  if (baselineOk && candidateOk && (similarity >= 0.78 || (keyOverlap !== undefined && keysA.length > 0 && keyOverlap / keysA.length >= 0.8))) {
    const isUnauth = candidate.roleKey === 'unauth';
    return {
      ...candidate,
      similarityToA: similarity,
      jsonKeysOverlap: keyOverlap,
      jsonKeysTotalA: keysA.length || undefined,
      verdict: isUnauth ? 'missing_auth' : 'potential_bola',
      reason: isUnauth
        ? `Unauthenticated returned HTTP ${candidate.status} (${Math.round(similarity * 100)}% similar to Account A)`
        : `${candidate.label} returned HTTP ${candidate.status} (${Math.round(similarity * 100)}% similar to Account A)`,
    };
  }

  return {
    ...candidate,
    similarityToA: similarity,
    jsonKeysOverlap: keyOverlap,
    jsonKeysTotalA: keysA.length || undefined,
    verdict: 'different_response',
    reason: `Different response (${candidate.status}, ${Math.round(similarity * 100)}% similarity vs Account A)`,
  };
}

export function hasFuzzMarker(rawText: string): boolean {
  return FUZZ_MARKER_RE.test(rawText);
}

/**
 * Inserts a §marker§ into the first query parameter or appends `?fuzz=§test§` if none exist.
 */
export function ensureFuzzMarker(rawText: string): string {
  if (hasFuzzMarker(rawText)) return rawText;
  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const firstLine = lines[0] || 'GET / HTTP/1.1';
  const parts = firstLine.trim().split(/\s+/);
  if (parts.length >= 2) {
    const targetPath = parts[1];
    const qIdx = targetPath.indexOf('?');
    if (qIdx >= 0) {
      const base = targetPath.slice(0, qIdx);
      const qs = targetPath.slice(qIdx + 1);
      const eqIdx = qs.indexOf('=');
      if (eqIdx >= 0) {
        const ampIdx = qs.indexOf('&', eqIdx);
        const paramName = qs.slice(0, eqIdx);
        const paramVal = ampIdx >= 0 ? qs.slice(eqIdx + 1, ampIdx) : qs.slice(eqIdx + 1);
        const rest = ampIdx >= 0 ? qs.slice(ampIdx) : '';
        parts[1] = `${base}?${paramName}=§${paramVal}§${rest}`;
      } else {
        parts[1] = `${targetPath}&fuzz=§test§`;
      }
    } else {
      parts[1] = `${targetPath}?fuzz=§test§`;
    }
    lines[0] = parts.join(' ');
    return lines.join('\n');
  }
  return `${normalized}\n`;
}

/**
 * Injects a payload into a raw HTTP request:
 * 1. Replaces every `§...§` marker if present.
 * 2. Otherwise replaces the first query parameter value.
 * 3. Otherwise appends `?payload=<value>`.
 */
export function injectPayloadIntoRawHttp(
  rawText: string,
  payload: string,
  transform: PayloadTransformMode = 'raw'
): { rawHttp: string; transformed: string; injectedVia: 'marker' | 'query_param' | 'appended' } {
  const transformed = applyPayloadTransform(payload, transform);
  if (hasFuzzMarker(rawText)) {
    return {
      rawHttp: rawText.replace(/§[^§]*§/g, () => transformed),
      transformed,
      injectedVia: 'marker',
    };
  }

  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const firstLine = lines[0] || 'GET / HTTP/1.1';
  const parts = firstLine.trim().split(/\s+/);
  if (parts.length >= 2) {
    const targetPath = parts[1];
    const qIdx = targetPath.indexOf('?');
    if (qIdx >= 0) {
      const base = targetPath.slice(0, qIdx);
      const qs = targetPath.slice(qIdx + 1);
      const eqIdx = qs.indexOf('=');
      if (eqIdx >= 0) {
        const ampIdx = qs.indexOf('&', eqIdx);
        const paramName = qs.slice(0, eqIdx);
        const rest = ampIdx >= 0 ? qs.slice(ampIdx) : '';
        parts[1] = `${base}?${paramName}=${transformed}${rest}`;
        lines[0] = parts.join(' ');
        return { rawHttp: lines.join('\n'), transformed, injectedVia: 'query_param' };
      }
    }
    const sep = targetPath.includes('?') ? '&' : '?';
    parts[1] = `${targetPath}${sep}payload=${transform === 'raw' ? encodeURIComponent(payload) : transformed}`;
    lines[0] = parts.join(' ');
    return { rawHttp: lines.join('\n'), transformed, injectedVia: 'appended' };
  }

  return { rawHttp: normalized, transformed, injectedVia: 'appended' };
}

export function clampFuzzBatch(payloads: string[], requestedSize: number): string[] {
  const limit = Math.max(1, Math.min(MAX_FUZZ_BATCH, requestedSize));
  return payloads
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .slice(0, limit);
}

const SQL_ERROR_RE =
  /SQL syntax|mysql_fetch|ORA-\d{5}|PG::SyntaxError|PSQLException|SQLiteException|Unclosed quotation mark|Microsoft OLE DB Provider|syntax error at or near/i;
const STACK_TRACE_RE =
  /Traceback \(most recent call last\)|at [A-Za-z0-9_$.]+\([A-Za-z0-9_.-]+:\d+:\d+\)|Fatal error:|Undefined index:|NullPointerException|ReferenceError:|SyntaxError:/i;

export function detectFuzzSignals(params: {
  payload: string;
  transformed: string;
  status: number;
  sizeBytes: number;
  timeMs: number;
  body: string;
  baselineStatus?: number;
  baselineSizeBytes?: number;
  baselineTimeMs?: number;
}): string[] {
  const signals: string[] = [];
  const body = params.body || '';

  if (params.payload.length >= 3 && (body.includes(params.payload) || (params.transformed.length >= 3 && body.includes(params.transformed)))) {
    signals.push('REFLECTED');
  }
  if (SQL_ERROR_RE.test(body)) {
    signals.push('SQL_ERR');
  }
  if (STACK_TRACE_RE.test(body)) {
    signals.push('STACK_TRACE');
  }
  if (params.baselineStatus !== undefined && params.baselineStatus > 0 && params.status !== params.baselineStatus) {
    signals.push('STATUS_DIFF');
  }
  if (
    params.baselineSizeBytes !== undefined &&
    params.baselineSizeBytes > 0 &&
    Math.abs(params.sizeBytes - params.baselineSizeBytes) >= Math.max(120, params.baselineSizeBytes * 0.25)
  ) {
    signals.push('SIZE_DELTA');
  }
  if (params.baselineTimeMs !== undefined && params.timeMs >= params.baselineTimeMs + 1500) {
    signals.push('SLOW');
  }
  return signals;
}

export const QUICK_FUZZ_PRESETS: Record<string, { label: string; payloads: string[] }> = {
  sqli: {
    label: 'SQL Injection (Quick 6)',
    payloads: [
      "' OR '1'='1' -- -",
      "admin' --",
      "1' UNION SELECT null,version(),user()--",
      "1' AND '1'='2",
      "'; SELECT pg_sleep(3)--",
      '" OR ""="',
    ],
  },
  xss: {
    label: 'XSS Reflection (Quick 5)',
    payloads: [
      '"><script>alert(origin)</script>',
      '"><img src=x onerror=alert(1)>',
      "'-alert(1)-'",
      '<svg/onload=alert(1)>',
      'bodkin-xss-probe-91827',
    ],
  },
  ssrf: {
    label: 'SSRF & Cloud Metadata (Quick 5)',
    payloads: [
      'http://169.254.169.254/latest/meta-data/',
      'http://2852039166/',
      'http://0xa9.0xfe.0xa9.0xfe/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://127.0.0.1:80/',
    ],
  },
  traversal: {
    label: 'Path Traversal / LFI (Quick 5)',
    payloads: [
      '../../../../etc/passwd',
      '..\\..\\..\\..\\windows\\win.ini',
      '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '....//....//etc/passwd',
      '/etc/passwd',
    ],
  },
};
