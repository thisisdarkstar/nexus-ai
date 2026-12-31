import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, act, screen, waitFor } from '@testing-library/react';
import MessageItem from '../components/chat/MessageItem';
import { useChatEngine } from '../hooks/useChatEngine';
import { providerManager } from '../lib/providers/ProviderManager';
import { db } from '../lib/db';
import type { AIProvider, Settings, VoiceHook } from '../types';

const noopVoice: VoiceHook = {
  isListening: false,
  isSpeaking: false,
  transcript: '',
  interimTranscript: '',
  isSupported: false,
  availableVoices: [],
  setPreferredVoice: () => {},
  startListening: () => {},
  stopListening: () => {},
  speak: () => {},
  stopSpeaking: () => {},
  toggleListening: () => {},
  isVoiceActive: false,
};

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

describe('useChatEngine Branching, Cross-Model Regenerate & Project Isolation', () => {
  const originalProviders = { ...providerManager.providers };
  const originalProviderId = providerManager.currentProviderId;

  beforeEach(async () => {
    await db.init();
    await db.clearAll();
  });

  afterEach(() => {
    providerManager.providers = { ...originalProviders };
    providerManager.currentProviderId = originalProviderId;
    vi.restoreAllMocks();
  });

  it('preserves headSnapshot across branch prev/next navigation and archives head cleanly on regenerate', async () => {
    let callCount = 0;
    const mockOpenAI: AIProvider & { model: string } = {
      model: 'llama3:8b',
      checkAvailability: async () => ({ available: true }),
      streamPrompt: async function* (_msgs, sysPrompt) {
        if (sysPrompt?.includes('concise chat titles')) {
          yield 'SSRF Security Summary';
          return;
        }
        callCount += 1;
        yield callCount === 1 ? 'Response A' : callCount === 2 ? 'Response B' : 'Response C';
      },
    };
    providerManager.providers = {
      ...originalProviders,
      openai: mockOpenAI,
    };
    providerManager.setProvider('openai');

    let activeChatId: string | null = null;
    const settings = makeSettings();

    const { result, rerender } = renderHook(
      ({ chatId }: { chatId: string | null }) =>
        useChatEngine({
          currentChatId: chatId,
          setCurrentChatId: (id) => {
            activeChatId = id;
          },
          currentProjectId: 'proj-branch',
          settings,
          reloadChats: async () => {},
          voice: noopVoice,
          setVoiceOverlay: () => {},
          onModelChange: () => {},
        }),
      { initialProps: { chatId: null as string | null } }
    );

    // Send initial message -> Response A
    await act(async () => {
      await result.current.handleSend('Explain SSRF');
    });
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1].content).toBe('Response A');

    // Sync parent chatId just like App does
    rerender({ chatId: activeChatId });

    // Regenerate -> Response B is head, Response A in branches[0]
    await act(async () => {
      await result.current.handleRegenerate(1);
    });
    expect(result.current.messages[1].content).toBe('Response B');
    expect(result.current.messages[1].branches?.map((b) => b.content)).toEqual(['Response A']);
    expect(result.current.messages[1].branchIndex).toBe(1);

    // Toggle Prev -> views Response A, headSnapshot holds Response B
    act(() => {
      result.current.handleSwitchBranch(1, 'prev');
    });
    expect(result.current.messages[1].content).toBe('Response A');
    expect(result.current.messages[1].branchIndex).toBe(0);
    expect(result.current.messages[1].headSnapshot?.content).toBe('Response B');

    // Toggle Next -> restores Response B losslessly!
    act(() => {
      result.current.handleSwitchBranch(1, 'next');
    });
    expect(result.current.messages[1].content).toBe('Response B');
    expect(result.current.messages[1].branchIndex).toBe(1);
    expect(result.current.messages[1].headSnapshot).toBeUndefined();

    // Switch back to Response A and regenerate from old branch -> should archive Response B (NOT duplicate Response A!)
    act(() => {
      result.current.handleSwitchBranch(1, 'prev');
    });
    await act(async () => {
      await result.current.handleRegenerate(1);
    });
    expect(result.current.messages[1].content).toBe('Response C');
    expect(result.current.messages[1].branches?.map((b) => b.content)).toEqual([
      'Response A',
      'Response B',
    ]);
  });

  it('persists actual retryProvider and retryModel metadata when regenerating with Chrome Nano', async () => {
    const mockOpenAI: AIProvider & { model: string } = {
      model: 'llama3:8b',
      checkAvailability: async () => ({ available: true }),
      streamPrompt: async function* () {
        yield 'Initial OpenAI answer';
      },
    };
    const mockChrome: AIProvider = {
      checkAvailability: async () => ({ available: true }),
      streamPrompt: async function* () {
        yield 'Regenerated Gemini Nano answer';
      },
    };

    providerManager.providers = {
      ...originalProviders,
      openai: mockOpenAI,
      chrome: mockChrome,
    };
    providerManager.setProvider('openai');

    let activeChatId: string | null = null;
    const settings = makeSettings({ provider: 'openai', openaiModel: 'llama3:8b' });

    const { result, rerender } = renderHook(
      ({ chatId }: { chatId: string | null }) =>
        useChatEngine({
          currentChatId: chatId,
          setCurrentChatId: (id) => {
            activeChatId = id;
          },
          currentProjectId: 'proj-retry',
          settings,
          reloadChats: async () => {},
          voice: noopVoice,
          setVoiceOverlay: () => {},
          onModelChange: () => {},
        }),
      { initialProps: { chatId: null as string | null } }
    );

    await act(async () => {
      await result.current.handleSend('Compare CSP directives');
    });
    expect(activeChatId).toBeTruthy();
    rerender({ chatId: activeChatId });

    await act(async () => {
      await result.current.handleRegenerate(1, 'chrome', 'Gemini Nano');
    });

    await waitFor(async () => {
      const chats = await db.getChats();
      const saved = chats.find((c) => c.id === activeChatId);
      expect(saved).toBeDefined();
      expect(saved?.provider).toBe('chrome');
      expect(saved?.model).toBe('Gemini Nano');
      expect(saved?.workspaceId).toBe('proj-retry');
    });
  });

  it('aborts active stream, clears queue, and persists partial answer under sessionProjectId on engagement switch', async () => {
    let observedAbort = false;
    let releaseStream: (() => void) | null = null;

    const streamingProvider: AIProvider = {
      checkAvailability: async () => ({ available: true }),
      streamPrompt: async function* (_msgs, _sys, signal) {
        if (signal) {
          signal.addEventListener('abort', () => {
            observedAbort = true;
            releaseStream?.();
          });
        }
        yield 'Partial proj-a text';
        await new Promise<void>((resolve) => {
          releaseStream = resolve;
          if (signal?.aborted) resolve();
        });
      },
    };

    providerManager.providers = {
      ...originalProviders,
      openai: streamingProvider,
    };
    providerManager.setProvider('openai');

    const settings = makeSettings();
    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: string }) =>
        useChatEngine({
          currentChatId: null,
          setCurrentChatId: () => {},
          currentProjectId: projectId,
          settings,
          reloadChats: async () => {},
          voice: noopVoice,
          setVoiceOverlay: () => {},
          onModelChange: () => {},
        }),
      { initialProps: { projectId: 'proj-a' } }
    );

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = result.current.handleSend('Long analysis request');
    });

    await waitFor(() => {
      expect(result.current.isGenerating).toBe(true);
      expect(result.current.messages[1]?.content).toBe('Partial proj-a text');
    });

    // Queue a follow-up prompt while generating in proj-a
    await act(async () => {
      await result.current.handleSend('Follow-up prompt for proj-a only');
    });
    expect(result.current.hasQueuedPrompt).toBe(true);

    // Switch engagement from proj-a to proj-b mid-stream
    rerender({ projectId: 'proj-b' });

    await waitFor(() => {
      expect(observedAbort).toBe(true);
      expect(result.current.isGenerating).toBe(false);
      expect(result.current.hasQueuedPrompt).toBe(false);
      expect(result.current.messages).toHaveLength(0);
    });

    await act(async () => {
      await sendPromise;
    });

    // proj-b UI must stay clean (stale finally did not overwrite proj-b)
    expect(result.current.messages).toHaveLength(0);

    // Partial proj-a chat must have been flushed/persisted strictly under proj-a
    const allChats = await db.getChats();
    const projAChat = allChats.find((c) => c.workspaceId === 'proj-a');
    expect(projAChat).toBeDefined();
    expect(projAChat?.messages.some((m) => m.content.includes('Partial proj-a text'))).toBe(true);
  });

  it('loads the selected chat on initial mount even before db.init() completes', async () => {
    await db.saveChat({
      id: 'chat-hey',
      title: 'hey',
      workspaceId: 'default',
      provider: 'openai',
      model: 'llama3:8b',
      systemPrompt: '',
      messages: [
        { role: 'user', content: 'hey' },
        { role: 'ai', content: 'Hello from persisted history!' },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    // Simulate a fresh page reload where db.init() has not finished yet
    db.db = null;
    (db as unknown as { initPromise: Promise<void> | null }).initPromise = null;

    const { result } = renderHook(() =>
      useChatEngine({
        currentChatId: 'chat-hey',
        setCurrentChatId: () => {},
        currentProjectId: 'default',
        settings: makeSettings(),
        reloadChats: async () => {},
        voice: noopVoice,
        setVoiceOverlay: () => {},
        onModelChange: () => {},
      })
    );

    await waitFor(() => {
      expect(result.current.title).toBe('hey');
      expect(result.current.messages).toHaveLength(2);
      expect(result.current.messages[1].content).toBe('Hello from persisted history!');
    });
  });

  it('removes a failed branch cleanly and avoids archiving dead error cards on retry', async () => {
    await db.saveChat({
      id: 'chat-branches',
      title: 'branches',
      workspaceId: 'default',
      provider: 'openai',
      model: 'llama3:8b',
      systemPrompt: '',
      messages: [
        { role: 'user', content: 'plan' },
        {
          role: 'ai',
          content: 'boom',
          error: true,
          branchIndex: 1,
          branches: [
            { role: 'ai', content: 'good-1' },
            { role: 'ai', content: 'boom', error: true },
          ],
          headSnapshot: { role: 'ai', content: 'good-3' },
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const { result } = renderHook(() =>
      useChatEngine({
        currentChatId: 'chat-branches',
        setCurrentChatId: () => {},
        currentProjectId: 'default',
        settings: makeSettings(),
        reloadChats: async () => {},
        voice: noopVoice,
        setVoiceOverlay: () => {},
        onModelChange: () => {},
      })
    );

    await waitFor(() => {
      expect(result.current.messages).toHaveLength(2);
    });

    act(() => {
      result.current.handleDeleteMessage(1);
    });

    expect(result.current.messages[1].content).toBe('good-3');
    expect(result.current.messages[1].error).toBeUndefined();
    expect(result.current.messages[1].branches).toHaveLength(1);
    expect(result.current.messages[1].branches?.[0].content).toBe('good-1');

    // Removing again unwraps cleanly to a single message with no branch switcher
    act(() => {
      result.current.handleDeleteMessage(1);
    });
    expect(result.current.messages[1].content).toBe('good-1');
    expect(result.current.messages[1].branches).toBeUndefined();

    // Standalone message deletion removes it completely
    act(() => {
      result.current.handleDeleteMessage(1);
    });
    expect(result.current.messages).toHaveLength(1);
  });

  it('keeps Save to Notes, Source, and branch delete visible on historical branches even while generating', () => {
    render(
      <MessageItem
        msg={{
          role: 'ai',
          content: 'Historical complete answer',
          branchIndex: 1,
          branches: [
            { role: 'ai', content: 'Branch 1' },
            { role: 'ai', content: 'Historical complete answer' },
          ],
          headSnapshot: { role: 'ai', content: 'Actively streaming...' },
        }}
        i={1}
        isLatest={true}
        isGenerating={true}
        onEdit={() => {}}
        onRegenerate={() => {}}
        onSwitchBranch={() => {}}
        onDeleteMessage={() => {}}
        onCopy={() => {}}
        copiedIndex={null}
        onSpeak={() => {}}
        isSpeaking={false}
        availableModels={[]}
        settings={makeSettings()}
      />
    );

    expect(screen.getByRole('button', { name: /Save to Notes/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Source/i })).toBeTruthy();
    const removeBranch = screen.getByRole('button', { name: /Remove current response branch/i }) as HTMLButtonElement;
    expect(removeBranch).toBeTruthy();
    expect(removeBranch.disabled).toBe(true);
  });
});
