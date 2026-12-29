import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import ReconHub from '../components/security/ReconHub';
import FloatingDock from '../components/workbench/FloatingDock';
import { eventBus } from '../core/bus/EventBus';
import { clearPipelineLogs } from '../lib/sandbox/pipelineLogStore';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { storageManager } from '../core/storage/StorageManager';
import { runnerClient } from '../services/companion/RunnerClient';
import type { ScopeItem } from '../types';

function scopeItem(target: string, inScope: boolean): ScopeItem {
  return {
    id: `scope-${target}`,
    target,
    type: 'domain',
    inScope,
    techStack: [],
    notes: '',
    status: 'untested',
  };
}

function seedTarget(target: string, inScope: boolean) {
  projectLocalStorage.setItem(
    'nexus_security_scope',
    JSON.stringify([scopeItem(target, inScope)])
  );
  projectLocalStorage.setItem('nexus_security_recon_target', target);
}

function mockBridgeSession() {
  return vi.spyOn(runnerClient, 'sandboxCreateSession').mockResolvedValue({
    ok: true,
    status: 'ok',
    session: {
      sessionId: 'default',
      container: 'nexus-sandbox-default',
      volume: 'nexus-workspace-default',
      workspace: '/workspace',
      image: 'nexus-sandbox:latest',
      network: 'bridge',
    },
  });
}

async function openFirstPipeline() {
  fireEvent.click(screen.getByRole('button', { name: /CLI Pipelines/i }));
  const runButton = await screen.findByRole('button', {
    name: /Run 1\. Fast Passive Subdomain Enumeration/i,
  });
  fireEvent.click(runButton);
}

describe('Recon Hub direct pipeline runner', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    eventBus.clear();
    clearPipelineLogs();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    vi.restoreAllMocks();
    vi.spyOn(storageManager, 'getScope').mockResolvedValue([]);
    vi.spyOn(storageManager, 'saveScope').mockResolvedValue(undefined);
    vi.spyOn(runnerClient, 'ensureAutoConfigured').mockResolvedValue(true);
    vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: false,
      error: 'No artifact in this test.',
    });
  });

  it('blocks execution when the selected target is out of scope', async () => {
    seedTarget('out.example.com', false);
    const createSpy = mockBridgeSession();

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/Blocked by scope policy/i)).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('allows an explicit manual run when no scope rules are configured', async () => {
    projectLocalStorage.setItem('nexus_security_recon_target', 'example.com');
    const createSpy = mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-no-scope',
      stdout: '',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
    });

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/No scope rules configured/i)).toBeTruthy();
    expect(createSpy).toHaveBeenCalledWith(expect.any(String), {
      autoStartDaemon: true,
      network: 'bridge',
    });
  });

  it('requires a target before starting the sandbox', async () => {
    const createSpy = mockBridgeSession();

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/Select a target in Recon Hub/i)).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('runs a pipeline with outbound networking and streams output into the card', async () => {
    seedTarget('*.example.com', true);
    const createSpy = mockBridgeSession();
    const readSpy = vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/subdomains_example.com.txt',
      content: 'a.example.com\nb.example.com\n',
    });
    const execSpy = vi.spyOn(runnerClient, 'sandboxExec').mockImplementation(
      async (_projectId, _command, options) => {
        options?.onRunId?.('run-recon-1');
        options?.onEvent?.({ type: 'stdout', runId: 'run-recon-1', data: 'recon-output\n' });
        options?.onEvent?.({
          type: 'exit',
          runId: 'run-recon-1',
          exitCode: 0,
          durationMs: 25,
          truncated: false,
          timedOut: false,
          stopped: false,
        });
        return {
          ok: true,
          status: 'ok',
          runId: 'run-recon-1',
          stdout: 'recon-output\n',
          stderr: '',
          exitCode: 0,
          durationMs: 25,
        };
      }
    );

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/recon-output/)).toBeTruthy();
    expect(await screen.findByText(/Completed successfully/i)).toBeTruthy();
    expect(await screen.findByText(/a\.example\.com/)).toBeTruthy();
    expect(screen.getByText(/2 lines/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Continue to Step 2/i })).toBeTruthy();
    expect(readSpy).toHaveBeenCalledWith(expect.any(String), 'subdomains_example.com.txt');
    expect(createSpy).toHaveBeenCalledWith(expect.any(String), {
      autoStartDaemon: true,
      network: 'bridge',
    });
    expect(execSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('subfinder -d example.com'),
      expect.objectContaining({ timeoutMs: 3_600_000, network: 'bridge' })
    );
  });

  it('loads nuclei -o findings files as pipeline artifacts', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    const readSpy = vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/nuclei_example.com.jsonl',
      content: '{"template-id":"exposed-panel"}\n',
    });
    vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-nuclei-artifact',
      stdout: '',
      stderr: '',
      exitCode: 0,
      durationMs: 10,
    });

    render(<ReconHub onSendToAI={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /CLI Pipelines/i }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Run 4\. Targeted Nuclei Vulnerability Scan/i })
    );

    expect(await screen.findByText(/Completed successfully/i)).toBeTruthy();
    expect(readSpy).toHaveBeenCalledWith(expect.any(String), 'nuclei_example.com.jsonl');
    expect(await screen.findByText(/exposed-panel/)).toBeTruthy();
  });

  it('surfaces bounded-stage timeouts as warnings while keeping partial artifacts', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/subdomains_example.com.txt',
      content: 'a.example.com\nb.example.com\n',
    });
    const warning = '[warn] subfinder hit the 5m limit - keeping partial results\n';
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation(
      async (_projectId, _command, options) => {
        options?.onRunId?.('run-partial');
        options?.onEvent?.({ type: 'stderr', runId: 'run-partial', data: warning });
        return {
          ok: true,
          status: 'ok',
          runId: 'run-partial',
          stdout: '',
          stderr: warning,
          exitCode: 0,
          durationMs: 300_000,
        };
      }
    );

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/Completed with warnings in 300s/i)).toBeTruthy();
    expect(
      screen.getAllByText(/subfinder hit the 5m limit - keeping partial results/i).length
    ).toBeGreaterThan(0);
    expect(await screen.findByText(/a\.example\.com/)).toBeTruthy();
  });

  it('loads partial artifacts when the overall pipeline safety timeout fires', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/subdomains_example.com.txt',
      content: 'partial.example.com\n',
    });
    vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-safety-timeout',
      stdout: '',
      stderr: '',
      exitCode: null,
      durationMs: 3_600_000,
      timedOut: true,
    });

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/Timed out after 3600s/i)).toBeTruthy();
    expect(
      await screen.findByText(/60-minute safety limit stopped the pipeline; partial results/i)
    ).toBeTruthy();
    expect(await screen.findByText(/partial\.example\.com/)).toBeTruthy();
  });

  it('collapses long output previews behind an expandable panel', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    const content = `${Array.from({ length: 30 }, (_, i) => `host-${i + 1}.example.com`).join('\n')}\n`;
    vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/subdomains_example.com.txt',
      content,
    });
    vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-long-output',
      stdout: '',
      stderr: '',
      exitCode: 0,
      durationMs: 5,
    });

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/host-1\.example\.com/)).toBeTruthy();
    expect(screen.queryByText(/host-12\.example\.com/)).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /Show all 30 lines/i }));
    expect(await screen.findByText(/host-12\.example\.com/)).toBeTruthy();
  });

  it('imports hostnames from a completed pipeline into the Attack Surface', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxReadFile').mockResolvedValue({
      ok: true,
      path: '/workspace/subdomains_example.com.txt',
      content: 'a.example.com\nb.example.com\n',
    });
    vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-import',
      stdout: '',
      stderr: '',
      exitCode: 0,
      durationMs: 5,
    });

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    fireEvent.click(await screen.findByRole('button', { name: /Add 2 to Attack Surface/i }));

    expect(
      await screen.findByText(/Added 2 results from subdomains_example\.com\.txt/i)
    ).toBeTruthy();
    expect(screen.getAllByText(/a\.example\.com/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Add \(2\) to Scope/i)).toBeTruthy();
  });

  it('streams raw pipeline output into the floating terminal and opens the selected log from the card', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation(async (_projectId, _command, options) => {
      options?.onRunId?.('run-terminal-log');
      options?.onEvent?.({
        type: 'stdout',
        runId: 'run-terminal-log',
        data: 'recon-output\nline-two\n',
      });
      return {
        ok: true,
        status: 'ok',
        runId: 'run-terminal-log',
        stdout: 'recon-output\nline-two\n',
        stderr: '',
        exitCode: 0,
        durationMs: 12,
      };
    });

    render(
      <>
        <ReconHub onSendToAI={vi.fn()} />
        <FloatingDock onSendToAI={vi.fn()} />
      </>
    );
    await openFirstPipeline();

    await screen.findByText(/Completed successfully/i);
    // The card keeps only a compact single-line tail preview
    expect(screen.getByText('last')).toBeTruthy();
    expect(screen.getByText('line-two')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /View log/i }));

    const terminal = screen.getByRole('dialog', { name: /Floating sandbox terminal/i });
    const logRegion = await within(terminal).findByRole('region', {
      name: /Recon pipeline log: 1\. Fast Passive Subdomain Enumeration/i,
    });
    expect(logRegion.textContent).toContain('recon-output');
    expect(logRegion.textContent).toContain('line-two');
  });

  it('shows live pipeline status and streams output into an open terminal while running', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    type ExecOptions = NonNullable<Parameters<typeof runnerClient.sandboxExec>[2]>;
    let emitEvent: ExecOptions['onEvent'];
    let resolveExec:
      | ((value: Awaited<ReturnType<typeof runnerClient.sandboxExec>>) => void)
      | undefined;
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation((_projectId, _command, options) => {
      emitEvent = options?.onEvent;
      options?.onRunId?.('run-live-log');
      return new Promise((resolve) => {
        resolveExec = resolve;
      });
    });

    render(
      <>
        <ReconHub onSendToAI={vi.fn()} />
        <FloatingDock onSendToAI={vi.fn()} />
      </>
    );
    await openFirstPipeline();

    expect(await screen.findByText(/Listening for stdout\/stderr/i)).toBeTruthy();
    expect(screen.getByText(/elapsed/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));
    const terminal = screen.getByRole('dialog', { name: /Floating sandbox terminal/i });
    const logRegion = await within(terminal).findByRole('region', {
      name: /Recon pipeline log: 1\. Fast Passive Subdomain Enumeration/i,
    });
    expect(logRegion.textContent).toContain('waiting for output');

    await act(async () => {
      emitEvent?.({
        type: 'stdout',
        runId: 'run-live-log',
        data: 'live-host.example.com\n',
      });
    });
    await waitFor(() => {
      expect(logRegion.textContent).toContain('live-host.example.com');
    });
    // The compact card shows the latest line while the terminal owns the full log
    expect(screen.getByText('live')).toBeTruthy();
    expect(screen.getAllByText('live-host.example.com').length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      resolveExec?.({
        ok: true,
        status: 'ok',
        runId: 'run-live-log',
        stdout: 'live-host.example.com\n',
        stderr: '',
        exitCode: 0,
        durationMs: 20,
      });
    });
    await waitFor(() => {
      expect(logRegion.textContent).toContain('exit 0');
    });
    expect((await screen.findAllByText(/Completed successfully/i)).length).toBeGreaterThanOrEqual(1);
  });

  it('runs multiple pipelines concurrently and stops them individually', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    type ExecOptions = NonNullable<Parameters<typeof runnerClient.sandboxExec>[2]>;
    type ExecResult = Awaited<ReturnType<typeof runnerClient.sandboxExec>>;
    const pending: Array<{
      runId: string;
      options: ExecOptions;
      resolve: (value: ExecResult) => void;
    }> = [];
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation((_projectId, _command, options) => {
      const runId = `run-concurrent-${pending.length + 1}`;
      options?.onRunId?.(runId);
      return new Promise<ExecResult>((resolve) => {
        pending.push({ runId, options: options || {}, resolve });
      });
    });
    const signalSpy = vi.spyOn(runnerClient, 'sandboxSignal').mockResolvedValue(true);

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();
    await waitFor(() => expect(pending).toHaveLength(1));

    // A second pipeline can start while the first is still running.
    const runSecond = await screen.findByRole('button', { name: /Run 2\. Live HTTP Probing/i });
    expect((runSecond as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(runSecond);
    await waitFor(() => expect(pending).toHaveLength(2));

    expect(
      screen.getByRole('button', { name: /Stop 1\. Fast Passive Subdomain Enumeration/i })
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Stop 2\. Live HTTP Probing/i })).toBeTruthy();
    expect(screen.getByText(/2 of 6 steps running/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Stop 2\. Live HTTP Probing/i }));
    await waitFor(() => {
      expect(signalSpy).toHaveBeenCalledWith(expect.any(String), pending[1].runId);
    });

    act(() => {
      pending[1].resolve({
        ok: false,
        status: 'ok',
        runId: pending[1].runId,
        exitCode: null,
        durationMs: 10,
        stopped: true,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Stop 2\. Live HTTP Probing/i })).toBeNull();
    });
    expect(
      screen.getByRole('button', { name: /Stop 1\. Fast Passive Subdomain Enumeration/i })
    ).toBeTruthy();

    act(() => {
      pending[0].resolve({
        ok: true,
        status: 'ok',
        runId: pending[0].runId,
        exitCode: 0,
        durationMs: 15,
      });
    });
    expect(await screen.findByText(/Completed successfully/i)).toBeTruthy();
  });

  it('stops the active pipeline through the runner signal endpoint', async () => {
    seedTarget('*.example.com', true);
    mockBridgeSession();
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation(
      async (_projectId, _command, options) => {
        options?.onRunId?.('run-recon-stop');
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
    );
    const signalSpy = vi.spyOn(runnerClient, 'sandboxSignal').mockResolvedValue(true);

    render(<ReconHub onSendToAI={vi.fn()} />);
    await openFirstPipeline();

    expect(await screen.findByText(/Listening for stdout\/stderr/i)).toBeTruthy();
    expect(screen.getByText(/elapsed/i)).toBeTruthy();

    const stopButton = await screen.findByRole('button', {
      name: /Stop 1\. Fast Passive Subdomain Enumeration/i,
    });
    fireEvent.click(stopButton);

    await waitFor(() => {
      expect(signalSpy).toHaveBeenCalledWith(expect.any(String), 'run-recon-stop');
    });
  });
});
