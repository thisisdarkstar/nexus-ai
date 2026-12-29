import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  FileCode,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Square,
  Terminal,
} from 'lucide-react';
import { sanitizeHttpUrl } from '../../lib/security/urlSanitizer';
import type {
  CloudBucketCandidate,
  ReconDork,
  ReconPipelineStep,
} from '../../lib/security/reconPresets';
import type { ReconPipelineArtifact, ReconPipelineRunState } from '../../lib/sandbox/useReconPipelineRunner';
import styles from './ReconHub.module.css';

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function PipelineStatusPill({ runState }: { runState: ReconPipelineRunState }) {
  const isLive = runState.status === 'starting' || runState.status === 'running';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isLive) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [isLive]);

  const elapsed = runState.startedAt
    ? Math.max(0, Math.floor((now - runState.startedAt) / 1000))
    : 0;

  const label =
    runState.status === 'success'
      ? 'done'
      : runState.status === 'error'
        ? 'failed'
        : runState.status;

  return (
    <span className={styles.pipelineStatusPill} data-status={runState.status}>
      {isLive && <RefreshCw size={10} className={styles.liveSpinner} />}
      <span>{label}</span>
      {isLive && runState.startedAt && (
        <span className={styles.statusElapsed}>{formatElapsed(elapsed)} elapsed</span>
      )}
    </span>
  );
}

function lastOutputLine(output: string): string {
  const lines = output.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (trimmed) return trimmed.length > 160 ? `${trimmed.slice(0, 157)}…` : trimmed;
  }
  return '';
}

interface ReconOsintTabProps {
  activeTab: 'pipelines' | 'google_dorks' | 'github_secrets' | 'cloud_s3';
  pipelines: ReconPipelineStep[];
  googleDorks: ReconDork[];
  githubDorks: ReconDork[];
  cloudBuckets: CloudBucketCandidate[];
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  pipelineRuns: Record<string, ReconPipelineRunState>;
  scopeState: 'in' | 'out' | 'unscoped' | 'none';
  onRunPipeline: (pipeline: ReconPipelineStep) => void;
  onStopPipeline: (pipelineId: string) => void;
  onOpenShell: () => void;
  onViewPipelineLog: (pipelineId: string) => void;
  onImportArtifact: (artifact: ReconPipelineArtifact) => void;
}

const COLLAPSED_ARTIFACT_LINES = 8;
const IMPORTABLE_LINE = /^(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:\/\S*)?$/i;

function PipelineArtifactView({
  artifact,
  copiedId,
  onCopy,
  onImport,
}: {
  artifact: ReconPipelineArtifact;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  onImport: (artifact: ReconPipelineArtifact) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = artifact.preview.trim() ? artifact.preview.trimEnd().split('\n') : [];
  const hasMore = lines.length > COLLAPSED_ARTIFACT_LINES || artifact.truncated;
  const copyId = `artifact-${artifact.path}`;
  const collapsedText = lines.slice(0, COLLAPSED_ARTIFACT_LINES).join('\n');
  const importableCount = lines.filter((line) => IMPORTABLE_LINE.test(line.trim())).length;

  return (
    <div className={styles.pipelineArtifact}>
      <div className={styles.pipelineArtifactHeader}>
        <FileCode size={11} />
        <span>{artifact.path}</span>
        <span className={styles.liveElapsed}>
          {artifact.lineCount} line{artifact.lineCount === 1 ? '' : 's'}
        </span>
        {lines.length > 0 && (
          <button
            className={styles.artifactAction}
            onClick={() => onCopy(copyId, artifact.preview)}
            aria-label={`Copy output ${artifact.path}`}
            title="Copy the loaded output preview"
          >
            {copiedId === copyId ? <Check size={10} color="#10b981" /> : <Copy size={10} />}
          </button>
        )}
      </div>
      <pre
        className={`${styles.pipelineOutput} ${expanded ? styles.pipelineOutputExpanded : styles.pipelineOutputCollapsed}`}
      >
        {expanded ? artifact.preview || '(empty file)' : collapsedText || '(empty file)'}
        {expanded && artifact.truncated
          ? '\n… preview truncated; full file remains in the sandbox workspace.'
          : ''}
      </pre>
      <div className={styles.pipelineNextRow}>
        {hasMore && (
          <button
            className={styles.artifactToggle}
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
          >
            {expanded ? 'Show less' : `Show all ${artifact.lineCount} lines`}
          </button>
        )}
        {importableCount > 0 && (
          <button
            className={styles.artifactImportBtn}
            onClick={() => onImport(artifact)}
            title="Add hostnames or URLs from this output to the Live Attack Surface"
          >
            <Plus size={11} /> Add {importableCount} to Attack Surface
          </button>
        )}
      </div>
    </div>
  );
}

export default function ReconOsintTab({
  activeTab,
  pipelines,
  googleDorks,
  githubDorks,
  cloudBuckets,
  copiedId,
  onCopy,
  pipelineRuns,
  scopeState,
  onRunPipeline,
  onStopPipeline,
  onOpenShell,
  onViewPipelineLog,
  onImportArtifact,
}: ReconOsintTabProps) {
  const livePipelines = pipelines
    .map((p, index) => ({ pipeline: p, index }))
    .filter(({ pipeline }) => {
      const status = pipelineRuns[pipeline.id]?.status;
      return status === 'starting' || status === 'running';
    });
  const completedCount = pipelines.filter(
    (p) => pipelineRuns[p.id]?.status === 'success'
  ).length;
  const headerSub =
    scopeState === 'out'
      ? 'This target is outside your configured scope. Runs are blocked until you add it in Manage Scope.'
      : scopeState === 'none'
        ? 'Select a target above before running pipelines.'
        : 'Commands run in the isolated sandbox with outbound networking. Each step saves results in /workspace, and later steps build on earlier ones.';

  return (
    <div className={styles.osintWrap}>
      {activeTab === 'pipelines' && (
        <div className={styles.pipelineHeader}>
          <div className={styles.pipelineHeaderInfo}>
            <span className={styles.pipelineHeaderTitle}>
              <Terminal size={14} color="#38bdf8" /> Recon pipelines
              {scopeState === 'out' && <ShieldAlert size={13} color="#f87171" />}
            </span>
            <span className={styles.pipelineHeaderSub}>{headerSub}</span>
          </div>
          <div className={styles.pipelineHeaderActions}>
            {livePipelines.length === 1 ? (
              <span className={styles.pipelineStageCount}>
                Step {livePipelines[0].index + 1} of {pipelines.length} running
              </span>
            ) : livePipelines.length > 1 ? (
              <span className={styles.pipelineStageCount}>
                {livePipelines.length} of {pipelines.length} steps running
              </span>
            ) : (
              <span className={styles.pipelineStageCount}>
                {completedCount}/{pipelines.length} steps completed
              </span>
            )}
            <button
              type="button"
              className={styles.btn}
              onClick={onOpenShell}
              title="Open the isolated shell to inspect files in /workspace"
            >
              <Terminal size={12} /> Open Shell
            </button>
          </div>
        </div>
      )}

      <div className={styles.grid}>
      {activeTab === 'pipelines' &&
        pipelines.map((p, index) => {
          const runState = pipelineRuns[p.id];
          const isLive =
            runState?.status === 'starting' || runState?.status === 'running';
          const nextPipeline = pipelines[index + 1];
          const nextNumber = index + 2;
          const outputLine = runState?.output ? lastOutputLine(runState.output) : '';
          return (
            <div
              key={p.id}
              className={`${styles.reconCard} ${styles.pipelineCard} ${
                isLive ? styles.pipelineCardActive : ''
              }`}
            >
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <Terminal size={14} color="#38bdf8" /> {p.name}
                </span>
                <div className={styles.pipelineHeaderActions}>
                  <button
                    className={`${styles.btn} ${styles.copyIconBtn}`}
                    onClick={() => onCopy(p.id, p.command)}
                    aria-label={
                      copiedId === p.id ? `Copied ${p.name} command` : `Copy ${p.name} command`
                    }
                    title={copiedId === p.id ? 'Copied' : 'Copy command'}
                  >
                    {copiedId === p.id ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                  </button>
                  <button
                    className={`${styles.btn} ${isLive ? '' : styles.btnPrimary}`}
                    onClick={() => (isLive ? onStopPipeline(p.id) : onRunPipeline(p))}
                    title={
                      isLive
                        ? 'Stop this recon pipeline'
                        : 'Run in the isolated sandbox with outbound networking'
                    }
                    aria-label={isLive ? `Stop ${p.name}` : `Run ${p.name}`}
                  >
                    {isLive ? <Square size={12} /> : <Play size={12} />}
                    {isLive ? 'Stop' : 'Run'}
                  </button>
                </div>
              </div>
              <div className={`${styles.codeBox} ${styles.pipelineCommand}`} title={p.command}>
                {p.command}
              </div>
              {index > 0 && !runState && (
                <div className={styles.pipelineStepHint}>
                  Reads files produced by earlier steps — run Step {index} first if you haven&apos;t
                  already.
                </div>
              )}
              {runState && (
                <div className={styles.pipelineRunResult} data-status={runState.status}>
                  <div className={styles.pipelineStatusRow}>
                    <PipelineStatusPill runState={runState} />
                  </div>
                  {runState.message && (
                    <div className={styles.pipelineResultMeta}>{runState.message}</div>
                  )}
                  {runState.hint && (
                    <div className={styles.pipelineHint} role="status">
                      <ShieldAlert size={12} />
                      <span>{runState.hint}</span>
                    </div>
                  )}
                  {isLive && !outputLine && (
                    <div className={styles.pipelineWaiting}>
                      Listening for stdout/stderr… full log streams to the terminal.
                    </div>
                  )}
                  {outputLine && (
                    <div
                      className={styles.pipelineTail}
                      title="Latest output line — open the terminal for the full stream"
                    >
                      <span className={styles.tailLabel}>{isLive ? 'live' : 'last'}</span>
                      <code>{outputLine}</code>
                    </div>
                  )}
                  {runState.artifacts?.map((artifact) => (
                    <PipelineArtifactView
                      key={artifact.path}
                      artifact={artifact}
                      copiedId={copiedId}
                      onCopy={onCopy}
                      onImport={onImportArtifact}
                    />
                  ))}
                  <div className={styles.pipelineFooter}>
                    <button
                      type="button"
                      className={styles.pipelineLogBtn}
                      onClick={() => onViewPipelineLog(p.id)}
                      title={
                        isLive
                          ? 'Open the floating terminal at this live pipeline log'
                          : 'Open this pipeline run log in the floating terminal'
                      }
                    >
                      <Terminal size={11} /> {isLive ? 'Open Terminal' : 'View log'}
                    </button>
                    {runState.status === 'success' && nextPipeline && (
                      <button
                        type="button"
                        className={styles.pipelineNextBtn}
                        onClick={() => onRunPipeline(nextPipeline)}
                        title={`Run Step ${nextNumber}: ${nextPipeline.name}`}
                      >
                        Continue to Step {nextNumber}: {nextPipeline.name} <ArrowRight size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}

      {activeTab === 'google_dorks' &&
        googleDorks.map((d) => (
          <div key={d.id} className={styles.reconCard}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>
                <Search size={14} color="#fbbf24" /> {d.name}
              </span>
              <div style={{ display: 'flex', gap: '0.3rem' }}>
                <button className={styles.btn} onClick={() => onCopy(d.id, d.query)}>
                  {copiedId === d.id ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                  {copiedId === d.id ? 'Copied' : 'Copy'}
                </button>
                <a
                  href={`https://www.google.com/search?q=${encodeURIComponent(d.query)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                >
                  <ExternalLink size={12} /> Search
                </a>
              </div>
            </div>
            <div className={styles.dorkQuery}>{d.query}</div>
          </div>
        ))}

      {activeTab === 'github_secrets' &&
        githubDorks.map((g) => (
          <div key={g.id} className={styles.reconCard}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>
                <FileCode size={14} color="#a78bfa" /> {g.name}
              </span>
              <div style={{ display: 'flex', gap: '0.3rem' }}>
                <button className={styles.btn} onClick={() => onCopy(g.id, g.query)}>
                  {copiedId === g.id ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                  {copiedId === g.id ? 'Copied' : 'Copy'}
                </button>
                <a
                  href={`https://github.com/search?type=code&q=${encodeURIComponent(g.query)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                >
                  <ExternalLink size={12} /> GitHub
                </a>
              </div>
            </div>
            <div className={styles.dorkQuery}>{g.query}</div>
          </div>
        ))}

      {activeTab === 'cloud_s3' &&
        cloudBuckets.map((b) => (
          <div key={b.id} className={styles.reconCard}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>
                <Shield size={14} color="#34d399" /> {b.name}
              </span>
              <div style={{ display: 'flex', gap: '0.3rem' }}>
                <button className={styles.btn} onClick={() => onCopy(b.id, b.url)}>
                  {copiedId === b.id ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                  {copiedId === b.id ? 'Copied' : 'Copy'}
                </button>
                {(() => {
                  const safeBucketUrl = sanitizeHttpUrl(b.url);
                  return safeBucketUrl ? (
                    <a
                      href={safeBucketUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                    >
                      <ExternalLink size={12} /> Test Bucket
                    </a>
                  ) : null;
                })()}
              </div>
            </div>
            <div className={styles.dorkQuery}>{b.url}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
