import { useRef, useState } from 'react';
import {
  Copy,
  Check,
  Code2,
  Bug,
  ShieldAlert,
  ShieldCheck,
  Zap,
  GitCompare,
  History,
  Upload,
  Download,
  ClipboardPaste,
  Server,
  Plus,
  Users,
  ArrowLeftRight,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import HttpAuthDiffTab from './HttpAuthDiffTab';
import HttpFuzzMatrixTab from './HttpFuzzMatrixTab';
import RewriteRulesPanel from './RewriteRulesPanel';
import type { StorageHttpExchange } from '../../core/storage/schema';
import type { HuntingProfile } from '../../services/bounty/huntingProfileStore';
import type { RewriteRule } from '../../services/traffic/rewriteRules';
import type { FuzzResultRow } from '../../lib/security/httpTestingEngines';
import type { HttpResponseState, ParsedHttpRequest } from '../../lib/security/httpHelpers';
import styles from './HttpStudio.module.css';

interface SecurityFindingBanner {
  type: 'pass' | 'warn' | 'fail';
  title: string;
  desc: string;
}

interface DiffLineItem {
  type: 'add' | 'rem' | 'same';
  line: string;
}

interface HttpRightPaneProps {
  rightTab: 'response' | 'auth_diff' | 'code' | 'security' | 'fuzz' | 'rules' | 'history';
  setRightTab: (tab: 'response' | 'auth_diff' | 'code' | 'security' | 'fuzz' | 'rules' | 'history') => void;
  parsed: ParsedHttpRequest;
  huntingProfile: HuntingProfile;
  rewriteRules: RewriteRule[];
  onChangeRewriteRules: (next: RewriteRule[]) => void;
  mutateApproved: boolean;
  onSetRawText: (raw: string) => void;
  onInspectFuzzResult: (row: FuzzResultRow) => void;
  historyEntries: StorageHttpExchange[];
  onImportHarText: (harJson: string) => Promise<{ importedCount: number; error?: string }>;
  onExportHar: () => void;
  onSelectHistoryEntry: (entry: StorageHttpExchange) => void;
  response: HttpResponseState | null;
  baselineResponse: HttpResponseState | null;
  responseView: 'body' | 'headers' | 'diff';
  setResponseView: (view: 'body' | 'headers' | 'diff') => void;
  policyStatus: {
    allowed: boolean;
    reason?: string;
    code?: string;
    responseHash?: string;
    viaCompanionRunner?: boolean;
    relayAuthError?: boolean;
  } | null;
  targetHost?: string;
  isSending?: boolean;
  defaultRunnerUrl?: string;
  onAuthorizeTargetHost?: (host: string) => Promise<void> | void;
  onConnectCompanionRelay?: (baseUrl: string, token: string) => Promise<void> | void;
  diffLines: DiffLineItem[];
  codeLang: 'curl' | 'python' | 'javascript' | 'go' | 'powershell';
  setCodeLang: (lang: 'curl' | 'python' | 'javascript' | 'go' | 'powershell') => void;
  codeSnippets: Record<'curl' | 'python' | 'javascript' | 'go' | 'powershell', string>;
  securityAnalysis: SecurityFindingBanner[];
  copied: boolean;
  onCopy: (text: string) => void;
  rawText: string;
}

/**
 * Right-hand workspace pane for HTTP Studio: Live Response, History/HAR 1.2 archive,
 * Code Exporters, Security Header Analysis, and Fuzz Matrix.
 */
export default function HttpRightPane({
  rightTab,
  setRightTab,
  parsed,
  huntingProfile,
  rewriteRules,
  onChangeRewriteRules,
  mutateApproved,
  onSetRawText,
  onInspectFuzzResult,
  historyEntries,
  onImportHarText,
  onExportHar,
  onSelectHistoryEntry,
  response,
  baselineResponse,
  responseView,
  setResponseView,
  policyStatus,
  targetHost,
  isSending,
  defaultRunnerUrl = 'http://127.0.0.1:8787',
  onAuthorizeTargetHost,
  onConnectCompanionRelay,
  diffLines,
  codeLang,
  setCodeLang,
  codeSnippets,
  securityAnalysis,
  copied,
  onCopy,
  rawText,
}: HttpRightPaneProps) {
  const harFileInputRef = useRef<HTMLInputElement>(null);
  const [isHarDragOver, setIsHarDragOver] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [historyFilter, setHistoryFilter] = useState('');
  const [harFeedback, setHarFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [runnerUrlDraft, setRunnerUrlDraft] = useState(defaultRunnerUrl);
  const [runnerTokenDraft, setRunnerTokenDraft] = useState('');
  const [relayFormError, setRelayFormError] = useState<string | null>(null);

  const importHarFromString = async (rawTextPayload: string) => {
    const res = await onImportHarText(rawTextPayload);
    if (res.error) {
      setHarFeedback({ text: res.error, isError: true });
    } else if (res.importedCount === 0) {
      setHarFeedback({ text: 'No valid HTTP/HTTPS exchanges found in HAR payload.', isError: true });
    } else {
      setHarFeedback({ text: `Imported ${res.importedCount} HTTP exchange(s) into engagement history.` });
      setShowPasteBox(false);
      setPasteDraft('');
    }
  };

  const filteredHistory = historyEntries.filter((entry) => {
    const q = historyFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.url.toLowerCase().includes(q) ||
      entry.method.toLowerCase().includes(q) ||
      String(entry.status || '').includes(q)
    );
  });

  return (
    <div className={styles.pane}>
      <div className={styles.paneHeader}>
        <div className={styles.subTabs}>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'response' ? styles.active : ''}`}
            onClick={() => setRightTab('response')}
          >
            <Zap size={12} /> Live Response
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'history' ? styles.active : ''}`}
            onClick={() => setRightTab('history')}
          >
            <History size={12} /> History ({historyEntries.length})
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'code' ? styles.active : ''}`}
            onClick={() => setRightTab('code')}
          >
            <Code2 size={12} /> Code Exporters
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'security' ? styles.active : ''}`}
            onClick={() => setRightTab('security')}
          >
            <ShieldAlert size={12} /> Security Checks ({securityAnalysis.length})
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'auth_diff' ? styles.active : ''}`}
            onClick={() => setRightTab('auth_diff')}
          >
            <Users size={12} /> Auth Diff
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'fuzz' ? styles.active : ''}`}
            onClick={() => setRightTab('fuzz')}
          >
            <Bug size={12} /> Fuzz Matrix
          </button>
          <button
            className={`${styles.subTabBtn} ${rightTab === 'rules' ? styles.active : ''}`}
            onClick={() => setRightTab('rules')}
          >
            <ArrowLeftRight size={12} /> Rules ({rewriteRules.filter((r) => r.enabled).length})
          </button>
        </div>

        <button
          className={styles.btn}
          onClick={() => {
            const textToCopy =
              rightTab === 'response'
                ? response?.body ?? ''
                : rightTab === 'code'
                  ? codeSnippets[codeLang]
                  : rawText;
            onCopy(textToCopy);
          }}
        >
          {copied ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      <div className={styles.paneBody}>
        {rightTab === 'history' && (
          <div
            tabIndex={0}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.55rem',
              borderRadius: '8px',
              outline: 'none',
              padding: isHarDragOver ? '0.45rem' : 0,
              border: isHarDragOver ? '1px dashed #38bdf8' : '1px dashed transparent',
              background: isHarDragOver ? 'rgba(56, 189, 248, 0.08)' : 'transparent',
              transition: 'background 0.15s ease, border-color 0.15s ease',
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsHarDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setIsHarDragOver(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsHarDragOver(false);
              const file = e.dataTransfer?.files?.[0];
              if (file) {
                void file.text().then(importHarFromString);
              }
            }}
            onPaste={(e) => {
              const tag = (e.target as HTMLElement)?.tagName;
              if (tag === 'INPUT' || tag === 'TEXTAREA') return;
              const pasted = e.clipboardData?.getData('text');
              if (pasted && pasted.includes('"entries"')) {
                e.preventDefault();
                void importHarFromString(pasted);
              }
            }}
          >
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                ref={harFileInputRef}
                type="file"
                accept=".har,.json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void file.text().then(importHarFromString);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className={styles.btn}
                onClick={() => harFileInputRef.current?.click()}
                title="Import HAR 1.2 traffic archive (sensitive headers redacted by default)"
              >
                <Upload size={12} /> Import HAR 1.2
              </button>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setShowPasteBox((prev) => !prev)}
                title="Paste HAR 1.2 JSON directly from clipboard or Bodkin Capture extension"
              >
                <ClipboardPaste size={12} /> {showPasteBox ? 'Close Paste' : 'Paste HAR JSON'}
              </button>
              <button
                type="button"
                className={styles.btn}
                disabled={historyEntries.length === 0}
                onClick={onExportHar}
                title="Export recorded exchanges as redacted HAR 1.2 archive"
              >
                <Download size={12} /> Export Redacted HAR
              </button>
            </div>

            {showPasteBox && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.4rem',
                  padding: '0.5rem',
                  borderRadius: '6px',
                  background: 'rgba(15, 23, 42, 0.72)',
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                }}
              >
                <textarea
                  value={pasteDraft}
                  onChange={(e) => setPasteDraft(e.target.value)}
                  placeholder='Paste HAR 1.2 JSON here ({"log": {"version": "1.2", "entries": [...]}})…'
                  rows={4}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'rgba(2, 6, 23, 0.8)',
                    color: '#e2e8f0',
                    border: '1px solid rgba(148, 163, 184, 0.25)',
                    borderRadius: '4px',
                    padding: '0.45rem',
                    fontSize: '0.74rem',
                    fontFamily: 'monospace',
                  }}
                />
                <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={async () => {
                      try {
                        const clip = await navigator.clipboard.readText();
                        if (clip) {
                          await importHarFromString(clip);
                        }
                      } catch (err) {
                        setHarFeedback({
                          text: `Clipboard read denied: ${err instanceof Error ? err.message : 'paste into the box above manually'}`,
                          isError: true,
                        });
                      }
                    }}
                  >
                    Read Clipboard
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={!pasteDraft.trim()}
                    onClick={() => void importHarFromString(pasteDraft)}
                  >
                    Import Pasted HAR
                  </button>
                </div>
              </div>
            )}

            {harFeedback && (
              <div
                style={{
                  fontSize: '0.72rem',
                  padding: '0.35rem 0.55rem',
                  borderRadius: '5px',
                  background: harFeedback.isError
                    ? 'rgba(239, 68, 68, 0.14)'
                    : 'rgba(16, 185, 129, 0.12)',
                  color: harFeedback.isError ? '#f87171' : '#34d399',
                  border: `1px solid ${
                    harFeedback.isError ? 'rgba(239, 68, 68, 0.3)' : 'rgba(16, 185, 129, 0.28)'
                  }`,
                }}
              >
                {harFeedback.text}
              </div>
            )}

            {historyEntries.length > 0 && (
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  value={historyFilter}
                  onChange={(e) => setHistoryFilter(e.target.value)}
                  placeholder="Filter history by URL, method, or status…"
                  aria-label="Filter HTTP history"
                  style={{
                    flex: '1 1 160px',
                    background: 'rgba(15, 23, 42, 0.7)',
                    color: '#e2e8f0',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: '5px',
                    padding: '0.32rem 0.55rem',
                    fontSize: '0.73rem',
                  }}
                />
                <div style={{ flex: '1 1 190px', minWidth: '170px' }}>
                  <CustomSelect
                    value=""
                    placeholder={`Jump to exchange (${filteredHistory.length})…`}
                    onChange={(selectedId) => {
                      const found = historyEntries.find((h) => h.id === selectedId);
                      if (found) onSelectHistoryEntry(found);
                    }}
                    options={filteredHistory.slice(0, 150).map((entry) => ({
                      value: entry.id,
                      label: `[${entry.method}] ${entry.status || '-'} ${entry.url}`,
                    }))}
                    ariaLabel="Select HTTP exchange from history"
                  />
                </div>
              </div>
            )}

            {historyEntries.length === 0 ? (
              <div
                style={{
                  fontSize: '0.78rem',
                  color: '#94a3b8',
                  padding: '1.25rem 1rem',
                  textAlign: 'center',
                  border: '1px dashed rgba(148, 163, 184, 0.28)',
                  borderRadius: '6px',
                  background: 'rgba(15, 23, 42, 0.35)',
                }}
              >
                Drop a <code>.har</code> file here, click <strong>Paste HAR JSON</strong> / press{' '}
                <code>Ctrl+V</code>, or click <strong>Import HAR 1.2</strong> above.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '420px', overflowY: 'auto' }}>
                {filteredHistory.map((entry) => (
                  <div
                    key={entry.id}
                    style={{
                      padding: '0.45rem 0.6rem',
                      borderRadius: '6px',
                      background: 'rgba(15, 23, 42, 0.5)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                      cursor: 'pointer',
                    }}
                    onClick={() => onSelectHistoryEntry(entry)}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          color: '#e2e8f0',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        [{entry.method}] {entry.url}
                      </div>
                      <div style={{ fontSize: '0.66rem', color: '#64748b' }}>
                        HTTP {entry.status || '-'} · {new Date(entry.timestamp).toLocaleTimeString()}
                        {entry.responseHash ? ` · SHA:${entry.responseHash.slice(0, 8)}` : ''}
                      </div>
                    </div>
                    <span style={{ fontSize: '0.68rem', color: '#38bdf8' }}>Load</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {rightTab === 'response' && !response && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              textAlign: 'center',
              color: '#94a3b8',
              padding: '2rem',
              gap: '0.5rem',
            }}
          >
            <Zap size={24} color="#38bdf8" />
            <div style={{ fontWeight: 600, color: '#e2e8f0' }}>No Live Response Captured Yet</div>
            <div style={{ fontSize: '0.78rem', maxWidth: '380px', lineHeight: 1.5 }}>
              Add the target host in <strong>Scope Manager</strong> and click{' '}
              <strong>Safe Policy Replay</strong> to inspect real HTTP status, headers, timing, and cryptographic SHA-256 fingerprint.
            </div>
          </div>
        )}

        {rightTab === 'response' && response && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', height: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <span
                className={`${styles.statusBadge} ${response.status >= 200 && response.status < 300
                    ? styles.status2xx
                    : response.status >= 300 && response.status < 400
                      ? styles.status3xx
                      : response.status >= 400 && response.status < 500
                        ? styles.status4xx
                        : styles.status5xx
                  }`}
              >
                {response.status} {response.statusText}
              </span>
              <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>⏱️ {response.timeMs} ms</span>
              <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>📦 {response.sizeBytes} B</span>

              {policyStatus &&
                (policyStatus.allowed ? (
                  <>
                    <span className={styles.policyBadgeAllowed} title="Scope and defensive policy verified">
                      <ShieldCheck size={12} /> Policy: Approved
                    </span>
                    {policyStatus.viaCompanionRunner && (
                      <span
                        className={styles.policyBadgeAllowed}
                        style={{
                          background: 'rgba(14, 165, 233, 0.14)',
                          borderColor: 'rgba(56, 189, 248, 0.35)',
                          color: '#38bdf8',
                        }}
                        title="Executed directly via local nexus-runner companion (bypasses browser CORS)"
                      >
                        <Server size={12} /> Companion Relay (No-CORS)
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className={styles.policyBadgeBlocked} title={policyStatus.reason}>
                      <ShieldAlert size={12} /> Guard Blocked: [{policyStatus.code}]
                    </span>
                    {policyStatus.code === 'OUT_OF_SCOPE' && targetHost && onAuthorizeTargetHost && (
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={isSending}
                        onClick={() => void onAuthorizeTargetHost(targetHost)}
                        style={{ padding: '0.2rem 0.55rem', fontSize: '0.7rem' }}
                        title={`Explicitly add ${targetHost} to active engagement scope and replay`}
                      >
                        <Plus size={12} /> Authorize {targetHost} in Scope
                      </button>
                    )}
                  </>
                ))}

              {policyStatus?.responseHash && (
                <span className={styles.hashBadge} title={`SHA-256 Fingerprint: ${policyStatus.responseHash}`}>
                  🔐 {policyStatus.responseHash.substring(0, 10)}…
                </span>
              )}
            </div>

            {response.status === 0 &&
              policyStatus?.allowed &&
              (!policyStatus.viaCompanionRunner || policyStatus.relayAuthError) &&
              onConnectCompanionRelay && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setRelayFormError(null);
                    try {
                      await onConnectCompanionRelay(runnerUrlDraft, runnerTokenDraft);
                    } catch (err) {
                      setRelayFormError(err instanceof Error ? err.message : 'Failed to connect companion runner.');
                    }
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.45rem',
                    padding: '0.6rem 0.7rem',
                    borderRadius: '6px',
                    background: 'rgba(14, 165, 233, 0.08)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0' }}>
                      <Server size={13} color="#38bdf8" />
                      Desktop Non-CORS Repeater Mode (nexus-runner)
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <code style={{ fontSize: '0.69rem', color: '#7dd3fc', background: 'rgba(15, 23, 42, 0.75)', padding: '0.12rem 0.4rem', borderRadius: '4px' }}>
                        node companion/nexus-runner/server.mjs
                      </code>
                      <button
                        type="button"
                        className={styles.btn}
                        onClick={() => onCopy('node companion/nexus-runner/server.mjs')}
                        style={{ padding: '0.15rem 0.4rem', fontSize: '0.68rem' }}
                      >
                        Copy Cmd
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.71rem', color: '#94a3b8' }}>
                    {policyStatus.relayAuthError
                      ? 'Companion runner rejected the Bearer token (HTTP 401). Paste the current startup token below and retry.'
                      : 'Running npm run dev auto-connects locally; on static builds, start nexus-runner locally and paste its Bearer token to replay without CORS limits.'}
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="url"
                      value={runnerUrlDraft}
                      onChange={(e) => setRunnerUrlDraft(e.target.value)}
                      placeholder="http://127.0.0.1:8787"
                      aria-label="Companion Runner URL"
                      style={{
                        flex: '0 1 190px',
                        background: 'rgba(15, 23, 42, 0.75)',
                        color: '#e2e8f0',
                        border: '1px solid rgba(255, 255, 255, 0.14)',
                        borderRadius: '5px',
                        padding: '0.28rem 0.5rem',
                        fontSize: '0.72rem',
                        fontFamily: 'monospace',
                      }}
                    />
                    <input
                      type="password"
                      value={runnerTokenDraft}
                      onChange={(e) => setRunnerTokenDraft(e.target.value)}
                      placeholder="Paste Bearer Token from server startup"
                      aria-label="Companion Bearer Token"
                      style={{
                        flex: '1 1 200px',
                        background: 'rgba(15, 23, 42, 0.75)',
                        color: '#e2e8f0',
                        border: '1px solid rgba(255, 255, 255, 0.14)',
                        borderRadius: '5px',
                        padding: '0.28rem 0.5rem',
                        fontSize: '0.72rem',
                        fontFamily: 'monospace',
                      }}
                    />
                    <button
                      type="submit"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={!runnerTokenDraft.trim() || isSending}
                      style={{ padding: '0.3rem 0.65rem', fontSize: '0.72rem' }}
                    >
                      {isSending ? 'Replaying…' : 'Connect & Retry Replay'}
                    </button>
                  </div>
                  {relayFormError && (
                    <div style={{ fontSize: '0.7rem', color: '#f87171' }}>{relayFormError}</div>
                  )}
                </form>
              )}

            <div className={styles.subTabs} style={{ alignSelf: 'flex-start' }}>
              <button
                className={`${styles.subTabBtn} ${responseView === 'body' ? styles.active : ''}`}
                onClick={() => setResponseView('body')}
              >
                Body
              </button>
              <button
                className={`${styles.subTabBtn} ${responseView === 'headers' ? styles.active : ''}`}
                onClick={() => setResponseView('headers')}
              >
                Headers ({Object.keys(response.headers).length})
              </button>
              {baselineResponse && (
                <button
                  className={`${styles.subTabBtn} ${responseView === 'diff' ? styles.active : ''}`}
                  onClick={() => setResponseView('diff')}
                >
                  <GitCompare size={11} style={{ marginRight: '3px' }} /> Diff vs Previous
                </button>
              )}
            </div>

            {responseView === 'body' && <pre className={styles.codeBox}>{response.body}</pre>}

            {responseView === 'headers' && (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: '35%' }}>Response Header</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(response.headers).length === 0 ? (
                      <tr>
                        <td colSpan={2} style={{ color: '#64748b', textAlign: 'center', padding: '1rem' }}>
                          No response headers available
                        </td>
                      </tr>
                    ) : (
                      Object.entries(response.headers).map(([k, v], i) => (
                        <tr key={i}>
                          <td style={{ fontWeight: 600, color: '#38bdf8' }}>{k}</td>
                          <td>{v}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {responseView === 'diff' && baselineResponse && (
              <div className={styles.diffContainer}>
                {diffLines.length === 0 ? (
                  <span style={{ color: '#94a3b8' }}>Responses are identical.</span>
                ) : (
                  diffLines.map((d, i) => (
                    <div
                      key={i}
                      className={
                        d.type === 'add'
                          ? styles.diffLineAdded
                          : d.type === 'rem'
                            ? styles.diffLineRemoved
                            : styles.diffLineUnchanged
                      }
                    >
                      {d.type === 'add' ? '+ ' : d.type === 'rem' ? '- ' : '  '}
                      {d.line}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {rightTab === 'code' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', height: '100%' }}>
            <div className={styles.subTabs} style={{ alignSelf: 'flex-start' }}>
              {(['curl', 'python', 'javascript', 'go', 'powershell'] as const).map((lang) => (
                <button
                  key={lang}
                  className={`${styles.subTabBtn} ${codeLang === lang ? styles.active : ''}`}
                  onClick={() => setCodeLang(lang)}
                >
                  {lang === 'javascript' ? 'Fetch (JS)' : lang.toUpperCase()}
                </button>
              ))}
            </div>
            <pre className={styles.codeBox}>{codeSnippets[codeLang]}</pre>
          </div>
        )}

        {rightTab === 'security' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {securityAnalysis.map((item, i) => (
              <div key={i} className={`${styles.securityCard} ${styles[item.type]}`}>
                {item.type === 'pass' ? (
                  <ShieldCheck size={16} color="#10b981" style={{ flexShrink: 0, marginTop: '2px' }} />
                ) : item.type === 'warn' ? (
                  <ShieldAlert size={16} color="#f59e0b" style={{ flexShrink: 0, marginTop: '2px' }} />
                ) : (
                  <ShieldAlert size={16} color="#ef4444" style={{ flexShrink: 0, marginTop: '2px' }} />
                )}
                <div>
                  <div style={{ fontWeight: 700, color: '#f8fafc', marginBottom: '2px' }}>{item.title}</div>
                  <div style={{ color: '#94a3b8', lineHeight: 1.4 }}>{item.desc}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {rightTab === 'auth_diff' && (
          <HttpAuthDiffTab
            parsed={parsed}
            huntingProfile={huntingProfile}
            mutateApproved={mutateApproved}
          />
        )}

        {rightTab === 'fuzz' && (
          <HttpFuzzMatrixTab
            rawText={rawText}
            huntingProfile={huntingProfile}
            mutateApproved={mutateApproved}
            baselineResponse={response}
            onSetRawText={onSetRawText}
            onInspectResult={onInspectFuzzResult}
            onCopy={onCopy}
          />
        )}

        {rightTab === 'rules' && (
          <RewriteRulesPanel rules={rewriteRules} onChange={onChangeRewriteRules} />
        )}
      </div>
    </div>
  );
}
