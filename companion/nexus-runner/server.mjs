import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const PORT = Number.parseInt(process.env.NEXUS_RUNNER_PORT || '8787', 10);
const ENV_HOST = (process.env.NEXUS_RUNNER_HOST || '127.0.0.1').trim();
const HOST = ENV_HOST === '127.0.0.1' || ENV_HOST === '::1' ? ENV_HOST : '127.0.0.1';
const TOKEN = (process.env.NEXUS_RUNNER_TOKEN || crypto.randomBytes(32).toString('hex')).trim();

const ALLOWED_BINARIES = new Set([
  'nmap',
  'nuclei',
  'subfinder',
  'amass',
  'httpx',
  'semgrep',
  'gitleaks',
  'playwright',
]);

const FORBIDDEN_WRAPPERS = new Set([
  'sh',
  'bash',
  'zsh',
  'cmd',
  'powershell',
  'pwsh',
  'sudo',
  'env',
  'xargs',
]);

const FORBIDDEN_META = /[;|&`<>]|\$\(/;
const BLOCKED_METADATA_PATTERNS = [/169\.254\.169\.254/, /metadata\.google\.internal/i];
const MAX_RELAY_RESPONSE_BYTES = 2 * 1024 * 1024;

function isPrivateOrRestrictedIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  const kind = net.isIP(ip);
  if (kind === 4) {
    const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // zero / RFC1918 / loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // IPv6 ULA
    if (ip.startsWith('fe80:')) return true; // IPv6 link-local
    return false;
  }
  return true;
}

async function assertSafeRelayTarget(targetUrl, allowLocalhostFixtures) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { allowed: false, reason: 'Invalid target URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: `Disallowed URL protocol "${parsed.protocol}".` };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_PATTERNS.some((rx) => rx.test(hostname))) {
    return { allowed: false, reason: `Restricted cloud metadata host "${hostname}" blocked.` };
  }
  const isLocalHostName = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
  if (isLocalHostName) {
    return allowLocalhostFixtures
      ? { allowed: true, parsed }
      : { allowed: false, reason: 'Loopback target blocked (enable localhost fixtures in Execution Policy to test local targets).' };
  }
  if (hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { allowed: false, reason: `Internal hostname "${hostname}" blocked by SSRF policy.` };
  }
  if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
    if (isPrivateOrRestrictedIp(hostname.replace(/^\[|\]$/g, ''))) {
      return { allowed: false, reason: `Private or restricted IP "${hostname}" blocked by SSRF policy.` };
    }
    return { allowed: true, parsed };
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) {
      return { allowed: false, reason: `DNS resolution returned no addresses for "${hostname}".` };
    }
    for (const rec of records) {
      if (isPrivateOrRestrictedIp(rec.address)) {
        return {
          allowed: false,
          reason: `Host "${hostname}" resolved to restricted IP "${rec.address}" (DNS-rebinding SSRF guard).`,
        };
      }
    }
    return { allowed: true, parsed };
  } catch (err) {
    return {
      allowed: false,
      reason: `DNS lookup failed for "${hostname}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function decodeCompressedBody(buf, encodingHeader) {
  const enc = String(encodingHeader || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf).toString('utf8');
    if (enc.includes('deflate')) return zlib.inflateSync(buf).toString('utf8');
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf).toString('utf8');
  } catch {
    // fallback cleanly to utf8 decode if upstream sent mismatched encoding
  }
  return buf.toString('utf8');
}

function performHttpRelayRequest({ parsedUrl, method, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const isHttps = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const sanitizedHeaders = {};

    if (headers && typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) {
        const cleanKey = String(k || '').replace(/[\r\n:]+/g, '').trim();
        const lower = cleanKey.toLowerCase();
        if (!cleanKey || lower === 'content-length' || lower === 'connection') continue;
        const cleanVal = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
        if (lower === 'accept-encoding' && cleanVal.includes('zstd')) {
          sanitizedHeaders[cleanKey] = 'gzip, deflate, br';
        } else {
          sanitizedHeaders[cleanKey] = cleanVal;
        }
      }
    }

    const bodyBuffer =
      body && !['GET', 'HEAD'].includes(method.toUpperCase())
        ? Buffer.from(String(body), 'utf8')
        : null;
    if (bodyBuffer) {
      sanitizedHeaders['Content-Length'] = String(bodyBuffer.byteLength);
    }

    const start = Date.now();
    const req = transport.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname.replace(/^\[|\]$/g, ''),
        port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: method.toUpperCase(),
        headers: sanitizedHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_RELAY_RESPONSE_BYTES) {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          const timingMs = Date.now() - start;
          const rawBuf = Buffer.concat(chunks);
          const flatHeaders = {};
          for (const [hk, hv] of Object.entries(res.headers)) {
            flatHeaders[hk] = Array.isArray(hv) ? hv.join(', ') : String(hv ?? '');
          }
          const decodedBody = decodeCompressedBody(rawBuf, flatHeaders['content-encoding']);
          resolve({
            status: res.statusCode || 200,
            statusText: res.statusMessage || 'OK',
            headers: flatHeaders,
            body: decodedBody,
            timingMs,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Upstream request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));
    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const h = parsed.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  } catch {
    return false;
  }
}

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return false;
  try {
    const hostOnly = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    return hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '[::1]';
  } catch {
    return false;
  }
}

function constantTimeTokenMatch(headerVal) {
  if (typeof headerVal !== 'string' || !headerVal.startsWith('Bearer ')) return false;
  const supplied = headerVal.slice(7).trim();
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(TOKEN, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function validateArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0) {
    return { valid: false, reason: 'argv must be a non-empty array of strings.' };
  }
  const binary = String(argv[0] || '').trim().toLowerCase();
  if (FORBIDDEN_WRAPPERS.has(binary)) {
    return { valid: false, reason: `Wrapper "${binary}" is prohibited.` };
  }
  if (!ALLOWED_BINARIES.has(binary)) {
    return { valid: false, reason: `Binary "${binary}" is outside approved scanner allowlist.` };
  }
  for (const rawArg of argv) {
    const arg = String(rawArg);
    if (FORBIDDEN_META.test(arg) || arg.includes('\n') || arg.includes('\r')) {
      return { valid: false, reason: `Shell metacharacter rejected in arg "${arg}".` };
    }
    if (BLOCKED_METADATA_PATTERNS.some((rx) => rx.test(arg))) {
      return { valid: false, reason: `Cloud metadata SSRF target rejected in arg "${arg}".` };
    }
  }
  return { valid: true, binary, args: argv.slice(1).map(String) };
}

function sendJson(res, status, payload, origin) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { error: 'Origin rejected by loopback CSWSH policy.' }, undefined);
    return;
  }
  if (!isAllowedHostHeader(req.headers.host)) {
    sendJson(res, 403, { error: 'Host header rejected (DNS rebinding guard).' }, origin);
    return;
  }
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, origin);
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    sendJson(
      res,
      200,
      {
        status: 'ok',
        version: '1.1.0',
        capabilities: ['cli-exec', 'http-replay'],
        allowedBinaries: Array.from(ALLOWED_BINARIES),
      },
      origin
    );
    return;
  }

  if (req.method === 'POST' && req.url === '/api/http-replay') {
    if (!constantTimeTokenMatch(req.headers.authorization)) {
      sendJson(res, 401, { ok: false, error: 'Missing or invalid Bearer token.' }, origin);
      return;
    }

    const chunks = [];
    let byteCount = 0;
    req.on('data', (chunk) => {
      byteCount += chunk.length;
      if (byteCount > 1024 * 1024) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        sendJson(res, 400, { ok: false, error: 'Malformed JSON request body.' }, origin);
        return;
      }

      const ssrfCheck = await assertSafeRelayTarget(
        String(body.url || ''),
        Boolean(body.allowLocalhostFixtures)
      );
      if (!ssrfCheck.allowed) {
        sendJson(res, 403, { ok: false, blocked: true, error: ssrfCheck.reason }, origin);
        return;
      }

      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 8000, 1000), 30_000);
      try {
        const result = await performHttpRelayRequest({
          parsedUrl: ssrfCheck.parsed,
          method: String(body.method || 'GET'),
          headers: body.headers || {},
          body: body.body,
          timeoutMs,
        });
        sendJson(res, 200, { ok: true, ...result }, origin);
      } catch (err) {
        sendJson(
          res,
          502,
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Upstream relay connection failed.',
          },
          origin
        );
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/exec') {
    if (!constantTimeTokenMatch(req.headers.authorization)) {
      sendJson(res, 401, { error: 'Missing or invalid Bearer token.' }, origin);
      return;
    }

    const chunks = [];
    let byteCount = 0;
    req.on('data', (chunk) => {
      byteCount += chunk.length;
      if (byteCount > 65_536) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        sendJson(res, 400, { error: 'Malformed JSON request body.' }, origin);
        return;
      }

      const check = validateArgv(body.argv);
      if (!check.valid) {
        sendJson(res, 403, { executed: false, error: check.reason }, origin);
        return;
      }

      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 30_000, 1000), 120_000);
      const start = Date.now();
      execFile(
        check.binary,
        check.args,
        { shell: false, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const durationMs = Date.now() - start;
          const exitCode =
            err && typeof err === 'object' && 'code' in err && typeof err.code === 'number'
              ? err.code
              : err
                ? 1
                : 0;
          sendJson(
            res,
            200,
            {
              executed: true,
              exitCode,
              stdout: String(stdout || '').slice(0, 512_000),
              stderr: String(stderr || '').slice(0, 128_000),
              durationMs,
              error: err && exitCode === 1 && !stdout && !stderr ? err.message : undefined,
            },
            origin
          );
        }
      );
    });
    return;
  }

  sendJson(res, 404, { error: 'Not found.' }, origin);
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`Nexus Companion Runner listening on http://${HOST}:${actualPort}`);
  console.log(`Allowed binaries: ${Array.from(ALLOWED_BINARIES).join(', ')}`);
  console.log(`Bearer Token (paste into Nexus AI Runner Settings): ${TOKEN}`);
});
