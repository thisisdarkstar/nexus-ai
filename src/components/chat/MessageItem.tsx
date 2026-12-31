import { useState, useEffect, useRef, useMemo, memo } from 'react';
import {
  Copy,
  Check,
  Edit2,
  RotateCw,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Volume2,
  VolumeX,
  Sparkles,
  AlertTriangle,
  GitBranch,
  Square,
  Zap,
  BookOpen,
  BookmarkPlus,
  FileText,
  Trash2,
  X,
} from 'lucide-react';
import { eventBus } from '../../core/bus/EventBus';
import { enhanceCodeBlocks } from '../../lib/codeBlockActions';
import { renderMarkdown } from '../../lib/markdown';
import { escapeHtml } from '../../lib/sanitize';
import ActionCard, { type ActionCardData } from './ActionCard';
import ThinkingBlock from './ThinkingBlock';
import { extractThinkingAndContent, formatThinkingDuration } from '../../lib/thinkingParser';
import type { Message, Settings, AvailableModel, CitationSource } from '../../types';
import styles from './MessageItem.module.css';

function LiveThinkingStatus({ startedAt }: { startedAt?: number }) {
  const [initialNow] = useState<number>(() => startedAt ?? Date.now());
  const startRef = useRef<number>(initialNow);
  const [elapsed, setElapsed] = useState<number>(() =>
    startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : 0
  );

  useEffect(() => {
    if (startedAt) startRef.current = startedAt;
  }, [startedAt]);

  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, (Date.now() - startRef.current) / 1000));
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [startedAt]);

  return (
    <span
      style={{
        opacity: 0.85,
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.45rem',
      }}
    >
      <Sparkles size={13} color="var(--accent-color, #10b981)" />
      <span>Thinking...</span>
      <span
        style={{
          fontFamily: 'Consolas, monospace',
          fontVariantNumeric: 'tabular-nums',
          fontSize: '0.78em',
          color: '#34d399',
          background: 'rgba(16, 185, 129, 0.14)',
          border: '1px solid rgba(16, 185, 129, 0.3)',
          borderRadius: '10px',
          padding: '1px 7px',
        }}
      >
        {formatThinkingDuration(elapsed)}
      </span>
    </span>
  );
}

function extractActionCards(content: string): ActionCardData[] {
  if (!content) return [];
  const cards: ActionCardData[] = [];

  // 1. Explicit nexus-action code blocks
  const actionRegex = /```(?:nexus-action|action)\s*([\s\S]*?)```/g;
  let match;
  while ((match = actionRegex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed.type) cards.push(parsed);
    } catch {
      // ignore
    }
  }

  // 2. Auto-detect vulnerability findings in text if no explicit action blocks
  if (cards.length === 0) {
    const vulnRegex = /(?:###?\s*(?:Vulnerability|Finding|Issue)[:\s]+([^\n]+)|(?:\*\*Vulnerability\*\*|\*\*Finding\*\*)[:\s]+([^\n]+))/i;
    const vulnMatch = vulnRegex.exec(content);
    if (vulnMatch) {
      const title = (vulnMatch[1] || vulnMatch[2] || '').trim();
      const sevMatch = /(?:Severity|Risk)[:\s]+(Critical|High|Medium|Low|Info)/i.exec(content);
      const cweMatch = /(CWE-\d+)/i.exec(content);
      const owaspMatch = /(A0\d:\d{4}[^\n,]+)/i.exec(content);

      if (title && title.length < 80) {
        cards.push({
          type: 'finding',
          title,
          finding: {
            title,
            severity: (sevMatch ? sevMatch[1].toLowerCase() : 'high') as
              | 'critical'
              | 'high'
              | 'medium'
              | 'low'
              | 'info',
            cweId: cweMatch ? cweMatch[1] : undefined,
            owaspCategory: owaspMatch ? owaspMatch[1] : undefined,
            description: `Identified by security AI: ${title}`,
          },
        });
      }
    }
  }

  return cards;
}

interface MessageItemProps {
  msg: Message;
  i: number;
  isLatest?: boolean;
  isGenerating: boolean;
  onEdit: (index: number) => void;
  onRegenerate: (index: number, provider?: string | null, modelId?: string | null) => void;
  onSwitchBranch: (messageIndex: number, direction: 'prev' | 'next') => void;
  onDeleteMessage?: (messageIndex: number) => void;
  onCopy: (text: string, index: number) => void;
  copiedIndex: number | null;
  onSpeak: (text: string, index: number) => void;
  isSpeaking: boolean;
  availableModels: AvailableModel[];
  settings: Settings;
}

export default memo(function MessageItem({
  msg,
  i,
  isLatest = false,
  isGenerating,
  onEdit,
  onRegenerate,
  onSwitchBranch,
  onDeleteMessage,
  onCopy,
  copiedIndex,
  onSpeak,
  isSpeaking,
  availableModels,
  settings,
}: MessageItemProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [showRetryMenu, setShowRetryMenu] = useState(false);
  const [selectedCitation, setSelectedCitation] = useState<CitationSource | null>(null);
  const [copiedExcerpt, setCopiedExcerpt] = useState(false);
  const [savedToNotes, setSavedToNotes] = useState(false);

  useEffect(() => {
    if (showRaw || !bodyRef.current) return;
    requestAnimationFrame(() => {
      if (bodyRef.current) enhanceCodeBlocks(bodyRef.current);
    });
  }, [msg.content, showRaw]);

  useEffect(() => {
    if (!bodyRef.current || showRaw) return;
    const observer = new MutationObserver(() => {
      if (bodyRef.current) enhanceCodeBlocks(bodyRef.current);
    });
    if (bodyRef.current) {
      observer.observe(bodyRef.current, { childList: true, subtree: true });
    }
    return () => observer.disconnect();
  }, [showRaw]);

  const isUser = msg.role === 'user';
  const isViewingHead =
    !msg.branches?.length ||
    (msg.branchIndex ?? msg.branches.length) === msg.branches.length;
  const isStreamingThisReply = isGenerating && isLatest && isViewingHead;
  const parsed = useMemo(() => {
    return !isUser && msg.content
      ? extractThinkingAndContent(msg.content)
      : { thinking: null, content: msg.content || '', isThinkingActive: false };
  }, [isUser, msg.content]);

  const plainText = (parsed.content || parsed.thinking || '')
    ? (parsed.content || parsed.thinking || '')
        .replace(/[#*_`[\]()]/g, '')
        .replace(/\n/g, ' ')
        .trim()
    : '';
  const actionCards = !isUser && parsed.content ? extractActionCards(parsed.content) : [];

  const retryOptions = [
    { label: 'Same model', provider: null, modelId: null },
    { label: 'Gemini Nano', provider: 'chrome', modelId: null },
    ...(availableModels || []).map((m) => ({
      label: m.id,
      provider: 'openai',
      modelId: m.id,
    })),
  ];

  const isThinking = !isUser && !msg.content && isGenerating && isLatest;
  const isCancelled = !isUser && (msg.cancelled || (!msg.content && !isThinking && !msg.error));

  return (
    <div className={`${styles.container} ${isUser ? styles.containerUser : styles.containerAi}`}>
      <div
        className={`${styles.bubble} ${
          isUser
            ? styles.bubbleUser
            : msg.error
              ? styles.bubbleError
              : isCancelled && !msg.content
                ? styles.bubbleCancelled
                : styles.bubbleAi
        }`}
      >
        {msg.error ? (
          <div className={styles.errorContent}>
            <div className={styles.errorHeader}>
              <AlertTriangle size={16} />
              <span>Generation failed</span>
            </div>
            <div className={styles.errorMessage}>{msg.content}</div>
            <div className={styles.errorActions}>
              <button
                onClick={() => onRegenerate(i)}
                className={styles.errorRetryBtn}
                title="Retry generation"
              >
                <RotateCw size={13} /> Retry
              </button>
              {onDeleteMessage && (
                <button
                  type="button"
                  onClick={() => onDeleteMessage(i)}
                  disabled={isGenerating}
                  className={styles.errorDismissBtn}
                  title={
                    isGenerating
                      ? 'Wait for active generation to finish before removing'
                      : msg.branches && msg.branches.length > 0
                        ? 'Remove this failed response branch'
                        : 'Remove failed response'
                  }
                  aria-label="Remove failed response"
                >
                  <Trash2 size={13} /> Remove
                </button>
              )}
            </div>
          </div>
        ) : isCancelled && !msg.content ? (
          <div className={styles.cancelledContent}>
            <div className={styles.cancelledHeader}>
              <Square size={13} fill="#ef4444" color="#ef4444" />
              <span>Prompt cancelled</span>
            </div>
            <div className={styles.cancelledMessage}>Generation was stopped by user.</div>
            <div className={styles.errorActions}>
              <button
                onClick={() => onRegenerate(i)}
                className={styles.cancelledRetryBtn}
                title="Retry generation"
              >
                <RotateCw size={12} /> Retry Prompt
              </button>
              {onDeleteMessage && (
                <button
                  type="button"
                  onClick={() => onDeleteMessage(i)}
                  disabled={isGenerating}
                  className={styles.errorDismissBtn}
                  title={
                    isGenerating
                      ? 'Wait for active generation to finish before removing'
                      : 'Remove cancelled response'
                  }
                  aria-label="Remove cancelled response"
                >
                  <Trash2 size={12} /> Remove
                </button>
              )}
            </div>
          </div>
        ) : !isUser && msg.content && showRaw ? (
          <pre className={`message-body ${styles.rawContent}`}>{msg.content}</pre>
        ) : isThinking ? (
          <div className="message-body">
            <LiveThinkingStatus startedAt={msg.thinkingStartedAt} />
          </div>
        ) : (
          <div ref={bodyRef} className="message-body">
            {isUser ? (
              <span dangerouslySetInnerHTML={{ __html: escapeHtml(msg.content).replace(/\n/g, '<br/>') }} />
            ) : (
              <>
                {parsed.thinking && (
                  <ThinkingBlock
                    thinking={parsed.thinking}
                    isActive={Boolean(parsed.isThinkingActive && isGenerating && isLatest)}
                    startedAt={msg.thinkingStartedAt}
                    duration={msg.thinkingTime}
                  />
                )}
                {parsed.content ? (
                  <div dangerouslySetInnerHTML={{ __html: renderMarkdown(parsed.content) }} />
                ) : parsed.isThinkingActive ? (
                  !parsed.thinking ? <LiveThinkingStatus startedAt={msg.thinkingStartedAt} /> : null
                ) : (
                  <div dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }} />
                )}
                {isCancelled && (
                  <div className={styles.cancelledNoticeStrip}>
                    <Square size={10} fill="#f59e0b" color="#f59e0b" />
                    <span>Generation stopped</span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Knowledge Vault Grounded Citations Bar */}
      {!isUser && msg.citations && msg.citations.length > 0 && (
        <div className={styles.citationsContainer}>
          <div className={styles.citationsHeader}>
            <BookOpen size={12} color="#38bdf8" />
            <span>{msg.citations.length} Verified Source{msg.citations.length > 1 ? 's' : ''} Referenced</span>
          </div>
          <div className={styles.citationPillsList}>
            {msg.citations.map((c, ci) => (
              <button
                key={ci}
                type="button"
                className={styles.citationPill}
                onClick={() => setSelectedCitation(c)}
                title={`Click to inspect excerpt from ${c.docName}`}
              >
                <FileText size={11} />
                <span className={styles.citationDocName}>{c.docName}</span>
                <span className={styles.citationChunkBadge}>§{c.chunkIndex + 1}</span>
                {c.score !== undefined && (
                  <span className={styles.citationScoreBadge}>{(c.score).toFixed(1)}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {!isUser && actionCards.length > 0 && (
        <div style={{ width: '100%', marginTop: '0.25rem' }}>
          {actionCards.map((card, idx) => (
            <ActionCard key={idx} data={card} />
          ))}
        </div>
      )}

      {msg.content && !msg.error && (
        <div className={styles.actions}>
          {isUser && !isGenerating && (
            <button onClick={() => onEdit(i)} className={styles.actionBtn} title="Edit message">
              <Edit2 size={14} /> Edit
            </button>
          )}

          {!isUser && !isGenerating && (
            <div className={styles.retryContainer}>
              <button
                onClick={() => onRegenerate(i)}
                className={styles.actionBtn}
                title="Regenerate response"
              >
                <RotateCw size={14} /> Regenerate
              </button>
              <button
                onClick={() => setShowRetryMenu((s) => !s)}
                className={styles.actionBtn}
                title="Retry with different model"
              >
                <ChevronDown size={12} />
              </button>

              {showRetryMenu && (
                <>
                  <div className={styles.retryBackdrop} onClick={() => setShowRetryMenu(false)} />
                  <div className={styles.retryMenu}>
                    <div className={styles.retryHeader}>Retry with</div>
                    {retryOptions.map((opt, idx) => {
                      const isCurrent =
                        settings &&
                        (opt.provider === null ||
                          (opt.provider === 'chrome' && settings.provider === 'chrome') ||
                          (opt.provider === 'openai' &&
                            settings.provider === 'openai' &&
                            settings.openaiModel === opt.modelId));
                      return (
                        <button
                          key={idx}
                          onClick={() => {
                            onRegenerate(i, opt.provider, opt.modelId);
                            setShowRetryMenu(false);
                          }}
                          className={styles.retryOption}
                        >
                          {opt.provider === 'chrome' ? (
                            <Sparkles size={12} color="var(--accent-color)" />
                          ) : (
                            <RotateCw size={12} />
                          )}
                          <span className={styles.retryLabel}>{opt.label}</span>
                          {isCurrent && <Check size={11} className={styles.retryCheck} />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          <button
            onClick={() => onCopy(msg.content, i)}
            className={styles.actionBtn}
            title="Copy message"
          >
            {copiedIndex === i ? (
              <>
                <Check size={14} /> Copied
              </>
            ) : (
              <>
                <Copy size={14} /> Copy
              </>
            )}
          </button>

          {!isUser && !isStreamingThisReply && (
            <button
              type="button"
              onClick={() => {
                eventBus.publish('notemap:save-note', { content: parsed.content || msg.content });
                setSavedToNotes(true);
                setTimeout(() => setSavedToNotes(false), 2000);
              }}
              className={styles.actionBtn}
              title="Save response as a new Markdown note in Notes & Attack Mindmap"
            >
              {savedToNotes ? (
                <>
                  <Check size={14} color="#10b981" /> Saved
                </>
              ) : (
                <>
                  <BookmarkPlus size={14} /> Save to Notes
                </>
              )}
            </button>
          )}

          {!isUser && !isStreamingThisReply && (
            <button
              onClick={() => setShowRaw((s) => !s)}
              className={showRaw ? styles.rawToggleActive : styles.rawToggle}
              title={showRaw ? 'Show rendered' : 'Show raw markdown'}
            >
              <Code2 size={14} /> {showRaw ? 'Rendered' : 'Source'}
            </button>
          )}

          {!isUser && onSpeak && (
            <button
              onClick={() => onSpeak(plainText, i)}
              className={isSpeaking ? styles.speakingBtn : styles.actionBtn}
              title={isSpeaking ? 'Stop speaking' : 'Speak message'}
            >
              {isSpeaking ? <VolumeX size={14} /> : <Volume2 size={14} />}
              {isSpeaking ? 'Stop' : 'Speak'}
            </button>
          )}

          {(msg.generationTime || msg.createdAt || msg.tokens) && (
            <span className={styles.timestamp}>
              {msg.tokens && msg.generationTime && parseFloat(msg.generationTime) > 0 && (
                <span className={styles.speedPill} title="Generation speed">
                  <Zap size={11} color="#f59e0b" />
                  <span>{(msg.tokens / parseFloat(msg.generationTime)).toFixed(1)} tok/s</span>
                  <span style={{ opacity: 0.5 }}> ·</span>
                </span>
              )}
              {msg.generationTime && (
                <>
                  <Clock size={12} /> {msg.generationTime}s{msg.createdAt || msg.tokens ? ' ·' : ''}
                </>
              )}
              {msg.tokens && (
                <>{msg.tokens.toLocaleString()} tok{msg.createdAt ? ' ·' : ''}</>
              )}
              {msg.createdAt &&
                new Date(msg.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
            </span>
          )}
        </div>
      )}

      {!isUser && msg.branches && msg.branches.length > 0 && (
        <div className={styles.branchNav}>
          <button
            className={styles.branchBtn}
            onClick={() => onSwitchBranch(i, 'prev')}
            disabled={(msg.branchIndex ?? msg.branches.length) <= 0}
            title="Previous branch"
          >
            <ChevronLeft size={14} />
          </button>
          <span className={styles.branchInfo}>
            <GitBranch size={12} />
            {(msg.branchIndex ?? msg.branches.length) + 1} / {msg.branches.length + 1}
          </span>
          <button
            className={styles.branchBtn}
            onClick={() => onSwitchBranch(i, 'next')}
            disabled={(msg.branchIndex ?? msg.branches.length) >= msg.branches.length}
            title="Next branch"
          >
            <ChevronRight size={14} />
          </button>
          {onDeleteMessage && (
            <button
              type="button"
              className={`${styles.branchBtn} ${styles.branchDeleteBtn}`}
              onClick={() => onDeleteMessage(i)}
              disabled={isGenerating}
              title={
                isGenerating
                  ? 'Wait for active generation to finish before removing'
                  : 'Remove current response branch'
              }
              aria-label="Remove current response branch"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      )}

      {/* Citation Source Inspection Modal */}
      {selectedCitation && (
        <div className={styles.citationModalOverlay} onClick={() => setSelectedCitation(null)}>
          <div
            className={styles.citationModal}
            role="dialog"
            aria-modal="true"
            aria-label="Citation Details"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.citationModalHeader}>
              <div className={styles.citationModalTitleGroup}>
                <FileText size={16} color="#38bdf8" />
                <span className={styles.citationModalTitle}>
                  {selectedCitation.docName}
                </span>
                <span className={styles.citationChunkBadge}>
                  Section §{selectedCitation.chunkIndex + 1}
                  {selectedCitation.totalChunks ? ` of ${selectedCitation.totalChunks}` : ''}
                </span>
              </div>
              <button
                type="button"
                className={styles.actionBtn}
                onClick={() => setSelectedCitation(null)}
                aria-label="Close citation modal"
              >
                <X size={16} />
              </button>
            </div>
            <div className={styles.citationModalBody}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  Relevance Score:{' '}
                  <strong style={{ color: '#10b981' }}>
                    {selectedCitation.score !== undefined ? selectedCitation.score.toFixed(2) : 'N/A'}
                  </strong>
                </span>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => {
                    navigator.clipboard.writeText(selectedCitation.excerpt);
                    setCopiedExcerpt(true);
                    setTimeout(() => setCopiedExcerpt(false), 2000);
                  }}
                  title="Copy excerpt text"
                >
                  {copiedExcerpt ? (
                    <>
                      <Check size={13} color="#10b981" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} /> Copy Excerpt
                    </>
                  )}
                </button>
              </div>
              <pre className={styles.citationExcerptText}>{selectedCitation.excerpt}</pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
