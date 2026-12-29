export interface RunnerConfig {
  baseUrl: string;
  token: string;
}

export interface RunnerHealthStatus {
  available: boolean;
  reason?: string;
  version?: string;
  allowedBinaries?: string[];
  capabilities?: string[];
}

export interface SandboxSessionInfo {
  sessionId: string;
  container: string;
  volume: string;
  workspace: string;
  image: string;
  network: string;
  projectId?: string;
  createdAt?: number;
  created?: boolean;
  daemonStarted?: boolean;
}

export type SandboxStreamEvent =
  | { type: 'started'; runId: string }
  | { type: 'stdout'; runId: string; data: string }
  | { type: 'stderr'; runId: string; data: string }
  | { type: 'error'; runId?: string; error: string }
  | {
      type: 'exit';
      runId: string;
      exitCode: number | null;
      signal?: string;
      durationMs: number;
      truncated?: boolean;
      timedOut?: boolean;
      stopped?: boolean;
    };

export interface SandboxExecResult {
  ok: boolean;
  status: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
  runId?: string;
  exitCode?: number | null;
  signal?: string;
  durationMs?: number;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  timedOut?: boolean;
  stopped?: boolean;
  reason?: string;
}

export interface SandboxFileListResult {
  ok: boolean;
  path?: string;
  listing?: string;
  error?: string;
}

export interface SandboxFileReadResult {
  ok: boolean;
  path?: string;
  content?: string;
  truncated?: boolean;
  error?: string;
}

export interface SandboxFileWriteResult {
  ok: boolean;
  path?: string;
  bytes?: number;
  error?: string;
}

export interface SandboxStatusResult {
  ok: boolean;
  available?: boolean;
  version?: string;
  preferredImage?: string;
  fallbackImage?: string;
  defaultNetwork?: string;
  autoStartSupported?: boolean;
  startTimeoutMs?: number;
  error?: string;
  reason?: string;
}

export interface RunnerExecutionResult {
  executed: boolean;
  status: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  durationMs?: number;
  reason?: string;
}

export interface HttpReplayRelayRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  allowLocalhostFixtures?: boolean;
}

export interface HttpReplayRelayResult {
  status: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
  httpStatus?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: string;
  timingMs?: number;
  error?: string;
}

export interface ExtensionBridgeItem {
  id: string;
  receivedAt: number;
  kind: 'workspace' | 'har' | 'finding' | string;
  source?: string;
  data: unknown;
  rawJson?: string;
}

export interface ExtensionBridgeQueueResult {
  ok: boolean;
  items: ExtensionBridgeItem[];
  queued?: number;
  error?: string;
}

export interface VaultProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  sizeBytes: number;
  findingsCount: number;
  scopeCount: number;
  chatsCount: number;
}

export interface VaultListResult {
  ok: boolean;
  vaultDir?: string;
  projects: VaultProjectSummary[];
  error?: string;
}

export interface VaultSaveResult {
  ok: boolean;
  id?: string;
  savedAt?: number;
  vaultDir?: string;
  error?: string;
}

export interface VaultGetResult<TBundle = unknown> {
  ok: boolean;
  vaultDir?: string;
  bundle?: TBundle;
  error?: string;
}

const RUNNER_URL_KEY = 'nexus_runner_base_url';
const RUNNER_TOKEN_KEY = 'nexus_runner_token';
const DEFAULT_RUNNER_URL = 'http://127.0.0.1:8787';

/**
 * Ensures the optional companion runner endpoint is strictly bound to localhost loopback.
 * Prevents leaking companion bearer tokens to non-loopback remote hosts (`SEC-06` SSRF guard).
 */
export function isLoopbackRunnerUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

class CompanionRunnerClient {
  private autoBootstrapPromise: Promise<boolean> | null = null;

  public getConfig(): RunnerConfig {
    let baseUrl = DEFAULT_RUNNER_URL;
    let token = '';
    try {
      const savedUrl = sessionStorage.getItem(RUNNER_URL_KEY);
      if (savedUrl && isLoopbackRunnerUrl(savedUrl)) {
        baseUrl = savedUrl.replace(/\/+$/, '');
      }
      token = sessionStorage.getItem(RUNNER_TOKEN_KEY) || '';
    } catch {
      // sessionStorage unavailable in restricted environments
    }
    return { baseUrl, token };
  }

  public setConfig(config: Partial<RunnerConfig>): void {
    try {
      if (config.baseUrl !== undefined) {
        if (!config.baseUrl.trim()) {
          sessionStorage.removeItem(RUNNER_URL_KEY);
        } else if (isLoopbackRunnerUrl(config.baseUrl)) {
          sessionStorage.setItem(RUNNER_URL_KEY, config.baseUrl.trim().replace(/\/+$/, ''));
        } else {
          throw new Error('Companion runner URL must target localhost / 127.0.0.1 loopback only.');
        }
      }
      if (config.token !== undefined) {
        if (config.token.trim()) {
          sessionStorage.setItem(RUNNER_TOKEN_KEY, config.token.trim());
        } else {
          sessionStorage.removeItem(RUNNER_TOKEN_KEY);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('loopback')) {
        throw err;
      }
    }
  }

  public isConfigured(): boolean {
    const { baseUrl, token } = this.getConfig();
    return Boolean(token && isLoopbackRunnerUrl(baseUrl));
  }

  public async checkHealth(timeoutMs = 2000): Promise<RunnerHealthStatus> {
    const { baseUrl } = this.getConfig();
    if (!isLoopbackRunnerUrl(baseUrl)) {
      return { available: false, reason: 'Invalid non-loopback runner URL rejected.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { available: false, reason: `HTTP ${res.status} from local runner.` };
      }
      const data = (await res.json()) as {
        status?: string;
        version?: string;
        allowedBinaries?: string[];
        capabilities?: string[];
      };
      return {
        available: data.status === 'ok',
        version: data.version || '1.0.0',
        allowedBinaries: data.allowedBinaries || [],
        capabilities: data.capabilities || [],
      };
    } catch (err) {
      return {
        available: false,
        reason: err instanceof Error ? err.message : 'Local nexus-runner unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async executeCommand(
    argv: string[],
    projectId: string,
    timeoutMs = 60_000
  ): Promise<RunnerExecutionResult> {
    const { baseUrl, token } = this.getConfig();
    if (!token) {
      return {
        executed: false,
        status: 'requires_local_runner',
        reason: 'Missing companion runner bearer token in sessionStorage.',
      };
    }
    if (!isLoopbackRunnerUrl(baseUrl)) {
      return {
        executed: false,
        status: 'blocked',
        reason: 'Runner URL rejected: only localhost/127.0.0.1 loopback endpoints are permitted.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs + 2000);
    try {
      const res = await fetch(`${baseUrl}/api/exec`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ argv, projectId, timeoutMs }),
        signal: controller.signal,
      });
      const payload = (await res.json().catch(() => ({}))) as {
        executed?: boolean;
        exitCode?: number;
        stdout?: string;
        stderr?: string;
        durationMs?: number;
        error?: string;
      };
      if (res.status === 401 || res.status === 403) {
        return {
          executed: false,
          status: 'blocked',
          reason: payload.error || `Companion runner authentication/policy rejected (HTTP ${res.status}).`,
        };
      }
      if (!res.ok) {
        return {
          executed: false,
          status: 'error',
          reason: payload.error || `Runner failed with HTTP ${res.status}.`,
        };
      }
      return {
        executed: Boolean(payload.executed),
        status: payload.executed ? 'ok' : 'error',
        exitCode: payload.exitCode,
        stdout: payload.stdout || '',
        stderr: payload.stderr || '',
        durationMs: payload.durationMs,
        reason: payload.error,
      };
    } catch (err) {
      return {
        executed: false,
        status: 'requires_local_runner',
        reason:
          err instanceof Error
            ? `Companion runner offline: ${err.message}`
            : 'Companion runner unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async dispatchHttpReplay(req: HttpReplayRelayRequest): Promise<HttpReplayRelayResult> {
    const { baseUrl, token } = this.getConfig();
    if (!token) {
      return {
        status: 'requires_local_runner',
        error: 'Missing companion runner bearer token in sessionStorage.',
      };
    }
    if (!isLoopbackRunnerUrl(baseUrl)) {
      return {
        status: 'blocked',
        error: 'Runner URL rejected: only localhost/127.0.0.1 loopback endpoints are permitted.',
      };
    }

    const timeoutMs = req.timeoutMs ?? 8000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs + 2000);
    try {
      const res = await fetch(`${baseUrl}/api/http-replay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          url: req.url,
          method: req.method,
          headers: req.headers || {},
          body: req.body,
          timeoutMs,
          allowLocalhostFixtures: Boolean(req.allowLocalhostFixtures),
        }),
        signal: controller.signal,
      });

      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        blocked?: boolean;
        status?: number;
        statusText?: string;
        headers?: Record<string, string>;
        body?: string;
        timingMs?: number;
        error?: string;
      };

      if (res.status === 401 || res.status === 403 || payload.blocked) {
        return {
          status: 'blocked',
          httpStatus: res.status,
          error: payload.error || `Companion HTTP relay rejected request (HTTP ${res.status}).`,
        };
      }
      if (!res.ok || !payload.ok) {
        return {
          status: 'error',
          httpStatus: res.status,
          error: payload.error || `Companion HTTP relay failed with HTTP ${res.status}.`,
        };
      }

      return {
        status: 'ok',
        httpStatus: payload.status ?? 200,
        statusText: payload.statusText || 'OK',
        headers: payload.headers || {},
        body: payload.body ?? '',
        timingMs: payload.timingMs,
      };
    } catch (err) {
      return {
        status: 'requires_local_runner',
        error:
          err instanceof Error
            ? `Companion runner offline: ${err.message}`
            : 'Companion runner unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private getRunnerAuth():
    | { ok: true; baseUrl: string; token: string }
    | { ok: false; status: 'blocked' | 'requires_local_runner'; reason: string } {
    const { baseUrl, token } = this.getConfig();
    if (!token) {
      return {
        ok: false,
        status: 'requires_local_runner',
        reason: 'Missing companion runner bearer token in sessionStorage.',
      };
    }
    if (!isLoopbackRunnerUrl(baseUrl)) {
      return {
        ok: false,
        status: 'blocked',
        reason: 'Runner URL rejected: only localhost/127.0.0.1 loopback endpoints are permitted.',
      };
    }
    return { ok: true, baseUrl, token };
  }

  private async sandboxJson<T extends { ok?: boolean; error?: string }>(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = 15_000
  ): Promise<{
    transport: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
    payload: T | null;
    reason?: string;
  }> {
    const auth = this.getRunnerAuth();
    if (!auth.ok) {
      return {
        transport: auth.status === 'blocked' ? 'blocked' : 'requires_local_runner',
        payload: null,
        reason: auth.reason,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${auth.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.token}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const payload = (await res.json().catch(() => null)) as T | null;
      if (!res.ok) {
        return {
          transport: res.status === 401 || res.status === 403 ? 'blocked' : 'error',
          payload,
          reason: payload?.error || `Companion runner request failed with HTTP ${res.status}.`,
        };
      }
      return { transport: 'ok', payload };
    } catch (err) {
      return {
        transport: 'requires_local_runner',
        payload: null,
        reason:
          err instanceof Error
            ? `Companion runner offline: ${err.message}`
            : 'Companion runner unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async sandboxStatus(timeoutMs = 8000): Promise<SandboxStatusResult> {
    const result = await this.sandboxJson<SandboxStatusResult & { available?: boolean }>(
      'GET',
      '/api/sandbox/status',
      undefined,
      timeoutMs
    );
    if (result.transport !== 'ok' || !result.payload) {
      return { ok: false, available: false, error: result.reason, reason: result.reason };
    }
    return { ...result.payload, ok: true };
  }

  public async sandboxCreateSession(
    projectId: string,
    options: {
      network?: 'none' | 'bridge';
      memoryMb?: number;
      cpus?: number;
      pidsLimit?: number;
      autoStartDaemon?: boolean;
      startTimeoutMs?: number;
    } = {}
  ): Promise<{
    ok: boolean;
    status: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
    session?: SandboxSessionInfo;
    reason?: string;
  }> {
    const result = await this.sandboxJson<{
      ok?: boolean;
      session?: SandboxSessionInfo;
      daemonStarted?: boolean;
      error?: string;
    }>(
      'POST',
      '/api/sandbox/sessions',
      { projectId, ...options },
      125_000
    );
    if (result.transport !== 'ok' || !result.payload?.ok || !result.payload.session) {
      return {
        ok: false,
        status: result.transport === 'ok' ? 'error' : result.transport,
        reason: result.reason || result.payload?.error || 'Sandbox session could not be started.',
      };
    }
    return {
      ok: true,
      status: 'ok',
      session: { ...result.payload.session, daemonStarted: Boolean(result.payload.daemonStarted) },
    };
  }

  public async sandboxDeleteSession(
    projectId: string
  ): Promise<{ ok: boolean; status: 'ok' | 'blocked' | 'error' | 'requires_local_runner'; reason?: string }> {
    const result = await this.sandboxJson<{ ok?: boolean; error?: string }>(
      'DELETE',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}`,
      undefined,
      25_000
    );
    if (result.transport !== 'ok' || !result.payload?.ok) {
      return {
        ok: false,
        status: result.transport === 'ok' ? 'error' : result.transport,
        reason: result.reason || result.payload?.error || 'Sandbox session removal failed.',
      };
    }
    return { ok: true, status: 'ok' };
  }

  public async sandboxListFiles(projectId: string, dir = '/workspace'): Promise<SandboxFileListResult> {
    const result = await this.sandboxJson<SandboxFileListResult & { ok?: boolean }>(
      'GET',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(dir)}`
    );
    if (!result.payload) return { ok: false, error: result.reason || 'Sandbox file listing failed.' };
    return { ...result.payload, ok: Boolean(result.payload.ok && result.transport === 'ok') };
  }

  public async sandboxReadFile(projectId: string, filePath: string): Promise<SandboxFileReadResult> {
    const result = await this.sandboxJson<SandboxFileReadResult & { ok?: boolean }>(
      'GET',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`
    );
    if (!result.payload) return { ok: false, error: result.reason || 'Sandbox file read failed.' };
    return { ...result.payload, ok: Boolean(result.payload.ok && result.transport === 'ok') };
  }

  public async sandboxWriteFile(
    projectId: string,
    filePath: string,
    content: string
  ): Promise<SandboxFileWriteResult> {
    const result = await this.sandboxJson<SandboxFileWriteResult & { ok?: boolean }>(
      'PUT',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}/file`,
      { path: filePath, content },
      25_000
    );
    if (!result.payload) return { ok: false, error: result.reason || 'Sandbox file write failed.' };
    return { ...result.payload, ok: Boolean(result.payload.ok && result.transport === 'ok') };
  }

  public async sandboxWriteStdin(projectId: string, runId: string, data: string): Promise<boolean> {
    const result = await this.sandboxJson<{ ok?: boolean; error?: string }>(
      'POST',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}/stdin`,
      { data },
      10_000
    );
    return Boolean(result.transport === 'ok' && result.payload?.ok);
  }

  public async sandboxSignal(projectId: string, runId: string, signal = 'SIGTERM'): Promise<boolean> {
    const result = await this.sandboxJson<{ ok?: boolean; error?: string }>(
      'POST',
      `/api/sandbox/sessions/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}/signal`,
      { signal },
      10_000
    );
    return Boolean(result.transport === 'ok' && result.payload?.ok);
  }

  /**
   * Runs a command inside the isolated Docker/Podman sandbox and consumes the
   * streamed NDJSON event response (stdout, stderr, exit) in real time.
   */
  public async sandboxExec(
    projectId: string,
    command: string,
    options: {
      cwd?: string;
      timeoutMs?: number;
      env?: Record<string, string>;
      network?: 'none' | 'bridge';
      onEvent?: (event: SandboxStreamEvent) => void;
      onRunId?: (runId: string) => void;
      signal?: AbortSignal;
    } = {}
  ): Promise<SandboxExecResult> {
    const auth = this.getRunnerAuth();
    if (!auth.ok) {
      return { ok: false, status: auth.status, reason: auth.reason };
    }

    let res: Response;
    try {
      res = await fetch(
        `${auth.baseUrl}/api/sandbox/sessions/${encodeURIComponent(projectId)}/exec`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({
            command,
            cwd: options.cwd,
            timeoutMs: options.timeoutMs,
            env: options.env,
            network: options.network,
          }),
          signal: options.signal,
        }
      );
    } catch (err) {
      return {
        ok: false,
        status: 'requires_local_runner',
        reason:
          err instanceof Error
            ? `Companion runner offline: ${err.message}`
            : 'Companion runner unreachable.',
      };
    }

    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        status: res.status === 401 || res.status === 403 ? 'blocked' : 'error',
        reason: payload.error || `Sandbox exec failed with HTTP ${res.status}.`,
      };
    }

    let stdout = '';
    let stderr = '';
    let runId: string | undefined;
    let exitCode: number | null | undefined;
    let signalName: string | undefined;
    let durationMs = 0;
    let truncated: boolean | undefined;
    let timedOut: boolean | undefined;
    let stopped: boolean | undefined;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event: SandboxStreamEvent;
      try {
        event = JSON.parse(trimmed) as SandboxStreamEvent;
      } catch {
        return;
      }
      if (event.type === 'started') {
        runId = event.runId;
        options.onRunId?.(event.runId);
      } else if (event.type === 'stdout') {
        stdout += event.data;
      } else if (event.type === 'stderr') {
        stderr += event.data;
      } else if (event.type === 'exit') {
        exitCode = event.exitCode;
        signalName = event.signal;
        durationMs = event.durationMs;
        truncated = event.truncated;
        timedOut = event.timedOut;
        stopped = event.stopped;
      }
      options.onEvent?.(event);
    };

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newlineIndex = buffer.indexOf('\n');
          while (newlineIndex >= 0) {
            handleLine(buffer.slice(0, newlineIndex));
            buffer = buffer.slice(newlineIndex + 1);
            newlineIndex = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleLine(buffer);
      } else {
        const text = await res.text();
        text.split('\n').forEach(handleLine);
      }
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        runId,
        exitCode,
        stdout,
        stderr,
        reason: err instanceof Error ? err.message : 'Sandbox stream interrupted.',
      };
    }

    return {
      ok: exitCode === 0,
      status: 'ok',
      runId,
      exitCode,
      signal: signalName,
      durationMs,
      stdout,
      stderr,
      truncated,
      timedOut,
      stopped,
    };
  }

  /**
   * Automatically pairs the browser session with the dev-only Vite companion bootstrap
   * endpoint when running locally (`npm run dev`). Never executes in production builds
   * or during unit tests unless `forceInTest` is explicitly requested.
   */
  public async ensureAutoConfigured(options?: {
    forceInTest?: boolean;
    refreshIfOffline?: boolean;
  }): Promise<boolean> {
    if (!import.meta.env?.DEV) {
      return false;
    }
    if (import.meta.env?.MODE === 'test' && !options?.forceInTest) {
      return false;
    }

    if (this.isConfigured()) {
      if (!options?.refreshIfOffline) {
        return true;
      }
      const health = await this.checkHealth(800);
      if (health.available) {
        return true;
      }
    }

    if (!this.autoBootstrapPromise) {
      this.autoBootstrapPromise = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          const res = await fetch('/__nexus/companion-bootstrap', {
            method: 'GET',
            signal: controller.signal,
          });
          if (!res.ok) return false;
          const data = (await res.json().catch(() => ({}))) as {
            available?: boolean;
            baseUrl?: string;
            token?: string;
          };
          if (data.available && data.baseUrl && data.token && isLoopbackRunnerUrl(data.baseUrl)) {
            this.setConfig({ baseUrl: data.baseUrl, token: data.token });
            return true;
          }
          return false;
        } catch {
          return false;
        } finally {
          clearTimeout(timer);
          this.autoBootstrapPromise = null;
        }
      })();
    }

    return this.autoBootstrapPromise;
  }

  public async fetchExtensionBridgeQueue(
    drain = true,
    timeoutMs = 3000
  ): Promise<ExtensionBridgeQueueResult> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) {
      return { ok: false, items: [], error: 'Companion runner is not paired yet.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const qs = drain ? '?drain=1' : '';
      const res = await fetch(`${baseUrl}/api/extension-bridge${qs}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, items: [], error: errBody.error || `HTTP ${res.status}` };
      }
      const parsed = (await res.json()) as {
        ok?: boolean;
        items?: ExtensionBridgeItem[];
        queued?: number;
      };
      return {
        ok: Boolean(parsed.ok),
        items: Array.isArray(parsed.items) ? parsed.items : [],
        queued: parsed.queued,
      };
    } catch (err) {
      return {
        ok: false,
        items: [],
        error: err instanceof Error ? err.message : 'Extension bridge unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async pushExtensionBridgeItem(payload: {
    kind?: 'workspace' | 'har' | 'finding';
    source?: string;
    data: unknown;
    rawJson?: string;
  }): Promise<{ ok: boolean; id?: string; queued?: number; error?: string }> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) {
      return { ok: false, error: 'Companion runner is not paired yet.' };
    }
    try {
      const res = await fetch(`${baseUrl}/api/extension-bridge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const parsed = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        id?: string;
        queued?: number;
        error?: string;
      };
      return res.ok
        ? { ok: Boolean(parsed.ok), id: parsed.id, queued: parsed.queued }
        : { ok: false, error: parsed.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Extension bridge push failed.' };
    }
  }

  public async listVaultProjects(timeoutMs = 2500): Promise<VaultListResult> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) {
      return { ok: false, projects: [], error: 'Companion runner not connected.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/api/vault/projects`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      const parsed = (await res.json().catch(() => ({}))) as Partial<VaultListResult>;
      return res.ok
        ? {
            ok: Boolean(parsed.ok),
            vaultDir: parsed.vaultDir,
            projects: Array.isArray(parsed.projects) ? parsed.projects : [],
          }
        : { ok: false, projects: [], error: parsed.error || `HTTP ${res.status}` };
    } catch (err) {
      return {
        ok: false,
        projects: [],
        error: err instanceof Error ? err.message : 'Disk vault unreachable.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async getVaultProject<TBundle = unknown>(
    projectId: string,
    timeoutMs = 5000
  ): Promise<VaultGetResult<TBundle>> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) {
      return { ok: false, error: 'Companion runner not connected.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(
        `${baseUrl}/api/vault/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        }
      );
      const parsed = (await res.json().catch(() => ({}))) as Partial<VaultGetResult<TBundle>>;
      return res.ok
        ? { ok: Boolean(parsed.ok), vaultDir: parsed.vaultDir, bundle: parsed.bundle }
        : { ok: false, error: parsed.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Disk vault read failed.' };
    } finally {
      clearTimeout(timer);
    }
  }

  public async saveVaultProject(
    projectId: string,
    bundle: unknown,
    options?: { keepalive?: boolean }
  ): Promise<VaultSaveResult> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) {
      return { ok: false, error: 'Companion runner not connected.' };
    }
    try {
      const res = await fetch(
        `${baseUrl}/api/vault/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ bundle }),
          keepalive: options?.keepalive,
        }
      );
      const parsed = (await res.json().catch(() => ({}))) as Partial<VaultSaveResult>;
      return res.ok
        ? {
            ok: Boolean(parsed.ok),
            id: parsed.id,
            savedAt: parsed.savedAt,
            vaultDir: parsed.vaultDir,
          }
        : { ok: false, error: parsed.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Disk vault write failed.' };
    }
  }

  public async deleteVaultProject(projectId: string): Promise<boolean> {
    await this.ensureAutoConfigured();
    const { baseUrl, token } = this.getConfig();
    if (!token || !isLoopbackRunnerUrl(baseUrl)) return false;
    try {
      const res = await fetch(
        `${baseUrl}/api/vault/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}

export const runnerClient = new CompanionRunnerClient();
