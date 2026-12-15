import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  OpenAIProvider,
  buildEndpointAuthHeaders,
  classifyEndpointLocality,
  normalizeOpenAIBaseUrl,
  probeOpenAIEndpoint,
} from '../lib/providers/OpenAIProvider';
import { ChromeAIProvider } from '../lib/providers/ChromeAIProvider';
import {
  ProviderManager,
  isFailoverPermittedByPrivacy,
} from '../lib/providers/ProviderManager';
import type { Message, OpenAIEndpoint, Settings } from '../types';

function createSseResponse(chunks: string[], status = 200): Response {
  const payload =
    chunks
      .map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(payload, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    provider: 'openai',
    theme: 'dark',
    systemPrompt: '',
    openaiBaseUrl: 'http://127.0.0.1:11434/v1',
    openaiApiKey: 'sk-local',
    openaiModel: 'llama3:8b',
    activeEndpointId: 'ollama',
    temperature: 0.7,
    maxTokens: 2048,
    contextWindow: 16384,
    ttsVoice: '',
    ...overrides,
  };
}

describe('Step 4 AI Provider & Multi-Endpoint Orchestration', () => {
  const originalWindowAi = window.ai;
  const originalLanguageModel = window.LanguageModel;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.ai = undefined;
    window.LanguageModel = undefined;
  });

  afterEach(() => {
    window.ai = originalWindowAi;
    window.LanguageModel = originalLanguageModel;
  });

  it('classifies local, private LAN, and remote cloud endpoint localities accurately', () => {
    expect(classifyEndpointLocality('http://127.0.0.1:11434/v1')).toBe('local');
    expect(classifyEndpointLocality('http://localhost:1234/v1')).toBe('local');
    expect(classifyEndpointLocality('http://[::1]:11434/v1')).toBe('local');
    expect(classifyEndpointLocality('http://192.168.1.45:11434/v1')).toBe('private_lan');
    expect(classifyEndpointLocality('http://10.0.2.15:8000/v1')).toBe('private_lan');
    expect(classifyEndpointLocality('http://172.20.0.10:11434/v1')).toBe('private_lan');
    expect(classifyEndpointLocality('http://gpu-box.local:11434/v1')).toBe('private_lan');
    expect(classifyEndpointLocality('https://api.openai.com/v1')).toBe('remote_cloud');
    expect(classifyEndpointLocality('not-a-valid-url')).toBe('remote_cloud');
  });

  it('prevents model-ID collisions across multiple endpoints and honors active/explicit endpointId', async () => {
    const provider = new OpenAIProvider();
    const endpoints: OpenAIEndpoint[] = [
      { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', enabled: true },
      { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '', enabled: true },
    ];
    provider.updateFromSettings(
      makeSettings({ endpoints, activeEndpointId: 'lmstudio', openaiModel: 'qwen2.5:14b' })
    );

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'qwen2.5:14b' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return createSseResponse(['ok']);
    });

    const models = await provider.fetchModels();
    expect(models).toHaveLength(2);
    expect(models.map((m) => m.endpointId)).toEqual(['ollama', 'lmstudio']);

    // Unqualified call prefers activeEndpointId ('lmstudio') even though 'ollama' returned first
    const chunksA: string[] = [];
    for await (const c of provider.streamPrompt([{ role: 'user', content: 'hi' }], null, null, {
      model: 'qwen2.5:14b',
    })) {
      chunksA.push(c);
    }
    expect(chunksA.join('')).toBe('ok');
    expect(calledUrls.at(-1)).toBe('http://127.0.0.1:1234/v1/chat/completions');

    // Explicit endpointId overrides active endpoint cleanly
    for await (const c of provider.streamPrompt([{ role: 'user', content: 'hi' }], null, null, {
      model: 'qwen2.5:14b',
      endpointId: 'ollama',
    })) {
      expect(c).toBe('ok');
    }
    expect(calledUrls.at(-1)).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });

  it('reports effectiveModel (not stale this.model) on HTTP 404 from streamPrompt', async () => {
    const provider = new OpenAIProvider();
    provider.updateFromSettings(makeSettings({ openaiModel: 'default-model' }));

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'missing' } }), { status: 404 })
    );

    const iter = provider.streamPrompt([{ role: 'user', content: 'hi' }], null, null, {
      model: 'override-missing-model',
    });

    await expect(iter.next()).rejects.toThrow('Model "override-missing-model" not found');
  });

  it('skips /api/tags probe on non-Ollama endpoints and parses Ollama tags correctly', async () => {
    const provider = new OpenAIProvider();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [
            {
              name: 'qwen3:8b',
              size: 4_000_000_000,
              capabilities: ['completion', 'tools'],
              details: {
                format: 'gguf',
                family: 'qwen3',
                parameter_size: '8B',
                quantization_level: 'Q4_K_M',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const nonOllama: OpenAIEndpoint = {
      id: 'lmstudio',
      name: 'LM Studio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: '',
      enabled: true,
    };
    expect(await provider.fetchOllamaModelDetails(nonOllama, 'qwen3:8b')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    const ollamaEp: OpenAIEndpoint = {
      id: 'ollama',
      name: 'Ollama Local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      enabled: true,
    };
    const details = await provider.fetchOllamaModelDetails(ollamaEp, 'qwen3:8b');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/tags');
    expect(details).toMatchObject({
      family: 'qwen3',
      parameterSize: '8B',
      quantization: 'Q4_K_M',
      capabilities: ['completion', 'tools'],
    });
  });

  it('ChromeAIProvider destroys sessions on completion/error and prunes prompt history by token budget', async () => {
    const destroySpy = vi.fn();
    let receivedPrompt = '';
    const createSpy = vi.fn(async () => ({
      destroy: destroySpy,
      promptStreaming: async function* (promptText: string) {
        receivedPrompt = promptText;
        yield 'Hello';
        yield 'Hello world';
      },
    }));

    window.LanguageModel = {
      availability: async () => ({ available: 'readily' }),
      create: createSpy,
    };

    const chrome = new ChromeAIProvider();
    const longMessages: Message[] = [
      { role: 'user', content: `OLD_TURN ${'A'.repeat(2400)}` },
      { role: 'ai', content: `OLD_ACK ${'B'.repeat(2400)}` },
      { role: 'user', content: 'LATEST_QUESTION' },
    ];

    const out: string[] = [];
    for await (const delta of chrome.streamPrompt(longMessages, 'Be concise', null, {
      contextWindow: 1024,
      maxTokens: 256,
    })) {
      out.push(delta);
    }

    expect(out.join('')).toBe('Hello world');
    expect(receivedPrompt).toContain('LATEST_QUESTION');
    expect(receivedPrompt).not.toContain('OLD_TURN');
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(chrome.session).toBeNull();
  });

  it('enforces strict locality privacy during failover and allows local fallback', async () => {
    expect(isFailoverPermittedByPrivacy('local', 'local', false)).toBe(true);
    expect(isFailoverPermittedByPrivacy('local', 'remote_cloud', false)).toBe(false);
    expect(isFailoverPermittedByPrivacy('local', 'remote_cloud', true)).toBe(true);
    expect(isFailoverPermittedByPrivacy('local', 'private_lan', false)).toBe(false);
    expect(isFailoverPermittedByPrivacy('remote_cloud', 'remote_cloud', false)).toBe(true);

    const manager = new ProviderManager();
    const fetchUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      fetchUrls.push(url);
      if (url.startsWith('http://127.0.0.1:11434')) {
        return new Response('unavailable', { status: 503 });
      }
      return createSseResponse(['recovered']);
    });

    // 1. Primary local failure must NOT silently fail over to remote cloud when allowRemoteFallback is false
    const cloudBlockedSettings = makeSettings({
      allowRemoteFallback: false,
      endpoints: [
        { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', enabled: true, defaultModel: 'llama3:8b' },
        { id: 'cloud', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', enabled: true, defaultModel: 'gpt-4o' },
      ],
    });
    manager.updateOpenAISettings(cloudBlockedSettings);
    const blockedGen = manager.streamWithProfileFailover(
      'code_analysis',
      [{ role: 'user', content: 'audit this' }],
      null,
      null,
      cloudBlockedSettings
    );
    await expect(blockedGen.next()).rejects.toThrow();
    expect(fetchUrls.some((u) => u.includes('api.openai.com'))).toBe(false);

    // 2. Same primary failure CAN fail over cleanly to another enabled local endpoint
    const fallbackEvents: string[] = [];
    const localFallbackSettings = makeSettings({
      endpoints: [
        { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', enabled: true, defaultModel: 'llama3:8b' },
        { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '', enabled: true, defaultModel: 'qwen2.5:14b' },
      ],
    });
    manager.updateOpenAISettings(localFallbackSettings);

    const resultChunks: string[] = [];
    for await (const c of manager.streamWithProfileFailover(
      'code_analysis',
      [{ role: 'user', content: 'audit this' }],
      null,
      null,
      localFallbackSettings,
      ({ fromTarget, toTarget }) => {
        fallbackEvents.push(`${fromTarget.endpointId}->${toTarget.endpointId}`);
      }
    )) {
      resultChunks.push(c);
    }
    expect(resultChunks.join('')).toBe('recovered');
    expect(fallbackEvents).toEqual(['ollama->lmstudio']);
  });

  it('normalizes Ollama base URLs, omits dummy sk-local headers on loopback, and falls back to 127.0.0.1 and /api/tags', async () => {
    expect(normalizeOpenAIBaseUrl(' http://localhost:11434/v1/// ')).toBe('http://localhost:11434/v1');
    expect(normalizeOpenAIBaseUrl('http://localhost:11434/v1/models')).toBe('http://localhost:11434/v1');
    expect(normalizeOpenAIBaseUrl('http://localhost:11434/v1/chat/completions')).toBe('http://localhost:11434/v1');

    expect(buildEndpointAuthHeaders('http://localhost:11434/v1', 'sk-local')).toEqual({});
    expect(buildEndpointAuthHeaders('http://localhost:11434/v1', 'real-local-key')).toEqual({
      Authorization: 'Bearer real-local-key',
    });
    expect(buildEndpointAuthHeaders('https://api.openai.com/v1', 'sk-local')).toEqual({
      Authorization: 'Bearer sk-local',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      // Simulate IPv6 localhost failing while IPv4 127.0.0.1 responds cleanly on /api/tags
      if (url.startsWith('http://localhost:11434')) {
        throw new TypeError('Failed to fetch');
      }
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return new Response(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Bad', { status: 500 });
    });

    const res = await probeOpenAIEndpoint({
      id: 'ollama',
      name: 'Ollama (Local)',
      baseUrl: 'http://localhost:11434/v1/',
      apiKey: 'sk-local',
      enabled: true,
    });

    expect(res.ok).toBe(true);
    expect(res.resolvedBaseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(res.models.map((m) => m.id)).toEqual(['qwen3.5:4b']);
    expect(fetchSpy.mock.calls.some(([url]) => String(url) === 'http://127.0.0.1:11434/api/tags')).toBe(true);
  });

  it('auto-starts stopped local Ollama via /__nexus/start-ollama and retries discovery cleanly', async () => {
    let booted = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/__nexus/start-ollama') {
        booted = true;
        return new Response(JSON.stringify({ started: true, alreadyRunning: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (!booted) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ data: [{ id: 'llama3.2:latest' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const autoRes = await probeOpenAIEndpoint(
      {
        id: 'ollama',
        name: 'Ollama (Local)',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: 'sk-local',
        enabled: true,
      },
      { autoStartLocalOllama: true, forceAutoStartInTest: true }
    );

    expect(autoRes.ok).toBe(true);
    expect(autoRes.autoStarted).toBe(true);
    expect(autoRes.models.map((m) => m.id)).toEqual(['llama3.2:latest']);
    expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/__nexus/start-ollama')).toBe(true);
  });
});
