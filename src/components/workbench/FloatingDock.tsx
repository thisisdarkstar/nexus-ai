import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Brain, Copy, Globe, Minus, Plus, Square, SquareTerminal, X } from 'lucide-react';
import { eventBus } from '../../core/bus/EventBus';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useSandboxShell } from '../../lib/sandbox/SandboxExecutionContext';
import styles from './FloatingDock.module.css';

const DockerSandboxTerminal = lazy(() => import('../security/DockerSandboxTerminal'));

interface FloatingDockProps {
  onSendToAI?: (prompt: string) => void;
}

interface Point {
  x: number;
  y: number;
}

interface TerminalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DOCK_POS_KEY = 'nexus_floating_dock_pos';
const LEGACY_FAB_POS_KEY = 'nexus_notemap_fab_pos';
const TERM_RECT_KEY = 'nexus_floating_terminal_rect';
const DOCK_SIZE = 46;
const MIN_TERM_W = 420;
const MIN_TERM_H = 280;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), Math.max(min, max));
}

function getInitialDockPos(): Point {
  if (typeof window === 'undefined') return { x: 18, y: 680 };
  try {
    const raw =
      window.localStorage.getItem(DOCK_POS_KEY) ||
      window.localStorage.getItem(LEGACY_FAB_POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return {
          x: clamp(parsed.x, 12, window.innerWidth - DOCK_SIZE - 12),
          y: clamp(parsed.y, 64, window.innerHeight - DOCK_SIZE - 12),
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    x: 18,
    y: Math.max(64, window.innerHeight - DOCK_SIZE - 18),
  };
}

function clampTerminalRect(rect: TerminalRect): TerminalRect {
  if (typeof window === 'undefined') return rect;
  const maxW = Math.max(240, window.innerWidth - 16);
  const maxH = Math.max(200, window.innerHeight - 16);
  const minW = Math.min(MIN_TERM_W, maxW);
  const minH = Math.min(MIN_TERM_H, maxH);
  const w = clamp(rect.w, minW, maxW);
  const h = clamp(rect.h, minH, maxH);
  return {
    w,
    h,
    x: clamp(rect.x, 8, Math.max(8, window.innerWidth - w - 8)),
    y: clamp(rect.y, 8, Math.max(8, window.innerHeight - h - 8)),
  };
}

function getInitialTerminalRect(): TerminalRect {
  if (typeof window === 'undefined') return { x: 80, y: 80, w: 820, h: 520 };
  const maxW = Math.max(240, window.innerWidth - 16);
  const maxH = Math.max(200, window.innerHeight - 16);
  try {
    const raw = window.localStorage.getItem(TERM_RECT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TerminalRect>;
      if (
        typeof parsed.x === 'number' &&
        typeof parsed.y === 'number' &&
        typeof parsed.w === 'number' &&
        typeof parsed.h === 'number'
      ) {
        return clampTerminalRect({
          x: parsed.x,
          y: parsed.y,
          w: parsed.w,
          h: parsed.h,
        });
      }
    }
  } catch {
    // ignore storage errors
  }
  const w = Math.min(860, maxW);
  const h = Math.min(540, maxH);
  return {
    x: Math.max(12, window.innerWidth - w - 20),
    y: Math.max(12, window.innerHeight - h - 20),
    w,
    h,
  };
}

/**
 * Single floating "+" launcher that expands upward into two icon actions:
 * Notes & Mindmap Studio and the floating sandbox terminal. The terminal
 * window stays mounted while hidden so its sessions/transcript persist.
 */
export default function FloatingDock({ onSendToAI }: FloatingDockProps) {
  const [expanded, setExpanded] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [pendingTerminalDraft, setPendingTerminalDraft] = useState<{ text: string; seq: number } | null>(null);
  const draftSeqRef = useRef(0);
  const [hasMountedTerminal, setHasMountedTerminal] = useState(false);
  const [termMaximized, setTermMaximized] = useState(false);
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [dockPos, setDockPos] = useState<Point>(getInitialDockPos);
  const [termRect, setTermRect] = useState<TerminalRect>(getInitialTerminalRect);
  const shell = useSandboxShell();

  const dockRef = useRef<HTMLDivElement>(null);
  const dockDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    dragged: boolean;
  } | null>(null);
  const termGestureRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    moved: boolean;
  } | null>(null);
  const restoreRectRef = useRef<TerminalRect | null>(null);

  // Keep both the dock and terminal inside the viewport when the window resizes.
  useEffect(() => {
    const onResize = () => {
      setDockPos((prev) => ({
        x: clamp(prev.x, 12, window.innerWidth - DOCK_SIZE - 12),
        y: clamp(prev.y, 64, window.innerHeight - DOCK_SIZE - 12),
      }));
      setTermRect((prev) => clampTerminalRect(prev));
      const saved = restoreRectRef.current;
      if (saved) restoreRectRef.current = clampTerminalRect(saved);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dock dragging.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dockDragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.dragged = true;
      if (!drag.dragged) return;
      setDockPos({
        x: clamp(drag.origX + dx, 12, window.innerWidth - DOCK_SIZE - 12),
        y: clamp(drag.origY + dy, 64, window.innerHeight - DOCK_SIZE - 12),
      });
    };
    const onUp = () => {
      const drag = dockDragRef.current;
      if (!drag) return;
      if (drag.dragged) {
        setDockPos((curr) => {
          try {
            window.localStorage.setItem(DOCK_POS_KEY, JSON.stringify(curr));
          } catch {
            // ignore storage errors
          }
          return curr;
        });
      }
      setTimeout(() => {
        dockDragRef.current = null;
      }, 0);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Floating terminal move/resize gestures.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const g = termGestureRef.current;
      if (!g) return;
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) g.moved = true;
      if (g.mode === 'move') {
        setTermRect((prev) => ({
          ...prev,
          x: clamp(g.origX + dx, 8, Math.max(8, window.innerWidth - prev.w - 8)),
          y: clamp(g.origY + dy, 8, Math.max(8, window.innerHeight - 48)),
        }));
      } else {
        setTermRect((prev) => {
          const maxW = Math.max(240, window.innerWidth - 16);
          const maxH = Math.max(200, window.innerHeight - 16);
          return {
            ...prev,
            w: clamp(g.origW + dx, Math.min(MIN_TERM_W, maxW), maxW),
            h: clamp(g.origH + dy, Math.min(MIN_TERM_H, maxH), maxH),
          };
        });
      }
    };
    const onUp = () => {
      const g = termGestureRef.current;
      if (!g) return;
      termGestureRef.current = null;
      if (g.moved) {
        setTermRect((curr) => {
          try {
            window.localStorage.setItem(TERM_RECT_KEY, JSON.stringify(curr));
          } catch {
            // ignore storage errors
          }
          return curr;
        });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Collapse the launcher on outside click or Escape.
  useEffect(() => {
    if (!expanded) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!dockRef.current?.contains(e.target as Node)) setExpanded(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [expanded]);

  // Let workbench buttons (Recon Hub "Open Shell", Sandbox tab, Chat ">_ Terminal") open this persisted window.
  useEffect(() => {
    return eventBus.subscribe('terminal:open', (payload) => {
      setExpanded(false);
      setHasMountedTerminal(true);
      if (payload && typeof payload === 'object' && payload.command) {
        draftSeqRef.current += 1;
        setPendingTerminalDraft({ text: payload.command, seq: draftSeqRef.current });
      }
      setTerminalOpen(true);
    });
  }, []);

  const openNotes = useCallback(() => {
    setExpanded(false);
    workbenchBridge.openNoteMap();
  }, []);

  const openTerminal = useCallback(() => {
    setExpanded(false);
    setHasMountedTerminal(true);
    setTerminalOpen(true);
  }, []);

  const closeTerminal = useCallback(() => {
    setTerminalOpen(false);
  }, []);

  const toggleNetwork = useCallback(() => {
    const nextAllow = !allowNetwork;
    const nextNetwork = nextAllow ? 'bridge' : 'none';
    setAllowNetwork(nextAllow);
    if (shell.connection === 'ready' && shell.session?.network !== nextNetwork) {
      void shell.connect({ network: nextNetwork });
    }
  }, [allowNetwork, shell]);

  const toggleTerminalMaximize = useCallback(() => {
    if (!termMaximized) {
      restoreRectRef.current = termRect;
      setTermMaximized(true);
    } else {
      if (restoreRectRef.current) setTermRect(clampTerminalRect(restoreRectRef.current));
      setTermMaximized(false);
    }
  }, [termMaximized, termRect]);

  const terminalStyle: CSSProperties = termMaximized
    ? { left: '10px', top: '10px', width: 'calc(100vw - 20px)', height: 'calc(100vh - 20px)' }
    : {
        left: `${termRect.x}px`,
        top: `${termRect.y}px`,
        width: `${termRect.w}px`,
        height: `${termRect.h}px`,
      };

  return (
    <>
      <div
        ref={dockRef}
        className={styles.dock}
        style={{ left: `${dockPos.x}px`, top: `${dockPos.y}px` }}
      >
        <div
          className={`${styles.stack} ${expanded ? styles.stackOpen : ''}`}
          role="group"
          aria-label="Quick tools"
          aria-hidden={!expanded}
        >
          <button
            type="button"
            className={styles.stackBtn}
            onClick={openNotes}
            tabIndex={expanded ? 0 : -1}
            aria-label="Open Notes & Mindmap"
            data-tip="Notes & Mindmap"
          >
            <Brain size={18} />
          </button>
          <button
            type="button"
            className={styles.stackBtn}
            onClick={openTerminal}
            tabIndex={expanded ? 0 : -1}
            aria-label="Open Terminal"
            data-tip="Sandbox Terminal"
          >
            <SquareTerminal size={18} />
          </button>
        </div>

        <button
          type="button"
          aria-label={expanded ? 'Close quick tools' : 'Open quick tools'}
          aria-expanded={expanded}
          title="Quick tools — Notes & Terminal"
          className={`${styles.trigger} ${expanded ? styles.triggerOpen : ''}`}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            dockDragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: dockPos.x,
              origY: dockPos.y,
              dragged: false,
            };
          }}
          onClick={() => {
            if (dockDragRef.current?.dragged) return;
            setExpanded((prev) => !prev);
          }}
        >
          <Plus size={20} className={styles.triggerIcon} />
        </button>
      </div>

      {hasMountedTerminal && (
        <div
          className={styles.terminalWindow}
          style={{ ...terminalStyle, display: terminalOpen ? 'flex' : 'none' }}
          role="dialog"
          aria-label="Floating sandbox terminal"
          aria-hidden={!terminalOpen}
        >
          <div
            className={styles.tabBar}
            onMouseDown={(e) => {
              if (termMaximized || e.button !== 0) return;
              if ((e.target as HTMLElement).closest('button')) return;
              termGestureRef.current = {
                mode: 'move',
                startX: e.clientX,
                startY: e.clientY,
                origX: termRect.x,
                origY: termRect.y,
                origW: termRect.w,
                origH: termRect.h,
                moved: false,
              };
            }}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              toggleTerminalMaximize();
            }}
          >
            <div className={styles.tab}>
              <SquareTerminal size={14} className={styles.tabIcon} />
              <span className={styles.tabTitle}>Sandbox</span>
              <button
                type="button"
                className={styles.tabClose}
                onClick={closeTerminal}
                aria-label="Close tab"
                title="Close tab"
              >
                <X size={12} />
              </button>
            </div>

            <div className={styles.tabBarSpacer} />

            <button
              type="button"
              className={`${styles.netToggle} ${allowNetwork ? styles.netToggleOn : ''}`}
              onClick={toggleNetwork}
              aria-label={`Outbound network: ${allowNetwork ? 'bridge' : 'isolated'}`}
              aria-pressed={allowNetwork}
              title={
                allowNetwork
                  ? 'Outbound network: bridge. Click to switch to isolated (--network none).'
                  : 'Outbound network off (--network none). Click to switch to bridge.'
              }
            >
              <Globe size={12} />
              <span>{allowNetwork ? 'bridge' : 'isolated'}</span>
            </button>

            <div className={styles.windowButtons}>
              <button
                type="button"
                className={styles.winBtn}
                onClick={closeTerminal}
                aria-label="Minimize terminal"
                title="Minimize"
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                className={styles.winBtn}
                onClick={toggleTerminalMaximize}
                aria-label={termMaximized ? 'Restore terminal' : 'Maximize terminal'}
                title={termMaximized ? 'Restore' : 'Maximize'}
              >
                {termMaximized ? <Copy size={12} /> : <Square size={11} />}
              </button>
              <button
                type="button"
                className={`${styles.winBtn} ${styles.winClose}`}
                onClick={closeTerminal}
                aria-label="Close terminal"
                title="Close"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className={styles.terminalBody}>
            <Suspense fallback={null}>
              <DockerSandboxTerminal
                network={allowNetwork ? 'bridge' : 'none'}
                isActive={terminalOpen}
                initialDraft={pendingTerminalDraft}
                onSendToAI={onSendToAI}
              />
            </Suspense>
          </div>

          {!termMaximized && (
            <div
              className={styles.resizeHandle}
              aria-hidden="true"
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                termGestureRef.current = {
                  mode: 'resize',
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: termRect.x,
                  origY: termRect.y,
                  origW: termRect.w,
                  origH: termRect.h,
                  moved: false,
                };
              }}
            />
          )}
        </div>
      )}
    </>
  );
}
