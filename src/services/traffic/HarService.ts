import type { StorageHttpExchange } from '../../core/storage/schema';
import { redactSensitiveContextText } from '../../lib/security/securityFocusStore';
import type { ReconAsset, ScopeItem } from '../../types';

const MAX_CAPTURE_BODY_BYTES = 256 * 1024; // 256 KiB cap matching ADR-010

const BINARY_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'font/', 'application/octet-stream'];

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
]);

function isBinaryMime(mimeType?: string): boolean {
  if (!mimeType) return false;
  const lower = mimeType.toLowerCase();
  return BINARY_MIME_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function maskHeaderIfSensitive(name: string, value: string, mask: boolean): string {
  if (!mask) return value;
  if (SENSITIVE_HEADER_NAMES.has(name.toLowerCase().trim())) {
    return '[REDACTED]';
  }
  return redactSensitiveContextText(value);
}

interface RawHarHeader {
  name?: string;
  value?: string;
}

interface RawHarEntry {
  startedDateTime?: string;
  time?: number;
  request?: {
    method?: string;
    url?: string;
    httpVersion?: string;
    headers?: RawHarHeader[];
    postData?: {
      mimeType?: string;
      text?: string;
    };
  };
  response?: {
    status?: number;
    statusText?: string;
    headers?: RawHarHeader[];
    content?: {
      mimeType?: string;
      text?: string;
    };
  };
}

export interface HarImportResult {
  exchanges: StorageHttpExchange[];
  rawRequests: string[];
  scopeItems: ScopeItem[];
  reconAssets: ReconAsset[];
  skippedBinaryCount: number;
}

export function isHarJsonContent(trimmed: string): boolean {
  if (!trimmed.startsWith('{')) return false;
  return trimmed.includes('"log"') && trimmed.includes('"entries"');
}

export function parseHarToExchanges(
  rawJson: string,
  projectId: string = 'default',
  options: { maskCredentials?: boolean } = {}
): HarImportResult {
  const maskCredentials = Boolean(options.maskCredentials);
  const parsed = JSON.parse(rawJson) as { log?: { version?: string; entries?: RawHarEntry[] } };
  const entries = Array.isArray(parsed?.log?.entries) ? parsed.log.entries : [];

  const exchanges: StorageHttpExchange[] = [];
  const rawRequests: string[] = [];
  const scopeMap = new Map<string, ScopeItem>();
  const reconAssets: ReconAsset[] = [];
  let skippedBinaryCount = 0;

  entries.forEach((entry, idx) => {
    const req = entry.request;
    if (!req?.url) return;

    let urlObj: URL;
    try {
      urlObj = new URL(req.url);
    } catch {
      return;
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') return;

    const method = (req.method || 'GET').toUpperCase();
    const version = req.httpVersion && req.httpVersion.startsWith('HTTP/') ? req.httpVersion : 'HTTP/1.1';
    const headers = Array.isArray(req.headers) ? req.headers : [];
    const reqLines: string[] = [`${method} ${urlObj.pathname}${urlObj.search} ${version}`];
    const hasHostHeader = headers.some((h) => (h.name || '').toLowerCase() === 'host');
    if (!hasHostHeader) {
      reqLines.push(`Host: ${urlObj.host}`);
    }

    for (const h of headers) {
      const hName = String(h.name || '').trim();
      if (!hName || hName.startsWith(':')) continue;
      reqLines.push(`${hName}: ${maskHeaderIfSensitive(hName, String(h.value || ''), maskCredentials)}`);
    }

    let reqBody = '';
    if (req.postData?.text) {
      if (isBinaryMime(req.postData.mimeType)) {
        skippedBinaryCount++;
      } else {
        reqBody = req.postData.text.slice(0, MAX_CAPTURE_BODY_BYTES);
      }
    }

    const rawRequest = reqBody ? `${reqLines.join('\n')}\n\n${reqBody}` : reqLines.join('\n');

    const resHeaders: Record<string, string> = {};
    for (const h of entry.response?.headers || []) {
      const hName = String(h.name || '').trim();
      if (!hName) continue;
      resHeaders[hName] = maskHeaderIfSensitive(hName, String(h.value || ''), maskCredentials);
    }

    let resBody = '';
    if (entry.response?.content?.text) {
      if (isBinaryMime(entry.response.content.mimeType)) {
        resBody = '[Binary payload omitted by 256 KiB capture policy]';
        skippedBinaryCount++;
      } else {
        resBody = entry.response.content.text.slice(0, MAX_CAPTURE_BODY_BYTES);
      }
    }

    const timestamp = entry.startedDateTime ? Date.parse(entry.startedDateTime) || Date.now() : Date.now();

    const exchange: StorageHttpExchange = {
      id: `har-${timestamp}-${idx}`,
      projectId,
      method,
      url: req.url,
      requestRaw: rawRequest,
      status: entry.response?.status,
      responseHeaders: resHeaders,
      responseBody: resBody || undefined,
      timingMs: typeof entry.time === 'number' ? Math.round(entry.time) : undefined,
      timestamp,
    };

    exchanges.push(exchange);
    if (rawRequests.length < 50) rawRequests.push(rawRequest);

    const host = urlObj.hostname.toLowerCase();
    if (!scopeMap.has(host)) {
      scopeMap.set(host, {
        id: `scope-har-${idx}-${host}`,
        target: host,
        type: 'domain',
        inScope: true,
        techStack: ['HAR Traffic'],
        notes: 'Discovered in imported HAR 1.2 trace',
        status: 'in_progress',
      });
    }

    reconAssets.push({
      id: `asset-har-${idx}-${Date.now()}`,
      url: req.url,
      host,
      port: urlObj.port ? Number(urlObj.port) : urlObj.protocol === 'https:' ? 443 : 80,
      protocol: urlObj.protocol === 'https:' ? 'https' : 'http',
      statusCode: entry.response?.status,
      source: 'endpoints',
      createdAt: timestamp,
    });
  });

  return {
    exchanges,
    rawRequests,
    scopeItems: Array.from(scopeMap.values()),
    reconAssets,
    skippedBinaryCount,
  };
}

export function exportExchangesToHar(
  exchanges: StorageHttpExchange[],
  options: { redactSecrets?: boolean } = {}
): string {
  const redact = options.redactSecrets !== false;

  const entries = exchanges.map((ex) => {
    const rawLines = ex.requestRaw.replace(/\r\n/g, '\n').split('\n');
    const blankIdx = rawLines.findIndex((l) => l.trim() === '');
    const headerLines = blankIdx >= 0 ? rawLines.slice(1, blankIdx) : rawLines.slice(1);
    const bodyText = blankIdx >= 0 ? rawLines.slice(blankIdx + 1).join('\n') : '';

    const headers = headerLines
      .map((line) => {
        const idx = line.indexOf(':');
        if (idx === -1) return null;
        const name = line.slice(0, idx).trim();
        const val = maskHeaderIfSensitive(name, line.slice(idx + 1).trim(), redact);
        return { name, value: val };
      })
      .filter((h): h is { name: string; value: string } => h !== null);

    const respHeaders = Object.entries(ex.responseHeaders || {}).map(([name, value]) => ({
      name,
      value: maskHeaderIfSensitive(name, String(value), redact),
    }));

    return {
      startedDateTime: new Date(ex.timestamp || Date.now()).toISOString(),
      time: ex.timingMs ?? 0,
      request: {
        method: ex.method,
        url: ex.url,
        httpVersion: 'HTTP/1.1',
        headers,
        queryString: [],
        headersSize: -1,
        bodySize: bodyText ? bodyText.length : 0,
        ...(bodyText
          ? { postData: { mimeType: 'application/json', text: redact ? redactSensitiveContextText(bodyText) : bodyText } }
          : {}),
      },
      response: {
        status: ex.status ?? 0,
        statusText: ex.status ? 'OK' : '',
        httpVersion: 'HTTP/1.1',
        headers: respHeaders,
        content: {
          size: ex.responseBody ? ex.responseBody.length : 0,
          mimeType: 'application/json',
          text: redact && ex.responseBody ? redactSensitiveContextText(ex.responseBody) : ex.responseBody || '',
        },
        headersSize: -1,
        bodySize: ex.responseBody ? ex.responseBody.length : 0,
      },
      cache: {},
      timings: { send: 0, wait: ex.timingMs ?? 0, receive: 0 },
    };
  });

  return JSON.stringify(
    {
      log: {
        version: '1.2',
        creator: { name: 'Nexus AI', version: '2.0' },
        entries,
      },
    },
    null,
    2
  );
}
