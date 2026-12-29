import { memo, useState, type ReactNode } from 'react';
import {
  BookOpen,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
  HelpCircle,
  MinusCircle,
  Send,
  Sparkles,
  StickyNote,
  Terminal,
  Trash2,
  X as XIcon,
} from 'lucide-react';
import {
  applyWorkspacePlaceholders,
  stripInlineMarkdown,
  type BountyWorkspaceVariables,
} from '../../services/bounty/BountyDataService';
import { sanitizeHttpUrl } from '../../lib/security/urlSanitizer';
import { getVerificationMeta } from '../../lib/security/verificationStatus';
import {
  buildHttpRequestFromCodeBlock,
  getChecklistContextCount,
  looksLikeHttpRequest,
} from './checklistHelpers';
import type { SecurityChecklistItem, VulnerabilityFinding } from '../../types';
import styles from './ChecklistTracker.module.css';

interface ChecklistItemCardProps {
  item: SecurityChecklistItem;
  isExpanded: boolean;
  isFocused: boolean;
  matchedFindings: VulnerabilityFinding[];
  workspaceVars: BountyWorkspaceVariables;
  onToggleExpand: (id: string) => void;
  onFocus: (id: string) => void;
  onStatusChange: (id: string, status: SecurityChecklistItem['status']) => void;
  onNoteChange: (id: string, note: string) => void;
  onDelete: (id: string, code: string) => void;
  onSendHttp: (rawHttp: string) => void;
  onOpenPayloads: (category: string) => void;
  onJumpCategory: (categoryId: string) => void;
  onFileFinding: (item: SecurityChecklistItem) => void;
  onAskAI?: (item: SecurityChecklistItem) => void;
  onOpenFindingsReport: () => void;
}

/**
 * Safely renders inline Markdown (`code`, **bold**, __bold__, and [label](url))
 * as React nodes with URL sanitization — zero dangerouslySetInnerHTML.
 */
function renderInlineCodeText(text: string): ReactNode {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\(https?:\/\/[^)]+\))/gi;
  const parts = text.split(tokenRe);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className={styles.inlineCode}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (
      ((part.startsWith('**') && part.endsWith('**')) ||
        (part.startsWith('__') && part.endsWith('__'))) &&
      part.length > 4
    ) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/i.exec(part);
    if (linkMatch) {
      const safeUrl = sanitizeHttpUrl(linkMatch[2]);
      if (safeUrl) {
        return (
          <a
            key={idx}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.refLink}
            style={{ display: 'inline-flex', padding: '0 4px', verticalAlign: 'baseline' }}
          >
            {linkMatch[1]}
          </a>
        );
      }
      return <span key={idx}>{linkMatch[1]}</span>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function ChecklistItemCard({
  item,
  isExpanded,
  isFocused,
  matchedFindings,
  workspaceVars,
  onToggleExpand,
  onFocus,
  onStatusChange,
  onNoteChange,
  onDelete,
  onSendHttp,
  onOpenPayloads,
  onJumpCategory,
  onFileFinding,
  onAskAI,
  onOpenFindingsReport,
}: ChecklistItemCardProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showNotesEditor, setShowNotesEditor] = useState(false);

  const isPass = item.status === 'pass';
  const isFail = item.status === 'fail';
  const isNa = item.status === 'na';
  const contextCount = getChecklistContextCount(item);
  const hasNote = Boolean(item.notes?.trim());

  const handleCopyBlock = (key: string, rawText: string) => {
    const resolved = applyWorkspacePlaceholders(rawText, workspaceVars, {
      replaceExampleDomains: true,
    });
    void navigator.clipboard?.writeText(resolved);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
  };

  const cardClasses = [
    styles.checkCard,
    isPass ? styles.cardPass : isFail ? styles.cardFail : isNa ? styles.cardNa : '',
    isFocused ? styles.cardFocused : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={cardClasses} onClick={() => onFocus(item.id)} data-checklist-id={item.id}>
      {/* Header Row */}
      <div className={styles.cardHeaderTop}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className={styles.badgeLine}>
            <span className={styles.codeBadge}>{item.code}</span>
            <span className={styles.categoryLabel}>{item.category}</span>
            {item.section && item.section !== item.category && (
              <span className={styles.sectionLabel}>· {stripInlineMarkdown(item.section)}</span>
            )}
            {contextCount > 0 && (
              <button
                type="button"
                className={`${styles.contextToggle} ${isExpanded ? styles.contextToggleActive : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(item.id);
                }}
                aria-expanded={isExpanded}
                title="Toggle technique explanation, PoC examples, commands, and links"
              >
                {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <BookOpen size={10} />
                <span>Context ({contextCount})</span>
              </button>
            )}
            {hasNote && (
              <button
                type="button"
                className={styles.notePill}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowNotesEditor(true);
                  if (!isExpanded) onToggleExpand(item.id);
                }}
                title="View or edit saved hunter note"
              >
                <StickyNote size={10} /> Note
              </button>
            )}
          </div>
          <div className={styles.itemTitle}>{stripInlineMarkdown(item.title)}</div>
        </div>

        <div className={styles.cardActionsRight}>
          <div className={styles.statusGroup}>
            <button
              type="button"
              className={`${styles.statusBtn} ${isPass ? styles.passActive : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onStatusChange(item.id, isPass ? 'untested' : 'pass');
              }}
              title="Mark Passed / Secure (shortcut: p)"
            >
              <Check size={11} /> Pass
            </button>
            <button
              type="button"
              className={`${styles.statusBtn} ${isFail ? styles.failActive : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onStatusChange(item.id, isFail ? 'untested' : 'fail');
              }}
              title="Mark Failed / Vulnerability Found (shortcut: f)"
            >
              <XIcon size={11} /> Fail
            </button>
            <button
              type="button"
              className={`${styles.statusBtn} ${isNa ? styles.naActive : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onStatusChange(item.id, isNa ? 'untested' : 'na');
              }}
              title="Mark Not Applicable (shortcut: n)"
            >
              <MinusCircle size={11} /> N/A
            </button>
            <button
              type="button"
              className={`${styles.statusBtn} ${item.status === 'untested' ? styles.untestedActive : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onStatusChange(item.id, 'untested');
              }}
              title="Mark Untested"
            >
              <HelpCircle size={11} /> Reset
            </button>
          </div>

          <button
            type="button"
            className={styles.iconDeleteBtn}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(item.id, item.code);
            }}
            title="Delete checklist item"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* Compact Summary Line */}
      <div className={styles.itemSummary}>{stripInlineMarkdown(item.description)}</div>

      {/* Linked Findings Badges */}
      {matchedFindings.length > 0 && (
        <div className={styles.linkedFindingsRow}>
          {matchedFindings.slice(0, 3).map((mf) => {
            const meta = getVerificationMeta(mf);
            return (
              <button
                key={mf.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFindingsReport();
                }}
                title={`Open linked finding ${mf.id} (${meta.label}) in Report Studio`}
                className={styles.linkedFindingBadge}
                style={{
                  borderColor: meta.border,
                  background: meta.bg,
                  color: meta.color,
                }}
              >
                <span>{mf.id}</span>
                <span>·</span>
                <span>{meta.shortLabel}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Quick Action Bar */}
      <div className={styles.quickActionRow}>
        <button
          type="button"
          className={styles.miniActionBtn}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand(item.id);
          }}
        >
          {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          {isExpanded ? 'Hide Details' : contextCount > 0 ? 'Show Context & PoC' : 'Notes & Actions'}
        </button>

        {item.payloadCategory && (
          <button
            type="button"
            className={styles.miniActionBtn}
            onClick={(e) => {
              e.stopPropagation();
              onOpenPayloads(item.payloadCategory!);
            }}
            title={`Jump to "${item.payloadCategory}" payloads in Payload Crafter`}
          >
            <Database size={11} color="#38bdf8" /> Payloads
          </button>
        )}

        <button
          type="button"
          className={styles.miniActionBtn}
          onClick={(e) => {
            e.stopPropagation();
            setShowNotesEditor((prev) => !prev);
            if (!isExpanded) onToggleExpand(item.id);
          }}
        >
          <StickyNote size={11} color="#fbbf24" /> {hasNote ? 'Edit Note' : 'Add Note'}
        </button>

        <button
          type="button"
          className={styles.miniActionBtn}
          onClick={(e) => {
            e.stopPropagation();
            onFileFinding(item);
          }}
          title="File candidate finding pre-filled with context & PoC into Report Studio"
        >
          <Bug size={11} color="#f87171" /> File Finding
        </button>

        {onAskAI && (
          <button
            type="button"
            className={styles.miniActionBtn}
            onClick={(e) => {
              e.stopPropagation();
              onAskAI(item);
            }}
            title="Ask AI Copilot for targeted test ideas and bypasses for this check"
          >
            <Sparkles size={11} color="#34d399" /> Ask AI
          </button>
        )}
      </div>

      {/* Expandable Context / PoC / Commands / Notes Drawer */}
      {isExpanded && (
        <div
          className={styles.contextDrawer}
          onClick={(e) => e.stopPropagation()}
          data-testid={`checklist-context-${item.id}`}
        >
          {item.details && item.details.length > 0 && (
            <div className={styles.detailStack}>
              {item.details.map((block, idx) => {
                if (block.type === 'text') {
                  return (
                    <p key={idx} className={styles.detailParagraph}>
                      {renderInlineCodeText(block.text)}
                    </p>
                  );
                }

                if (block.type === 'list') {
                  return (
                    <div key={idx} className={styles.detailListItem}>
                      <span className={styles.listDot}>•</span>
                      <span>{renderInlineCodeText(block.text)}</span>
                    </div>
                  );
                }

                if (block.type === 'code') {
                  const isHttp = looksLikeHttpRequest(block.code);
                  const blockKey = `code-${idx}`;
                  const resolvedCode = applyWorkspacePlaceholders(block.code, workspaceVars, {
                    replaceExampleDomains: true,
                  });
                  return (
                    <div key={idx} className={styles.detailCodeWrap}>
                      <div className={styles.detailCodeHeader}>
                        <span className={styles.detailCodeLang}>
                          {isHttp ? 'HTTP Request / PoC' : block.lang?.toUpperCase() || 'PoC / Snippet'}
                        </span>
                        <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                          {isHttp && (
                            <button
                              type="button"
                              className={styles.codeActionBtn}
                              onClick={() =>
                                onSendHttp(buildHttpRequestFromCodeBlock(block.code, workspaceVars))
                              }
                              title="Load this PoC request into HTTP Studio Repeater"
                            >
                              <Send size={10} /> Send → HTTP Studio
                            </button>
                          )}
                          <button
                            type="button"
                            className={styles.codeActionBtn}
                            onClick={() => handleCopyBlock(blockKey, block.code)}
                          >
                            {copiedKey === blockKey ? (
                              <>
                                <Check size={10} color="#10b981" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy size={10} /> Copy
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                      <pre className={styles.detailCodeBlock}>
                        <code>{resolvedCode}</code>
                      </pre>
                    </div>
                  );
                }

                if (block.type === 'links') {
                  return (
                    <div key={idx} className={styles.refList}>
                      <span className={styles.subLabel}>References &amp; Tools</span>
                      <div className={styles.refLinksWrap}>
                        {block.urls.map((rawUrl, uIdx) => {
                          const safeUrl = sanitizeHttpUrl(rawUrl);
                          if (!safeUrl) return null;
                          return (
                            <a
                              key={uIdx}
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={styles.refLink}
                            >
                              <ExternalLink size={10} />
                              <span>{rawUrl.replace(/^https?:\/\//i, '')}</span>
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          )}

          {/* Methodology CLI Commands */}
          {item.commands && item.commands.length > 0 && (
            <div className={styles.commandsSection}>
              <div className={styles.subLabel}>
                <Terminal size={11} /> Recommended CLI Commands
              </div>
              <div className={styles.commandList}>
                {item.commands.map((cmd, cIdx) => {
                  if (cmd.startsWith('#')) {
                    return (
                      <div key={cIdx} className={styles.commandComment}>
                        {cmd}
                      </div>
                    );
                  }
                  const cmdKey = `cmd-${cIdx}`;
                  const resolvedCmd = applyWorkspacePlaceholders(cmd, workspaceVars, {
                    replaceExampleDomains: true,
                  });
                  return (
                    <div key={cIdx} className={styles.commandRow}>
                      <code className={styles.commandCode}>{resolvedCmd}</code>
                      <button
                        type="button"
                        className={styles.codeActionBtn}
                        onClick={() => handleCopyBlock(cmdKey, cmd)}
                        title="Copy command with target variables applied"
                      >
                        {copiedKey === cmdKey ? (
                          <>
                            <Check size={10} color="#10b981" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy size={10} /> Copy
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cross-linked Technique Categories for Methodology Steps */}
          {item.linkedCategories && item.linkedCategories.length > 0 && (
            <div className={styles.linkedCatSection}>
              <span className={styles.subLabel}>Related Technique Suites</span>
              <div className={styles.chipWrap}>
                {item.linkedCategories.map((catId) => (
                  <button
                    key={catId}
                    type="button"
                    className={styles.catChip}
                    onClick={() => onJumpCategory(catId)}
                    title={`Load or filter technique suite "${catId}"`}
                  >
                    {catId}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Hunter Notes Editor */}
          {(showNotesEditor || hasNote || contextCount === 0) && (
            <div className={styles.noteSection}>
              <label className={styles.subLabel} htmlFor={`note-${item.id}`}>
                <StickyNote size={11} /> Hunter Notes (persisted per engagement)
              </label>
              <textarea
                id={`note-${item.id}`}
                value={item.notes || ''}
                onChange={(e) => onNoteChange(item.id, e.target.value)}
                placeholder="Record observations, tested endpoints, bypass notes, or why this check is N/A..."
                rows={2}
                className={styles.noteArea}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(ChecklistItemCard);
