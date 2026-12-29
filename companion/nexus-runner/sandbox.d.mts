export function normalizeWorkspacePath(
  raw: unknown,
  options?: { allowRoot?: boolean }
): string | null;

export interface SandboxExecEvent {
  type: 'started' | 'stdout' | 'stderr' | 'error' | 'exit';
  runId?: string;
  data?: string;
  error?: string;
  exitCode?: number | null;
  signal?: string;
  durationMs?: number;
  truncated?: boolean;
  timedOut?: boolean;
  stopped?: boolean;
}

export interface SandboxExecOutcome {
  runId: string;
  exitCode: number | null;
  signal?: string;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  timedOut?: boolean;
  stopped?: boolean;
  error?: string;
}

export class SandboxManager {
  static toSessionId(projectId: unknown): string;
  getStatus(): Promise<Record<string, unknown>>;
  ensureDaemonAvailable(options?: {
    autoStart?: boolean;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  launchDockerDaemon(timeoutMs: number): Promise<Record<string, unknown>>;
  async ensureSession(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  exec(options?: {
    sessionId?: string;
    network?: string;
    command?: string;
    cwd?: string;
    timeoutMs?: number;
    env?: Record<string, string>;
    onEvent?: (event: SandboxExecEvent) => void;
  }): { runId: string; done: Promise<SandboxExecOutcome> };
  writeStdin(runId: string, data: string): boolean;
  stopRun(runId: string, signal?: string): boolean;
  deleteSession(projectId: string): Promise<Record<string, unknown>>;
  containerFor(projectId: unknown, network?: unknown): string;
  listFiles(projectId: string, dir?: string): Promise<Record<string, unknown>>;
  readFile(projectId: string, filePath: unknown): Promise<Record<string, unknown>>;
  writeFile(projectId: string, filePath: unknown, content: unknown): Promise<Record<string, unknown>>;
}
