import { useState, useMemo } from 'react';
import { useDebouncedProjectStorage } from '../../hooks/useDebouncedSync';
import {
  Play,
  Square,
  RotateCcw,
  Copy,
  Check,
  Terminal as TerminalIcon,
  Shield,
  Loader2,
  Sparkles,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import { projectLocalStorage } from '../../core/storage/projectStorage';
import { usePyodide, SECURITY_SCRIPT_PRESETS } from '../../lib/sandbox/usePyodide';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import styles from './SandboxTerminal.module.css';

interface SandboxTerminalProps {
  initialCode?: string;
  onSendToAI?: (prompt: string) => void;
}

export default function SandboxTerminal({
  initialCode,
  onSendToAI,
}: SandboxTerminalProps) {
  const {
    isReady,
    isInitializing,
    isExecuting,
    lastResult,
    executeCode,
    cancelExecution,
    clearLogs,
    presets,
  } = usePyodide();

  const SANDBOX_STORAGE_KEY = 'nexus_security_sandbox_v1';
  const [savedSandbox] = useState<{ code?: string; selectedPreset?: string }>(() => {
    try {
      const raw = projectLocalStorage.getItem(SANDBOX_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as { code?: string; selectedPreset?: string };
    } catch {
      // ignore storage errors
    }
    return {};
  });

  const [code, setCode] = useState(
    initialCode || savedSandbox.code || ''
  );
  const [selectedPreset, setSelectedPreset] = useState(
    savedSandbox.selectedPreset || ''
  );
  const [copied, setCopied] = useState(false);

  const persistedSandbox = useMemo(
    () => ({ code, selectedPreset }),
    [code, selectedPreset]
  );
  useDebouncedProjectStorage(SANDBOX_STORAGE_KEY, persistedSandbox, 250);

  const [prevInitialCode, setPrevInitialCode] = useState(initialCode);
  if (initialCode && initialCode !== prevInitialCode) {
    setPrevInitialCode(initialCode);
    setCode(initialCode);
  }

  const handleSelectPreset = (presetId: string) => {
    const selected = presets.find((p) => p.id === presetId);
    if (selected) {
      setCode(selected.code);
    }
  };

  const handleRun = async () => {
    if (!code.trim() || isExecuting) return;
    await executeCode(code);
  };

  const handleCopyOutput = () => {
    const output = `${lastResult.stdout}\n${lastResult.stderr}\n${lastResult.result || ''}`;
    navigator.clipboard.writeText(output.trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className={styles.sandboxContainer}>
      {/* Top Controls Bar */}
      <div className={styles.topBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <CustomSelect
            value={selectedPreset}
            onChange={(val) => {
              setSelectedPreset(val);
              handleSelectPreset(val);
            }}
            options={presets.map((p) => ({ value: p.id, label: `${p.name} (${p.category})` }))}
            placeholder="Load preset script..."
            style={{ minWidth: '240px' }}
          />
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              const first = SECURITY_SCRIPT_PRESETS[0];
              if (first) {
                setSelectedPreset(first.id);
                setCode(first.code);
              }
            }}
            title="Load sample Python script"
          >
            <RotateCcw size={12} /> Sample Data
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {isInitializing ? (
            <span className={`${styles.statusIndicator} ${styles.loading}`}>
              <Loader2 size={12} className="animate-spin" /> Loading Pyodide...
            </span>
          ) : isReady ? (
            <span className={styles.statusIndicator}>
              <Shield size={12} /> Sandbox Ready (Pyodide Wasm)
            </span>
          ) : (
            <span className={`${styles.statusIndicator} ${styles.loading}`}>
              <Loader2 size={12} className="animate-spin" /> Initializing Sandbox...
            </span>
          )}
          <button
            type="button"
            className={styles.btn}
            onClick={() => workbenchBridge.openTerminal()}
          >
            <TerminalIcon size={13} /> Open Terminal
          </button>
        </div>
      </div>

      {/* Python Code Input Area */}
      <div className={styles.editorArea}>
        <div className={styles.editorHeader}>
          <span>Python 3.12 · runs in a browser WebAssembly worker</span>
          <span style={{ fontSize: '0.7rem' }}>Ctrl+Enter to Execute</span>
        </div>
        <textarea
          className={styles.codeTextarea}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              handleRun();
            }
          }}
          placeholder="# Write Python code or select a security preset above..."
          spellCheck={false}
        />
      </div>

      {/* Actions */}
      <div className={styles.actionRow}>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={handleRun}
            disabled={isExecuting}
          >
            {isExecuting ? (
              <>
                <Loader2 size={14} className="animate-spin" /> Executing Script...
              </>
            ) : (
              <>
                <Play size={14} /> Run in Sandbox
              </>
            )}
          </button>
          {isExecuting && (
            <button
              className={styles.btn}
              style={{ color: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.35)' }}
              onClick={cancelExecution}
              title="Terminate worker and interrupt infinite loops"
            >
              <Square size={12} /> Stop Execution
            </button>
          )}
          <button
            className={styles.btn}
            onClick={() => {
              setCode('');
              setSelectedPreset('');
            }}
            title="Clear code editor"
          >
            <RotateCcw size={13} /> Clear Code
          </button>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          {onSendToAI && lastResult.status !== 'idle' && (
            <button
              className={styles.btn}
              onClick={() =>
                onSendToAI(
                  `Here is the script output from my Pyodide security sandbox:\n\`\`\`python\n${code}\n\`\`\`\n\nOutput:\n\`\`\`\n${lastResult.stdout}\n${lastResult.stderr}\n${lastResult.result || ''}\n\`\`\`\nPlease analyze this result.`
                )
              }
            >
              <Sparkles size={13} /> Analyze Output with AI
            </button>
          )}
        </div>
      </div>

      {/* Terminal Output Screen */}
      <div className={styles.terminalView}>
        <div className={styles.terminalHeader}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <TerminalIcon size={14} /> Sandbox Console Output
            {lastResult.executionTimeMs > 0 && (
              <span style={{ fontSize: '0.7rem', opacity: 0.8 }}>
                ({lastResult.executionTimeMs}ms)
              </span>
            )}
          </span>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              className={styles.btn}
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
              onClick={handleCopyOutput}
              title="Copy Output"
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
            </button>
            <button
              className={styles.btn}
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
              onClick={clearLogs}
              title="Clear Terminal"
            >
              Clear
            </button>
          </div>
        </div>

        <div className={styles.terminalOutput}>
          {lastResult.status === 'idle' ? (
            <span style={{ color: 'var(--text-muted)' }}>
              [+] Pyodide WebAssembly runtime ready. Click "Run in Sandbox" to execute.
            </span>
          ) : (
            <>
              {lastResult.stdout && (
                <div className={styles.terminalStdout}>{lastResult.stdout}</div>
              )}
              {lastResult.stderr && (
                <div className={styles.terminalStderr}>[ERROR] {lastResult.stderr}</div>
              )}
              {lastResult.result && (
                <div className={styles.terminalResult}>
                  [Return Value]: {lastResult.result}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
