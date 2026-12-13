import { Plus, Search, MessageSquare, Trash2, X } from 'lucide-react';
import type { Chat } from '../../types';
import styles from './CopilotDrawer.module.css';

interface CopilotFocusSidebarProps {
  projectChatsCount: number;
  filteredHistoryChats: Chat[];
  currentChatId: string | null;
  historySearch: string;
  onHistorySearchChange: (val: string) => void;
  onSelectChat: (chatId: string | null) => void;
  onDeleteChat?: (chatId: string) => void;
}

/**
 * Full-screen Focus Mode left thread navigator sidebar extracted from CopilotDrawer.
 */
export function CopilotFocusSidebar({
  projectChatsCount,
  filteredHistoryChats,
  currentChatId,
  historySearch,
  onHistorySearchChange,
  onSelectChat,
  onDeleteChat,
}: CopilotFocusSidebarProps) {
  return (
    <aside className={styles.focusSidebar} aria-label="Research Threads">
      <div className={styles.focusSidebarTop}>
        <button
          type="button"
          className={styles.focusNewThreadBtn}
          onClick={() => onSelectChat(null)}
        >
          <Plus size={14} />
          <span>New Research Thread</span>
        </button>

        <div className={styles.historySearch}>
          <Search size={12} color="#94a3b8" />
          <input
            type="text"
            placeholder="Filter threads..."
            value={historySearch}
            onChange={(e) => onHistorySearchChange(e.target.value)}
            aria-label="Filter research threads"
          />
        </div>
      </div>

      <div className={styles.focusSidebarSectionLabel}>
        <span>Threads</span>
        <span>{projectChatsCount}</span>
      </div>

      <div className={styles.focusSidebarList}>
        {filteredHistoryChats.length === 0 ? (
          <div className={styles.focusSidebarEmpty}>
            {projectChatsCount === 0 ? 'No saved threads yet' : 'No matching threads'}
          </div>
        ) : (
          filteredHistoryChats.map((c) => {
            const isActive = c.id === currentChatId;
            return (
              <div
                key={c.id}
                className={`${styles.focusThreadItem} ${isActive ? styles.focusThreadItemActive : ''}`}
                onClick={() => onSelectChat(c.id)}
                title={c.title || 'Untitled Thread'}
              >
                <MessageSquare size={13} className={styles.focusThreadIcon} />
                <span className={styles.focusThreadTitle}>{c.title || 'Untitled Thread'}</span>
                {onDeleteChat && (
                  <button
                    type="button"
                    className={styles.focusThreadDeleteBtn}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteChat(c.id);
                    }}
                    title="Delete Thread"
                    aria-label={`Delete ${c.title || 'thread'}`}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className={styles.focusSidebarFooter}>
        <span className={styles.focusSidebarHint}>Esc Split View · Ctrl+J Close</span>
      </div>
    </aside>
  );
}

interface CopilotHistoryFlyoutProps {
  projectChatsCount: number;
  filteredHistoryChats: Chat[];
  currentChatId: string | null;
  historySearch: string;
  onHistorySearchChange: (val: string) => void;
  onSelectChat: (chatId: string) => void;
  onDeleteChat?: (chatId: string) => void;
  onClose: () => void;
}

/**
 * Split-view thread history popover flyout extracted from CopilotDrawer.
 */
export function CopilotHistoryFlyout({
  projectChatsCount,
  filteredHistoryChats,
  currentChatId,
  historySearch,
  onHistorySearchChange,
  onSelectChat,
  onDeleteChat,
  onClose,
}: CopilotHistoryFlyoutProps) {
  return (
    <div className={styles.historyOverlay}>
      <div className={styles.historyHeader}>
        <span className={styles.historyTitle}>Research Threads ({projectChatsCount})</span>
        <button type="button" className={styles.iconBtn} onClick={onClose}>
          <X size={13} />
        </button>
      </div>

      <div className={styles.historySearch}>
        <Search size={12} color="#94a3b8" />
        <input
          type="text"
          placeholder="Search conversations..."
          value={historySearch}
          onChange={(e) => onHistorySearchChange(e.target.value)}
          autoFocus
        />
      </div>

      <div className={styles.historyList}>
        {filteredHistoryChats.length === 0 ? (
          <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.75rem', color: '#64748b' }}>
            No threads found
          </div>
        ) : (
          filteredHistoryChats.map((c) => (
            <div
              key={c.id}
              className={`${styles.historyItem} ${c.id === currentChatId ? styles.historyItemActive : ''}`}
              onClick={() => {
                onSelectChat(c.id);
                onClose();
              }}
            >
              <span className={styles.historyItemTitle}>{c.title || 'Untitled Thread'}</span>
              {onDeleteChat && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  style={{ width: '20px', height: '20px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteChat(c.id);
                  }}
                  title="Delete Thread"
                >
                  <Trash2 size={11} color="#f87171" />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
