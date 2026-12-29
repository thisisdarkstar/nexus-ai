import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { db } from '../lib/db';
import { providerManager } from '../lib/providers/ProviderManager';
import { estimateTokens } from '../lib/tokens';
import { useUndoRedo } from '../lib/useUndoRedo';
import { vaultStore } from '../lib/rag/vaultStore';
import { securityContextBuilder } from '../lib/security/SecurityContextBuilder';
import { recordLlmCall } from '../services/telemetry/llmRecordStore';
import type {
  Message,
  Chat,
  Settings,
  VoiceHook,
  VoiceOverlayState,
  ChatEngineReturn,
  CitationSource,
  SecurityTab,
} from '../types';

interface UseChatEngineParams {
  currentChatId: string | null;
  setCurrentChatId: (id: string | null) => void;
  currentProjectId: string;
  engagementName?: string;
  activeSecurityTab?: SecurityTab;
  includeEngagementContext?: boolean;
  settings: Settings;
  reloadChats: () => Promise<void>;
  voice: VoiceHook;
  setVoiceOverlay: (overlay: VoiceOverlayState) => void;
  onModelChange: (provider: string, model: string) => void;
}

async function buildGroundedSystemPrompt(params: {
  baseSystemPrompt: string;
  queryText: string;
  projectId: string;
  engagementName?: string;
  activeSecurityTab?: SecurityTab;
  includeEngagementContext?: boolean;
  contextWindow?: number;
}): Promise<{ effectiveSystemPrompt: string; retrievedCitations: CitationSource[] }> {
  const ragMatches = params.queryText ? vaultStore.search(params.queryText, 4) : [];
  const retrievedCitations: CitationSource[] = ragMatches.map((m) => ({
    id: m.id,
    docId: m.docId,
    docName: m.docName,
    chunkIndex: m.chunkIndex,
    totalChunks: m.totalChunks,
    score: m.score,
    excerpt: m.text,
  }));

  let effectiveSystemPrompt = params.baseSystemPrompt;

  if (params.includeEngagementContext !== false) {
    try {
      const ctxBudget = Math.min(1200, Math.floor((params.contextWindow || 16384) * 0.15));
      const { promptBlock } = await securityContextBuilder.buildContextBlock({
        projectId: params.projectId,
        engagementName: params.engagementName,
        activeTab: params.activeSecurityTab || 'dashboard',
        maxTokens: ctxBudget,
      });
      effectiveSystemPrompt = effectiveSystemPrompt
        ? `${effectiveSystemPrompt}\n\n${promptBlock}`
        : promptBlock;
    } catch {
      // Context injection must never abort chat inference
    }
  }

  if (ragMatches.length > 0) {
    effectiveSystemPrompt +=
      `\n\n=== KNOWLEDGE VAULT GROUND TRUTH (${ragMatches.length} Relevant Local Document Excerpts) ===\n` +
      ragMatches
        .map(
          (m, idx) =>
            `[Source ${idx + 1}: ${m.docName} (Section §${m.chunkIndex + 1})]\n${m.text}`
        )
        .join('\n\n') +
      `\n=== END KNOWLEDGE VAULT GROUND TRUTH ===\nInstructions: Ground your response in the local documents provided above. When citing findings, use reference citations like [Source: ${ragMatches.map((m) => m.docName).join(', ')}].`;
  }

  return { effectiveSystemPrompt, retrievedCitations };
}

/**
 * Tracks elapsed reasoning time from request start until the first closing
 * thinking tag (`</think>`, `</thought>`, or `</reasoning>`) arrives.
 */
function createThinkingTracker(startTime: number) {
  let thinkingTime: string | undefined;
  return {
    onDelta(accumulated: string): string | undefined {
      if (thinkingTime === undefined && /<\/(think|thought|reasoning)>/i.test(accumulated)) {
        thinkingTime = ((Date.now() - startTime) / 1000).toFixed(1);
      }
      return thinkingTime;
    },
    finalize(accumulated: string): string | undefined {
      if (thinkingTime === undefined && /<(think|thought|reasoning)>/i.test(accumulated)) {
        thinkingTime = ((Date.now() - startTime) / 1000).toFixed(1);
      }
      return thinkingTime;
    },
  };
}

export function useChatEngine({
  currentChatId,
  setCurrentChatId,
  currentProjectId,
  engagementName,
  activeSecurityTab,
  includeEngagementContext = true,
  settings,
  reloadChats,
  voice,
  setVoiceOverlay,
  onModelChange,
}: UseChatEngineParams): ChatEngineReturn {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [title, setTitle] = useState('New Conversation');
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [speakingMessageIndex, setSpeakingMessageIndex] = useState<number | null>(null);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [chatSystemPrompt, setChatSystemPrompt] = useState('');
  const [showConvPrompt, setShowConvPrompt] = useState(false);
  const [hasQueuedPrompt, setHasQueuedPrompt] = useState(false);
  const [queuedPromptDisplay, setQueuedPromptDisplay] = useState('');

  const undoRedo = useUndoRedo();

  const handleUndo = useCallback(() => {
    const prev = undoRedo.undo(messages);
    if (prev) setMessages(prev);
  }, [undoRedo, messages]);

  const handleRedo = useCallback(() => {
    const next = undoRedo.redo(messages);
    if (next) setMessages(next);
  }, [undoRedo, messages]);

  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const queuedPromptsRef = useRef<string[]>([]);
  const handleSendRef = useRef<((textOverride?: string) => Promise<void>) | null>(null);
  const flushPendingRef = useRef<(() => void) | null>(null);
  const skipNextLoadRef = useRef(false);
  const currentChatIdRef = useRef<string | null>(currentChatId);
  const currentProjectIdRef = useRef<string>(currentProjectId);
  const prevProjectIdRef = useRef<string>(currentProjectId);
  const messagesRef = useRef<Message[]>(messages);

  useEffect(() => {
    currentChatIdRef.current = currentChatId;
  }, [currentChatId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    currentProjectIdRef.current = currentProjectId;
    if (prevProjectIdRef.current === currentProjectId) return;
    prevProjectIdRef.current = currentProjectId;

    // Persist any in-flight answer under the previous engagement before
    // cancelling the active stream and discarding cross-engagement queues.
    flushPendingRef.current?.();
    flushPendingRef.current = null;
    stopRef.current = true;
    abortRef.current?.abort();
    queuedPromptsRef.current = [];
    setHasQueuedPrompt(false);
    setQueuedPromptDisplay('');
    setIsGenerating(false);
    setMessages([]);
    setTitle('New Conversation');
    setChatSystemPrompt('');
  }, [currentProjectId]);

  // Streaming is debounced to IndexedDB. Flush the in-flight response when the
  // tab is hidden or closed so a partial answer is never lost.
  useEffect(() => {
    const flush = () => flushPendingRef.current?.();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function loadChat() {
      if (skipNextLoadRef.current) {
        skipNextLoadRef.current = false;
        return;
      }
      if (currentChatId) {
        setIsLoadingChat(true);
        try {
          const chats = await db.getChats();
          if (!active) return;
          const chat = chats.find((c) => c.id === currentChatId);
          if (chat) {
            setMessages(chat.messages || []);
            setTitle(chat.title);
            setChatSystemPrompt(chat.systemPrompt || '');
            if (chat.provider && onModelChange) onModelChange(chat.provider, chat.model || '');
          } else {
            setMessages([]);
            setTitle('New Conversation');
            setChatSystemPrompt('');
          }
        } catch (err) {
          console.error('Failed to load conversation:', err);
        } finally {
          if (active) setIsLoadingChat(false);
        }
      } else {
        setMessages([]);
        setTitle('New Conversation');
        setChatSystemPrompt('');
      }
    }
    void loadChat();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChatId]);

  const handleRegenerateTitle = async (
    currentMessages: Message[],
    targetChatId?: string,
    force = false
  ) => {
    if (currentMessages.length < 2 || (!force && isGenerating)) return;
    const requestProjectId = currentProjectIdRef.current;
    const snippet = currentMessages
      .slice(0, 4)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 200)}`)
      .join('\n');
    const titleMessages: Message[] = [
      {
        role: 'user',
        content: `Generate a short, concise title (4-8 words) for this conversation. Reply with ONLY the title, no quotes, no extra text:\n\n${snippet}`,
      },
    ];
    try {
      const provider = providerManager.getProvider();
      if (!provider) return;
      let generated = '';
      const stream = provider.streamPrompt(titleMessages, 'You generate concise chat titles.', null, {
        temperature: 0.3,
        maxTokens: 30,
        endpointId: settings.activeEndpointId,
      });
      for await (const delta of stream) {
        generated += delta;
      }
      const newTitle = generated.replace(/["'\n]/g, '').trim();
      if (newTitle && newTitle.length > 2 && newTitle.length < 60) {
        if (requestProjectId === currentProjectIdRef.current) {
          setTitle(newTitle);
        }
        const chatId = targetChatId ?? currentChatId;
        if (chatId) {
          const updated = await db.updateChatTitle(chatId, newTitle).catch(() => false);
          if (updated) {
            reloadChats();
          }
        }
      }
    } catch {
      // silently fail - title stays as-is
    }
  };

  const handleExportChat = () => {
    if (!messages.length) return;
    let markdown = `# ${title}\n\n`;
    for (const msg of messages) {
      markdown += `### ${msg.role === 'user' ? 'User' : 'Assistant'}\n${msg.content}\n\n`;
    }
    const blob = new Blob([markdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopy = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(idx);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const handleEditMessage = (index: number) => {
    if (isGenerating) return;
    const msg = messages[index];
    if (msg.role !== 'user') return;
    undoRedo.pushSnapshot(messages);
    setInput(msg.content);
    setMessages(messages.slice(0, index));
  };

  const handleRegenerate = async (
    index: number,
    retryProvider: string | null = null,
    retryModel: string | null = null
  ) => {
    if (isGenerating) return;
    const msg = messages[index];
    if (msg.role !== 'ai') return;

    const originalProviderId = providerManager.currentProviderId;
    const openai = providerManager.providers['openai'] as unknown as { model: string } | undefined;
    const originalOpenAIModel = openai?.model;
    const effectiveProvider = retryProvider || settings.provider;
    const effectiveModel =
      retryModel || (effectiveProvider === 'openai' ? settings.openaiModel : 'Gemini Nano');
    const sessionChatId = currentChatId;
    const sessionProjectId = currentProjectId || 'default';

    if (retryProvider) {
      providerManager.setProvider(retryProvider);
      if (retryProvider === 'openai' && retryModel && openai) {
        openai.model = retryModel;
      }
    }

    const history = messages.slice(0, index);
    undoRedo.pushSnapshot(messages);
    const oldMsg = messages[index];

    // Build engagement telemetry context + Knowledge Vault RAG grounding
    const lastUserPrompt = history[history.length - 1]?.content || '';
    const { effectiveSystemPrompt, retrievedCitations } = await buildGroundedSystemPrompt({
      baseSystemPrompt: chatSystemPrompt.trim() || settings.systemPrompt,
      queryText: lastUserPrompt,
      projectId: sessionProjectId,
      engagementName,
      activeSecurityTab,
      includeEngagementContext,
      contextWindow: settings.contextWindow,
    });

    const providerOptions = {
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      contextWindow: settings.contextWindow,
      topP: settings.topP,
      topK: settings.topK,
      repeatPenalty: settings.repeatPenalty,
      endpointId: retryModel ? undefined : settings.activeEndpointId,
      ...(retryProvider === 'openai' && retryModel ? { model: retryModel } : {}),
    };
    setIsGenerating(true);
    stopRef.current = false;
    abortRef.current = new AbortController();
    const startTime = Date.now();
    const thinkingTracker = createThinkingTracker(startTime);

    const existingBranches = oldMsg.branches || [];
    const currentBranchIdx = oldMsg.branchIndex ?? existingBranches.length;
    const isCurrentErrorOrEmpty = Boolean(
      oldMsg.error || (oldMsg.cancelled && !oldMsg.content.trim())
    );
    const headCandidate: Message = {
      ...(oldMsg.headSnapshot ?? oldMsg),
      branches: undefined,
      branchIndex: undefined,
      headSnapshot: undefined,
    };
    const isHeadErrorOrEmpty = Boolean(
      headCandidate.error || (headCandidate.cancelled && !headCandidate.content.trim())
    );
    // Avoid piling up dead error/empty-cancelled attempts as permanent branches.
    const nextBranches =
      !isHeadErrorOrEmpty && !isCurrentErrorOrEmpty
        ? [...existingBranches, headCandidate]
        : oldMsg.headSnapshot && !isHeadErrorOrEmpty
          ? [
              ...existingBranches.filter((_, idx) => idx !== currentBranchIdx),
              headCandidate,
            ]
          : existingBranches;
    const placeholderAi: Message = {
      role: 'ai',
      content: '',
      thinkingStartedAt: startTime,
      thinkingTime: undefined,
      branches: nextBranches.length > 0 ? nextBranches : undefined,
      branchIndex: nextBranches.length > 0 ? nextBranches.length : undefined,
      citations: retrievedCitations.length > 0 ? retrievedCitations : undefined,
    };
    setMessages([...history, placeholderAi]);

    let accumulated = '';
    let autosaveTimer: ReturnType<typeof setTimeout> | undefined;

    flushPendingRef.current = () => {
      if (!accumulated || !sessionChatId) return;
      void db.saveChat({
        id: sessionChatId,
        workspaceId: sessionProjectId,
        title,
        messages: [...history, { ...placeholderAi, thinkingStartedAt: undefined, thinkingTime: thinkingTracker.finalize(accumulated), content: accumulated }],
        systemPrompt: chatSystemPrompt,
        provider: effectiveProvider,
        model: effectiveModel,
        updatedAt: Date.now(),
      } as Chat).catch(() => {});
    };

    try {
      const provider = providerManager.getProvider();
      if (!provider) throw new Error('No provider available');
      const stream = provider.streamPrompt(
        history,
        effectiveSystemPrompt,
        abortRef.current.signal,
        providerOptions
      );
      for await (const delta of stream) {
        if (stopRef.current) break;
        accumulated += delta;
        const recordedThinkingTime = thinkingTracker.onDelta(accumulated);
        if (currentProjectIdRef.current === sessionProjectId) {
          setMessages((prev) => {
            const newMsgs = [...prev];
            const last = newMsgs[newMsgs.length - 1];
            if (last) {
              newMsgs[newMsgs.length - 1] = {
                ...last,
                content: accumulated,
                ...(recordedThinkingTime ? { thinkingTime: recordedThinkingTime } : {}),
              };
            }
            return newMsgs;
          });
        }
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => {
          if (accumulated && sessionChatId) {
            db.saveChat({
              id: sessionChatId,
              workspaceId: sessionProjectId,
              title,
              messages: [...history, { ...placeholderAi, thinkingStartedAt: undefined, thinkingTime: thinkingTracker.finalize(accumulated), content: accumulated }],
              systemPrompt: chatSystemPrompt,
              provider: effectiveProvider,
              model: effectiveModel,
              updatedAt: Date.now(),
            } as Chat).catch((err) => console.error('Autosave failed:', err));
          }
        }, 4000);
      }
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError') {
        accumulated = e.message;
        if (currentProjectIdRef.current === sessionProjectId) {
          setMessages((prev) => {
            const newMsgs = [...prev];
            const last = newMsgs[newMsgs.length - 1];
            if (last) {
              newMsgs[newMsgs.length - 1] = { ...last, content: accumulated, error: true };
            }
            return newMsgs;
          });
        }
      }
    } finally {
      clearTimeout(autosaveTimer);
      flushPendingRef.current = null;
      if (retryProvider) {
        providerManager.setProvider(originalProviderId || '');
        if (openai && originalOpenAIModel) {
          openai.model = originalOpenAIModel;
        }
      }
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      const finalThinkingTime = thinkingTracker.finalize(accumulated);
      const wasCancelled = stopRef.current || !!abortRef.current?.signal.aborted;
      recordLlmCall({
        provider: settings.provider,
        model: settings.openaiModel || settings.provider,
        latencyMs: Date.now() - startTime,
        promptTokensEst: estimateTokens(
          `${effectiveSystemPrompt || ''}\n${history[history.length - 1]?.content || ''}`
        ),
        outputTokensEst: estimateTokens(accumulated),
        promptExcerpt: history[history.length - 1]?.content || '',
        status: wasCancelled ? 'cancelled' : accumulated ? 'ok' : 'error',
      });
      const finalMessages: Message[] = [
        ...history,
        {
          ...placeholderAi,
          thinkingStartedAt: undefined,
          thinkingTime: finalThinkingTime,
          content: accumulated,
          cancelled: wasCancelled,
          error: !wasCancelled && !accumulated,
          generationTime: duration,
          tokens: estimateTokens(accumulated),
          createdAt: Date.now(),
        },
      ];
      if (currentProjectIdRef.current === sessionProjectId) {
        messagesRef.current = finalMessages;
        setMessages(finalMessages);
        setIsGenerating(false);
      }
      if (sessionChatId) {
        try {
          await db.saveChat({
            id: sessionChatId,
            workspaceId: sessionProjectId,
            title,
            messages: finalMessages,
            systemPrompt: chatSystemPrompt,
            provider: effectiveProvider,
            model: effectiveModel,
            updatedAt: Date.now(),
          } as Chat);
          await reloadChats();
        } catch (err) {
          console.error('Failed to save chat:', err);
        }
      }
    }
  };

  const handleSend = async (textOverride?: string) => {
    const text = (textOverride !== undefined ? textOverride : input).trim();
    if (!text) return;

    if (isGenerating) {
      queuedPromptsRef.current.push(text);
      setHasQueuedPrompt(true);
      const queueLen = queuedPromptsRef.current.length;
      setQueuedPromptDisplay(
        queueLen === 1
          ? text
          : `${queuedPromptsRef.current[0]} (+${queueLen - 1} queued)`
      );
      setInput('');
      return;
    }

    setInput('');
    undoRedo.pushSnapshot(messagesRef.current);
    setIsGenerating(true);
    stopRef.current = false;
    abortRef.current = new AbortController();
    const startTime = Date.now();

    let sessionChatId = currentChatIdRef.current;
    const sessionProjectId = currentProjectId || 'default';
    let isNewChat = false;
    if (!sessionChatId) {
      sessionChatId = Date.now().toString();
      currentChatIdRef.current = sessionChatId;
      isNewChat = true;
    }

    // Build engagement telemetry context + Knowledge Vault RAG grounding
    const { effectiveSystemPrompt, retrievedCitations } = await buildGroundedSystemPrompt({
      baseSystemPrompt: chatSystemPrompt.trim() || settings.systemPrompt,
      queryText: text,
      projectId: sessionProjectId,
      engagementName,
      activeSecurityTab,
      includeEngagementContext,
      contextWindow: settings.contextWindow,
    });

    const providerOptions = {
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      contextWindow: settings.contextWindow,
      topP: settings.topP,
      topK: settings.topK,
      repeatPenalty: settings.repeatPenalty,
      endpointId: settings.activeEndpointId,
    };

    const currentHistory = messagesRef.current;
    const history: Message[] = [
      ...currentHistory,
      { role: 'user', content: text, createdAt: Date.now() },
    ];
    const chatTitle =
      history.length === 1 ? text.substring(0, 30) + (text.length > 30 ? '...' : '') : title;
    if (history.length === 1) setTitle(chatTitle);

    const thinkingTracker = createThinkingTracker(startTime);

    setMessages([
      ...history,
      {
        role: 'ai',
        content: '',
        thinkingStartedAt: startTime,
        citations: retrievedCitations.length > 0 ? retrievedCitations : undefined,
      },
    ]);

    let accumulated = '';
    let autosaveTimer: ReturnType<typeof setTimeout> | undefined;

    flushPendingRef.current = () => {
      if (!accumulated) return;
      void db.saveChat({
        id: sessionChatId!,
        workspaceId: sessionProjectId,
        title: chatTitle,
        messages: [...history, { role: 'ai', content: accumulated, thinkingTime: thinkingTracker.finalize(accumulated), citations: retrievedCitations.length > 0 ? retrievedCitations : undefined }],
        systemPrompt: chatSystemPrompt,
        provider: settings.provider,
        model: settings.provider === 'openai' ? settings.openaiModel : 'Gemini Nano',
        updatedAt: Date.now(),
      } as Chat).catch(() => {});
    };

    try {
      const provider = providerManager.getProvider();
      if (!provider) throw new Error('No provider available');
      const stream = provider.streamPrompt(
        history,
        effectiveSystemPrompt,
        abortRef.current.signal,
        providerOptions
      );
      for await (const delta of stream) {
        if (stopRef.current) break;
        accumulated += delta;
        const recordedThinkingTime = thinkingTracker.onDelta(accumulated);
        if (currentProjectIdRef.current === sessionProjectId) {
          setMessages((prev) => {
            const newMsgs = [...prev];
            newMsgs[newMsgs.length - 1] = {
              ...newMsgs[newMsgs.length - 1],
              content: accumulated,
              ...(recordedThinkingTime ? { thinkingTime: recordedThinkingTime } : {}),
            };
            return newMsgs;
          });
        }
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => {
          if (accumulated) {
            db.saveChat({
              id: sessionChatId!,
              workspaceId: sessionProjectId,
              title: chatTitle,
              messages: [...history, { role: 'ai', content: accumulated, thinkingTime: thinkingTracker.finalize(accumulated) }],
              systemPrompt: chatSystemPrompt,
              provider: settings.provider,
              model: settings.provider === 'openai' ? settings.openaiModel : 'Gemini Nano',
              updatedAt: Date.now(),
            } as Chat).catch((err) => console.error('Autosave failed:', err));
          }
        }, 4000);
      }
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError') {
        accumulated = e.message;
        if (currentProjectIdRef.current === sessionProjectId) {
          setMessages((prev) => {
            const newMsgs = [...prev];
            newMsgs[newMsgs.length - 1] = { ...newMsgs[newMsgs.length - 1], content: accumulated, error: true };
            return newMsgs;
          });
        }
      }
    } finally {
      clearTimeout(autosaveTimer);
      flushPendingRef.current = null;
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      const finalThinkingTime = thinkingTracker.finalize(accumulated);
      const wasCancelled = stopRef.current || !!abortRef.current?.signal.aborted;
      recordLlmCall({
        provider: settings.provider,
        model: settings.openaiModel || settings.provider,
        latencyMs: Date.now() - startTime,
        promptTokensEst: estimateTokens(
          `${effectiveSystemPrompt || ''}\n${history[history.length - 1]?.content || ''}`
        ),
        outputTokensEst: estimateTokens(accumulated),
        promptExcerpt: history[history.length - 1]?.content || '',
        status: wasCancelled ? 'cancelled' : accumulated ? 'ok' : 'error',
      });
      const finalMessages: Message[] = [
        ...history,
        {
          role: 'ai',
          content: accumulated,
          cancelled: wasCancelled,
          error: !wasCancelled && !accumulated,
          generationTime: duration,
          thinkingTime: finalThinkingTime,
          tokens: estimateTokens(accumulated),
          createdAt: Date.now(),
          citations: retrievedCitations.length > 0 ? retrievedCitations : undefined,
        },
      ];
      const stillInSessionProject = currentProjectIdRef.current === sessionProjectId;
      if (stillInSessionProject) {
        messagesRef.current = finalMessages;
        setMessages(finalMessages);
        setIsGenerating(false);

        if (isNewChat) {
          skipNextLoadRef.current = true;
          setCurrentChatId(sessionChatId);
        }
      }
      try {
        await db.saveChat({
          id: sessionChatId!,
          workspaceId: sessionProjectId,
          title: chatTitle,
          messages: finalMessages,
          systemPrompt: chatSystemPrompt,
          provider: settings.provider,
          model: settings.provider === 'openai' ? settings.openaiModel : 'Gemini Nano',
          updatedAt: Date.now(),
        } as Chat);
        await reloadChats();
      } catch (err) {
        console.error('Failed to save chat:', err);
      }

      if (stillInSessionProject && finalMessages.length === 2) {
        // Pass the freshly-created id: `currentChatId` in this closure is still
        // null for a brand-new chat, so the generated title was never persisted.
        handleRegenerateTitle(finalMessages, sessionChatId, true);
      }

      if (stillInSessionProject && queuedPromptsRef.current.length > 0) {
        const nextPrompt = queuedPromptsRef.current.shift()!;
        const remaining = queuedPromptsRef.current.length;
        setHasQueuedPrompt(remaining > 0);
        setQueuedPromptDisplay(
          remaining === 0
            ? ''
            : remaining === 1
            ? queuedPromptsRef.current[0]
            : `${queuedPromptsRef.current[0]} (+${remaining - 1} queued)`
        );
        setTimeout(() => {
          handleSendRef.current?.(nextPrompt);
        }, 100);
      }
    }
  };

  useLayoutEffect(() => {
    handleSendRef.current = handleSend;
  });

  const handleStop = () => {
    stopRef.current = true;
    abortRef.current?.abort();
    setIsGenerating(false);
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const newMsgs = [...prev];
      const last = newMsgs[newMsgs.length - 1];
      if (last && last.role === 'ai') {
        newMsgs[newMsgs.length - 1] = {
          ...last,
          cancelled: true,
        };
      }
      return newMsgs;
    });
  };

  const cancelQueue = () => {
    queuedPromptsRef.current = [];
    setHasQueuedPrompt(false);
    setQueuedPromptDisplay('');
  };

  const isSttActive = voice?.isListening ?? false;

  const handleSttToggle = () => {
    if (!voice?.isSupported) return;
    if (voice.isListening) {
      voice.stopListening();
      setVoiceOverlay({ active: false, type: null, text: '' });
    } else {
      setVoiceOverlay({ active: true, type: 'stt', text: '' });
      voice.startListening((transcript: string) => {
        setInput((prev) => prev + (prev ? ' ' : '') + transcript);
      });
    }
  };

  const handleSpeakMessage = (text: string, index: number) => {
    if (!voice) return;
    if (voice.isSpeaking && speakingMessageIndex === index) {
      voice.stopSpeaking();
      setSpeakingMessageIndex(null);
      setVoiceOverlay({ active: false, type: null, text: '' });
    } else {
      setSpeakingMessageIndex(index);
      setVoiceOverlay({ active: true, type: 'tts', text });
      voice.speak(text, () => {
        setSpeakingMessageIndex(null);
        setVoiceOverlay({ active: false, type: null, text: '' });
      });
    }
  };

  const handleSwitchBranch = (messageIndex: number, direction: 'prev' | 'next') => {
    setMessages((prev) => {
      const msg = prev[messageIndex];
      if (!msg || !msg.branches || msg.branches.length === 0) return prev;

      const currentIdx = msg.branchIndex ?? msg.branches.length;
      const newIdx = direction === 'prev' ? currentIdx - 1 : currentIdx + 1;

      if (newIdx < 0 || newIdx > msg.branches.length) return prev;

      const updated = [...prev];
      const currentHeadSnapshot: Message = msg.headSnapshot ?? {
        ...msg,
        branches: undefined,
        branchIndex: undefined,
        headSnapshot: undefined,
      };

      if (newIdx === msg.branches.length) {
        updated[messageIndex] = {
          ...currentHeadSnapshot,
          branches: msg.branches,
          branchIndex: newIdx,
          headSnapshot: undefined,
        };
      } else {
        const branch = msg.branches[newIdx];
        updated[messageIndex] = {
          ...branch,
          branches: msg.branches,
          branchIndex: newIdx,
          headSnapshot: currentHeadSnapshot,
        };
      }
      return updated;
    });
  };

  const handleDeleteMessage = (messageIndex: number) => {
    if (isGenerating) return;
    const current = messagesRef.current;
    const msg = current[messageIndex];
    if (!msg) return;

    undoRedo.pushSnapshot(current);
    let nextMessages: Message[];

    if (msg.branches && msg.branches.length > 0) {
      const currentIdx = msg.branchIndex ?? msg.branches.length;
      const headMsg: Message = msg.headSnapshot ?? {
        ...msg,
        branches: undefined,
        branchIndex: undefined,
        headSnapshot: undefined,
      };
      const all = [...msg.branches, headMsg];
      const remaining = all.filter((_, idx) => idx !== currentIdx);
      nextMessages = [...current];

      if (remaining.length === 0) {
        nextMessages.splice(messageIndex, 1);
      } else if (remaining.length === 1) {
        nextMessages[messageIndex] = {
          ...remaining[0],
          branches: undefined,
          branchIndex: undefined,
          headSnapshot: undefined,
        };
      } else {
        const newHead = remaining[remaining.length - 1];
        const newBranches = remaining.slice(0, -1);
        const newIdx = Math.min(currentIdx, remaining.length - 1);
        nextMessages[messageIndex] =
          newIdx === newBranches.length
            ? {
                ...newHead,
                branches: newBranches,
                branchIndex: newIdx,
                headSnapshot: undefined,
              }
            : {
                ...newBranches[newIdx],
                branches: newBranches,
                branchIndex: newIdx,
                headSnapshot: newHead,
              };
      }
    } else {
      nextMessages = current.filter((_, idx) => idx !== messageIndex);
    }

    setMessages(nextMessages);
    const sessionChatId = currentChatIdRef.current;
    if (sessionChatId) {
      void db
        .saveChat({
          id: sessionChatId,
          workspaceId: currentProjectId || 'default',
          title,
          messages: nextMessages,
          systemPrompt: chatSystemPrompt,
          provider: settings.provider,
          model: settings.provider === 'openai' ? settings.openaiModel : 'Gemini Nano',
          updatedAt: Date.now(),
        } as Chat)
        .then(() => reloadChats())
        .catch((err) => console.error('Failed to save chat after removing message:', err));
    }
  };

  return {
    messages,
    setMessages,
    input,
    setInput,
    isGenerating,
    title,
    copiedIndex,
    isSttActive,
    speakingMessageIndex,
    isLoadingChat,
    chatSystemPrompt,
    setChatSystemPrompt,
    showConvPrompt,
    setShowConvPrompt,
    hasQueuedPrompt,
    queuedPromptDisplay,
    handleSend,
    handleStop,
    handleRegenerate,
    handleEditMessage,
    handleCopy,
    handleExportChat,
    handleSttToggle,
    handleSpeakMessage,
    handleRegenerateTitle,
    handleSwitchBranch,
    handleDeleteMessage,
    handleUndo,
    handleRedo,
    canUndo: undoRedo.canUndo,
    canRedo: undoRedo.canRedo,
    cancelQueue,
  };
}
