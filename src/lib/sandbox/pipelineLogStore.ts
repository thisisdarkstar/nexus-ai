export type PipelineLogStatus = 'starting' | 'running' | 'success' | 'error' | 'stopped';

export interface PipelineLogArtifact {
  path: string;
  preview: string;
  lineCount: number;
  truncated: boolean;
}

export interface PipelineLogState {
  pipelineId: string;
  name: string;
  command: string;
  target: string;
  status: PipelineLogStatus;
  message: string;
  hint?: string;
  runId?: string;
  startedAt?: number;
  finishedAt?: number;
  output: string;
  artifacts?: PipelineLogArtifact[];
}

export interface PipelineLogMeta {
  name: string;
  command: string;
  target: string;
}

export interface PipelineLogSnapshot {
  logs: Record<string, PipelineLogState>;
  selectedId: string | null;
}

const MAX_OUTPUT_CHARS = 120_000;

const EMPTY_SNAPSHOT: PipelineLogSnapshot = { logs: {}, selectedId: null };
let snapshot: PipelineLogSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error('[pipelineLogStore] listener failed', err);
    }
  });
}

function appendOutput(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_OUTPUT_CHARS ? next.slice(next.length - MAX_OUTPUT_CHARS) : next;
}

function isLiveStatus(status: PipelineLogStatus): boolean {
  return status === 'starting' || status === 'running';
}

export function getPipelineLogSnapshot(): PipelineLogSnapshot {
  return snapshot;
}

export function getPipelineLogEmptySnapshot(): PipelineLogSnapshot {
  return EMPTY_SNAPSHOT;
}

export function subscribePipelineLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Create or update the live log entry for a pipeline step. The floating
 * terminal subscribes to this store so raw stdout/stderr streams there instead
 * of stretching the pipeline cards.
 */
export function patchPipelineLog(
  id: string,
  meta: PipelineLogMeta,
  patch: Partial<Omit<PipelineLogState, 'pipelineId' | 'name' | 'command' | 'target'>>
): void {
  const previous: PipelineLogState = snapshot.logs[id] ?? {
    pipelineId: id,
    name: meta.name,
    command: meta.command,
    target: meta.target,
    status: 'starting',
    message: '',
    output: '',
  };
  const next: PipelineLogState = {
    ...previous,
    ...meta,
    ...patch,
  };
  if (isLiveStatus(next.status)) {
    next.finishedAt = undefined;
  } else if (!next.finishedAt) {
    next.finishedAt = Date.now();
  }
  const logs = { ...snapshot.logs, [id]: next };
  snapshot = { logs, selectedId: id };
  emit();
}

export function appendPipelineLogOutput(id: string, chunk: string): void {
  if (!chunk) return;
  const previous = snapshot.logs[id];
  if (!previous) return;
  const next: PipelineLogState = {
    ...previous,
    output: appendOutput(previous.output, chunk),
  };
  const logs = { ...snapshot.logs, [id]: next };
  snapshot = { logs, selectedId: id };
  emit();
}

export function selectPipelineLog(id: string | null): void {
  if (snapshot.selectedId === id) return;
  snapshot = { ...snapshot, selectedId: id };
  emit();
}

export function clearPipelineLogs(): void {
  if (Object.keys(snapshot.logs).length === 0 && snapshot.selectedId === null) return;
  snapshot = EMPTY_SNAPSHOT;
  emit();
}
