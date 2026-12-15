export interface RunnerConfig {
  baseUrl: string;
  token: string;
}

export interface RunnerHealthStatus {
  available: boolean;
  reason?: string;
  version?: string;
  allowedBinaries?: string[];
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
      };
      return {
        available: data.status === 'ok',
        version: data.version || '1.0.0',
        allowedBinaries: data.allowedBinaries || [],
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
}

export const runnerClient = new CompanionRunnerClient();
