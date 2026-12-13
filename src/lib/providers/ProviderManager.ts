import { ChromeAIProvider } from './ChromeAIProvider';
import { classifyEndpointLocality, OpenAIProvider } from './OpenAIProvider';
import type {
  AIProvider,
  AvailableModel,
  EndpointLocality,
  Message,
  ModelProfileConfig,
  ModelProfileRole,
  OpenAIEndpoint,
  Settings,
} from '../../types';

export const DEFAULT_MODEL_PROFILES: Record<ModelProfileRole, ModelProfileConfig> = {
  general: {
    role: 'general',
    label: 'General Security Copilot',
    temperature: 0.7,
    maxTokens: 4096,
    allowRemoteFallback: false,
  },
  security_research: {
    role: 'security_research',
    label: 'Security Research & Planning',
    temperature: 0.4,
    maxTokens: 4096,
    allowRemoteFallback: false,
  },
  code_analysis: {
    role: 'code_analysis',
    label: 'SAST & Code Analysis',
    temperature: 0.2,
    maxTokens: 4096,
    allowRemoteFallback: false,
  },
  vuln_analysis: {
    role: 'vuln_analysis',
    label: 'Vulnerability Triage & Verification',
    temperature: 0.15,
    maxTokens: 4096,
    allowRemoteFallback: false,
  },
  report_generation: {
    role: 'report_generation',
    label: 'VAPT Report & Executive Summary',
    temperature: 0.35,
    maxTokens: 4096,
    allowRemoteFallback: false,
  },
  fast_response: {
    role: 'fast_response',
    label: 'Fast Response / Quick HUD',
    temperature: 0.3,
    maxTokens: 1536,
    allowRemoteFallback: false,
  },
};

export interface ResolvedModelTarget {
  providerId: 'chrome' | 'openai';
  endpointId?: string;
  modelId: string;
  locality: EndpointLocality;
  profile: ModelProfileConfig;
}

export function isFailoverPermittedByPrivacy(
  primaryLocality: EndpointLocality,
  candidateLocality: EndpointLocality,
  allowRemoteFallback: boolean = false
): boolean {
  if (candidateLocality === 'local') return true;
  if (candidateLocality === 'private_lan') {
    return primaryLocality !== 'local' || allowRemoteFallback;
  }
  // Never silently shift from local/LAN to remote_cloud without explicit opt-in
  if (primaryLocality === 'remote_cloud') return true;
  return allowRemoteFallback;
}

export class ProviderManager {
  providers: Record<string, AIProvider>;
  currentProviderId: string | null;

  constructor() {
    this.providers = {
      chrome: new ChromeAIProvider(),
      openai: new OpenAIProvider(),
    };
    this.currentProviderId = null;
  }

  setProvider(id: string): void {
    if (this.providers[id]) {
      this.currentProviderId = id;
    }
  }

  getProvider(): AIProvider | undefined {
    return this.currentProviderId ? this.providers[this.currentProviderId] : undefined;
  }

  updateOpenAISettings(settings: Settings): void {
    const openai = this.providers['openai'] as OpenAIProvider | undefined;
    if (openai) {
      openai.updateFromSettings(settings);
    }
  }

  getOpenAIProvider(): OpenAIProvider | undefined {
    return this.providers['openai'] as OpenAIProvider | undefined;
  }

  getProfileConfig(role: ModelProfileRole, settings?: Settings): ModelProfileConfig {
    const base = DEFAULT_MODEL_PROFILES[role];
    const override = settings?.profiles?.[role];
    return {
      ...base,
      ...override,
      role,
    };
  }

  resolveProfileTarget(role: ModelProfileRole, settings: Settings): ResolvedModelTarget {
    const profile = this.getProfileConfig(role, settings);
    const providerId = profile.provider || settings.provider;
    const openai = this.getOpenAIProvider();

    if (providerId === 'chrome') {
      return {
        providerId: 'chrome',
        modelId: 'Gemini Nano',
        locality: 'local',
        profile,
      };
    }

    const endpointId = profile.endpointId || settings.activeEndpointId || openai?.activeEndpointId;
    const ep = openai?.getEndpointById(endpointId);
    const baseUrl = ep?.baseUrl || settings.openaiBaseUrl || 'http://127.0.0.1:11434/v1';
    const locality = ep?.locality || classifyEndpointLocality(baseUrl);
    return {
      providerId: 'openai',
      endpointId: ep?.id || endpointId,
      modelId: profile.modelId || ep?.defaultModel || settings.openaiModel,
      locality,
      profile,
    };
  }

  /**
   * Streams using the requested role profile, failing over across enabled equivalent-or-safer
   * providers only when connection/availability errors occur (and respecting strict locality privacy).
   */
  async *streamWithProfileFailover(
    role: ModelProfileRole,
    messages: Message[],
    systemPrompt: string | null,
    signal: AbortSignal | null,
    settings: Settings,
    onFallback?: (info: { fromTarget: ResolvedModelTarget; toTarget: ResolvedModelTarget; reason: string }) => void
  ): AsyncGenerator<string, void, unknown> {
    const primary = this.resolveProfileTarget(role, settings);
    const allowRemote = Boolean(
      primary.profile.allowRemoteFallback ?? settings.allowRemoteFallback ?? false
    );

    const buildOptions = (target: ResolvedModelTarget) => ({
      temperature: primary.profile.temperature ?? settings.temperature,
      maxTokens: primary.profile.maxTokens ?? settings.maxTokens,
      contextWindow: settings.contextWindow,
      topP: settings.topP,
      topK: settings.topK,
      repeatPenalty: settings.repeatPenalty,
      model: target.modelId,
      endpointId: target.endpointId,
    });

    const primaryProvider = this.providers[primary.providerId];
    try {
      if (!primaryProvider) {
        throw new Error(`Provider '${primary.providerId}' is not available`);
      }
      yield* primaryProvider.streamPrompt(messages, systemPrompt, signal, buildOptions(primary));
      return;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }

      const reason = err instanceof Error ? err.message : String(err);
      const openai = this.getOpenAIProvider();
      const candidates: ResolvedModelTarget[] = [];

      if (openai) {
        for (const ep of openai.endpoints) {
          if (ep.enabled === false) continue;
          if (primary.providerId === 'openai' && ep.id === primary.endpointId) continue;
          const locality = ep.locality || classifyEndpointLocality(ep.baseUrl);
          if (!isFailoverPermittedByPrivacy(primary.locality, locality, allowRemote)) continue;
          const candidateModel = ep.defaultModel || primary.modelId;
          if (!candidateModel) continue;
          candidates.push({
            providerId: 'openai',
            endpointId: ep.id,
            modelId: candidateModel,
            locality,
            profile: primary.profile,
          });
        }
      }

      // Chrome built-in AI is strictly local and never leaks data off-device
      if (primary.providerId !== 'chrome') {
        const chromeCheck = await this.providers['chrome']?.checkAvailability().catch(() => ({
          available: false,
        }));
        if (chromeCheck?.available) {
          candidates.push({
            providerId: 'chrome',
            modelId: 'Gemini Nano',
            locality: 'local',
            profile: primary.profile,
          });
        }
      }

      let lastErr: unknown = err;
      for (const fallback of candidates) {
        const fallbackProvider = this.providers[fallback.providerId];
        if (!fallbackProvider) continue;
        try {
          onFallback?.({ fromTarget: primary, toTarget: fallback, reason });
          yield* fallbackProvider.streamPrompt(
            messages,
            systemPrompt,
            signal,
            buildOptions(fallback)
          );
          return;
        } catch (fallbackErr) {
          if (signal?.aborted || (fallbackErr instanceof Error && fallbackErr.name === 'AbortError')) {
            throw fallbackErr;
          }
          lastErr = fallbackErr;
        }
      }

      throw lastErr;
    }
  }

  async checkEndpointAvailability(endpoint: OpenAIEndpoint): Promise<{ available: boolean; reason?: string }> {
    const openai = this.getOpenAIProvider();
    if (openai) {
      return await openai.checkAvailability(endpoint);
    }
    return { available: false, reason: 'Provider not initialized' };
  }

  async fetchAvailableModels(targetEndpoint?: OpenAIEndpoint): Promise<AvailableModel[]> {
    const openai = this.providers['openai'] as OpenAIProvider | undefined;
    if (openai) {
      return await openai.fetchModels(targetEndpoint);
    }
    return [];
  }
}

export const providerManager = new ProviderManager();
