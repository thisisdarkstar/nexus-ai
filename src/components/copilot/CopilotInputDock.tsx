import type React from 'react';
import { Sparkles, Paperclip, Mic, MicOff, Send, Square } from 'lucide-react';
import ModelMenu from '../chat/ModelMenu';
import type { AvailableModel, ProviderStatus, Settings } from '../../types';
import styles from './CopilotDrawer.module.css';

interface CopilotInputDockProps {
  isMaximized: boolean;
  hasMessages: boolean;
  activeTabName: string;
  suggestions: string[];
  hasQueuedPrompt: boolean;
  queuedPromptDisplay: string;
  input: string;
  isGenerating: boolean;
  isSttActive: boolean;
  providerStatus: ProviderStatus;
  settings: Settings;
  availableModels: AvailableModel[];
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onInputChange: (val: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onQuickChipClick: (sug: string) => void;
  onCancelQueue: () => void;
  onOpenAttach: () => void;
  onToggleStt: () => void;
  onModelChange: (provider: string, model: string, endpointId?: string) => void;
  onStop: () => void;
  onSend: (text: string) => void;
}

/**
 * Integrated Copilot bottom composer dock: focus chips, queue status indicator,
 * auto-growing textarea, attachment/STT buttons, model selector, and Send/Stop control.
 */
export default function CopilotInputDock({
  isMaximized,
  hasMessages,
  activeTabName,
  suggestions,
  hasQueuedPrompt,
  queuedPromptDisplay,
  input,
  isGenerating,
  isSttActive,
  providerStatus,
  settings,
  availableModels,
  textareaRef,
  onInputChange,
  onKeyDown,
  onQuickChipClick,
  onCancelQueue,
  onOpenAttach,
  onToggleStt,
  onModelChange,
  onStop,
  onSend,
}: CopilotInputDockProps) {
  return (
    <div className={styles.inputDock}>
      {isMaximized && hasMessages && suggestions.length > 0 && (
        <div className={styles.focusQuickChips}>
          {suggestions.slice(0, 3).map((sug, idx) => (
            <button
              key={idx}
              type="button"
              className={styles.chip}
              onClick={() => onQuickChipClick(sug)}
              title={sug}
            >
              <Sparkles size={10} color="#38bdf8" />
              <span>{sug}</span>
            </button>
          ))}
        </div>
      )}

      {hasQueuedPrompt && (
        <div className={styles.queuedPill}>
          <span className={styles.queuedDot} />
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Queued: {queuedPromptDisplay}
          </span>
          <button
            type="button"
            onClick={onCancelQueue}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#f87171',
              cursor: 'pointer',
              fontSize: '0.7rem',
            }}
          >
            Cancel
          </button>
        </div>
      )}

      <div className={styles.inputCard}>
        <textarea
          ref={textareaRef}
          className={styles.textarea}
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={`Ask Copilot about ${activeTabName}...`}
          rows={1}
        />

        <div className={styles.inputToolbar}>
          <div className={styles.toolbarLeft}>
            <button
              type="button"
              className={styles.toolBtn}
              onClick={onOpenAttach}
              title="Attach files or logs"
            >
              <Paperclip size={14} />
            </button>

            <button
              type="button"
              className={`${styles.toolBtn} ${isSttActive ? styles.micActive : ''}`}
              onClick={onToggleStt}
              title={isSttActive ? 'Stop listening' : 'Voice dictation'}
            >
              {isSttActive ? <MicOff size={14} /> : <Mic size={14} />}
            </button>

            <ModelMenu
              settings={settings}
              availableModels={availableModels}
              isGenerating={isGenerating}
              onModelChange={onModelChange}
              triggerClassName={isMaximized ? styles.modelTriggerMaximized : ''}
            />
          </div>

          <div className={styles.toolbarRight}>
            {isGenerating ? (
              <button
                type="button"
                className={styles.stopBtn}
                onClick={onStop}
                title="Stop generating response"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className={styles.sendBtn}
                disabled={!input.trim() || providerStatus.state !== 'ready'}
                onClick={() => onSend(input)}
                title="Send to Copilot (Enter)"
              >
                <Send size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
