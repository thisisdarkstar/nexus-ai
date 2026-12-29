import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DEV_OLLAMA_ORIGINS =
  'http://localhost:*,https://localhost:*,http://127.0.0.1:*,https://127.0.0.1:*,http://[::1]:*,https://[::1]:*';

function resolveOllamaExecutable() {
  if (process.platform === 'win32') {
    const winDefault = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe');
    if (winDefault && fs.existsSync(winDefault)) {
      return winDefault;
    }
  } else {
    for (const candidate of ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama']) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'ollama';
}

async function pingOllamaVersion(port) {
  for (const host of ['127.0.0.1', '[::1]']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`http://${host}:${port}/api/version`, { signal: controller.signal });
      if (res.ok) return true;
    } catch {
      // try next loopback family
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

function assertLoopbackDevRequest(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const isSafeFetchSite =
    !secFetchSite || secFetchSite === 'same-origin' || secFetchSite === 'same-site' || secFetchSite === 'none';

  if (!isLoopbackHost(req.headers.host) || !isLoopbackOrigin(req.headers.origin) || !isSafeFetchSite) {
    res.statusCode = 403;
    res.end(JSON.stringify({ available: false, started: false, error: 'Rejected by loopback dev security policy.' }));
    return false;
  }
  return true;
}

function isLoopbackHost(rawHostHeader) {
  if (!rawHostHeader) return false;
  try {
    const hostname = new URL(`http://${rawHostHeader}`).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function isLoopbackOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const hostname = new URL(originHeader).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function isBrowserExtensionOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return false;
  return originHeader.startsWith('chrome-extension://') || originHeader.startsWith('moz-extension://');
}

/**
 * Dev-only Vite plugin that auto-spawns the loopback `companion/nexus-runner` server
 * with an ephemeral per-session Bearer token and pairs local browser sessions
 * transparently without exposing secrets in production builds.
 */
export function nexusDevCompanionPlugin() {
  return {
    name: 'nexus-dev-companion',
    apply: 'serve',
    configureServer(server) {
      if (process.env.VITEST || server.config.mode === 'test') return;

      const runnerScript = path.resolve(__dirname, 'server.mjs');
      let child = null;
      let readyPromise = null;

      const stopChild = () => {
        if (child && !child.killed) {
          child.kill();
        }
        child = null;
        readyPromise = null;
      };

      const ensureCompanionStarted = () => {
        if (readyPromise) return readyPromise;

        const sessionToken = crypto.randomBytes(32).toString('hex');
        readyPromise = new Promise((resolve, reject) => {
          const proc = spawn(process.execPath, [runnerScript], {
            env: {
              ...process.env,
              NEXUS_RUNNER_HOST: '127.0.0.1',
              NEXUS_RUNNER_PORT: '0',
              NEXUS_RUNNER_TOKEN: sessionToken,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
          child = proc;

          let settled = false;
          let stdoutBuf = '';
          const startupTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              readyPromise = null;
              reject(new Error('Timed out waiting for companion nexus-runner startup.'));
            }
          }, 5000);

          proc.stdout?.on('data', (chunk) => {
            stdoutBuf += String(chunk);
            const match = stdoutBuf.match(/listening on (http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+)/);
            if (match && !settled) {
              settled = true;
              clearTimeout(startupTimer);
              resolve({ baseUrl: match[1], token: sessionToken });
            }
          });

          proc.once('exit', () => {
            clearTimeout(startupTimer);
            if (child === proc) {
              child = null;
              readyPromise = null;
            }
            if (!settled) {
              settled = true;
              reject(new Error('Companion nexus-runner exited before becoming ready.'));
            }
          });
        });

        return readyPromise;
      };

      // Pre-warm immediately on dev server boot so first HTTP replay has zero cold-start delay
      void ensureCompanionStarted().catch(() => {});

      server.httpServer?.once('close', stopChild);
      process.once('exit', stopChild);

      const ollamaStartInFlight = new Map();

      const ensureOllamaStarted = (targetPort) => {
        if (ollamaStartInFlight.has(targetPort)) {
          return ollamaStartInFlight.get(targetPort);
        }

        const run = (async () => {
          if (await pingOllamaVersion(targetPort)) {
            return { started: true, alreadyRunning: true };
          }

          const ollamaBin = resolveOllamaExecutable();
          const childEnv = {
            ...process.env,
            OLLAMA_ORIGINS: process.env.OLLAMA_ORIGINS || DEFAULT_DEV_OLLAMA_ORIGINS,
            ...(targetPort !== 11434 ? { OLLAMA_HOST: `127.0.0.1:${targetPort}` } : {}),
          };

          let exited = false;
          let spawnError = '';
          // Keep detached: false with windowsHide: true so Windows uses CREATE_NO_WINDOW
          // instead of DETACHED_PROCESS (which causes Ollama's child GPU probes to flash CMD popups).
          const proc = spawn(ollamaBin, ['serve'], {
            env: childEnv,
            shell: false,
            detached: false,
            stdio: 'ignore',
            windowsHide: true,
          });
          proc.once('error', (err) => {
            exited = true;
            spawnError =
              err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT'
                ? 'Ollama binary not found (install Ollama or add it to PATH).'
                : err instanceof Error
                  ? err.message
                  : 'Failed to launch ollama serve.';
          });
          proc.once('exit', (code) => {
            exited = true;
            if (!spawnError && code && code !== 0) {
              spawnError = `ollama serve exited with code ${code}.`;
            }
          });
          proc.unref();

          // Wait up to 35s because cold GPU discovery (CUDA + Vulkan) can delay route readiness ~18-25s
          const deadline = Date.now() + 35_000;
          while (Date.now() < deadline) {
            if (await pingOllamaVersion(targetPort)) {
              return { started: true, alreadyRunning: false };
            }
            if (exited) {
              return {
                started: false,
                error: spawnError || 'Ollama server exited before listening.',
              };
            }
            await new Promise((r) => setTimeout(r, 300));
          }

          return {
            started: false,
            error: spawnError || `Timed out waiting for Ollama on port ${targetPort}.`,
          };
        })().finally(() => {
          ollamaStartInFlight.delete(targetPort);
        });

        ollamaStartInFlight.set(targetPort, run);
        return run;
      };

      server.middlewares.use('/__nexus/start-ollama', (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }
        if (!assertLoopbackDevRequest(req, res)) return;

        const chunks = [];
        let bytes = 0;
        req.on('data', (c) => {
          bytes += c.length;
          if (bytes > 8192) {
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on('end', async () => {
          let port = 11434;
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            if (payload.baseUrl) {
              const u = new URL(String(payload.baseUrl));
              const host = u.hostname.toLowerCase();
              if (
                (u.protocol !== 'http:' && u.protocol !== 'https:') ||
                (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1')
              ) {
                res.statusCode = 400;
                res.end(JSON.stringify({ started: false, error: 'Only loopback Ollama URLs can be auto-started.' }));
                return;
              }
              if (u.port) {
                const parsedPort = Number.parseInt(u.port, 10);
                if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
                  res.statusCode = 400;
                  res.end(JSON.stringify({ started: false, error: 'Invalid loopback port.' }));
                  return;
                }
                port = parsedPort;
              }
            }
          } catch {
            res.statusCode = 400;
            res.end(JSON.stringify({ started: false, error: 'Malformed JSON body.' }));
            return;
          }

          const result = await ensureOllamaStarted(port);
          res.statusCode = result.started ? 200 : 503;
          res.end(JSON.stringify(result));
        });
      });

      server.middlewares.use('/__nexus/probe-local', async (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        if (!assertLoopbackDevRequest(req, res)) return;

        try {
          const parsedReq = new URL(req.url || '', 'http://127.0.0.1');
          const rawTarget = parsedReq.searchParams.get('url') || '';
          const parsedTarget = new URL(rawTarget);
          const host = parsedTarget.hostname.toLowerCase();
          if (
            (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') ||
            (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1')
          ) {
            res.statusCode = 400;
            res.end(JSON.stringify({ reachable: false, error: 'Only loopback AI URLs may be probed.' }));
            return;
          }

          const cleanBase = rawTarget.trim().replace(/\/+$/, '');
          const rootBase = cleanBase.replace(/\/v1$/i, '');
          const probeUrl = cleanBase.endsWith('/v1') ? `${cleanBase}/models` : `${rootBase}/api/version`;

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 1500);
          try {
            const upstream = await fetch(probeUrl, { method: 'GET', signal: controller.signal });
            res.statusCode = 200;
            res.end(JSON.stringify({ reachable: true, status: upstream.status, probeUrl }));
          } catch (err) {
            const cause = err && typeof err === 'object' && 'cause' in err ? err.cause : err;
            const nestedCode =
              cause && typeof cause === 'object' && 'code' in cause
                ? String(cause.code)
                : err instanceof Error
                  ? err.message
                  : 'CONNECT_FAILED';
            res.statusCode = 200;
            res.end(JSON.stringify({ reachable: false, code: nestedCode, probeUrl }));
          } finally {
            clearTimeout(timer);
          }
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ reachable: false, error: 'Invalid probe URL.' }));
        }
      });

      /**
       * Same-origin dev relay: `/__nexus/relay/<base64url-target>/<path>` forwards the
       * request to the target server-side (no browser CORS) and streams the response
       * back (SSE included). The target travels in the path, so the app can relay any
       * remote endpoint automatically without a config file.
       */
      server.middlewares.use('/__nexus/relay', async (req, res) => {
        if (!assertLoopbackDevRequest(req, res)) return;

        // req.url is the remainder after the mount path: "/<base64url-target>/v1/models?x=1"
        const rawUrl = req.url || '';
        const match = rawUrl.match(/^\/([^/?#]+)(\/[^#]*)?$/);
        if (!match) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'Relay URL must be /__nexus/relay/<base64url-target>/<path>.' } }));
          return;
        }

        let upstreamBase = '';
        try {
          upstreamBase = Buffer.from(match[1], 'base64url').toString('utf8');
        } catch {
          upstreamBase = '';
        }

        let upstream;
        try {
          upstream = new URL(upstreamBase);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'Relay target is not a valid http(s) URL.' } }));
          return;
        }
        if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'Relay target must use http or https.' } }));
          return;
        }

        const targetUrl = upstreamBase.replace(/\/+$/, '') + (match[2] || '/');

        // Forward only request headers the upstream needs; let undici manage hop-by-hop
        // headers, content length, and compression, and never leak local cookies/origin.
        const droppedHeaders = new Set([
          'host',
          'connection',
          'transfer-encoding',
          'content-length',
          'accept-encoding',
          'origin',
          'referer',
          'cookie',
          'sec-fetch-site',
          'sec-fetch-mode',
          'sec-fetch-dest',
          'sec-fetch-user',
          'upgrade-insecure-requests',
        ]);
        const headers = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (value !== undefined && !droppedHeaders.has(key.toLowerCase())) headers[key] = value;
        }

        const controller = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });

        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';

        try {
          const upstreamRes = await fetch(targetUrl, {
            method: req.method,
            headers,
            body: hasBody ? req : undefined,
            duplex: hasBody ? 'half' : undefined,
            signal: controller.signal,
          });

          res.statusCode = upstreamRes.status;
          for (const [key, value] of upstreamRes.headers) {
            const lower = key.toLowerCase();
            // undici already decodes compressed bodies; length/hop-by-hop headers must be recomputed.
            if (
              ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(lower)
            ) {
              continue;
            }
            try {
              res.setHeader(key, value);
            } catch {
              // ignore invalid upstream header names/values
            }
          }

          if (upstreamRes.body) {
            for await (const chunk of upstreamRes.body) {
              if (!res.write(chunk)) {
                await new Promise((resolve) => res.once('drain', resolve));
              }
            }
          }
          res.end();
        } catch (err) {
          if (res.headersSent) {
            res.end();
            return;
          }
          const cause = err && typeof err === 'object' && 'cause' in err ? err.cause : err;
          const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
          const message = controller.signal.aborted
            ? 'Relay aborted by client.'
            : `Upstream unreachable${code ? ` (${code})` : ''}: ${err instanceof Error ? err.message : String(err)}`;
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message } }));
        }
      });

      server.middlewares.use('/__nexus/extension-bridge', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');

        const origin = req.headers.origin;
        const originAllowed = !origin || isLoopbackOrigin(origin) || isBrowserExtensionOrigin(origin);
        if (!isLoopbackHost(req.headers.host) || !originAllowed) {
          res.statusCode = 403;
          res.end(JSON.stringify({ ok: false, error: 'Rejected by extension bridge security policy.' }));
          return;
        }

        if (origin) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        }
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        try {
          const creds = await ensureCompanionStarted();
          const search = (req.url || '').includes('?') ? (req.url || '').slice((req.url || '').indexOf('?')) : '';
          let rawBody = undefined;

          if (req.method !== 'GET' && req.method !== 'HEAD') {
            rawBody = await new Promise((resolve, reject) => {
              const chunks = [];
              let bytes = 0;
              req.on('data', (chunk) => {
                bytes += chunk.length;
                if (bytes > 10 * 1024 * 1024) {
                  req.destroy();
                  reject(new Error('Extension payload exceeded 10 MiB limit.'));
                  return;
                }
                chunks.push(chunk);
              });
              req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
              req.on('error', reject);
            });
          }

          const upstream = await fetch(`${creds.baseUrl}/api/extension-bridge${search}`, {
            method: req.method,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${creds.token}`,
            },
            body: rawBody,
          });
          const text = await upstream.text();
          res.statusCode = upstream.status;
          res.end(text);
        } catch (err) {
          res.statusCode = 502;
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : 'Extension bridge relay failed.',
            })
          );
        }
      });

      server.middlewares.use('/__nexus/companion-bootstrap', async (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }

        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');

        const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        const isSafeFetchSite =
          !secFetchSite || secFetchSite === 'same-origin' || secFetchSite === 'same-site' || secFetchSite === 'none';

        if (!isLoopbackHost(req.headers.host) || !isLoopbackOrigin(req.headers.origin) || !isSafeFetchSite) {
          res.statusCode = 403;
          res.end(JSON.stringify({ available: false, error: 'Rejected by loopback companion bootstrap policy.' }));
          return;
        }

        try {
          const creds = await ensureCompanionStarted();
          res.statusCode = 200;
          res.end(JSON.stringify({ available: true, ...creds }));
        } catch (err) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              available: false,
              error: err instanceof Error ? err.message : 'Companion runner failed to start.',
            })
          );
        }
      });
    },
  };
}
