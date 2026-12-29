import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { SandboxManager } from './sandbox.mjs';

const PORT = Number.parseInt(process.env.NEXUS_RUNNER_PORT || '8787', 10);
const ENV_HOST = (process.env.NEXUS_RUNNER_HOST || '127.0.0.1').trim();
const HOST = ENV_HOST === '127.0.0.1' || ENV_HOST === '::1' ? ENV_HOST : '127.0.0.1';
const TOKEN = (process.env.NEXUS_RUNNER_TOKEN || crypto.randomBytes(32).toString('hex')).trim();
const VAULT_DIR = path.resolve(
  process.env.NEXUS_VAULT_DIR || path.join(os.homedir(), '.nexus-ai', 'vault')
);
const MAX_VAULT_BODY_BYTES = 25 * 1024 * 1024;
const sandbox = new SandboxManager();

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

function isExtensionOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  return origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
}

function isAllowedOrigin(origin, allowExtension = false) {
  if (!origin) return true;
  if (allowExtension && isExtensionOrigin(origin)) return true;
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

const MAX_EXTENSION_QUEUE = 50;
const MAX_EXTENSION_BODY_BYTES = 10 * 1024 * 1024;
const extensionBridgeQueue = [];

function sendJson(res, status, payload, origin, allowExtension = false) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  };
  if (origin && isAllowedOrigin(origin, allowExtension)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function beginNdjsonStream(res, origin) {
  const headers = {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  res.writeHead(200, headers);
}

function readJsonBody(req, res, origin, maxBytes = 64 * 1024, allowExtension = false) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let done = false;

    req.on('data', (chunk) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        done = true;
        sendJson(res, 413, { ok: false, error: 'Request body too large.' }, origin, allowExtension);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        sendJson(res, 400, { ok: false, error: 'Malformed JSON request body.' }, origin, allowExtension);
        resolve(null);
      }
    });

    req.on('error', () => {
      if (done) return;
      done = true;
      resolve(null);
    });
  });
}

function requireBearer(req, res, origin, allowExtension = false) {
  if (!constantTimeTokenMatch(req.headers.authorization)) {
    sendJson(res, 401, { ok: false, error: 'Missing or invalid Bearer token.' }, origin, allowExtension);
    return false;
  }
  return true;
}

function sanitizeVaultProjectId(rawId) {
  const clean = String(rawId || '').trim();
  if (!clean || clean.length > 80 || clean === '.' || clean === '..' || clean.includes('..')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(clean)) {
    return null;
  }
  return clean;
}

function getVaultFilePaths(projectId) {
  const safeId = sanitizeVaultProjectId(projectId);
  if (!safeId) return null;
  const mainPath = path.resolve(VAULT_DIR, `${safeId}.nexus.json`);
  const bakPath = path.resolve(VAULT_DIR, `${safeId}.nexus.json.bak`);
  const tmpPath = path.resolve(VAULT_DIR, `${safeId}.nexus.json.tmp.${process.pid}`);
  if (
    !mainPath.startsWith(VAULT_DIR + path.sep) ||
    !bakPath.startsWith(VAULT_DIR + path.sep) ||
    !tmpPath.startsWith(VAULT_DIR + path.sep)
  ) {
    return null;
  }
  return { safeId, mainPath, bakPath, tmpPath };
}

function readVaultBundle(filePaths) {
  for (const candidate of [filePaths.mainPath, filePaths.bakPath]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.project) {
        return parsed;
      }
    } catch {
      // fall back to .bak if primary corrupted
    }
  }
  return null;
}

function listVaultProjectSummaries() {
  if (!fs.existsSync(VAULT_DIR)) return [];
  const entries = fs.readdirSync(VAULT_DIR, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.nexus.json')) continue;
    const rawId = entry.name.slice(0, -'.nexus.json'.length);
    const paths = getVaultFilePaths(rawId);
    if (!paths) continue;
    const bundle = readVaultBundle(paths);
    if (!bundle) continue;
    const stat = fs.statSync(paths.mainPath);
    results.push({
      id: bundle.project.id || rawId,
      name: bundle.project.name || rawId,
      updatedAt:
        typeof bundle.report?.updatedAt === 'number'
          ? bundle.report.updatedAt
          : typeof bundle.exportedAt === 'number'
            ? bundle.exportedAt
            : stat.mtimeMs,
      sizeBytes: stat.size,
      findingsCount: Array.isArray(bundle.report?.findings) ? bundle.report.findings.length : 0,
      scopeCount: Array.isArray(bundle.scopeItems) ? bundle.scopeItems.length : 0,
      chatsCount: Array.isArray(bundle.chats) ? bundle.chats.length : 0,
    });
  }
  return results.sort((a, b) => b.updatedAt - a.updatedAt);
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = parsedUrl.pathname;
  const allowExtension = pathname === '/api/extension-bridge' || pathname === '/health';

  if (origin && !isAllowedOrigin(origin, allowExtension)) {
    sendJson(res, 403, { error: 'Origin rejected by loopback CSWSH policy.' }, undefined);
    return;
  }
  if (!isAllowedHostHeader(req.headers.host)) {
    sendJson(res, 403, { error: 'Host header rejected (DNS rebinding guard).' }, origin, allowExtension);
    return;
  }
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, origin, allowExtension);
    return;
  }

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(
      res,
      200,
      {
        status: 'ok',
        version: '1.3.0',
        capabilities: ['cli-exec', 'http-replay', 'sandbox-exec', 'extension-bridge', 'disk-vault'],
        sandboxBackend: 'docker',
        allowedBinaries: Array.from(ALLOWED_BINARIES),
      },
      origin,
      true
    );
    return;
  }

  if (pathname === '/api/extension-bridge') {
    if (!requireBearer(req, res, origin, true)) return;

    if (req.method === 'GET') {
      const ackId = parsedUrl.searchParams.get('ack');
      if (ackId) {
        const idx = extensionBridgeQueue.findIndex((item) => item.id === ackId);
        if (idx >= 0) extensionBridgeQueue.splice(idx, 1);
      }
      const drain = parsedUrl.searchParams.get('drain') === '1' || parsedUrl.searchParams.get('drain') === 'true';
      const items = drain ? extensionBridgeQueue.splice(0, extensionBridgeQueue.length) : [...extensionBridgeQueue];
      sendJson(
        res,
        200,
        { ok: true, items, queued: extensionBridgeQueue.length },
        origin,
        true
      );
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req, res, origin, MAX_EXTENSION_BODY_BYTES, true);
      if (!body || typeof body !== 'object') return;
      const rawPayload = body.data !== undefined ? body.data : body;
      let kind = typeof body.kind === 'string' ? body.kind : '';
      if (!kind) {
        if (rawPayload && typeof rawPayload === 'object' && 'log' in rawPayload) {
          kind = 'har';
        } else if (rawPayload && typeof rawPayload === 'object' && 'severity' in rawPayload && 'title' in rawPayload) {
          kind = 'finding';
        } else {
          kind = 'workspace';
        }
      }
      const rawJson =
        typeof body.rawJson === 'string' ? body.rawJson : JSON.stringify(rawPayload);
      const item = {
        id: `ext-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        receivedAt: Date.now(),
        kind,
        source: typeof body.source === 'string' ? body.source : 'bountychecklist-extension',
        data: rawPayload,
        rawJson,
      };
      if (extensionBridgeQueue.length >= MAX_EXTENSION_QUEUE) {
        extensionBridgeQueue.shift();
      }
      extensionBridgeQueue.push(item);
      sendJson(
        res,
        200,
        { ok: true, id: item.id, kind: item.kind, queued: extensionBridgeQueue.length },
        origin,
        true
      );
      return;
    }

    if (req.method === 'DELETE') {
      extensionBridgeQueue.splice(0, extensionBridgeQueue.length);
      sendJson(res, 200, { ok: true, cleared: true, queued: 0 }, origin, true);
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Method not allowed.' }, origin, true);
    return;
  }

  if (pathname === '/api/vault/projects' && req.method === 'GET') {
    if (!requireBearer(req, res, origin)) return;
    try {
      fs.mkdirSync(VAULT_DIR, { recursive: true });
      const projects = listVaultProjectSummaries();
      sendJson(res, 200, { ok: true, vaultDir: VAULT_DIR, projects }, origin);
    } catch (err) {
      sendJson(
        res,
        500,
        { ok: false, error: err instanceof Error ? err.message : 'Failed to list disk vault.' },
        origin
      );
    }
    return;
  }

  const vaultMatch = pathname.match(/^\/api\/vault\/projects\/([^/]+)$/);
  if (vaultMatch) {
    if (!requireBearer(req, res, origin)) return;
    let decodedId;
    try {
      decodedId = decodeURIComponent(vaultMatch[1]);
    } catch {
      decodedId = vaultMatch[1];
    }
    const paths = getVaultFilePaths(decodedId);
    if (!paths) {
      sendJson(res, 400, { ok: false, error: 'Invalid vault project identifier.' }, origin);
      return;
    }

    if (req.method === 'GET') {
      const bundle = readVaultBundle(paths);
      if (!bundle) {
        sendJson(res, 404, { ok: false, error: 'Project not found in disk vault.' }, origin);
        return;
      }
      sendJson(res, 200, { ok: true, vaultDir: VAULT_DIR, bundle }, origin);
      return;
    }

    if (req.method === 'PUT' || req.method === 'POST') {
      const body = await readJsonBody(req, res, origin, MAX_VAULT_BODY_BYTES);
      if (!body || typeof body !== 'object') return;
      const bundle = body.bundle && typeof body.bundle === 'object' ? body.bundle : body;
      if (!bundle.project || typeof bundle.project !== 'object') {
        sendJson(res, 400, { ok: false, error: 'Invalid vault bundle payload.' }, origin);
        return;
      }
      try {
        fs.mkdirSync(VAULT_DIR, { recursive: true });
        const serialized = JSON.stringify(
          {
            ...bundle,
            project: { ...bundle.project, id: paths.safeId },
            exportedAt: Date.now(),
          },
          null,
          2
        );
        fs.writeFileSync(paths.tmpPath, serialized, 'utf8');
        if (fs.existsSync(paths.mainPath)) {
          try {
            fs.copyFileSync(paths.mainPath, paths.bakPath);
          } catch {
            // ignore backup rotation failure
          }
        }
        fs.renameSync(paths.tmpPath, paths.mainPath);
        sendJson(
          res,
          200,
          { ok: true, id: paths.safeId, savedAt: Date.now(), vaultDir: VAULT_DIR },
          origin
        );
      } catch (err) {
        sendJson(
          res,
          500,
          { ok: false, error: err instanceof Error ? err.message : 'Failed to write disk vault.' },
          origin
        );
      }
      return;
    }

    if (req.method === 'DELETE') {
      try {
        if (fs.existsSync(paths.mainPath)) fs.unlinkSync(paths.mainPath);
        if (fs.existsSync(paths.bakPath)) fs.unlinkSync(paths.bakPath);
        sendJson(res, 200, { ok: true, deleted: true, id: paths.safeId }, origin);
      } catch (err) {
        sendJson(
          res,
          500,
          { ok: false, error: err instanceof Error ? err.message : 'Failed to delete disk vault entry.' },
          origin
        );
      }
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Method not allowed.' }, origin);
    return;
  }

  if (pathname === '/api/sandbox/status' && req.method === 'GET') {
    if (!requireBearer(req, res, origin)) return;
    try {
      const status = await sandbox.getStatus();
      sendJson(res, 200, { ok: true, ...status }, origin);
    } catch (err) {
      sendJson(
        res,
        500,
        { ok: false, error: err instanceof Error ? err.message : 'Sandbox status check failed.' },
        origin
      );
    }
    return;
  }

  if (pathname === '/api/sandbox/sessions' && req.method === 'POST') {
    if (!requireBearer(req, res, origin)) return;
    const body = await readJsonBody(req, res, origin, 32 * 1024);
    if (!body) return;
    try {
      const info = await sandbox.ensureSession({
        projectId: body.projectId || 'default',
        network: body.network,
        memoryMb: body.memoryMb,
        cpus: body.cpus,
        pidsLimit: body.pidsLimit,
        autoStartDaemon: body.autoStartDaemon !== false,
        startTimeoutMs: body.startTimeoutMs,
      });
      sendJson(res, 200, { ok: true, session: info, daemonStarted: Boolean(info.daemonStarted) }, origin);
    } catch (err) {
      sendJson(
        res,
        502,
        { ok: false, error: err instanceof Error ? err.message : 'Sandbox startup failed.' },
        origin
      );
    }
    return;
  }

  const sandboxSessionMatch = pathname.match(
    /^\/api\/sandbox\/sessions\/([^/]+)(?:\/(.+))?$/
  );
  if (sandboxSessionMatch) {
    if (!requireBearer(req, res, origin)) return;
    let rawSessionParam;
    try {
      rawSessionParam = decodeURIComponent(sandboxSessionMatch[1]);
    } catch {
      rawSessionParam = sandboxSessionMatch[1];
    }
    const sessionId = SandboxManager.toSessionId(rawSessionParam);
    const rest = sandboxSessionMatch[2] || '';

    if (rest === '' && req.method === 'DELETE') {
      const result = await sandbox.deleteSession(sessionId);
      sendJson(res, 200, result, origin);
      return;
    }

    if (rest === 'exec' && req.method === 'POST') {
      const body = await readJsonBody(req, res, origin, 128 * 1024);
      if (!body) return;
      if (typeof body.command !== 'string' || !body.command.trim()) {
        sendJson(res, 400, { ok: false, error: 'command must be a non-empty string.' }, origin);
        return;
      }
      try {
        await sandbox.ensureSession({
          projectId: sessionId,
          network: body.network,
          preferCached: true,
        });
      } catch (err) {
        sendJson(
          res,
          502,
          { ok: false, error: err instanceof Error ? err.message : 'Sandbox unavailable.' },
          origin
        );
        return;
      }

      beginNdjsonStream(res, origin);
      let activeRunId = null;
      let closed = false;
      res.on('close', () => {
        closed = true;
        if (activeRunId) sandbox.stopRun(activeRunId);
      });

      const result = sandbox.exec({
        sessionId,
        network: body.network,
        command: body.command,
        cwd: body.cwd,
        timeoutMs: body.timeoutMs,
        env: body.env,
        onEvent: (event) => {
          if (event.type === 'started') activeRunId = event.runId;
          if (closed) return;
          try {
            res.write(`${JSON.stringify(event)}\n`);
          } catch {
            // client disconnected mid-stream
          }
        },
      });

      await result.done;
      if (!closed) {
        try {
          res.end();
        } catch {
          // socket already closed
        }
      }
      return;
    }

    const runMatch = rest.match(/^runs\/([A-Za-z0-9-]+)\/(stdin|signal)$/);
    if (runMatch && req.method === 'POST') {
      const runId = runMatch[1];
      const action = runMatch[2];
      const body = await readJsonBody(req, res, origin, 256 * 1024);
      if (!body) return;
      if (action === 'stdin') {
        const written = sandbox.writeStdin(runId, String(body.data ?? ''));
        sendJson(res, 200, { ok: written }, origin);
      } else {
        const ok = sandbox.stopRun(runId);
        sendJson(res, 200, { ok }, origin);
      }
      return;
    }

    if (rest === 'files' && req.method === 'GET') {
      const dir = parsedUrl.searchParams.get('path') || '/workspace';
      const result = await sandbox.listFiles(sessionId, dir);
      sendJson(res, result.ok ? 200 : 400, result, origin);
      return;
    }

    if (rest === 'file' && req.method === 'GET') {
      const filePath = parsedUrl.searchParams.get('path') || '';
      const result = await sandbox.readFile(sessionId, filePath);
      sendJson(res, result.ok ? 200 : 400, result, origin);
      return;
    }

    if (rest === 'file' && req.method === 'PUT') {
      const body = await readJsonBody(req, res, origin, 2 * 1024 * 1024);
      if (!body) return;
      const result = await sandbox.writeFile(sessionId, body.path, body.content);
      sendJson(res, result.ok ? 200 : 400, result, origin);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Sandbox endpoint not found.' }, origin);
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
