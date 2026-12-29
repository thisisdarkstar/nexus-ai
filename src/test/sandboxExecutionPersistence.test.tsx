import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReconHub from '../components/security/ReconHub';
import DockerSandboxTerminal from '../components/security/DockerSandboxTerminal';
import { SandboxExecutionProvider } from '../lib/sandbox/SandboxExecutionContext';
import { clearPipelineLogs } from '../lib/sandbox/pipelineLogStore';
import { eventBus } from '../core/bus/EventBus';
import { storageManager } from '../core/storage/StorageManager';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { runnerClient } from '../services/companion/RunnerClient';

type ExecOptions = NonNullable<Parameters<typeof runnerClient.sandboxExec>[2]>;
type ExecResult = Awaited<ReturnType<typeof runnerClient.sandboxExec>>;

function mockSession(network: 'none' | 'bridge') {
  vi.spyOn(runnerClient, 'sandboxCreateSession').mockResolvedValue({
    ok: true,
    status: 'ok',
    session: {
      sessionId: 'default',
      container: `nexus-sandbox-default${network === 'bridge' ? '-bridge' : ''}`,
      volume: 'nexus-workspace-default',
      workspace: '/workspace',
      image: 'nexus-sandbox:latest',
      network,
    },
  });
}

describe('Sandbox execution survives workbench navigation', () => {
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
    projectLocalStorage.setItem('nexus_security_recon_target', 'example.com');
  });

  it('does not abort a recon pipeline when Recon Hub unmounts and remounts', async () => {
    mockSession('bridge');
    let aborted = false;
    let resolveExec: ((value: ExecResult) => void) | undefined;
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation((_projectId, _command, options) => {
      options?.onRunId?.('run-navigation-pipeline');
      options?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Promise<ExecResult>((resolve) => {
        resolveExec = resolve;
      });
    });

    const ui = (showRecon: boolean) => (
      <SandboxExecutionProvider>
        {showRecon ? <ReconHub onSendToAI={vi.fn()} /> : <div>Other workbench tab</div>}
      </SandboxExecutionProvider>
    );
    const { rerender } = render(ui(true));
    fireEvent.click(await screen.findByRole('button', { name: /CLI Pipelines/i }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Run 1\. Fast Passive Subdomain Enumeration/i })
    );
    await screen.findByRole('button', { name: /Stop 1\. Fast Passive Subdomain Enumeration/i });

    rerender(ui(false));
    expect(screen.getByText('Other workbench tab')).toBeTruthy();
    expect(aborted).toBe(false);

    rerender(ui(true));
    fireEvent.click(await screen.findByRole('button', { name: /CLI Pipelines/i }));
    expect(
      await screen.findByRole('button', { name: /Stop 1\. Fast Passive Subdomain Enumeration/i })
    ).toBeTruthy();
    expect(aborted).toBe(false);

    await act(async () => {
      resolveExec?.({
        ok: true,
        status: 'ok',
        runId: 'run-navigation-pipeline',
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
      });
    });
    expect(await screen.findByText(/Completed successfully/i)).toBeTruthy();
  });

  it('does not abort a terminal command when the terminal unmounts and remounts', async () => {
    mockSession('none');
    let aborted = false;
    let resolveExec: ((value: ExecResult) => void) | undefined;
    let execOptions: ExecOptions | undefined;
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation((_projectId, _command, options) => {
      execOptions = options;
      options?.onRunId?.('run-navigation-shell');
      options?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Promise<ExecResult>((resolve) => {
        resolveExec = resolve;
      });
    });

    const ui = (showTerminal: boolean) => (
      <SandboxExecutionProvider>
        {showTerminal ? <DockerSandboxTerminal /> : <div>Other workbench tab</div>}
      </SandboxExecutionProvider>
    );
    const { rerender } = render(ui(true));
    const input = screen.getByLabelText(/Sandbox command input/i);
    fireEvent.change(input, { target: { value: 'sleep 600' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await screen.findByRole('button', { name: /Stop sleep 600/i });

    rerender(ui(false));
    expect(screen.getByText('Other workbench tab')).toBeTruthy();
    expect(aborted).toBe(false);

    // Output continues streaming into the app-owned shell while the terminal UI is hidden.
    act(() => {
      execOptions?.onEvent?.({
        type: 'stdout',
        runId: 'run-navigation-shell',
        data: 'still-running\n',
      });
    });

    rerender(ui(true));
    expect(await screen.findByRole('button', { name: /Stop sleep 600/i })).toBeTruthy();
    expect(await screen.findByText(/still-running/)).toBeTruthy();
    expect(aborted).toBe(false);

    await act(async () => {
      resolveExec?.({
        ok: true,
        status: 'ok',
        runId: 'run-navigation-shell',
        stdout: 'still-running\n',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Stop sleep 600/i })).toBeNull();
    });
  });
});
