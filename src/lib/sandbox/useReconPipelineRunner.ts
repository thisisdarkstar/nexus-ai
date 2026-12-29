import { useCallback, useEffect, useRef, useState } from 'react';
import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { getActiveProjectId } from '../../core/storage/projectStorage';
import { runnerClient } from '../../services/companion/RunnerClient';
import type { ScopeItem } from '../../types';
import {
  appendPipelineLogOutput,
  patchPipelineLog,
  type PipelineLogMeta,
} from './pipelineLogStore';

export type ReconPipelineRunStatus =
  | 'starting'
  | 'running'
  | 'success'
  | 'error'
  | 'stopped';

export interface ReconPipelineArtifact {
  path: string;
  preview: string;
  lineCount: number;
  truncated: boolean;
}

export interface ReconPipelineRunState {
  status: ReconPipelineRunStatus;
  output: string;
  message: string;
  hint?: string;
  runId?: string;
  startedAt?: number;
  artifacts?: ReconPipelineArtifact[];
}

interface ActivePipelineRuntime {
  controller: AbortController;
  runId: string | null;
  cancelled: boolean;
  output: string;
}

function extractOutputFiles(command: string): string[] {
  const files = new Set<string>();
  const add = (raw: string | undefined) => {
    const file = raw?.trim().replace(/^['"]|['"]$/g, '');
    if (file && file !== '/dev/null' && !file.startsWith('/tmp/')) files.add(file);
  };
  const redirect = /(?:^|\s)>>?\s*([^\s|&]+)/g;
  let match: RegExpExecArray | null;
  while ((match = redirect.exec(command)) !== null) add(match[1]);
  // Tools such as nuclei/httpx write results through `-o <file>` rather than
  // shell redirection; surface those files as artifacts too.
  const outputFlag = /(?:^|\s)(?:-o|--output|-output)(?:=|\s+)([^\s|&]+)/g;
  while ((match = outputFlag.exec(command)) !== null) add(match[1]);
  return Array.from(files).slice(0, 3);
}

const PIPELINE_TIMEOUT_MS = 60 * 60 * 1000;
const MAX_OUTPUT_CHARS = 120_000;

function appendOutput(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_OUTPUT_CHARS ? next.slice(next.length - MAX_OUTPUT_CHARS) : next;
}

/** Warnings emitted by bounded pipeline stages (timeout/partial-result lines). */
function extractWarnings(text: string): string[] {
  const warnings = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const message = line.match(/^\[warn\]\s*(.+)$/i)?.[1]?.trim();
    if (message) {
      warnings.add(message.length > 180 ? `${message.slice(0, 177)}...` : message);
    }
    if (warnings.size >= 3) break;
  }
  return [...warnings];
}

/**
 * Executes Recon Hub CLI pipelines in the isolated sandbox with streamed
 * output. Multiple pipelines can run concurrently (each step tracks its own
 * run/abort controller), and they no longer interfere with terminal commands.
 */
export function useReconPipelineRunnerController() {
  const [runs, setRuns] = useState<Record<string, ReconPipelineRunState>>({});

  const activeRef = useRef<Map<string, ActivePipelineRuntime>>(new Map());
  const mountedRef = useRef(true);
  const metaRef = useRef<Record<string, PipelineLogMeta>>({});

  useEffect(() => {
    mountedRef.current = true;
    const activeRuns = activeRef.current;
    return () => {
      mountedRef.current = false;
      for (const runtime of activeRuns.values()) {
        runtime.cancelled = true;
        runtime.controller.abort();
      }
      activeRuns.clear();
    };
  }, []);

  const patchRun = useCallback((id: string, patch: Partial<ReconPipelineRunState>) => {
    if (!mountedRef.current) return;
    setRuns((prev) => {
      const previous: ReconPipelineRunState = prev[id] || {
        status: 'starting',
        output: '',
        message: '',
      };
      return { ...prev, [id]: { ...previous, ...patch } };
    });
    const meta = metaRef.current[id];
    if (meta) patchPipelineLog(id, meta, patch);
  }, []);

  const run = useCallback(
    async (
      id: string,
      name: string,
      command: string,
      target: string,
      scopeItems: ScopeItem[]
    ) => {
      if (activeRef.current.has(id)) return;

      metaRef.current[id] = { name, command, target };

      if (!target.trim()) {
        patchRun(id, {
          status: 'error',
          message: 'Select a target in Recon Hub or Scope Manager before running a pipeline.',
          output: '',
        });
        return;
      }

      // An explicit out-of-scope match is always blocked. When no scope rules
      // exist at all, allow the user's deliberate manual Run instead of making
      // the feature unusable on a fresh engagement (agent-driven execution is
      // still governed separately by approval/scope policies).
      const hasScopeRules = scopeItems.length > 0;
      if (hasScopeRules) {
        const scope = ScopeEvaluator.isTargetInScope(target, scopeItems);
        if (!scope.inScope) {
          patchRun(id, {
            status: 'error',
            message: `Blocked by scope policy: ${scope.reason}`,
            output: '',
          });
          return;
        }
      }
      const scopeWarning = hasScopeRules
        ? ''
        : 'No scope rules configured; running your explicitly selected target. ';

      const controller = new AbortController();
      const runtime: ActivePipelineRuntime = {
        controller,
        runId: null,
        cancelled: false,
        output: '',
      };
      activeRef.current.set(id, runtime);

      patchRun(id, {
        status: 'starting',
        message: `${scopeWarning}Pairing runner and preparing sandbox with outbound network...`,
        output: '',
        runId: undefined,
        startedAt: Date.now(),
        artifacts: undefined,
        hint: undefined,
      });

      const projectId = getActiveProjectId();

      try {
        await runnerClient.ensureAutoConfigured({ refreshIfOffline: true });
        const session = await runnerClient.sandboxCreateSession(projectId, {
          autoStartDaemon: true,
          network: 'bridge',
        });
        if (!session.ok || !session.session) {
          throw new Error(session.reason || 'Could not start the isolated sandbox.');
        }

        if (!mountedRef.current) return;
        if (runtime.cancelled || controller.signal.aborted) {
          patchRun(id, { status: 'stopped', message: 'Stopped before execution.' });
          return;
        }

        patchRun(id, {
          status: 'running',
          message: `${scopeWarning}Running in isolated sandbox · outbound network enabled (${session.session.network})`,
        });

        const result = await runnerClient.sandboxExec(projectId, command, {
          timeoutMs: PIPELINE_TIMEOUT_MS,
          network: 'bridge',
          signal: controller.signal,
          onRunId: (runId) => {
            runtime.runId = runId;
            patchRun(id, { runId });
          },
          onEvent: (event) => {
            if (event.type === 'stdout' || event.type === 'stderr') {
              runtime.output = appendOutput(runtime.output, event.data);
              if (!mountedRef.current) return;
              setRuns((prev) => {
                const previous: ReconPipelineRunState = prev[id] || {
                  status: 'running',
                  output: '',
                  message: '',
                };
                return {
                  ...prev,
                  [id]: { ...previous, output: appendOutput(previous.output, event.data) },
                };
              });
              appendPipelineLogOutput(id, event.data);
            } else if (event.type === 'error') {
              patchRun(id, { message: event.error });
            }
          },
        });

        if (!mountedRef.current) return;
        const wasStopped =
          runtime.cancelled || controller.signal.aborted || Boolean(result.stopped);

        if (!result.ok && !result.runId) {
          if (wasStopped) {
            patchRun(id, { status: 'stopped', message: 'Stopped by user.' });
            return;
          }
          patchRun(id, {
            status: 'error',
            message: result.reason || 'Sandbox execution failed.',
          });
          return;
        }

        if (wasStopped) {
          patchRun(id, { status: 'stopped', message: 'Stopped by user.' });
          return;
        }

        // Many recon pipelines intentionally redirect results to files instead
        // of stdout. Read those files back so a successful run shows the actual
        // recon results rather than only "Completed successfully".
        let artifacts: ReconPipelineArtifact[] = [];
        const outputFiles = extractOutputFiles(command);
        if (result.runId && outputFiles.length > 0) {
          patchRun(id, { message: 'Loading generated output files...' });
          for (const file of outputFiles) {
            try {
              const read = await runnerClient.sandboxReadFile(projectId, file);
              if (!read.ok || typeof read.content !== 'string') continue;
              const maxPreviewChars = 8000;
              const trimmed = read.content.trimEnd();
              artifacts.push({
                path: read.path || file,
                preview: read.content.slice(0, maxPreviewChars),
                lineCount: trimmed ? trimmed.split('\n').length : 0,
                truncated: Boolean(read.truncated) || read.content.length > maxPreviewChars,
              });
            } catch {
              // A missing/unreadable artifact should not hide the command result.
            }
          }
        }
        if (!mountedRef.current) return;
        if (runtime.cancelled || controller.signal.aborted) {
          patchRun(id, { status: 'stopped', message: 'Stopped by user.', artifacts });
          return;
        }

        const artifactSuffix = artifacts.length > 0 ? ` · ${artifacts.length} output file(s) loaded` : '';
        const combinedOutput = `${runtime.output}\n${result.stdout || ''}\n${result.stderr || ''}`;
        const warnings = extractWarnings(combinedOutput);
        const warningHint = warnings.length > 0 ? warnings.join(' · ') : undefined;
        if (result.timedOut) {
          patchRun(id, {
            status: 'error',
            message: `Timed out after ${Math.round((result.durationMs || 0) / 1000)}s${artifactSuffix}.`,
            hint:
              artifacts.length > 0
                ? 'The 60-minute safety limit stopped the pipeline; partial results were loaded from the workspace.'
                : 'The 60-minute safety limit stopped the pipeline before it finished.',
            artifacts,
          });
        } else if (result.stopped) {
          patchRun(id, { status: 'stopped', message: 'Stopped by user.', artifacts });
        } else if (result.exitCode === 0) {
          patchRun(id, {
            status: 'success',
            message: `${warnings.length > 0 ? 'Completed with warnings' : 'Completed successfully'} in ${Math.round((result.durationMs || 0) / 1000)}s${artifactSuffix}.`,
            hint: warningHint,
            artifacts,
          });
        } else {
          const missingInput = /no such file|cannot open|cannot stat|not found/i.test(combinedOutput);
          patchRun(id, {
            status: 'error',
            message: `Exited with code ${result.exitCode ?? 'unknown'} (output retained below).`,
            hint: missingInput
              ? 'This step reads files produced by an earlier step. Run the previous pipeline step first.'
              : warningHint,
            artifacts,
          });
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const cancelled = runtime.cancelled || controller.signal.aborted;
        patchRun(id, {
          status: cancelled ? 'stopped' : 'error',
          message: cancelled
            ? 'Stopped by user.'
            : err instanceof Error
              ? err.message
              : 'Recon pipeline execution failed unexpectedly.',
        });
      } finally {
        if (activeRef.current.get(id) === runtime) activeRef.current.delete(id);
      }
    },
    [patchRun]
  );

  const stop = useCallback(
    async (pipelineId?: string): Promise<void> => {
      const projectId = getActiveProjectId();
      const targets: Array<[string, ActivePipelineRuntime | undefined]> = pipelineId
        ? [[pipelineId, activeRef.current.get(pipelineId)]]
        : [...activeRef.current.entries()];
      await Promise.all(
        targets.map(async ([id, runtime]) => {
          if (!runtime) return;
          patchRun(id, { message: 'Stopping recon pipeline...' });
          const runId = runtime.runId;
          if (runId) {
            const signalled = await runnerClient.sandboxSignal(projectId, runId);
            if (!signalled) {
              runtime.cancelled = true;
              runtime.controller.abort();
            }
          } else {
            runtime.cancelled = true;
            runtime.controller.abort();
            patchRun(id, { status: 'stopped', message: 'Stopped before execution.' });
          }
        })
      );
    },
    [patchRun]
  );

  return { runs, run, stop };
}

export type ReconPipelineRunnerController = ReturnType<typeof useReconPipelineRunnerController>;
