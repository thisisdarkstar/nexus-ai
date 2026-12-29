import { useCallback, useEffect, useRef, useState } from 'react';
import {
  runnerClient,
  type SandboxExecResult,
  type SandboxSessionInfo,
} from '../../services/companion/RunnerClient';
import { getActiveProjectId } from '../../core/storage/projectStorage';

export type ShellConnectionState =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'unavailable'
  | 'error';

export type ShellEntryKind = 'command' | 'stdout' | 'stderr' | 'info' | 'error';

export interface ShellEntry {
  id: string;
  kind: ShellEntryKind;
  text: string;
  /** Groups the command and its streamed output with a concurrently running job. */
  jobId?: string;
}

export interface ShellJob {
  id: string;
  runId: string | null;
  command: string;
  startedAt: number;
}

interface ShellJobRuntime {
  id: string;
  controller: AbortController;
  runId: string | null;
  stdoutEntryId: string | null;
  stderrEntryId: string | null;
  cancelled: boolean;
}

const MAX_TRANSCRIPT_CHARS = 200_000;
// Interactive recon commands (subfinder/assetfinder/nuclei/etc.) can run for
// tens of minutes. Give the shell a one-hour budget instead of the backend's
// shorter agent/API default; Stop still cancels immediately at any time.
const INTERACTIVE_COMMAND_TIMEOUT_MS = 60 * 60 * 1000;

function trimTranscript(entries: ShellEntry[]): ShellEntry[] {
  let total = entries.reduce((sum, entry) => sum + entry.text.length, 0);
  if (total <= MAX_TRANSCRIPT_CHARS) return entries;
  const next = [...entries];
  while (next.length > 1 && total > MAX_TRANSCRIPT_CHARS) {
    const removed = next.shift();
    total -= removed ? removed.text.length : 0;
  }
  return next;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${rest}s`;
}

/**
 * Drives the isolated Docker/Podman shell session exposed by `nexus-runner`.
 * Handles connect/disconnect, multiple concurrent streamed commands (each in
 * its own independent shell/exec), stdin forwarding, and per-command
 * cancellation while keeping the per-engagement workspace volume persistent.
 */
export function useSandboxShellController() {
  const [connection, setConnection] = useState<ShellConnectionState>('idle');
  const [session, setSession] = useState<SandboxSessionInfo | null>(null);
  const [entries, setEntries] = useState<ShellEntry[]>([]);
  const [jobs, setJobs] = useState<ShellJob[]>([]);
  const [statusMessage, setStatusMessage] = useState('Sandbox not started.');

  const jobsRef = useRef<Map<string, ShellJobRuntime>>(new Map());
  const connectPromiseRef = useRef<Promise<SandboxSessionInfo | null> | null>(null);
  const networkRef = useRef<'none' | 'bridge'>('none');
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const activeJobs = jobsRef.current;
    return () => {
      mountedRef.current = false;
      for (const runtime of activeJobs.values()) {
        runtime.cancelled = true;
        runtime.controller.abort();
      }
      activeJobs.clear();
    };
  }, []);

  const nextId = useCallback(() => {
    seqRef.current += 1;
    return `shell-${Date.now()}-${seqRef.current}`;
  }, []);

  const appendEntry = useCallback(
    (kind: ShellEntryKind, text: string, jobId?: string): string => {
      const id = nextId();
      if (!mountedRef.current) return id;
      const entry: ShellEntry = jobId ? { id, kind, text, jobId } : { id, kind, text };
      setEntries((prev) => trimTranscript([...prev, entry]));
      return id;
    },
    [nextId]
  );

  const appendToEntry = useCallback((id: string, chunk: string) => {
    if (!chunk || !mountedRef.current) return;
    setEntries((prev) =>
      trimTranscript(prev.map((entry) => (entry.id === id ? { ...entry, text: entry.text + chunk } : entry)))
    );
  }, []);

  const connect = useCallback(
    async (options: { network?: 'none' | 'bridge' } = {}): Promise<SandboxSessionInfo | null> => {
      if (connectPromiseRef.current) return connectPromiseRef.current;
      const projectId = getActiveProjectId();
      const network = options.network === 'bridge' ? 'bridge' : 'none';
      const task = (async (): Promise<SandboxSessionInfo | null> => {
        setConnection('connecting');
        setStatusMessage(
          'Pairing companion runner and starting isolated sandbox container (launching Docker Desktop if needed)...'
        );

        // Vite's dev companion uses a fresh ephemeral port/token on every restart.
        // Refresh stale sessionStorage pairing (and auto-pair fresh dev tabs) before
        // contacting the sandbox API so we never fetch a dead loopback port.
        await runnerClient.ensureAutoConfigured({ refreshIfOffline: true });

        const result = await runnerClient.sandboxCreateSession(projectId, {
          autoStartDaemon: true,
          network,
        });
        if (!mountedRef.current) return null;
        if (result.ok && result.session) {
          networkRef.current = result.session.network === 'bridge' ? 'bridge' : 'none';
          setSession(result.session);
          setConnection('ready');
          const readyMessage = `Docker sandbox ready · ${result.session.image} · network: ${result.session.network}${
            result.session.network === 'bridge' ? ' (outbound enabled)' : ' (isolated)'
          }${result.session.daemonStarted ? ' · Docker started automatically' : ''}`;
          setStatusMessage(readyMessage);
          appendEntry('info', readyMessage);
          return result.session;
        }
        networkRef.current = network;
        setSession(null);
        setConnection(result.status === 'requires_local_runner' ? 'unavailable' : 'error');
        const failureMessage = result.reason || 'Docker sandbox unavailable.';
        setStatusMessage(failureMessage);
        appendEntry('error', failureMessage);
        return null;
      })();
      connectPromiseRef.current = task;
      try {
        return await task;
      } finally {
        if (connectPromiseRef.current === task) connectPromiseRef.current = null;
      }
    },
    [appendEntry]
  );

  const disconnect = useCallback(async () => {
    for (const runtime of jobsRef.current.values()) {
      runtime.cancelled = true;
      runtime.controller.abort();
    }
    jobsRef.current.clear();
    if (mountedRef.current) setJobs([]);
    const projectId = getActiveProjectId();
    setStatusMessage('Removing sandbox container...');
    await runnerClient.sandboxDeleteSession(projectId);
    if (!mountedRef.current) return;
    setSession(null);
    setConnection('idle');
    const message = 'Sandbox container removed (workspace volume retained).';
    setStatusMessage(message);
    appendEntry('info', message);
  }, [appendEntry]);

  const runCommand = useCallback(
    async (
      rawCommand: string,
      options: { network?: 'none' | 'bridge' } = {}
    ): Promise<SandboxExecResult | null> => {
      const command = rawCommand.trim();
      if (!command) return null;

      const targetNetwork = options.network ?? networkRef.current;
      const projectId = getActiveProjectId();
      const jobId = nextId();
      const controller = new AbortController();
      const startedAt = Date.now();
      const runtime: ShellJobRuntime = {
        id: jobId,
        controller,
        runId: null,
        stdoutEntryId: null,
        stderrEntryId: null,
        cancelled: false,
      };
      jobsRef.current.set(jobId, runtime);
      appendEntry('command', command, jobId);
      if (mountedRef.current) {
        setJobs((prev) => [...prev, { id: jobId, runId: null, command, startedAt }]);
        setStatusMessage('Running command in sandbox...');
      }

      try {
        let result: SandboxExecResult;
        try {
          result = await runnerClient.sandboxExec(projectId, command, {
            timeoutMs: INTERACTIVE_COMMAND_TIMEOUT_MS,
            network: targetNetwork,
            signal: controller.signal,
            onRunId: (runId) => {
              runtime.runId = runId;
              if (!mountedRef.current) return;
              setJobs((prev) =>
                prev.map((job) => (job.id === jobId ? { ...job, runId } : job))
              );
            },
            onEvent: (event) => {
              if (event.type === 'stdout') {
                if (!runtime.stdoutEntryId) {
                  runtime.stdoutEntryId = appendEntry('stdout', event.data, jobId);
                } else {
                  appendToEntry(runtime.stdoutEntryId, event.data);
                }
              } else if (event.type === 'stderr') {
                if (!runtime.stderrEntryId) {
                  runtime.stderrEntryId = appendEntry('stderr', event.data, jobId);
                } else {
                  appendToEntry(runtime.stderrEntryId, event.data);
                }
              } else if (event.type === 'error') {
                appendEntry('error', event.error, jobId);
              }
            },
          });
        } catch (err) {
          if (!mountedRef.current) return null;
          const wasCancelled = runtime.cancelled || controller.signal.aborted;
          const message = wasCancelled
            ? 'Command stopped'
            : err instanceof Error
              ? err.message
              : 'Sandbox execution failed unexpectedly.';
          appendEntry(wasCancelled ? 'info' : 'error', wasCancelled ? '[stopped]' : message, jobId);
          setStatusMessage(message);
          return null;
        }

        if (!mountedRef.current) return result;
        const wasStopped =
          runtime.cancelled || controller.signal.aborted || Boolean(result.stopped);

        if (!result.ok && !result.runId) {
          if (wasStopped) {
            appendEntry('info', '[stopped]', jobId);
            setStatusMessage('Command stopped');
            return { ...result, stopped: true };
          }
          const message = result.reason || 'Sandbox execution failed.';
          appendEntry('error', message, jobId);
          setStatusMessage(message);
          if (result.status === 'requires_local_runner' || result.status === 'blocked') {
            setConnection('unavailable');
            setSession(null);
          }
          return result;
        }

        if (result.status === 'error' && result.exitCode === undefined && !wasStopped) {
          const message = result.reason || 'Sandbox output stream was interrupted.';
          appendEntry('error', message, jobId);
          setStatusMessage(message);
          return result;
        }

        const exitCode = result.exitCode;
        const duration = formatDuration(result.durationMs ?? 0);
        const suffix = result.timedOut
          ? `timed out after ${duration}`
          : wasStopped
            ? 'stopped'
            : exitCode === null || exitCode === undefined
              ? 'stream interrupted'
              : `exit ${exitCode} in ${duration}`;
        appendEntry('info', `[${suffix}]`, jobId);
        setStatusMessage(
          result.timedOut
            ? `Command timed out after ${duration}`
            : wasStopped
              ? 'Command stopped'
              : `Ready · last command ${suffix}`
        );
        return wasStopped && !result.stopped ? { ...result, stopped: true } : result;
      } finally {
        jobsRef.current.delete(jobId);
        if (mountedRef.current) {
          setJobs((prev) => prev.filter((job) => job.id !== jobId));
        }
      }
    },
    [appendEntry, appendToEntry, nextId]
  );

  const sendStdin = useCallback(async (data: string, jobId?: string): Promise<boolean> => {
    const runtime = jobId
      ? jobsRef.current.get(jobId)
      : [...jobsRef.current.values()].reverse().find((entry) => entry.runId);
    const runId = runtime?.runId;
    if (!runId) return false;
    return runnerClient.sandboxWriteStdin(getActiveProjectId(), runId, data);
  }, []);

  const stop = useCallback(async (jobId?: string): Promise<void> => {
    const runtime = jobId
      ? jobsRef.current.get(jobId)
      : [...jobsRef.current.values()].pop();
    if (!runtime) return;
    const runId = runtime.runId;
    if (!runId) {
      runtime.cancelled = true;
      runtime.controller.abort();
      return;
    }
    const signalled = await runnerClient.sandboxSignal(getActiveProjectId(), runId);
    // Let the server emit its terminal `exit` event when signalling succeeds;
    // only abort the stream if the signal endpoint could not reach the runner.
    if (!signalled) {
      runtime.cancelled = true;
      runtime.controller.abort();
    }
  }, []);

  const clear = useCallback(() => {
    // Keep live commands (and their output so far) visible; finished transcript
    // scrollback is cleared like a real terminal.
    setEntries((prev) => prev.filter((entry) => entry.jobId && jobsRef.current.has(entry.jobId)));
  }, []);

  const lastJob = jobs.length > 0 ? jobs[jobs.length - 1] : null;

  return {
    connection,
    session,
    entries,
    jobs,
    isRunning: jobs.length > 0,
    activeRunId: lastJob?.runId ?? null,
    startedAt: lastJob?.startedAt ?? null,
    statusMessage,
    connect,
    disconnect,
    runCommand,
    sendStdin,
    stop,
    clear,
  };
}

export type SandboxShellController = ReturnType<typeof useSandboxShellController>;
