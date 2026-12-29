import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const DOCKER_BIN = (process.env.NEXUS_DOCKER_BIN || 'docker').trim() || 'docker';
const DOCKER_SOCKET_PATH =
  (process.env.NEXUS_DOCKER_SOCKET || '').trim() ||
  (process.platform === 'win32' ? '\\\\.\\pipe\\docker_engine' : '/var/run/docker.sock');

function canUseDirectEngineApi() {
  if (process.env.VITEST || process.env.NEXUS_SANDBOX_DIRECT_API === '0') return false;
  if (DOCKER_BIN !== 'docker' || process.env.DOCKER_HOST) return false;
  if (process.platform === 'win32') return true;
  return fs.existsSync(DOCKER_SOCKET_PATH);
}

function dockerEngineJson(method, reqPath, body, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : '';
    const req = http.request(
      {
        socketPath: DOCKER_SOCKET_PATH,
        path: reqPath,
        method,
        timeout: timeoutMs,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode || 0, json, text });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Docker Engine API ${method} ${reqPath} timed out`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const PREFERRED_IMAGE = (process.env.NEXUS_SANDBOX_IMAGE || 'nexus-sandbox:latest').trim();
const FALLBACK_IMAGE = (process.env.NEXUS_SANDBOX_FALLBACK_IMAGE || 'alpine:3.20').trim();
const DEFAULT_NETWORK = (process.env.NEXUS_SANDBOX_NETWORK || 'none').trim();
const ALLOWED_NETWORKS = new Set(['none', 'bridge']);
const DOCKER_DESKTOP_PATH = (process.env.NEXUS_DOCKER_DESKTOP_PATH || '').trim();

function resolveRequestedNetwork(raw, fallback = DEFAULT_NETWORK) {
  const requested = String(raw ?? '').trim().toLowerCase();
  if (ALLOWED_NETWORKS.has(requested)) return requested;
  const fallbackNet = String(fallback ?? '').trim().toLowerCase();
  return ALLOWED_NETWORKS.has(fallbackNet) ? fallbackNet : 'none';
}

function sessionKeyFor(sessionId, network) {
  return `${sessionId}::${network}`;
}

function containerNameFor(sessionId, network) {
  return network === 'bridge'
    ? `nexus-sandbox-${sessionId}-bridge`
    : `nexus-sandbox-${sessionId}`;
}

const MAX_RUN_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_COMMAND_LENGTH = 16_000;
// Recon/scanner commands legitimately run for many minutes. Keep a generous
// bounded default for API/agent calls (30m), allow interactive callers to
// request longer runs (2h max by default), and make both operator-configurable.
const DEFAULT_EXEC_TIMEOUT_MS = clampInt(
  process.env.NEXUS_SANDBOX_EXEC_TIMEOUT_MS,
  1000,
  86_400_000,
  1_800_000
);
const MAX_EXEC_TIMEOUT_MS = clampInt(
  process.env.NEXUS_SANDBOX_EXEC_MAX_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  86_400_000,
  7_200_000
);
const DEFAULT_DOCKER_START_TIMEOUT_MS = Math.min(
  300_000,
  Math.max(5_000, Number.parseInt(process.env.NEXUS_DOCKER_START_TIMEOUT_MS || '90000', 10) || 90_000)
);

function clampInt(raw, min, max, fallback) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveDockerDesktopApp() {
  if (DOCKER_DESKTOP_PATH) {
    return fs.existsSync(DOCKER_DESKTOP_PATH) ? DOCKER_DESKTOP_PATH : null;
  }
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Docker', 'Docker Desktop.exe'),
    ];
    return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
  }
  if (process.platform === 'darwin') {
    const app = '/Applications/Docker.app';
    return fs.existsSync(app) ? app : null;
  }
  return null;
}

function spawnDetached(bin, args) {
  return new Promise((resolve) => {
    let settled = false;
    let proc;
    try {
      proc = spawn(bin, args, {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    proc.once('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    proc.once('spawn', () => {
      if (settled) return;
      settled = true;
      try {
        proc.unref();
      } catch {
        // already detached
      }
      resolve({ ok: true });
    });
  });
}

/**
 * Normalizes a path so it can never escape the container workspace (`/workspace`).
 * Returns `null` when the path is invalid or escapes the workspace root.
 */
export function normalizeWorkspacePath(raw, { allowRoot = false } = {}) {
  const input = String(raw ?? '').trim();
  if (!input) return allowRoot ? '/workspace' : null;
  const posix = path.posix;
  const absolute = input.startsWith('/') ? input : posix.join('/workspace', input);
  const normalized = posix.normalize(absolute);
  if (normalized !== '/workspace' && !normalized.startsWith('/workspace/')) return null;
  if (normalized === '/workspace' && !allowRoot) return null;
  return normalized;
}

function runDocker(args, { timeoutMs = 20_000, input = null, maxBytes = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    let settled = false;
    let timedOut = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let proc;
    try {
      proc = spawn(DOCKER_BIN, args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        ok: false,
        code: -1,
        stdout: '',
        stderr: '',
        truncated: false,
        timedOut: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // process may already have exited
      }
    }, timeoutMs);

    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');

    proc.stdout.on('data', (chunk) => {
      const text = String(chunk);
      if (outLen + text.length > maxBytes) {
        truncated = true;
        return;
      }
      outLen += text.length;
      stdout += text;
    });

    proc.stderr.on('data', (chunk) => {
      const text = String(chunk);
      if (errLen + text.length > maxBytes) {
        truncated = true;
        return;
      }
      errLen += text.length;
      stderr += text;
    });

    proc.stdin.on('error', () => {
      // EPIPE when the container process exits before reading stdin
    });

    proc.on('error', (err) => {
      finish({
        ok: false,
        code: -1,
        stdout,
        stderr,
        truncated,
        timedOut: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    proc.on('close', (code) => {
      finish({
        ok: !timedOut && code === 0,
        code: typeof code === 'number' ? code : -1,
        stdout,
        stderr,
        truncated,
        timedOut,
        error: timedOut ? `docker ${args[0] || ''} timed out after ${timeoutMs}ms`.trim() : undefined,
      });
    });

    if (input !== null && input !== undefined) {
      try {
        proc.stdin.write(String(input));
      } catch {
        // handled by error listener
      }
    }
    try {
      proc.stdin.end();
    } catch {
      // ignore
    }
  });
}

/**
 * Manages persistent, isolated Docker/Podman sandbox containers for Nexus AI.
 *
 * Each engagement gets one container per network mode, all sharing the named
 * workspace volume:
 *   container (isolated): nexus-sandbox-<sessionId>
 *   container (bridge):   nexus-sandbox-<sessionId>-bridge
 *   volume:               nexus-workspace-<sessionId> mounted at /workspace
 *
 * Multiple commands/shells can run concurrently (in the same or different
 * network containers) without replacing or terminating each other's container.
 *
 * Isolation defaults: read-only root filesystem, all capabilities dropped,
 * no-new-privileges, pids/memory/cpu limits, network disabled.
 */
export class SandboxManager {
  constructor() {
    /** @type {Map<string, Record<string, any>>} */
    this.sessions = new Map();
    /** @type {Map<string, Record<string, any>>} */
    this.runs = new Map();
    /** @type {Map<string, Promise<any>>} */
    this.sessionQueues = new Map();
    /** @type {Map<string, string>} */
    this.lastSessionKey = new Map();
    /** @type {Promise<Record<string, any>> | null} */
    this.daemonStartPromise = null;
  }

  static toSessionId(projectId) {
    const cleaned = String(projectId || 'default')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return cleaned || 'default';
  }

  async getStatus() {
    const res = await runDocker(['version', '--format', '{{.Server.Version}}'], { timeoutMs: 4000 });
    const available = res.code === 0 && !res.error;
    let autoStartSupported = false;
    if (!available) {
      const cliResolutionError = res.code === -1 && /ENOENT|not found/i.test(res.error || '');
      if (!cliResolutionError) {
        const desktopProbe = await runDocker(['desktop', 'version'], { timeoutMs: 2500 });
        autoStartSupported = desktopProbe.code === 0 || Boolean(resolveDockerDesktopApp());
      }
    }
    return {
      available,
      backend: 'docker',
      dockerBin: DOCKER_BIN,
      version: available ? res.stdout.trim() : undefined,
      preferredImage: PREFERRED_IMAGE,
      fallbackImage: FALLBACK_IMAGE,
      defaultNetwork: ALLOWED_NETWORKS.has(DEFAULT_NETWORK) ? DEFAULT_NETWORK : 'none',
      autoStartSupported,
      startTimeoutMs: DEFAULT_DOCKER_START_TIMEOUT_MS,
      error: available
        ? undefined
        : res.stderr.trim() || res.error || 'Docker/Podman daemon is unreachable.',
      activeSessions: this.sessions.size,
      activeRuns: this.runs.size,
    };
  }

  async launchDockerDaemon(timeoutMs) {
    // Preferred: Docker Desktop CLI plugin (works on Windows/macOS and recent Linux installs).
    const desktopStart = await runDocker(['desktop', 'start'], {
      timeoutMs: Math.min(timeoutMs, 75_000),
      maxBytes: 64 * 1024,
    });
    const cliMessage = [desktopStart.stderr, desktopStart.stdout, desktopStart.error]
      .filter(Boolean)
      .join(' ')
      .trim();

    if (desktopStart.code === 0 && !desktopStart.timedOut) {
      return { ok: true, via: 'docker desktop start' };
    }
    if (desktopStart.timedOut) {
      // Docker Desktop may still be booting in the background; let readiness polling decide.
      return { ok: true, via: 'docker desktop start' };
    }
    // Never guess a GUI path when the configured Docker CLI itself does not exist.
    if (desktopStart.code === -1 && /ENOENT|not found/i.test(cliMessage)) {
      return {
        ok: false,
        error: `Docker CLI "${DOCKER_BIN}" was not found. Install Docker Desktop or Podman.`,
      };
    }

    if (process.platform === 'win32') {
      const appPath = resolveDockerDesktopApp();
      if (!appPath) {
        return {
          ok: false,
          error: cliMessage || 'Docker Desktop executable was not found on this machine.',
        };
      }
      const launched = await spawnDetached(appPath, []);
      if (!launched.ok) {
        return { ok: false, error: `Failed to launch Docker Desktop: ${launched.error}` };
      }
      return { ok: true, via: appPath };
    }

    if (process.platform === 'darwin') {
      const launched = await spawnDetached('/usr/bin/open', ['-a', 'Docker']);
      if (launched.ok) return { ok: true, via: 'open -a Docker' };
      return { ok: false, error: cliMessage || launched.error };
    }

    const launched = await spawnDetached('systemctl', ['--user', 'start', 'docker-desktop']);
    if (launched.ok) return { ok: true, via: 'systemctl --user start docker-desktop' };
    return {
      ok: false,
      error:
        cliMessage ||
        'Could not start Docker automatically. Start the Docker daemon/service manually and retry.',
    };
  }

  /**
   * Ensures the Docker/Podman daemon is reachable. When `autoStart` is true and the
   * daemon is offline, attempts to launch Docker Desktop (or the desktop CLI plugin)
   * and polls until the engine accepts commands or the timeout elapses.
   */
  async ensureDaemonAvailable({ autoStart = false, timeoutMs = DEFAULT_DOCKER_START_TIMEOUT_MS } = {}) {
    const timeout = clampInt(timeoutMs, 5_000, 300_000, DEFAULT_DOCKER_START_TIMEOUT_MS);
    const initial = await this.getStatus();
    if (initial.available) {
      return { ok: true, available: true, started: false, version: initial.version };
    }
    if (!autoStart) {
      return {
        ok: false,
        available: false,
        started: false,
        error: initial.error || 'Docker/Podman daemon is unreachable.',
      };
    }

    if (!this.daemonStartPromise) {
      this.daemonStartPromise = (async () => {
        const launch = await this.launchDockerDaemon(timeout);
        if (!launch.ok) {
          return {
            ok: false,
            available: false,
            started: false,
            error: launch.error || 'Failed to start Docker Desktop.',
          };
        }
        const deadline = Date.now() + timeout;
        let lastError = '';
        while (Date.now() < deadline) {
          await sleep(1000);
          const probe = await runDocker(['version', '--format', '{{.Server.Version}}'], {
            timeoutMs: 4000,
          });
          if (probe.code === 0 && !probe.error) {
            return {
              ok: true,
              available: true,
              started: true,
              version: probe.stdout.trim(),
              via: launch.via,
            };
          }
          lastError = probe.stderr.trim() || probe.error || lastError;
        }
        return {
          ok: false,
          available: false,
          started: false,
          error: `Docker did not become ready within ${Math.round(timeout / 1000)}s${
            lastError ? ` (${lastError})` : ''
          }. Start Docker Desktop manually and retry.`,
        };
      })().finally(() => {
        this.daemonStartPromise = null;
      });
    }
    return this.daemonStartPromise;
  }

  /**
   * Ensures the named workspace volume is writable by the unprivileged
   * `sandbox` user (UID/GID 1000). Volumes first created by the root-running
   * Alpine fallback are root-owned, so they need a one-time migration when the
   * preferred image takes over. Runs only during container (re)creation.
   */
  async prepareWorkspaceOwnership(volume, image) {
    const res = await runDocker(
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--cap-add',
        'CHOWN',
        '--cap-add',
        'FOWNER',
        '--cap-add',
        'DAC_OVERRIDE',
        '--security-opt',
        'no-new-privileges',
        '--user',
        '0:0',
        '--entrypoint',
        '/bin/chown',
        '-v',
        `${volume}:/workspace`,
        image,
        '-R',
        '1000:1000',
        '/workspace',
      ],
      { timeoutMs: 20_000, maxBytes: 64 * 1024 }
    );
    if (res.code !== 0) {
      throw new Error(
        `Failed to prepare workspace volume "${volume}": ${res.stderr.trim() || res.error || 'chown failed'}`
      );
    }
  }

  async ensureSession({
    projectId,
    network,
    memoryMb,
    cpus,
    pidsLimit,
    autoStartDaemon = true,
    startTimeoutMs,
    preferCached = false,
  } = {}) {
    const sid = SandboxManager.toSessionId(projectId);
    const net = resolveRequestedNetwork(network);
    const key = sessionKeyFor(sid, net);
    if (preferCached) {
      const cached = this.sessions.get(key);
      if (cached?.container) {
        this.lastSessionKey.set(sid, key);
        return { ...cached, created: false, daemonStarted: false, cached: true };
      }
    }
    // Serialize container setup per engagement so concurrent commands, shells
    // and pipelines cannot race to create/replace the same container.
    const previous = this.sessionQueues.get(sid) || Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(() =>
        this.ensureSessionUnlocked({
          projectId,
          sid,
          network,
          memoryMb,
          cpus,
          pidsLimit,
          autoStartDaemon,
          startTimeoutMs,
        })
      );
    this.sessionQueues.set(sid, task);
    try {
      return await task;
    } finally {
      if (this.sessionQueues.get(sid) === task) this.sessionQueues.delete(sid);
    }
  }

  async ensureSessionUnlocked({
    projectId,
    sid,
    network,
    memoryMb,
    cpus,
    pidsLimit,
    autoStartDaemon = true,
    startTimeoutMs,
  }) {
    const net = resolveRequestedNetwork(network);
    const key = sessionKeyFor(sid, net);
    const volume = `nexus-workspace-${sid}`;
    const defaultContainer = containerNameFor(sid, net);
    const alternateContainer = `${defaultContainer}-alt`;
    const cached = this.sessions.get(key);
    const candidates = [];
    if (cached?.container) candidates.push(cached.container);
    if (!candidates.includes(defaultContainer)) candidates.push(defaultContainer);
    if (!candidates.includes(alternateContainer)) candidates.push(alternateContainer);

    const daemon = await this.ensureDaemonAvailable({
      autoStart: autoStartDaemon !== false,
      timeoutMs: startTimeoutMs,
    });
    if (!daemon.ok) {
      throw new Error(`Docker/Podman daemon unavailable: ${daemon.error || 'unknown error'}`);
    }

    // Choose the richest available image, falling back to a tiny base image.
    let image = PREFERRED_IMAGE;
    const imageCheck = await runDocker(['image', 'inspect', image], { timeoutMs: 8000 });
    if (imageCheck.code !== 0) {
      image = FALLBACK_IMAGE;
    }
    const desiredImage = await runDocker(['image', 'inspect', image, '--format', '{{.Id}}'], {
      timeoutMs: 8000,
    });
    const desiredImageId = desiredImage.code === 0 ? desiredImage.stdout.trim() : '';

    const blockedNames = new Set();
    for (const container of candidates) {
      const existing = await runDocker(['inspect', container], { timeoutMs: 8000 });
      if (existing.code !== 0) continue;
      let info = null;
      try {
        info = JSON.parse(existing.stdout)?.[0] || null;
      } catch {
        info = null;
      }
      const existingImageId = String(info?.Image || '').trim();
      const existingImageRef = String(info?.Config?.Image || '').trim();
      const existingNetwork = String(info?.HostConfig?.NetworkMode || '').trim();
      const activeRuns = [...this.runs.values()].filter(
        (entry) => entry.sessionId === sid && entry.container === container
      );
      const imageOutdated =
        Boolean(desiredImageId) && Boolean(existingImageId) && existingImageId !== desiredImageId;
      const networkMismatch = ALLOWED_NETWORKS.has(existingNetwork) && existingNetwork !== net;

      // Never kill or replace a container while commands are still running in
      // it. Leave live shells/commands on their network untouched and use a
      // separate container for the requested network (same workspace volume).
      if (networkMismatch && activeRuns.length > 0) {
        blockedNames.add(container);
        continue;
      }

      if ((imageOutdated || networkMismatch) && activeRuns.length === 0) {
        // Safe to replace: nothing is running in this container. The named
        // workspace volume is retained, so files survive the replacement.
        const removed = await runDocker(['rm', '-f', container], { timeoutMs: 20_000 });
        if (removed.code !== 0) {
          throw new Error(
            `Failed to replace outdated sandbox container "${container}": ${removed.stderr.trim() || removed.error || 'docker rm failed'}`
          );
        }
        if (this.sessions.get(key)?.container === container) this.sessions.delete(key);
        if (this.lastSessionKey.get(sid) === key) this.lastSessionKey.delete(sid);
        continue;
      }

      // Reuse the existing container. If its image is outdated but commands
      // are active, keep it for now and upgrade once the container is idle.
      const isRunning = info?.State?.Running === true;
      if (!isRunning) {
        const start = await runDocker(['start', container], { timeoutMs: 15_000 });
        if (start.code !== 0) {
          throw new Error(
            `Failed to start existing sandbox container "${container}": ${start.stderr.trim() || start.error || 'docker start failed'}`
          );
        }
      }
      const meta = {
        sessionId: sid,
        container,
        volume,
        workspace: '/workspace',
        image: existingImageRef || cached?.image || image,
        network: ALLOWED_NETWORKS.has(existingNetwork) ? existingNetwork : net,
        projectId: String(projectId || 'default'),
        createdAt: cached?.createdAt || Date.parse(info?.Created || '') || Date.now(),
        upgradeDeferred: Boolean(imageOutdated && activeRuns.length > 0),
      };
      this.sessions.set(key, meta);
      this.lastSessionKey.set(sid, key);
      return { ...meta, created: false, daemonStarted: Boolean(daemon.started) };
    }

    let createContainer = defaultContainer;
    if (blockedNames.has(createContainer)) {
      createContainer = alternateContainer;
      if (blockedNames.has(createContainer)) {
        createContainer = `${alternateContainer}-${Date.now().toString(36)}`;
      }
    }

    await runDocker(['volume', 'create', volume], { timeoutMs: 10_000 });
    if (image !== FALLBACK_IMAGE) {
      await this.prepareWorkspaceOwnership(volume, image);
    }

    const mem = clampInt(memoryMb, 128, 8192, 1024);
    const cpu = Math.min(8, Math.max(0.25, Number(cpus) || 1));
    const pids = clampInt(pidsLimit, 32, 4096, 256);

    const runArgs = [
      'run',
      '-d',
      '--name',
      createContainer,
      '--hostname',
      'nexus-sandbox',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,nosuid,size=64m',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      String(pids),
      '--memory',
      `${mem}m`,
      '--cpus',
      String(cpu),
      '--network',
      net,
      '--env',
      'HOME=/workspace',
      '--env',
      'TMPDIR=/tmp',
      '-v',
      `${volume}:/workspace`,
      '--workdir',
      '/workspace',
      image,
      'sleep',
      'infinity',
    ];

    const run = await runDocker(runArgs, { timeoutMs: 60_000 });
    if (run.code !== 0) {
      throw new Error(
        `Failed to launch sandbox container (${image}): ${run.stderr.trim() || run.error || 'docker run failed'}`
      );
    }

    const meta = {
      sessionId: sid,
      container: createContainer,
      volume,
      workspace: '/workspace',
      image,
      network: net,
      projectId: String(projectId || 'default'),
      createdAt: Date.now(),
    };
    this.sessions.set(key, meta);
    this.lastSessionKey.set(sid, key);
    return { ...meta, created: true, daemonStarted: Boolean(daemon.started) };
  }

  /**
   * Spawns a streaming command inside the session container.
   * Emits `started`, `stdout`, `stderr`, `error`, and `exit` events via `onEvent`.
   * Returns `{ runId, done }` synchronously so callers can stream and write stdin.
   */
  exec({ sessionId, network, command, cwd, timeoutMs = DEFAULT_EXEC_TIMEOUT_MS, env, onEvent } = {}) {
    const sid = SandboxManager.toSessionId(sessionId);
    const net = resolveRequestedNetwork(network);
    const meta = this.sessions.get(sessionKeyFor(sid, net));
    const container = meta?.container || containerNameFor(sid, net);
    const runId = crypto.randomUUID();

    const emit = (event) => {
      if (typeof onEvent !== 'function') return;
      try {
        onEvent(event);
      } catch {
        // listener failures must never break process handling
      }
    };

    emit({ type: 'started', runId });

    const cmdStr = String(command ?? '');
    const reject = (error, exitCode = 2) => {
      emit({ type: 'error', runId, error });
      emit({ type: 'exit', runId, exitCode, durationMs: 0, truncated: false, timedOut: false, stopped: false });
      return {
        runId,
        done: Promise.resolve({ runId, exitCode, durationMs: 0, stdout: '', stderr: '', error }),
      };
    };

    if (!cmdStr.trim()) return reject('Empty command rejected.');
    if (cmdStr.length > MAX_COMMAND_LENGTH) {
      return reject(`Command exceeds ${MAX_COMMAND_LENGTH} characters.`);
    }

    const workdir = normalizeWorkspacePath(cwd, { allowRoot: true }) || '/workspace';
    // On the rich sandbox image, run the command as its own session/process
    // group leader and record its PID in /tmp so stop/timeout can terminate
    // the whole in-container process tree (killing only the host `docker exec`
    // client would leave the container process orphaned).
    const pidFile = `/tmp/nexus-sandbox-${runId}.pid`;
    const useSetsid = Boolean(meta?.image && meta.image !== FALLBACK_IMAGE);
    const cmdArr = useSetsid
      ? [
          '/bin/sh',
          '-c',
          'exec setsid -w /bin/sh -c \'echo $$ > "$1"; shift; exec /bin/sh -lc "$1"\' nexus-run "$1" "$2"',
          'nexus-run',
          pidFile,
          cmdStr,
        ]
      : ['/bin/sh', '-lc', cmdStr];
    const envArr = [];
    if (env && typeof env === 'object') {
      for (const [key, value] of Object.entries(env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        envArr.push(`${key}=${String(value).slice(0, 2000)}`);
      }
    }

    const startedAt = Date.now();
    const timeout = clampInt(timeoutMs, 1000, MAX_EXEC_TIMEOUT_MS, DEFAULT_EXEC_TIMEOUT_MS);

    if (canUseDirectEngineApi()) {
      return this.execViaEngineApi({
        runId,
        sid,
        net,
        container,
        workdir,
        cmdArr,
        envArr,
        startedAt,
        timeout,
        emit,
        fallbackToCli: () =>
          this.execViaCli({
            runId,
            sid,
            container,
            workdir,
            envArr,
            cmdArr,
            startedAt,
            timeout,
            emit,
          }),
      });
    }

    return this.execViaCli({
      runId,
      sid,
      container,
      workdir,
      envArr,
      cmdArr,
      startedAt,
      timeout,
      emit,
    });
  }

  execViaEngineApi({
    runId,
    sid,
    net,
    container,
    workdir,
    cmdArr,
    envArr,
    startedAt,
    timeout,
    emit,
    fallbackToCli,
  }) {
    let stdout = '';
    let stderr = '';
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    let settled = false;
    let streamedOutput = false;
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const entry = {
      proc: null,
      socket: null,
      req: null,
      sessionId: sid,
      container,
      startedAt,
      timedOut: false,
      stopped: false,
    };
    this.runs.set(runId, entry);

    const pushOut = (text) => {
      if (!text) return;
      streamedOutput = true;
      if (outLen + text.length > MAX_RUN_OUTPUT_BYTES) {
        if (!truncated) {
          truncated = true;
          emit({ type: 'stderr', runId, data: '\n[output truncated: stream limit reached]\n' });
        }
        return;
      }
      outLen += text.length;
      stdout += text;
      emit({ type: 'stdout', runId, data: text });
    };

    const pushErr = (text) => {
      if (!text) return;
      streamedOutput = true;
      if (errLen + text.length > MAX_RUN_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      errLen += text.length;
      stderr += text;
      emit({ type: 'stderr', runId, data: text });
    };

    const done = new Promise((resolve) => {
      let timer = null;

      const finish = (exitCode, signal) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        pushOut(stdoutDecoder.end());
        pushErr(stderrDecoder.end());
        this.runs.delete(runId);
        if (entry.socket && !entry.socket.destroyed) {
          try {
            entry.socket.destroy();
          } catch {
            // already closed
          }
        }
        const durationMs = Date.now() - startedAt;
        emit({
          type: 'exit',
          runId,
          exitCode,
          signal: signal || undefined,
          durationMs,
          truncated,
          timedOut: entry.timedOut,
          stopped: entry.stopped,
        });
        resolve({
          runId,
          exitCode,
          signal: signal || undefined,
          durationMs,
          stdout,
          stderr,
          truncated,
          timedOut: entry.timedOut,
          stopped: entry.stopped,
        });
      };

      const startTimer = () => {
        timer = setTimeout(() => {
          entry.timedOut = true;
          this.terminateRemoteRun(entry.container, runId, 'SIGKILL');
          if (entry.socket && !entry.socket.destroyed) entry.socket.destroy();
          else if (entry.req) entry.req.destroy();
        }, timeout);
      };

      const runOnce = async (retried = false) => {
        let createRes;
        try {
          createRes = await dockerEngineJson(
            'POST',
            `/containers/${encodeURIComponent(entry.container)}/exec`,
            {
              AttachStdin: true,
              AttachStdout: true,
              AttachStderr: true,
              WorkingDir: workdir,
              Env: envArr.length > 0 ? envArr : undefined,
              Cmd: cmdArr,
            },
            10_000
          );
        } catch {
          if (!streamedOutput && !entry.stopped) {
            this.runs.delete(runId);
            const fallback = fallbackToCli();
            resolve(await fallback.done);
            return;
          }
          finish(null, undefined);
          return;
        }

        if ((createRes.status === 404 || createRes.status === 409) && !retried && !entry.stopped) {
          this.sessions.delete(sessionKeyFor(sid, net));
          try {
            const refreshed = await this.ensureSession({
              projectId: sid,
              network: net,
              preferCached: false,
            });
            entry.container = refreshed.container;
            await runOnce(true);
            return;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            emit({ type: 'error', runId, error: msg });
            finish(null, undefined);
            return;
          }
        }

        const execId = createRes.json?.Id;
        if (!execId || createRes.status < 200 || createRes.status >= 300) {
          const msg =
            createRes.json?.message || createRes.text || `Docker exec create failed (${createRes.status})`;
          emit({ type: 'error', runId, error: msg });
          finish(null, undefined);
          return;
        }

        startTimer();
        const body = JSON.stringify({ Detach: false, Tty: false });
        let frameBuf = Buffer.alloc(0);
        const drainFrames = () => {
          while (frameBuf.length >= 8) {
            const streamType = frameBuf[0];
            const size = frameBuf.readUInt32BE(4);
            if (frameBuf.length < 8 + size) break;
            const payload = frameBuf.subarray(8, 8 + size);
            frameBuf = frameBuf.subarray(8 + size);
            if (streamType === 1) pushOut(stdoutDecoder.write(payload));
            else if (streamType === 2) pushErr(stderrDecoder.write(payload));
          }
        };

        const resolveExitCode = async () => {
          if (entry.stopped || entry.timedOut) {
            finish(null, undefined);
            return;
          }
          try {
            const inspectRes = await dockerEngineJson('GET', `/exec/${execId}/json`, undefined, 5000);
            const code =
              typeof inspectRes.json?.ExitCode === 'number' ? inspectRes.json.ExitCode : null;
            finish(code, undefined);
          } catch {
            finish(null, undefined);
          }
        };

        const req = http.request({
          socketPath: DOCKER_SOCKET_PATH,
          path: `/exec/${execId}/start`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            Connection: 'Upgrade',
            Upgrade: 'tcp',
          },
        });
        entry.req = req;

        req.on('upgrade', (_res, socket, head) => {
          entry.socket = socket;
          if (head?.length) {
            frameBuf = Buffer.concat([frameBuf, head]);
            drainFrames();
          }
          socket.on('data', (chunk) => {
            frameBuf = Buffer.concat([frameBuf, chunk]);
            drainFrames();
          });
          socket.on('end', () => {
            void resolveExitCode();
          });
          socket.on('close', () => {
            if (!settled) void resolveExitCode();
          });
          socket.on('error', (err) => {
            if (!entry.stopped && !entry.timedOut && !settled) {
              emit({ type: 'error', runId, error: err.message });
              finish(null, undefined);
            }
          });
        });

        req.on('response', (res) => {
          const chunks = [];
          res.on('data', (d) => chunks.push(d));
          res.on('end', () => {
            if (!settled) {
              const msg = Buffer.concat(chunks).toString('utf8').trim() || `Docker exec start failed (${res.statusCode})`;
              emit({ type: 'error', runId, error: msg });
              finish(null, undefined);
            }
          });
        });

        req.on('error', (err) => {
          if (!entry.stopped && !entry.timedOut && !settled) {
            emit({ type: 'error', runId, error: err.message });
            finish(null, undefined);
          }
        });

        req.write(body);
        req.end();
      };

      void runOnce(false);
    });

    return { runId, done };
  }

  execViaCli({ runId, sid, container, workdir, envArr, cmdArr, startedAt, timeout, emit }) {
    const args = ['exec', '-i', '-w', workdir];
    for (const pair of envArr) args.push('-e', pair);
    args.push(container, ...cmdArr);

    let stdout = '';
    let stderr = '';
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    let settled = false;

    let proc;
    try {
      proc = spawn(DOCKER_BIN, args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emit({ type: 'error', runId, error: `Failed to spawn ${DOCKER_BIN}: ${message}` });
      const durationMs = Date.now() - startedAt;
      emit({ type: 'exit', runId, exitCode: null, durationMs, truncated: false, timedOut: false, stopped: false });
      return {
        runId,
        done: Promise.resolve({ runId, exitCode: null, durationMs, stdout: '', stderr: '', error: message }),
      };
    }

    const entry = {
      proc,
      sessionId: sid,
      container,
      startedAt,
      timedOut: false,
      stopped: false,
    };
    this.runs.set(runId, entry);

    const done = new Promise((resolve) => {
      const finish = (exitCode, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.runs.delete(runId);
        const durationMs = Date.now() - startedAt;
        emit({
          type: 'exit',
          runId,
          exitCode,
          signal: signal || undefined,
          durationMs,
          truncated,
          timedOut: entry.timedOut,
          stopped: entry.stopped,
        });
        resolve({
          runId,
          exitCode,
          signal: signal || undefined,
          durationMs,
          stdout,
          stderr,
          truncated,
          timedOut: entry.timedOut,
          stopped: entry.stopped,
        });
      };

      const timer = setTimeout(() => {
        entry.timedOut = true;
        this.terminateRemoteRun(entry.container, runId, 'SIGKILL');
        try {
          proc.kill();
        } catch {
          // already gone
        }
      }, timeout);

      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');

      proc.stdout.on('data', (chunk) => {
        const text = String(chunk);
        if (outLen + text.length > MAX_RUN_OUTPUT_BYTES) {
          if (!truncated) {
            truncated = true;
            emit({ type: 'stderr', runId, data: '\n[output truncated: stream limit reached]\n' });
          }
          return;
        }
        outLen += text.length;
        stdout += text;
        emit({ type: 'stdout', runId, data: text });
      });

      proc.stderr.on('data', (chunk) => {
        const text = String(chunk);
        if (errLen + text.length > MAX_RUN_OUTPUT_BYTES) {
          truncated = true;
          return;
        }
        errLen += text.length;
        stderr += text;
        emit({ type: 'stderr', runId, data: text });
      });

      proc.stdin.on('error', () => {
        // stdin closed because the command exited
      });

      proc.on('error', (err) => {
        const message = err instanceof Error ? err.message : String(err);
        emit({ type: 'error', runId, error: message });
        finish(null, undefined);
      });

      proc.on('close', (code, signal) => {
        finish(typeof code === 'number' ? code : null, signal);
      });
    });

    return { runId, done };
  }

  writeStdin(runId, data) {
    const entry = this.runs.get(runId);
    if (!entry) return false;
    if (entry.socket && !entry.socket.destroyed) {
      try {
        entry.socket.write(String(data ?? ''));
        return true;
      } catch {
        return false;
      }
    }
    if (!entry.proc?.stdin || entry.proc.stdin.destroyed) return false;
    try {
      entry.proc.stdin.write(String(data ?? ''));
      return true;
    } catch {
      return false;
    }
  }

  terminateRemoteRun(container, runId, signal = 'SIGTERM') {
    const pidFile = `/tmp/nexus-sandbox-${runId}.pid`;
    const killSignal = signal === 'SIGKILL' ? 'KILL' : 'TERM';
    const script = [
      'pid="$(cat "$1" 2>/dev/null || true)"',
      'if [ -n "$pid" ]; then',
      `  pkill -${killSignal} -g "$pid" 2>/dev/null || true`,
      '  if [ "$2" != "KILL" ]; then sleep 0.3; pkill -KILL -g "$pid" 2>/dev/null || true; fi',
      'fi',
      'rm -f "$1"',
    ].join('\n');
    void runDocker(
      ['exec', container, '/bin/sh', '-c', script, 'nexus-stop', pidFile, killSignal],
      { timeoutMs: 5000, maxBytes: 4096 }
    );
  }

  stopRun(runId, signal = 'SIGTERM') {
    const entry = this.runs.get(runId);
    if (!entry) return false;
    entry.stopped = true;
    this.terminateRemoteRun(entry.container, runId, signal);
    if (entry.socket && !entry.socket.destroyed) {
      try {
        entry.socket.destroy();
      } catch {
        return false;
      }
      return true;
    }
    if (entry.req && !entry.req.destroyed) {
      try {
        entry.req.destroy();
      } catch {
        return false;
      }
      return true;
    }
    try {
      entry.proc?.kill(signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM');
    } catch {
      return false;
    }
    return true;
  }

  async deleteSession(projectId) {
    const sid = SandboxManager.toSessionId(projectId);
    const containers = new Set([
      containerNameFor(sid, 'none'),
      containerNameFor(sid, 'bridge'),
      `${containerNameFor(sid, 'none')}-alt`,
      `${containerNameFor(sid, 'bridge')}-alt`,
    ]);
    for (const [key, meta] of [...this.sessions.entries()]) {
      if (meta.sessionId !== sid) continue;
      containers.add(meta.container);
      this.sessions.delete(key);
      if (this.lastSessionKey.get(sid) === key) this.lastSessionKey.delete(sid);
    }
    for (const [runId, entry] of [...this.runs.entries()]) {
      if (entry.sessionId === sid) {
        try {
          if (entry.socket && !entry.socket.destroyed) entry.socket.destroy();
          else if (entry.req && !entry.req.destroyed) entry.req.destroy();
          else entry.proc?.kill();
        } catch {
          // ignore
        }
        this.runs.delete(runId);
      }
    }
    let removed = false;
    let ok = true;
    let output = '';
    let error = '';
    for (const container of containers) {
      const res = await runDocker(['rm', '-f', container], { timeoutMs: 20_000 });
      output += `${res.stdout}${res.stderr}`;
      if (res.code === 0) {
        removed = true;
        continue;
      }
      // Missing containers are expected when an engagement only ever used one
      // network mode (or was already removed).
      if (/no such container/i.test(`${res.stderr}${res.stdout}${res.error || ''}`)) continue;
      ok = false;
      error = res.stderr.trim() || res.error || 'docker rm failed';
    }
    return {
      ok,
      removed,
      output: output.trim(),
      error: ok ? undefined : error,
    };
  }

  containerFor(projectId, network) {
    const sid = SandboxManager.toSessionId(projectId);
    if (network) {
      const explicit = this.sessions.get(sessionKeyFor(sid, resolveRequestedNetwork(network)));
      if (explicit) return explicit.container;
    }
    const lastKey = this.lastSessionKey.get(sid);
    if (lastKey) {
      const meta = this.sessions.get(lastKey);
      if (meta) return meta.container;
    }
    for (const meta of this.sessions.values()) {
      if (meta.sessionId === sid) return meta.container;
    }
    return containerNameFor(sid, resolveRequestedNetwork(network));
  }

  async listFiles(projectId, dir = '/workspace') {
    const target = normalizeWorkspacePath(dir, { allowRoot: true });
    if (!target) return { ok: false, error: 'Path must stay inside /workspace.' };
    const container = this.containerFor(projectId);
    const res = await runDocker(['exec', container, 'ls', '-la', target], {
      timeoutMs: 10_000,
      maxBytes: 256 * 1024,
    });
    return {
      ok: res.code === 0,
      path: target,
      listing: res.stdout,
      error: res.code === 0 ? undefined : res.stderr.trim() || res.error || 'Failed to list directory.',
    };
  }

  async readFile(projectId, filePath) {
    const target = normalizeWorkspacePath(filePath, { allowRoot: false });
    if (!target) return { ok: false, error: 'File path must stay inside /workspace.' };
    const container = this.containerFor(projectId);
    const res = await runDocker(['exec', container, 'cat', target], {
      timeoutMs: 10_000,
      maxBytes: MAX_FILE_BYTES,
    });
    return {
      ok: res.code === 0,
      path: target,
      content: res.stdout,
      truncated: res.truncated,
      error: res.code === 0 ? undefined : res.stderr.trim() || res.error || 'Failed to read file.',
    };
  }

  async writeFile(projectId, filePath, content) {
    const target = normalizeWorkspacePath(filePath, { allowRoot: false });
    if (!target) return { ok: false, error: 'File path must stay inside /workspace.' };
    const container = this.containerFor(projectId);
    const text = String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
      return { ok: false, error: `File exceeds ${MAX_FILE_BYTES} byte sandbox limit.` };
    }
    const dir = path.posix.dirname(target);
    const mkdir = await runDocker(['exec', container, 'mkdir', '-p', dir], { timeoutMs: 10_000 });
    if (mkdir.code !== 0) {
      return { ok: false, error: mkdir.stderr.trim() || mkdir.error || 'Failed to prepare directory.' };
    }
    // `$1` keeps the workspace path as a positional arg so it can never be interpreted as shell code.
    const res = await runDocker(
      ['exec', '-i', container, 'sh', '-c', 'cat > "$1"', 'sh', target],
      { timeoutMs: 20_000, input: text }
    );
    return {
      ok: res.code === 0,
      path: target,
      bytes: Buffer.byteLength(text, 'utf8'),
      error: res.code === 0 ? undefined : res.stderr.trim() || res.error || 'Failed to write file.',
    };
  }
}
