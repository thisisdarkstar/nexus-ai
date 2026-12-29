import { RateLimiter } from '../rateLimiter';
import { fetchWithTimeout } from './fetchWithTimeout';
import { DEFAULT_OPENAI_BASE_URL, DEFAULT_OPENAI_ENDPOINTS } from '../constants';
import { estimateTokens } from '../tokens';
import type {
  AIProvider,
  AvailableModel,
  EndpointLocality,
  Message,
  OpenAIEndpoint,
  Settings,
} from '../../types';

export interface OllamaModelDetails {
  format?: string;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  sizeBytes?: number;
  capabilities?: string[];
}

export interface EndpointProbeResult {
  ok: boolean;
  latencyMs: number;
  models: AvailableModel[];
  resolvedBaseUrl: string;
  autoStarted?: boolean;
  httpStatus?: number;
  reason?: string;
}

/**
 * Normalizes an OpenAI-compatible or Ollama base URL cleanly (trims whitespace, trailing slashes,
 * and accidental `/models` or `/chat/completions` suffixes).
 */
export function normalizeOpenAIBaseUrl(rawUrl: string): string {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(models|chat\/completions)$/i, '');
}

/**
 * Builds Authorization headers only when a non-empty key is configured (skipping the dummy
 * `'sk-local'` placeholder on loopback hosts so browsers don't force extra CORS preflight headers).
 */
export function buildEndpointAuthHeaders(baseUrl: string, apiKey?: string): Record<string, string> {
  const trimmed = String(apiKey || '').trim();
  if (!trimmed) return {};
  if (trimmed === 'sk-local' && classifyEndpointLocality(baseUrl) === 'local') {
    return {};
  }
  return { Authorization: `Bearer ${trimmed}` };
}

/**
 * Dev-only transport rewrite: remote endpoints are relayed through the Vite dev server
 * (`/__nexus/relay/<base64url-target>`) so the browser never issues a cross-origin
 * request. This sidesteps missing CORS headers on self-hosted model servers while the
 * user-facing Base URL stays exactly what they typed (e.g. a rotating trycloudflare URL).
 */
export function toTransportBaseUrl(baseUrl: string): string {
  const clean = normalizeOpenAIBaseUrl(baseUrl);
  if (!clean) return clean;
  if (!import.meta.env?.DEV) return clean;
  if (import.meta.env?.MODE === 'test') return clean;
  if (typeof window === 'undefined') return clean;
  if (classifyEndpointLocality(clean) === 'local') return clean;
  return `${window.location.origin}/__nexus/relay/${encodeRelayTarget(clean)}`;
}

/** Encodes a relay target as unpadded base64url so it can travel in a URL path segment. */
export function encodeRelayTarget(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildProbeCandidateBaseUrls(rawBaseUrl: string): string[] {
  const norm = normalizeOpenAIBaseUrl(rawBaseUrl);
  if (!norm) return [];

  const seeds: string[] = [norm];
  if (!norm.endsWith('/v1') && !/\/api$/i.test(norm)) {
    seeds.push(`${norm}/v1`);
  }

  // On Windows, `localhost` often resolves to `::1` while Ollama listens only on `127.0.0.1`
  const candidates: string[] = [...seeds];
  if (classifyEndpointLocality(norm) === 'local') {
    for (const seed of seeds) {
      try {
        const u = new URL(seed);
        const h = u.hostname.toLowerCase();
        if (h === 'localhost' || h === '[::1]' || h === '::1') {
          u.hostname = '127.0.0.1';
          const alt = normalizeOpenAIBaseUrl(u.toString());
          if (!candidates.includes(alt)) candidates.push(alt);
        } else if (h === '127.0.0.1') {
          u.hostname = 'localhost';
          const alt = normalizeOpenAIBaseUrl(u.toString());
          if (!candidates.includes(alt)) candidates.push(alt);
        }
      } catch {
        // ignore malformed URL
      }
    }
  }
  return candidates;
}

function mapEndpointModelList(ep: OpenAIEndpoint, list: unknown[]): AvailableModel[] {
  return list
    .map((item) => {
      const obj = item && typeof item === 'object' ? (item as { id?: unknown; name?: unknown; model?: unknown }) : {};
      const modelId =
        typeof obj.id === 'string' && obj.id
          ? obj.id
          : typeof obj.name === 'string' && obj.name
            ? obj.name
            : typeof obj.model === 'string' && obj.model
              ? obj.model
              : '';
      if (!modelId) return null;
      return {
        id: modelId,
        endpointId: ep.id,
        endpointName: ep.name,
        locality: ep.locality || classifyEndpointLocality(ep.baseUrl),
      } as AvailableModel;
    })
    .filter((m): m is AvailableModel => m !== null);
}

function isOllamaLikeEndpoint(ep: OpenAIEndpoint, candidateUrl: string): boolean {
  return (
    candidateUrl.includes(':11434') ||
    ep.id === 'ollama' ||
    (ep.name || '').toLowerCase().includes('ollama')
  );
}

let inFlightOllamaAutoStart: Promise<{ started: boolean; alreadyRunning?: boolean; error?: string }> | null = null;

/**
 * Triggers Vite's dev-only `/__nexus/start-ollama` launcher on loopback targets when
 * local Ollama is unreachable. Deduplicates concurrent startup calls.
 */
export async function ensureLocalOllamaRunning(
  baseUrl: string,
  options?: { forceInTest?: boolean; signal?: AbortSignal }
): Promise<{ started: boolean; alreadyRunning?: boolean; error?: string }> {
  if (!import.meta.env?.DEV) {
    return { started: false };
  }
  if (import.meta.env?.MODE === 'test' && !options?.forceInTest) {
    return { started: false };
  }
  if (classifyEndpointLocality(baseUrl) !== 'local') {
    return { started: false };
  }
  if (!inFlightOllamaAutoStart) {
    inFlightOllamaAutoStart = (async () => {
      try {
        const res = await fetchWithTimeout(
          '/__nexus/start-ollama',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseUrl }),
          },
          40_000,
          options?.signal
        );
        const payload = (await res.json().catch(() => ({}))) as {
          started?: boolean;
          alreadyRunning?: boolean;
          error?: string;
        };
        return {
          started: Boolean(res.ok && payload.started),
          alreadyRunning: payload.alreadyRunning,
          error: payload.error,
        };
      } catch (err) {
        return {
          started: false,
          error: err instanceof Error ? err.message : undefined,
        };
      } finally {
        inFlightOllamaAutoStart = null;
      }
    })();
  }
  return inFlightOllamaAutoStart;
}

async function runSingleProbePass(
  ep: OpenAIEndpoint,
  candidates: string[],
  timeoutMs: number,
  signal?: AbortSignal
): Promise<
  | { ok: true; models: AvailableModel[]; resolvedBaseUrl: string }
  | { ok: false; lastHttpStatus?: number; lastError?: unknown; non404Url?: string; serverMessage?: string }
> {
  let lastHttpStatus: number | undefined;
  let lastError: unknown;

  for (const candidate of candidates) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const headers = buildEndpointAuthHeaders(candidate, ep.apiKey);
    try {
      const res = await fetchWithTimeout(`${toTransportBaseUrl(candidate)}/models`, { headers }, timeoutMs, signal);
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { data?: unknown[] };
        return {
          ok: true,
          models: mapEndpointModelList(ep, Array.isArray(data.data) ? data.data : []),
          resolvedBaseUrl: candidate,
        };
      }
      lastHttpStatus = res.status;

      // Fall back to Ollama's native `/api/tags` when hitting an Ollama server whose `/models` path returned 404
      if (res.status === 404 && isOllamaLikeEndpoint(ep, candidate)) {
        const rootUrl = candidate.replace(/\/v1$/i, '');
        const tagRes = await fetchWithTimeout(`${toTransportBaseUrl(rootUrl)}/api/tags`, {}, Math.min(timeoutMs, 4000), signal);
        if (tagRes.ok) {
          const json = (await tagRes.json().catch(() => ({}))) as { models?: unknown[] };
          return {
            ok: true,
            models: mapEndpointModelList(ep, Array.isArray(json.models) ? json.models : []),
            resolvedBaseUrl: candidate.endsWith('/v1') ? candidate : `${rootUrl}/v1`,
          };
        }
      }
      if (res.status !== 404) {
        // Surface the upstream's JSON error text (e.g. relay 502 / auth failures) instead of a bare status.
        let serverMessage: string | undefined;
        try {
          const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
          serverMessage = body?.error?.message;
        } catch {
          // non-JSON error bodies are ignored
        }
        return { ok: false, lastHttpStatus: res.status, non404Url: candidate, serverMessage };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    }
  }

  return { ok: false, lastHttpStatus, lastError };
}

/**
 * Probes an OpenAI-compatible or Ollama endpoint cleanly, handling trailing slashes,
 * missing `/v1` segments, Windows `localhost`/`127.0.0.1` dual-stack mismatches,
 * native Ollama `/api/tags` discovery, and optional dev auto-start when local Ollama is stopped.
 */
export async function probeOpenAIEndpoint(
  ep: OpenAIEndpoint,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    diagnoseLocalFailure?: boolean;
    autoStartLocalOllama?: boolean;
    forceAutoStartInTest?: boolean;
  }
): Promise<EndpointProbeResult> {
  const timeoutMs = options?.timeoutMs ?? 8000;
  const candidates = buildProbeCandidateBaseUrls(ep.baseUrl);
  if (candidates.length === 0) {
    return { ok: false, latencyMs: 0, models: [], resolvedBaseUrl: '', reason: 'Invalid endpoint Base URL' };
  }

  // Legacy guidance: the manual `/qwen-api` dev proxy was replaced by the automatic relay,
  // so a Base URL still pointing at it would silently hit Vite's SPA fallback.
  if (import.meta.env?.DEV && import.meta.env?.MODE !== 'test' && /\/qwen-api(\/|$)/i.test(ep.baseUrl)) {
    return {
      ok: false,
      latencyMs: 0,
      models: [],
      resolvedBaseUrl: ep.baseUrl,
      reason:
        'This Base URL uses the removed /qwen-api dev proxy. Use the server URL directly (e.g. https://xxx.trycloudflare.com/v1) — remote endpoints are relayed automatically in dev.',
    };
  }

  const startTime = performance.now();
  let pass = await runSingleProbePass(ep, candidates, timeoutMs, options?.signal);

  if (pass.ok) {
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startTime),
      models: pass.models,
      resolvedBaseUrl: pass.resolvedBaseUrl,
    };
  }

  if (pass.non404Url && pass.lastHttpStatus !== undefined) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startTime),
      models: [],
      resolvedBaseUrl: pass.non404Url,
      httpStatus: pass.lastHttpStatus,
      reason: pass.serverMessage ? `HTTP ${pass.lastHttpStatus}: ${pass.serverMessage}` : `HTTP ${pass.lastHttpStatus}`,
    };
  }

  // If local Ollama isn't running yet, auto-start `ollama serve` in dev mode and retry once
  let autoStartError: string | undefined;
  if (
    pass.lastHttpStatus === undefined &&
    options?.autoStartLocalOllama &&
    classifyEndpointLocality(candidates[0]) === 'local' &&
    isOllamaLikeEndpoint(ep, candidates[0])
  ) {
    const boot = await ensureLocalOllamaRunning(candidates[0], {
      forceInTest: options.forceAutoStartInTest,
      signal: options.signal,
    });
    if (boot.started) {
      pass = await runSingleProbePass(ep, candidates, timeoutMs, options.signal);
      if (pass.ok) {
        return {
          ok: true,
          latencyMs: Math.round(performance.now() - startTime),
          models: pass.models,
          resolvedBaseUrl: pass.resolvedBaseUrl,
          autoStarted: !boot.alreadyRunning,
        };
      }
    } else if (boot.error) {
      autoStartError = boot.error;
    }
  }

  const latencyMs = Math.round(performance.now() - startTime);
  if (pass.lastHttpStatus !== undefined) {
    return {
      ok: false,
      latencyMs,
      models: [],
      resolvedBaseUrl: candidates[0],
      httpStatus: pass.lastHttpStatus,
      reason: `HTTP ${pass.lastHttpStatus} (/models not found — verify /v1 suffix)`,
    };
  }

  if (pass.lastError instanceof Error && pass.lastError.name === 'AbortError') {
    return {
      ok: false,
      latencyMs,
      models: [],
      resolvedBaseUrl: candidates[0],
      reason: `Timed out (${timeoutMs}ms)`,
    };
  }

  if (autoStartError) {
    return {
      ok: false,
      latencyMs,
      models: [],
      resolvedBaseUrl: candidates[0],
      reason: autoStartError,
    };
  }

  // Dev-only local loopback diagnostic to distinguish stopped daemon (ECONNREFUSED) from browser CORS
  if (
    options?.diagnoseLocalFailure &&
    import.meta.env?.DEV &&
    import.meta.env?.MODE !== 'test' &&
    classifyEndpointLocality(candidates[0]) === 'local'
  ) {
    try {
      const diagRes = await fetchWithTimeout(
        `/__nexus/probe-local?url=${encodeURIComponent(candidates[0])}`,
        {},
        2000,
        options?.signal
      );
      if (diagRes.ok) {
        const diag = (await diagRes.json()) as { reachable?: boolean; status?: number; code?: string };
        if (diag.reachable) {
          return {
            ok: false,
            latencyMs,
            models: [],
            resolvedBaseUrl: candidates[0],
            reason: `CORS blocked ${typeof window !== 'undefined' ? window.location.origin : 'browser origin'} (Ollama running — set OLLAMA_ORIGINS=* or open http://localhost:5173)`,
          };
        }
        return {
          ok: false,
          latencyMs,
          models: [],
          resolvedBaseUrl: candidates[0],
          reason:
            diag.code === 'ECONNREFUSED'
              ? 'Not running (ECONNREFUSED — start Ollama or check port)'
              : `Offline (${diag.code || 'connection failed'})`,
        };
      }
    } catch {
      // fall through cleanly
    }
  }

  return {
    ok: false,
    latencyMs,
    models: [],
    resolvedBaseUrl: candidates[0],
    reason: 'Unreachable (not running or blocked by CORS)',
  };
}

export function classifyEndpointLocality(baseUrl: string): EndpointLocality {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return 'local';
    }
    if (
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return 'private_lan';
    }
  } catch {
    // non-URL strings default conservatively
  }
  return 'remote_cloud';
}

export class OpenAIProvider implements AIProvider {
  baseUrl: string;
  apiKey: string;
  model: string;
  contextWindow: number;
  endpoints: OpenAIEndpoint[];
  activeEndpointId: string;
  private modelEndpointMap: Map<string, string>; // composite `${endpointId}::${modelId}` or modelId -> endpointId
  private modelEndpointsMap: Map<string, string[]>; // modelId -> candidate endpointIds
  private limiter: RateLimiter;

  constructor() {
    this.baseUrl = DEFAULT_OPENAI_BASE_URL;
    this.apiKey = 'sk-local';
    this.model = '';
    this.contextWindow = 16384;
    this.endpoints = [...DEFAULT_OPENAI_ENDPOINTS];
    this.activeEndpointId = 'ollama';
    this.modelEndpointMap = new Map();
    this.modelEndpointsMap = new Map();
    this.limiter = new RateLimiter(300);
  }

  updateFromSettings(settings: Settings): void {
    if (settings.endpoints && settings.endpoints.length > 0) {
      this.endpoints = settings.endpoints;
    } else if (settings.openaiBaseUrl) {
      this.endpoints = [
        {
          id: 'primary',
          name: 'Primary Endpoint',
          baseUrl: settings.openaiBaseUrl,
          apiKey: settings.openaiApiKey || 'sk-local',
          enabled: true,
        },
      ];
    } else {
      this.endpoints = [...DEFAULT_OPENAI_ENDPOINTS];
    }

    this.activeEndpointId = settings.activeEndpointId || this.endpoints[0]?.id || 'ollama';
    const active = this.getActiveEndpoint();
    this.baseUrl = active?.baseUrl || settings.openaiBaseUrl || DEFAULT_OPENAI_BASE_URL;
    this.apiKey = active?.apiKey || settings.openaiApiKey || 'sk-local';
    this.model = settings.openaiModel || '';
    this.contextWindow = settings.contextWindow || 16384;
  }

  getActiveEndpoint(): OpenAIEndpoint | undefined {
    return (
      this.endpoints.find((e) => e.id === this.activeEndpointId) ||
      this.endpoints.find((e) => e.enabled !== false) ||
      this.endpoints[0]
    );
  }

  getEndpointById(endpointId?: string): OpenAIEndpoint | undefined {
    if (!endpointId) return this.getActiveEndpoint();
    return this.endpoints.find((e) => e.id === endpointId);
  }

  async checkAvailability(targetEndpoint?: OpenAIEndpoint): Promise<{ available: boolean; reason?: string }> {
    const ep: OpenAIEndpoint = targetEndpoint ||
      this.getActiveEndpoint() || {
        id: 'default',
        name: 'Default Endpoint',
        baseUrl: this.baseUrl,
        apiKey: this.apiKey,
        enabled: true,
      };

    const probe = await probeOpenAIEndpoint(ep, { timeoutMs: 8000, autoStartLocalOllama: true });
    if (probe.ok) {
      return { available: true };
    }
    return {
      available: false,
      reason: probe.reason ? `${probe.reason} (${ep.name})` : `Cannot connect to ${ep.name || ep.baseUrl}`,
    };
  }

  /**
   * Fetches model metadata from Ollama's `/api/tags` ONLY when the endpoint
   * looks like an Ollama daemon (avoiding 404 noise on LM Studio / OpenAI / OpenRouter).
   */
  async fetchOllamaModelDetails(
    targetEndpoint: OpenAIEndpoint | undefined,
    modelId: string
  ): Promise<OllamaModelDetails | null> {
    if (!modelId) return null;
    const ep = targetEndpoint || this.getActiveEndpoint();
    const baseUrl = normalizeOpenAIBaseUrl(ep?.baseUrl || this.baseUrl);
    const isOllama =
      baseUrl.includes(':11434') ||
      ep?.id === 'ollama' ||
      (ep?.name || '').toLowerCase().includes('ollama');
    if (!isOllama) return null;

    try {
      const rootUrl = baseUrl.replace(/\/v1\/?$/, '');
      const res = await fetchWithTimeout(`${rootUrl}/api/tags`, {}, 4000);
      if (!res.ok) return null;
      const json = (await res.json()) as {
        models?: Array<{
          name?: string;
          model?: string;
          size?: number;
          capabilities?: string[];
          details?: {
            format?: string;
            family?: string;
            parameter_size?: string;
            quantization_level?: string;
          };
        }>;
      };
      const found = (json.models || []).find((m) => m.name === modelId || m.model === modelId);
      if (!found) return null;
      return {
        format: found.details?.format,
        family: found.details?.family,
        parameterSize: found.details?.parameter_size,
        quantization: found.details?.quantization_level,
        sizeBytes: found.size,
        capabilities: found.capabilities || [],
      };
    } catch {
      return null;
    }
  }

  async fetchModels(targetEndpoint?: OpenAIEndpoint): Promise<AvailableModel[]> {
    if (targetEndpoint) {
      const probe = await probeOpenAIEndpoint(targetEndpoint, { timeoutMs: 8000 });
      return probe.ok ? probe.models : [];
    }

    const enabledEndpoints = this.endpoints.filter((e) => e.enabled !== false);
    if (enabledEndpoints.length === 0) {
      enabledEndpoints.push(
        this.endpoints[0] || {
          id: 'default',
          name: 'Default',
          baseUrl: this.baseUrl,
          apiKey: this.apiKey,
          enabled: true,
        }
      );
    }

    const results = await Promise.allSettled(
      enabledEndpoints.map(async (ep) => {
        const probe = await probeOpenAIEndpoint(ep, { timeoutMs: 8000, autoStartLocalOllama: true });
        if (!probe.ok) throw new Error(probe.reason || 'Endpoint unreachable');
        return probe.models;
      })
    );

    this.modelEndpointMap.clear();
    this.modelEndpointsMap.clear();
    const aggregated: AvailableModel[] = [];

    results.forEach((res, index) => {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        const epId = enabledEndpoints[index].id;
        res.value.forEach((m) => {
          aggregated.push(m);
          const resolvedEpId = m.endpointId || epId;
          this.modelEndpointMap.set(`${resolvedEpId}::${m.id}`, resolvedEpId);
          const list = this.modelEndpointsMap.get(m.id) || [];
          if (!list.includes(resolvedEpId)) {
            list.push(resolvedEpId);
            this.modelEndpointsMap.set(m.id, list);
          }
          // Only bind unqualified key cleanly to active endpoint or first discovered host
          if (!this.modelEndpointMap.has(m.id) || resolvedEpId === this.activeEndpointId) {
            this.modelEndpointMap.set(m.id, resolvedEpId);
          }
        });
      }
    });

    return aggregated;
  }

  private resolveTargetEndpoint(
    effectiveModel: string,
    explicitEndpointId?: string
  ): { baseUrl: string; apiKey: string; endpointId: string } {
    if (explicitEndpointId) {
      const explicitEp = this.endpoints.find((e) => e.id === explicitEndpointId);
      if (explicitEp) {
        return {
          baseUrl: explicitEp.baseUrl,
          apiKey: explicitEp.apiKey,
          endpointId: explicitEp.id,
        };
      }
    }

    const candidates = this.modelEndpointsMap.get(effectiveModel) || [];
    if (candidates.includes(this.activeEndpointId)) {
      const activeEp = this.endpoints.find((e) => e.id === this.activeEndpointId);
      if (activeEp) {
        return { baseUrl: activeEp.baseUrl, apiKey: activeEp.apiKey, endpointId: activeEp.id };
      }
    }

    const matchedEndpointId = this.modelEndpointMap.get(effectiveModel);
    if (matchedEndpointId) {
      const ep = this.endpoints.find((e) => e.id === matchedEndpointId);
      if (ep) {
        return { baseUrl: ep.baseUrl, apiKey: ep.apiKey, endpointId: ep.id };
      }
    }

    const activeEp = this.getActiveEndpoint();
    return {
      baseUrl: activeEp?.baseUrl || this.baseUrl,
      apiKey: activeEp?.apiKey || this.apiKey,
      endpointId: activeEp?.id || this.activeEndpointId,
    };
  }

  async *streamPrompt(
    messages: Message[],
    systemPrompt: string | null = null,
    signal: AbortSignal | null = null,
    options: {
      temperature?: number;
      maxTokens?: number;
      contextWindow?: number;
      topP?: number;
      topK?: number;
      repeatPenalty?: number;
      model?: string;
      endpointId?: string;
    } = {}
  ): AsyncGenerator<string> {
    const effectiveModel = options.model || this.model;
    if (!effectiveModel) {
      throw new Error('No model selected. Pick a model from the model menu or Settings.');
    }

    const { baseUrl: targetBaseUrl, apiKey: targetApiKey } = this.resolveTargetEndpoint(
      effectiveModel,
      options.endpointId
    );

    const effectiveContextWindow = options.contextWindow || this.contextWindow || 16384;
    const maxOutputTokens = options.maxTokens || 4096;

    const formattedMessages: Array<{ role: string; content: string }> = [];
    if (systemPrompt && systemPrompt.trim() !== '') {
      formattedMessages.push({ role: 'system', content: systemPrompt });
    }

    const promptTokenBudget = Math.max(
      1024,
      effectiveContextWindow - Math.min(maxOutputTokens, Math.floor(effectiveContextWindow / 2))
    );
    const systemTokens = systemPrompt ? estimateTokens(systemPrompt) : 0;
    let remainingBudget = promptTokenBudget - systemTokens;

    const selectedHistory: Array<{ role: string; content: string }> = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      const mTokens = estimateTokens(m.content);
      if (selectedHistory.length === 0 || remainingBudget >= mTokens) {
        selectedHistory.unshift({
          role: m.role === 'ai' ? 'assistant' : 'user',
          content: m.content,
        });
        remainingBudget -= mTokens;
      } else {
        break;
      }
    }

    const finalMessages = formattedMessages.concat(selectedHistory);

    const body: Record<string, unknown> = {
      model: effectiveModel,
      messages: finalMessages,
      stream: true,
    };
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    if (options.topP !== undefined) body.top_p = options.topP;

    const isLocalOrOllama =
      targetBaseUrl.includes('11434') ||
      targetBaseUrl.includes('localhost') ||
      targetBaseUrl.includes('127.0.0.1') ||
      targetBaseUrl.toLowerCase().includes('ollama');

    if (isLocalOrOllama) {
      body.options = {
        num_ctx: effectiveContextWindow,
        ...(options.topP !== undefined ? { top_p: options.topP } : {}),
        ...(options.topK !== undefined ? { top_k: options.topK } : {}),
        ...(options.repeatPenalty !== undefined ? { repeat_penalty: options.repeatPenalty } : {}),
      };
    }

    const timeoutController = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(
      () => timeoutController.abort(),
      180000
    );

    const resetInactivityTimer = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => timeoutController.abort(), 60000);
    };

    const combinedSignal =
      signal && AbortSignal.any
        ? AbortSignal.any([signal, timeoutController.signal])
        : signal || timeoutController.signal;

    await this.limiter.throttle();

    const cleanBaseUrl = normalizeOpenAIBaseUrl(targetBaseUrl);

    let response: Response;
    try {
      response = await fetch(`${toTransportBaseUrl(cleanBaseUrl)}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildEndpointAuthHeaders(cleanBaseUrl, targetApiKey),
        },
        body: JSON.stringify(body),
        signal: combinedSignal,
      });
    } catch (e) {
      if (timeoutId) clearTimeout(timeoutId);
      if (e instanceof Error) {
        if (e.name === 'AbortError' && combinedSignal === timeoutController.signal) {
          throw new Error(
            'Request timed out. The local model is taking too long to respond - consider using a smaller context or a lighter model.'
          );
        }
        if (e.name === 'AbortError') {
          throw e;
        }
        if (
          e.message.includes('fetch') ||
          e.message.includes('network') ||
          e.message.includes('Failed to fetch')
        ) {
          throw new Error(`Cannot connect to ${targetBaseUrl}. Make sure your endpoint server is running.`);
        }
      }
      throw e;
    }

    if (!response.ok) {
      if (timeoutId) clearTimeout(timeoutId);
      const err = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
        message?: string;
      };
      const msg = err.error?.message || err.message || `HTTP ${response.status}`;
      if (response.status === 401) {
        throw new Error(`Invalid API key for ${targetBaseUrl}. Check your endpoint settings.`);
      }
      if (response.status === 404) {
        throw new Error(`Model "${effectiveModel}" not found at ${targetBaseUrl}.`);
      }
      if (response.status === 429) {
        throw new Error('Rate limited by provider. Wait a moment and try again.');
      }
      if (
        typeof msg === 'string' &&
        (msg.includes('exceeds the available context size') || msg.includes('context size'))
      ) {
        throw new Error(
          `${msg}. You can increase the Context Window in Settings -> AI Configuration.`
        );
      }
      if (response.status >= 500) {
        const detail = typeof msg === 'string' && msg && msg !== `HTTP ${response.status}` ? `: ${msg}` : '.';
        throw new Error(`Server error (${response.status}) at ${targetBaseUrl}${detail}`);
      }
      throw new Error(msg);
    }

    if (!response.body) {
      if (timeoutId) clearTimeout(timeoutId);
      throw new Error('Response body is null');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let inThinkingMode = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        resetInactivityTimer();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data.trim() === '[DONE]') {
              if (inThinkingMode) {
                yield '\n</think>\n\n';
                inThinkingMode = false;
              }
              return;
            }
            try {
              const parsed = JSON.parse(data) as {
                choices?: Array<{
                  delta?: { reasoning_content?: string; reasoning?: string; content?: string };
                }>;
              };
              const delta = parsed.choices?.[0]?.delta;
              if (!delta) continue;

              const reasoning = delta.reasoning_content ?? delta.reasoning;
              const content = delta.content;

              if (reasoning) {
                if (!inThinkingMode) {
                  inThinkingMode = true;
                  yield '<think>\n';
                }
                yield reasoning;
              } else if (content) {
                if (inThinkingMode) {
                  yield '\n</think>\n\n';
                  inThinkingMode = false;
                }
                yield content;
              }
            } catch {
              // ignore unparseable chunks
            }
          }
        }
      }
      if (inThinkingMode) {
        yield '\n</think>\n\n';
        inThinkingMode = false;
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }
}
