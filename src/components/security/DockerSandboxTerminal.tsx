import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { useSandboxShell } from '../../lib/sandbox/SandboxExecutionContext';
import type { ShellEntry } from '../../lib/sandbox/useSandboxShell';
import {
  getPipelineLogEmptySnapshot,
  getPipelineLogSnapshot,
  subscribePipelineLog,
  type PipelineLogStatus,
} from '../../lib/sandbox/pipelineLogStore';
import { projectLocalStorage } from '../../core/storage/projectStorage';
import styles from './DockerSandboxTerminal.module.css';

interface DockerSandboxTerminalProps {
  onSendToAI?: (prompt: string) => void;
  /** Outbound network mode used the next time the sandbox container starts. */
  network?: 'none' | 'bridge';
  /** Lets a hidden floating terminal focus its prompt and scroll when reopened. */
  isActive?: boolean;
  /** Optional command draft prefilled into the prompt without auto-executing. */
  initialDraft?: { text: string; seq: number } | null;
}

const HISTORY_STORAGE_KEY = 'nexus_security_sandbox_history_v1';

function loadStoredHistory(): string[] {
  try {
    const raw = projectLocalStorage.getItem(HISTORY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, 100);
  } catch {
    return [];
  }
}

function RunningElapsed({ startedAt }: { startedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!startedAt) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  if (!startedAt) return null;
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const label =
    totalSeconds >= 60
      ? `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`
      : `${totalSeconds}s`;

  return <span className={styles.elapsed}>{label}</span>;
}

function pipelineStatusLabel(status: PipelineLogStatus): string {
  switch (status) {
    case 'success':
      return 'exit 0';
    case 'error':
      return 'failed';
    case 'stopped':
      return 'stopped';
    case 'starting':
      return 'starting';
    default:
      return 'running';
  }
}

function PipelineLogClock({
  startedAt,
  status,
}: {
  startedAt?: number;
  status: PipelineLogStatus;
}) {
  const isLive = status === 'starting' || status === 'running';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isLive) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [isLive]);

  if (!startedAt || !isLive) return null;
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const label =
    totalSeconds >= 60
      ? `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`
      : `${totalSeconds}s`;
  return <span className={styles.pipelineLogElapsed}>{label}</span>;
}

const BODKIN_ASCII_BANNER = [
  ' ____    ___   ____   _  __  ___  _   _ ',
  '| __ )  / _ \\ |  _ \\ | |/ / |_ _|| \\ | |',
  '|  _ \\ | | | || | | || \' /   | | |  \\| |',
  '| |_) || |_| || |_| || . \\   | | | |\\  |',
  '|____/  \\___/ |____/ |_|\\_\\ |___||_| \\_|',
].join('\n');

const NETWORK_TOOL_RE =
  /\b(subfinder|httpx|nuclei|amass|katana|dnsx|naabu|dalfox|ffuf|gobuster|curl|wget|nmap|assetfinder|waybackurls|gau)\b/i;

function splitShellCommandBlocks(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: string[] = [];
  let buffer: string[] = [];
  let heredocEnd: string | null = null;

  for (const line of lines) {
    if (heredocEnd !== null) {
      buffer.push(line);
      if (line.trim() === heredocEnd) {
        blocks.push(buffer.join('\n'));
        buffer = [];
        heredocEnd = null;
      }
      continue;
    }

    if (!line.trim() && buffer.length === 0) continue;

    buffer.push(line);
    const heredocMatch = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_-]*)\1/.exec(line);
    if (heredocMatch) {
      heredocEnd = heredocMatch[2];
      continue;
    }

    if (line.endsWith('\\')) continue;

    const joined = buffer.join('\n').trim();
    if (joined) blocks.push(joined);
    buffer = [];
  }

  if (buffer.length > 0) {
    const trailing = buffer.join('\n').trim();
    if (trailing) blocks.push(trailing);
  }
  return blocks;
}

type TranscriptBlock =
  | { type: 'entry'; entry: ShellEntry }
  | { type: 'job'; jobId: string; entries: ShellEntry[] };

/**
 * Traditional console-style shell bound to an isolated Docker/Podman container
 * owned by `nexus-runner`. The prompt lives inline inside the scrollback like a
 * real terminal (no separate input bar), with stdin, Ctrl+C cancellation,
 * persisted history, and a right-click context menu for utility actions.
 */
export default function DockerSandboxTerminal({
  onSendToAI,
  network = 'none',
  isActive = true,
  initialDraft = null,
}: DockerSandboxTerminalProps) {
  const {
    connection,
    session,
    entries,
    jobs,
    isRunning,
    connect,
    disconnect,
    runCommand,
    stop,
    clear,
  } = useSandboxShell();

  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>(loadStoredHistory);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [prevDraftSeq, setPrevDraftSeq] = useState<number>(0);
  const [activeQueueCmd, setActiveQueueCmd] = useState<string | null>(null);
  const [queuedCommands, setQueuedCommands] = useState<string[]>([]);
  const [showNetworkNotice, setShowNetworkNotice] = useState(false);
  const queueCancelledRef = useRef(false);

  if (initialDraft && initialDraft.seq !== prevDraftSeq) {
    setPrevDraftSeq(initialDraft.seq);
    setInput(initialDraft.text);
    setHistoryIndex(-1);
  }
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const logSnapshot = useSyncExternalStore(
    subscribePipelineLog,
    getPipelineLogSnapshot,
    getPipelineLogEmptySnapshot
  );
  const pipelineLog = logSnapshot.selectedId
    ? logSnapshot.logs[logSnapshot.selectedId] ?? null
    : null;
  const pipelineLive =
    pipelineLog?.status === 'starting' || pipelineLog?.status === 'running';
  const screenRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      projectLocalStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // History persistence is a convenience; ignore storage failures.
    }
  }, [history]);

  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [
    entries,
    jobs,
    isRunning,
    isActive,
    pipelineLog?.pipelineId,
    pipelineLog?.status,
    pipelineLog?.output,
  ]);

  useEffect(() => {
    if (isActive) inputRef.current?.focus();
  }, [isActive, connection]);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (event: Event) => {
      if (event instanceof MouseEvent && menuRef.current?.contains(event.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const transcriptText = useMemo(
    () => entries.map((entry) => entry.text).join('\n'),
    [entries]
  );

  const jobById = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs]);
  const blocks = useMemo<TranscriptBlock[]>(() => {
    const result: TranscriptBlock[] = [];
    const jobBlocks = new Map<string, Extract<TranscriptBlock, { type: 'job' }>>();
    for (const entry of entries) {
      if (!entry.jobId) {
        result.push({ type: 'entry', entry });
        continue;
      }
      let block = jobBlocks.get(entry.jobId);
      if (!block) {
        block = { type: 'job', jobId: entry.jobId, entries: [] };
        jobBlocks.set(entry.jobId, block);
        result.push(block);
      }
      block.entries.push(entry);
    }
    return result;
  }, [entries]);

  const renderShellEntry = (entry: ShellEntry) =>
    entry.kind === 'command' ? (
      <div key={entry.id} className={styles.line_command}>
        <span className={styles.promptInline}>sandbox@bodkin:~$</span> {entry.text}
      </div>
    ) : (
      <div
        key={entry.id}
        className={`${styles.line} ${styles[`line_${entry.kind}`]}`}
        role={entry.kind === 'error' ? 'alert' : undefined}
      >
        {entry.text}
      </div>
    );

  const copyTranscript = async () => {
    if (!transcriptText) return;
    try {
      await navigator.clipboard.writeText(transcriptText);
    } catch {
      // Clipboard access can be denied by the browser.
    }
  };

  const sendTranscriptToAI = () => {
    if (!onSendToAI) return;
    onSendToAI(
      `Here is the output from my isolated Docker sandbox shell:\n\`\`\`\n${transcriptText.slice(-8000)}\n\`\`\`\nPlease analyze this result and suggest next steps.`
    );
  };

  const submit = async () => {
    const value = input;
    const commandBlocks = splitShellCommandBlocks(value);
    if (commandBlocks.length === 0) return;

    if (commandBlocks.length === 1 && /^(clear|cls)$/i.test(commandBlocks[0])) {
      setInput('');
      setHistoryIndex(-1);
      clear();
      return;
    }

    setInput('');
    let activeSession = session;
    if (connection !== 'ready' || activeSession?.network !== network) {
      const started = await connect({ network });
      if (!started) {
        setInput(value);
        return;
      }
      activeSession = started;
      if (activeSession.network !== network) {
        const switched = await connect({ network });
        if (!switched) {
          setInput(value);
          return;
        }
        activeSession = switched;
      }
    }
    setHistory((prev) => [value, ...prev.filter((item) => item !== value)].slice(0, 100));
    setHistoryIndex(-1);

    const effectiveNetwork: 'none' | 'bridge' =
      activeSession?.network === 'bridge' || activeSession?.network === 'none'
        ? activeSession.network
        : network;

    if (effectiveNetwork === 'bridge') {
      setShowNetworkNotice(false);
    } else if (commandBlocks.some((cmd) => NETWORK_TOOL_RE.test(cmd))) {
      setShowNetworkNotice(true);
    }

    if (commandBlocks.length === 1) {
      await runCommand(commandBlocks[0], { network: effectiveNetwork });
      return;
    }

    queueCancelledRef.current = false;
    setQueuedCommands(commandBlocks.slice(1));
    for (let idx = 0; idx < commandBlocks.length; idx += 1) {
      if (queueCancelledRef.current) break;
      const cmd = commandBlocks[idx];
      setActiveQueueCmd(cmd);
      setQueuedCommands(commandBlocks.slice(idx + 1));
      if (/^(clear|cls)$/i.test(cmd)) {
        clear();
        continue;
      }
      // Execute pasted lines sequentially in order, while independent submits
      // from separate Enters still run concurrently in their own shells.
      await runCommand(cmd, { network: effectiveNetwork });
    }
    setActiveQueueCmd(null);
    setQueuedCommands([]);
  };

  const clearQueue = () => {
    queueCancelledRef.current = true;
    setQueuedCommands([]);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === 'c'
    ) {
      event.preventDefault();
      void copyTranscript();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'c'
    ) {
      if (isRunning) {
        const selection = window.getSelection()?.toString() || '';
        if (!selection) {
          event.preventDefault();
          void stop();
        }
      }
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'l'
    ) {
      event.preventDefault();
      clear();
      setMenu(null);
      return;
    }
    if (event.key === 'Escape') {
      setInput('');
      setHistoryIndex(-1);
      setMenu(null);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (history.length === 0) return;
      const caret = event.currentTarget.selectionStart ?? 0;
      const hasNewlineBefore = input.slice(0, caret).includes('\n');
      if (hasNewlineBefore) return;
      event.preventDefault();
      const next = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(next);
      setInput(history[next] || '');
    } else if (event.key === 'ArrowDown') {
      if (historyIndex < 0) return;
      const caret = event.currentTarget.selectionEnd ?? input.length;
      const hasNewlineAfter = input.slice(caret).includes('\n');
      if (hasNewlineAfter) return;
      event.preventDefault();
      const next = historyIndex - 1;
      if (next < 0) {
        setHistoryIndex(-1);
        setInput('');
      } else {
        setHistoryIndex(next);
        setInput(history[next] || '');
      }
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const menuWidth = 220;
    const menuHeight = 170;
    setMenu({
      x: Math.max(4, Math.min(event.clientX, window.innerWidth - menuWidth - 4)),
      y: Math.max(4, Math.min(event.clientY, window.innerHeight - menuHeight - 4)),
    });
  };

  const runMenuAction = (action: () => void | Promise<void>) => {
    setMenu(null);
    void action();
  };

  const activeNetwork = session?.network ?? network;
  const activeWorkspace = session?.workspace ?? '/workspace';

  return (
    <div className={styles.terminal}>
      {(activeQueueCmd || queuedCommands.length > 0) && (
        <div className={styles.queuePanel} role="region" aria-label="Command execution queue">
          <div className={styles.queueHeader}>
            <span>Command Queue ({queuedCommands.length} waiting)</span>
            <button
              type="button"
              className={styles.queueClearBtn}
              onClick={clearQueue}
            >
              Clear Queue
            </button>
          </div>
          <div className={styles.queueList}>
            {activeQueueCmd && (
              <div className={styles.queueItemActive}>
                <span className={styles.queueBadgeRunning}>Running</span>
                <span className={styles.queueCmd}>{activeQueueCmd}</span>
              </div>
            )}
            {queuedCommands.map((cmd, idx) => (
              <div key={`${idx}-${cmd}`} className={styles.queueItem}>
                <span className={styles.queueBadgeNext}>#{idx + 1}</span>
                <span className={styles.queueCmd}>{cmd}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div
        ref={screenRef}
        className={styles.console}
        onClick={() => {
          if (window.getSelection()?.toString()) return;
          inputRef.current?.focus();
        }}
        onContextMenu={handleContextMenu}
      >
        {/* Branded MOTD banner styled like a real security workbench shell */}
        <div className={styles.banner}>
          <pre className={styles.asciiBanner} aria-label="Bodkin banner">
            {BODKIN_ASCII_BANNER}
          </pre>
          <div className={styles.bannerByline}>
            <span className={styles.bannerBrand}>Bodkin</span>
            <span className={styles.bannerSep}>·</span>
            <span className={styles.bannerAuthor}>by Darkstar</span>
          </div>
          <div className={styles.bannerTitle}>Isolated Docker/Podman Shell</div>
          <div className={styles.bannerDim}>
            read-only rootfs · cap-drop ALL · no-new-privileges · network: {activeNetwork} ·
            workspace: {activeWorkspace}
          </div>
          {entries.length === 0 && (
            <div className={styles.bannerDim}>
              Type a command and press Enter — the isolated container starts automatically on
              first use.
            </div>
          )}
        </div>

        {pipelineLog && (
          <div
            className={styles.pipelineLog}
            role="region"
            aria-label={`Recon pipeline log: ${pipelineLog.name}`}
          >
            <div className={styles.pipelineLogHeader}>
              <span className={styles.pipelineLogTag}>recon pipeline</span>
              <span className={styles.pipelineLogName}>{pipelineLog.name}</span>
              <span
                className={styles.pipelineLogStatus}
                data-status={pipelineLog.status}
              >
                {pipelineStatusLabel(pipelineLog.status)}
              </span>
              <PipelineLogClock
                startedAt={pipelineLog.startedAt}
                status={pipelineLog.status}
              />
            </div>
            <div className={styles.pipelineLogCommand}>
              <span className={styles.promptInline}>sandbox@bodkin:~$</span>{' '}
              {pipelineLog.command}
            </div>
            <div className={styles.pipelineLogMeta}>
              target: {pipelineLog.target}
              {pipelineLog.message ? ` · ${pipelineLog.message}` : ''}
            </div>
            {pipelineLog.hint && (
              <div className={styles.pipelineLogHint}>{pipelineLog.hint}</div>
            )}
            {pipelineLog.output ? (
              <pre className={styles.pipelineLogOutput}>{pipelineLog.output}</pre>
            ) : pipelineLive ? (
              <div className={styles.pipelineLogWaiting}>waiting for output…</div>
            ) : null}
            <div className={styles.pipelineLogDivider} aria-hidden="true" />
          </div>
        )}

        {blocks.map((block) => {
          if (block.type === 'entry') return renderShellEntry(block.entry);
          const job = jobById.get(block.jobId);
          const commandEntry = block.entries.find((entry) => entry.kind === 'command');
          const outputEntries = commandEntry
            ? block.entries.filter((entry) => entry.id !== commandEntry.id)
            : block.entries;
          return (
            <div key={`job-${block.jobId}`} className={styles.jobBlock}>
              {commandEntry ? (
                renderShellEntry(commandEntry)
              ) : job ? (
                <div className={styles.line_command}>
                  <span className={styles.promptInline}>sandbox@bodkin:~$</span> {job.command}
                </div>
              ) : null}
              {outputEntries.map((entry) => renderShellEntry(entry))}
              {job && (
                <div className={styles.jobRunning}>
                  <span className={styles.runningLine}>
                    running <RunningElapsed startedAt={job.startedAt} />
                  </span>
                  <button
                    type="button"
                    className={styles.jobStop}
                    onClick={() => void stop(job.id)}
                    aria-label={`Stop ${job.command}`}
                    title="Stop this command (Ctrl+C stops the latest running command)"
                  >
                    Stop
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {showNetworkNotice && activeNetwork === 'none' && (
          <div className={styles.networkNotice} role="status">
            <span>
              Outbound network is disabled (<code>isolated</code>). Switch{' '}
              <strong>isolated</strong> → <strong>bridge</strong> in the terminal title bar so
              recon tools like <code>subfinder</code> can reach live targets.
            </span>
            <button
              type="button"
              className={styles.noticeDismiss}
              onClick={() => setShowNetworkNotice(false)}
              aria-label="Dismiss network notice"
            >
              ×
            </button>
          </div>
        )}

        {/* Inline prompt: preserves pasted multi-line commands and executes them line-by-line on Enter */}
        <div className={styles.promptLine}>
          <span className={styles.promptLabel}>sandbox@bodkin:~$</span>
          <textarea
            ref={inputRef}
            className={styles.inlineInput}
            rows={Math.min(12, Math.max(1, input.split('\n').length))}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoComplete="off"
            aria-label="Sandbox command input"
          />
        </div>
      </div>

      {menu && (
        <div
          ref={menuRef}
          className={styles.contextMenu}
          role="menu"
          style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
        >
          <button
            type="button"
            role="menuitem"
            className={styles.menuItem}
            disabled={!transcriptText}
            onClick={() => runMenuAction(copyTranscript)}
          >
            Copy output <span className={styles.menuShortcut}>Ctrl+Shift+C</span>
          </button>
          {onSendToAI && (
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              disabled={!transcriptText}
              onClick={() => runMenuAction(sendTranscriptToAI)}
            >
              Analyze with AI
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={styles.menuItem}
            disabled={entries.length === 0}
            onClick={() => runMenuAction(clear)}
          >
            Clear terminal <span className={styles.menuShortcut}>Ctrl+L</span>
          </button>
          {connection !== 'idle' && (
            <button
              type="button"
              role="menuitem"
              className={`${styles.menuItem} ${styles.menuItemDanger}`}
              disabled={isRunning}
              onClick={() => runMenuAction(disconnect)}
            >
              Remove sandbox container
            </button>
          )}
        </div>
      )}
    </div>
  );
}
