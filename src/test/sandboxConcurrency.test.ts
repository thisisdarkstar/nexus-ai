import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

interface FakeContainer {
  Id: string;
  Image: string;
  Config: { Image: string };
  HostConfig: { NetworkMode: string };
  State: { Running: boolean };
  Created: string;
}

interface FakeProcess {
  stdout: { write: (chunk: string) => boolean };
  killed: boolean;
  emit: (event: string, ...args: unknown[]) => boolean;
}

const dockerState = vi.hoisted(() => ({
  containers: new Map<string, FakeContainer>(),
  longRuns: [] as Array<{ args: string[]; proc: FakeProcess; container: string }>,
  removed: [] as string[],
}));

vi.mock('node:child_process', () => {
  class FakeStream {
    private listeners = new Map<string, Array<(chunk: unknown) => void>>();
    setEncoding() {
      return this;
    }
    on(event: string, cb: (chunk: unknown) => void) {
      const list = this.listeners.get(event) || [];
      list.push(cb);
      this.listeners.set(event, list);
      return this;
    }
    write(chunk: string) {
      for (const cb of this.listeners.get('data') || []) cb(chunk);
      return true;
    }
    end() {
      return this;
    }
  }

  class FakeProc {
    stdout = new FakeStream();
    stderr = new FakeStream();
    stdin = new FakeStream();
    killed = false;
    killable = true;
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    on(event: string, cb: (...args: unknown[]) => void) {
      const list = this.listeners.get(event) || [];
      list.push(cb);
      this.listeners.set(event, list);
      return this;
    }
    emit(event: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(event) || []) cb(...args);
      return true;
    }
    kill() {
      if (this.killed) return true;
      this.killed = true;
      queueMicrotask(() => this.emit('close', null));
      return true;
    }
  }

  const spawn = (_bin: string, args: string[] = []) => {
    const proc = new FakeProc();

    const respond = (code: number, out = '', err = '') => {
      queueMicrotask(() => {
        if (out) proc.stdout.write(out);
        if (err) proc.stderr.write(err);
        proc.stdout.end();
        proc.stderr.end();
        proc.emit('close', code, null);
      });
      return proc;
    };

    const cmd = args[0];
    if (cmd === 'version') return respond(0, '27.1.0\n');
    if (cmd === 'image' && args[1] === 'inspect') {
      if (args.includes('--format')) return respond(0, 'sha256:new-image\n');
      return respond(0, '[]\n');
    }
    if (cmd === 'volume') return respond(0, 'volume-id\n');
    if (cmd === 'inspect') {
      const name = args[1];
      const container = dockerState.containers.get(name);
      if (!container) return respond(1, '', `Error: No such object: ${name}\n`);
      return respond(0, JSON.stringify([container]));
    }
    if (cmd === 'start') {
      const container = dockerState.containers.get(args[1]);
      if (!container) return respond(1, '', `Error: No such container: ${args[1]}\n`);
      container.State.Running = true;
      return respond(0, `${container.Id}\n`);
    }
    if (cmd === 'run') {
      if (args.includes('/bin/chown')) return respond(0);
      const nameIdx = args.indexOf('--name');
      const name = nameIdx >= 0 ? args[nameIdx + 1] : `auto-${dockerState.containers.size}`;
      const netIdx = args.indexOf('--network');
      const network = netIdx >= 0 ? args[netIdx + 1] : 'none';
      if (dockerState.containers.has(name)) {
        return respond(
          125,
          '',
          `Error response from daemon: Conflict. The container name "/${name}" is already in use\n`
        );
      }
      const image = args[args.length - 3] || 'nexus-sandbox:latest';
      dockerState.containers.set(name, {
        Id: 'sha256:new-image',
        Image: 'sha256:new-image',
        Config: { Image: image },
        HostConfig: { NetworkMode: network },
        State: { Running: true },
        Created: new Date().toISOString(),
      });
      return respond(0, 'created-container\n');
    }
    if (cmd === 'rm') {
      const name = args[args.length - 1];
      dockerState.removed.push(name);
      if (dockerState.containers.delete(name)) return respond(0, `${name}\n`);
      return respond(1, '', `Error: No such container: ${name}\n`);
    }
    if (cmd === 'exec') {
      if (args.includes('nexus-stop')) return respond(0);
      if (args.includes('nexus-run') || args.includes('-lc')) {
        const container = args[4] || 'unknown';
        dockerState.longRuns.push({ args, proc, container });
        return proc;
      }
      return respond(0);
    }
    return respond(0);
  };

  return { spawn, execFile: spawn };
});

let SandboxManager: typeof import('../../companion/nexus-runner/sandbox.mjs').SandboxManager;

beforeAll(async () => {
  const mod = await import('../../companion/nexus-runner/sandbox.mjs');
  SandboxManager = mod.SandboxManager;
});

beforeEach(() => {
  dockerState.containers.clear();
  dockerState.longRuns.length = 0;
  dockerState.removed.length = 0;
});

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Nexus sandbox concurrent commands and shells', () => {
  it('runs terminal and bridge commands concurrently on separate containers without killing active runs', async () => {
    const manager = new SandboxManager();
    const noneSession = await manager.ensureSession({ projectId: 'proj-x', network: 'none' });
    expect(noneSession.container).toBe('nexus-sandbox-proj-x');
    expect(dockerState.containers.get('nexus-sandbox-proj-x')?.HostConfig.NetworkMode).toBe('none');

    const run1Events: Array<{ type: string; data?: string }> = [];
    const run1 = manager.exec({
      sessionId: 'proj-x',
      network: 'none',
      command: 'subfinder -d example.com -silent',
      onEvent: (event) => run1Events.push({ type: event.type, data: event.data }),
    });
    const run1Proc = dockerState.longRuns[0]?.proc;
    expect(run1Proc).toBeTruthy();
    expect(run1Proc?.killed).toBe(false);

    let run1Settled = false;
    void run1.done.then(() => {
      run1Settled = true;
    });

    const bridgeSession = await manager.ensureSession({ projectId: 'proj-x', network: 'bridge' });
    expect(bridgeSession.container).toBe('nexus-sandbox-proj-x-bridge');
    expect(dockerState.containers.get('nexus-sandbox-proj-x')?.State.Running).toBe(true);
    expect(dockerState.containers.get('nexus-sandbox-proj-x-bridge')?.HostConfig.NetworkMode).toBe(
      'bridge'
    );
    expect(dockerState.removed).not.toContain('nexus-sandbox-proj-x');
    expect(run1Proc?.killed).toBe(false);

    const run2Events: Array<{ type: string; data?: string }> = [];
    const run2 = manager.exec({
      sessionId: 'proj-x',
      network: 'bridge',
      command: 'nuclei -u https://example.com',
      onEvent: (event) => run2Events.push({ type: event.type, data: event.data }),
    });
    const run2Proc = dockerState.longRuns[1]?.proc;
    expect(run2.runId).not.toBe(run1.runId);
    expect(dockerState.longRuns[1]?.container).toBe('nexus-sandbox-proj-x-bridge');
    expect(run1Proc?.killed).toBe(false);
    expect(run2Proc?.killed).toBe(false);

    // The first command keeps streaming after the second independent shell starts.
    run1Proc?.stdout.write('a.example.com\n');
    await flush();
    expect(run1Events.some((event) => event.type === 'stdout' && event.data?.includes('a.example.com'))).toBe(true);
    expect(run1Settled).toBe(false);

    // Stopping the second shell leaves the first one running.
    expect(manager.stopRun(run2.runId)).toBe(true);
    const outcome2 = await run2.done;
    expect(outcome2.stopped).toBe(true);
    expect(run1Proc?.killed).toBe(false);
    expect(run1Settled).toBe(false);

    run1Proc?.stdout.write('b.example.com\n');
    await flush();
    expect(run1Events.some((event) => event.type === 'stdout' && event.data?.includes('b.example.com'))).toBe(true);

    expect(manager.stopRun(run1.runId)).toBe(true);
    const outcome1 = await run1.done;
    expect(outcome1.stopped).toBe(true);
    expect(run2Events.some((event) => event.type === 'started')).toBe(true);
  });

  it('defers replacing an outdated container until active commands finish', async () => {
    const manager = new SandboxManager();
    await manager.ensureSession({ projectId: 'proj-upgrade', network: 'none' });
    const container = dockerState.containers.get('nexus-sandbox-proj-upgrade');
    expect(container).toBeTruthy();
    if (container) container.Image = 'sha256:old-image';

    const run = manager.exec({
      sessionId: 'proj-upgrade',
      network: 'none',
      command: 'long-recon-scan',
    });
    const proc = dockerState.longRuns[0]?.proc;
    expect(proc).toBeTruthy();

    const ensureWhileRunning = await manager.ensureSession({
      projectId: 'proj-upgrade',
      network: 'none',
    });
    expect(ensureWhileRunning.created).toBe(false);
    expect(ensureWhileRunning.upgradeDeferred).toBe(true);
    expect(dockerState.removed).not.toContain('nexus-sandbox-proj-upgrade');
    expect(proc?.killed).toBe(false);
    expect(dockerState.containers.get('nexus-sandbox-proj-upgrade')?.Image).toBe('sha256:old-image');

    proc?.emit('close', 0, null);
    const outcome = await run.done;
    expect(outcome.exitCode).toBe(0);

    const upgraded = await manager.ensureSession({ projectId: 'proj-upgrade', network: 'none' });
    expect(upgraded.created).toBe(true);
    expect(dockerState.removed).toContain('nexus-sandbox-proj-upgrade');
    expect(dockerState.containers.get('nexus-sandbox-proj-upgrade')?.Image).toBe('sha256:new-image');
  });

  it('uses a separate container instead of replacing a legacy network-mismatched container with live work', async () => {
    const manager = new SandboxManager();
    await manager.ensureSession({ projectId: 'proj-legacy', network: 'none' });
    const canonical = dockerState.containers.get('nexus-sandbox-proj-legacy');
    expect(canonical).toBeTruthy();
    if (canonical) canonical.HostConfig.NetworkMode = 'bridge';

    const run = manager.exec({
      sessionId: 'proj-legacy',
      network: 'none',
      command: 'sleep 600',
    });
    const proc = dockerState.longRuns[0]?.proc;
    expect(proc).toBeTruthy();

    const isolated = await manager.ensureSession({ projectId: 'proj-legacy', network: 'none' });
    expect(isolated.container).toBe('nexus-sandbox-proj-legacy-alt');
    expect(isolated.created).toBe(true);
    expect(dockerState.containers.get('nexus-sandbox-proj-legacy-alt')?.HostConfig.NetworkMode).toBe(
      'none'
    );
    expect(dockerState.removed).not.toContain('nexus-sandbox-proj-legacy');
    expect(proc?.killed).toBe(false);
    expect(manager.stopRun(run.runId)).toBe(true);
    await run.done;
  });

  it('removes every network container for the engagement on deleteSession', async () => {
    const manager = new SandboxManager();
    await manager.ensureSession({ projectId: 'proj-del', network: 'none' });
    await manager.ensureSession({ projectId: 'proj-del', network: 'bridge' });
    expect(dockerState.containers.has('nexus-sandbox-proj-del')).toBe(true);
    expect(dockerState.containers.has('nexus-sandbox-proj-del-bridge')).toBe(true);

    const result = await manager.deleteSession('proj-del');
    expect(result.ok).toBe(true);
    expect(result.removed).toBe(true);
    expect(dockerState.containers.has('nexus-sandbox-proj-del')).toBe(false);
    expect(dockerState.containers.has('nexus-sandbox-proj-del-bridge')).toBe(false);
  });

  it('reuses a cached session immediately without re-inspecting Docker when preferCached is true', async () => {
    const manager = new SandboxManager();
    const initial = await manager.ensureSession({ projectId: 'proj-fast', network: 'bridge' });
    expect(initial.created).toBe(true);

    // Mutating the container behind the cache simulates avoiding slow preflight checks.
    const cachedHit = await manager.ensureSession({
      projectId: 'proj-fast',
      network: 'bridge',
      preferCached: true,
    });
    expect(cachedHit.cached).toBe(true);
    expect(cachedHit.container).toBe(initial.container);
  });
});
