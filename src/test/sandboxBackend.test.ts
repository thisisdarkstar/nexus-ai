import { describe, it, expect, beforeAll } from 'vitest';
import type { SandboxManager as SandboxManagerType } from '../../companion/nexus-runner/sandbox.mjs';

declare const process: { env: Record<string, string | undefined> };

let normalizeWorkspacePath: typeof import('../../companion/nexus-runner/sandbox.mjs').normalizeWorkspacePath;
let SandboxManager: typeof SandboxManagerType;

beforeAll(async () => {
  // Force the sandbox manager to look for a non-existent docker binary so these
  // unit tests never touch a real Docker daemon.
  process.env.NEXUS_DOCKER_BIN = 'nexus-test-missing-docker-binary-xyz';
  const mod = await import('../../companion/nexus-runner/sandbox.mjs');
  normalizeWorkspacePath = mod.normalizeWorkspacePath;
  SandboxManager = mod.SandboxManager;
});

describe('Nexus Docker sandbox backend', () => {
  it('normalizes workspace paths and blocks traversal outside /workspace', () => {
    expect(normalizeWorkspacePath('a/b.txt')).toBe('/workspace/a/b.txt');
    expect(normalizeWorkspacePath('/workspace/dir/file.txt')).toBe('/workspace/dir/file.txt');
    expect(normalizeWorkspacePath('', { allowRoot: true })).toBe('/workspace');
    expect(normalizeWorkspacePath('')).toBeNull();
    expect(normalizeWorkspacePath('/workspace', { allowRoot: false })).toBeNull();
    expect(normalizeWorkspacePath('/etc/passwd')).toBeNull();
    expect(normalizeWorkspacePath('../../etc/passwd')).toBeNull();
    expect(normalizeWorkspacePath('/workspace/../etc/passwd')).toBeNull();
  });

  it('derives deterministic, sanitized session ids per engagement', () => {
    expect(SandboxManager.toSessionId('My Project/1')).toBe('my-project-1');
    expect(SandboxManager.toSessionId('')).toBe('default');
    expect(SandboxManager.toSessionId(undefined)).toBe('default');
    expect(SandboxManager.toSessionId('---')).toBe('default');
    expect(SandboxManager.toSessionId('a'.repeat(100)).length).toBe(40);
  });

  it('reports the Docker backend as unavailable when the daemon/binary is missing', async () => {
    const manager = new SandboxManager();
    const status = await manager.getStatus();
    expect(status.available).toBe(false);
    expect(status.backend).toBe('docker');
    expect(status.autoStartSupported).toBe(false);
    expect(typeof status.error).toBe('string');

    await expect(manager.ensureSession({ projectId: 'proj-a' })).rejects.toThrow(
      /Docker\/Podman daemon unavailable/i
    );
  });

  it('honors autoStartDaemon: false and fails cleanly when auto-start cannot find the CLI', async () => {
    const manager = new SandboxManager();
    const noAuto = await manager.ensureDaemonAvailable({ autoStart: false });
    expect(noAuto.ok).toBe(false);
    expect(noAuto.started).toBe(false);

    const attempted = await manager.ensureDaemonAvailable({ autoStart: true, timeoutMs: 5000 });
    expect(attempted.ok).toBe(false);
    expect(String(attempted.error)).toMatch(/was not found|ENOENT/i);
  });

  it('rejects empty commands and reports an error event without spawning a container', async () => {
    const manager = new SandboxManager();
    const events: Array<{ type: string; error?: string }> = [];
    const result = manager.exec({
      sessionId: 'proj-a',
      command: '   ',
      onEvent: (event) => events.push({ type: event.type, error: event.error }),
    });
    expect(events[0]?.type).toBe('started');
    expect(events.some((e) => e.type === 'error')).toBe(true);
    const outcome = await result.done;
    expect(outcome.exitCode).toBe(2);
    expect(outcome.error).toMatch(/empty command/i);
  });

  it('rejects file operations that escape the workspace before touching Docker', async () => {
    const manager = new SandboxManager();
    const read = await manager.readFile('proj-a', '/etc/shadow');
    expect(read.ok).toBe(false);
    expect(String(read.error)).toMatch(/\/workspace/);

    const write = await manager.writeFile('proj-a', '../../host-file', 'x');
    expect(write.ok).toBe(false);
    expect(String(write.error)).toMatch(/\/workspace/);

    const list = await manager.listFiles('proj-a', '/');
    expect(list.ok).toBe(false);
    expect(String(list.error)).toMatch(/\/workspace/);
  });

  it('does not keep active runs after an empty-command rejection', async () => {
    const manager = new SandboxManager();
    const run = manager.exec({ sessionId: 'proj-a', command: '' });
    await run.done;
    expect(manager.writeStdin(run.runId, 'data')).toBe(false);
    expect(manager.stopRun(run.runId)).toBe(false);
  });
});
