import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  renderHook,
  act,
} from '@testing-library/react';
import DockerSandboxTerminal from '../components/security/DockerSandboxTerminal';
import SandboxTerminal from '../components/security/SandboxTerminal';
import FloatingDock from '../components/workbench/FloatingDock';
import { runnerClient } from '../services/companion/RunnerClient';
import { useSandboxShell } from '../lib/sandbox/SandboxExecutionContext';
import { eventBus } from '../core/bus/EventBus';
import { DEFAULT_PROJECT_ID, setActiveProjectId } from '../core/storage/projectStorage';

describe('Docker sandbox shell UI', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    vi.restoreAllMocks();
  });

  it('renders a console-style shell and reports an honest unavailable state without a runner token', async () => {
    render(<DockerSandboxTerminal />);
    expect(screen.getByText(/Isolated Docker\/Podman Shell/i)).toBeTruthy();
    expect(screen.getByText(/read-only rootfs · cap-drop ALL/i)).toBeTruthy();
    // Prompt is inline inside the console, not a separate form bar with Run button
    expect(screen.getByText(/sandbox@nexus:~\$/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Run$/i })).toBeNull();

    const input = (await screen.findByLabelText(/Sandbox command input/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ls -la' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(
        /Missing companion runner bearer token/i
      );
    });
    // Input is restored when the container cannot be started
    expect(input.value).toBe('ls -la');
  });

  it('keeps the workbench Sandbox tab to browser Quick Script only and opens the floating terminal on demand', () => {
    render(<SandboxTerminal />);

    expect(screen.getByPlaceholderText(/Write Python code/i)).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Pentest Shell/i })).toBeNull();
    expect(screen.queryByText(/Isolated Docker\/Podman Shell/i)).toBeNull();
    expect(screen.queryByLabelText(/Sandbox command input/i)).toBeNull();

    const opens: unknown[] = [];
    const unsubscribe = eventBus.subscribe('terminal:open', (payload) => opens.push(payload));
    try {
      fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));
    } finally {
      unsubscribe();
    }
    expect(opens).toHaveLength(1);
  });

  it('looks like a plain terminal: supports clear/Ctrl+L and a right-click context menu', async () => {
    const execSpy = vi.spyOn(runnerClient, 'sandboxExec');
    render(<DockerSandboxTerminal onSendToAI={vi.fn()} />);

    // No quick-command chips or bottom status bar
    expect(screen.queryByRole('button', { name: /Quick command/i })).toBeNull();
    expect(screen.queryByText(/Quick/i)).toBeNull();

    const input = (await screen.findByLabelText(/Sandbox command input/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'clear' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(input.value).toBe('');
    expect(execSpy).not.toHaveBeenCalled();

    // Right-click opens a terminal context menu
    fireEvent.contextMenu(screen.getByText(/Isolated Docker\/Podman Shell/i));
    const menu = screen.getByRole('menu');
    expect(menu).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Copy output/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Clear terminal/i })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('recalls prior commands with ArrowUp after running one', async () => {
    vi.spyOn(runnerClient, 'ensureAutoConfigured').mockResolvedValue(true);
    vi.spyOn(runnerClient, 'sandboxCreateSession').mockResolvedValue({
      ok: true,
      status: 'ok',
      session: {
        sessionId: 'default',
        container: 'nexus-sandbox-default',
        volume: 'nexus-workspace-default',
        workspace: '/workspace',
        image: 'nexus-sandbox:latest',
        network: 'none',
      },
    });
    const execSpy = vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-history',
      stdout: 'ok\n',
      stderr: '',
      exitCode: 0,
      durationMs: 5,
    });

    render(<DockerSandboxTerminal />);
    const input = (await screen.findByLabelText(/Sandbox command input/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'nmap --version' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith(
        expect.any(String),
        'nmap --version',
        expect.anything()
      );
    });
    await waitFor(() => expect(input.value).toBe(''));

    fireEvent.keyDown(input, { key: 'ArrowUp', code: 'ArrowUp' });
    expect(input.value).toBe('nmap --version');
  });

  it('refreshes companion pairing before starting a sandbox session', async () => {
    const ensureSpy = vi
      .spyOn(runnerClient, 'ensureAutoConfigured')
      .mockResolvedValue(true);
    const createSpy = vi
      .spyOn(runnerClient, 'sandboxCreateSession')
      .mockResolvedValue({
        ok: true,
        status: 'ok',
        session: {
          sessionId: 'default',
          container: 'nexus-sandbox-default',
          volume: 'nexus-workspace-default',
          workspace: '/workspace',
          image: 'nexus-sandbox:latest',
          network: 'none',
        },
      });

    const { result } = renderHook(() => useSandboxShell());
    let session: unknown = null;
    await act(async () => {
      session = await result.current.connect();
    });

    expect(ensureSpy).toHaveBeenCalledWith({ refreshIfOffline: true });
    expect(ensureSpy.mock.invocationCallOrder[0]).toBeLessThan(
      createSpy.mock.invocationCallOrder[0]
    );
    expect(createSpy).toHaveBeenCalledWith(expect.any(String), {
      autoStartDaemon: true,
      network: 'none',
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(session).toMatchObject({ container: 'nexus-sandbox-default' });
    expect(result.current.connection).toBe('ready');
  });

  it('enables bridge networking when Outbound network is toggled before the first command starts the sandbox', async () => {
    vi.spyOn(runnerClient, 'ensureAutoConfigured').mockResolvedValue(true);
    const createSpy = vi
      .spyOn(runnerClient, 'sandboxCreateSession')
      .mockResolvedValue({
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
    const execSpy = vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-bridge',
      stdout: 'ok\n',
      stderr: '',
      exitCode: 0,
      durationMs: 5,
    });

    render(<FloatingDock />);
    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));
    fireEvent.click(screen.getByRole('button', { name: /Outbound network/i }));

    const input = (await screen.findByLabelText(/Sandbox command input/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'curl https://example.com' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(expect.any(String), {
        autoStartDaemon: true,
        network: 'bridge',
      });
    });
    expect(execSpy).toHaveBeenCalledWith(
      expect.any(String),
      'curl https://example.com',
      expect.objectContaining({ network: 'bridge' })
    );
    expect(await screen.findByText(/Docker sandbox ready · .*network: bridge/i)).toBeTruthy();
  });

  it('runs multiple commands concurrently in independent shells and stops them individually', async () => {
    vi.spyOn(runnerClient, 'ensureAutoConfigured').mockResolvedValue(true);
    vi.spyOn(runnerClient, 'sandboxCreateSession').mockResolvedValue({
      ok: true,
      status: 'ok',
      session: {
        sessionId: 'default',
        container: 'nexus-sandbox-default',
        volume: 'nexus-workspace-default',
        workspace: '/workspace',
        image: 'nexus-sandbox:latest',
        network: 'none',
      },
    });
    const writeStdinSpy = vi.spyOn(runnerClient, 'sandboxWriteStdin').mockResolvedValue(true);
    const signalSpy = vi.spyOn(runnerClient, 'sandboxSignal').mockResolvedValue(true);

    type ExecOptions = NonNullable<Parameters<typeof runnerClient.sandboxExec>[2]>;
    type ExecResult = Awaited<ReturnType<typeof runnerClient.sandboxExec>>;
    const pending: Array<{
      command: string;
      runId: string;
      options: ExecOptions;
      resolve: (value: ExecResult) => void;
    }> = [];
    vi.spyOn(runnerClient, 'sandboxExec').mockImplementation((_projectId, command, options) => {
      const runId = `run-concurrent-${pending.length + 1}`;
      options?.onRunId?.(runId);
      return new Promise<ExecResult>((resolve) => {
        pending.push({ command, runId, options: options || {}, resolve });
      });
    });

    render(<DockerSandboxTerminal />);
    const input = (await screen.findByLabelText(/Sandbox command input/i)) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'subfinder -d a.com' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(pending).toHaveLength(1));

    // The prompt stays usable while the first command runs: a second command
    // starts its own independent shell instead of being piped to stdin.
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'nuclei -u https://a.com' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(pending).toHaveLength(2));

    expect(pending[0].command).toBe('subfinder -d a.com');
    expect(pending[1].command).toBe('nuclei -u https://a.com');
    expect(writeStdinSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/subfinder -d a\.com/)).toBeTruthy();
    expect(screen.getByText(/nuclei -u https:\/\/a\.com/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Stop subfinder -d a\.com/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Stop nuclei -u https:\/\/a\.com/i })).toBeTruthy();

    act(() => {
      pending[0].options.onEvent?.({
        type: 'stdout',
        runId: pending[0].runId,
        data: 'a.example.com\n',
      });
      pending[1].options.onEvent?.({
        type: 'stdout',
        runId: pending[1].runId,
        data: 'b.example.com\n',
      });
    });
    expect(await screen.findByText(/a\.example\.com/)).toBeTruthy();
    expect(await screen.findByText(/b\.example\.com/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Stop subfinder -d a\.com/i }));
    await waitFor(() => {
      expect(signalSpy).toHaveBeenCalledWith(expect.any(String), pending[0].runId);
    });

    act(() => {
      pending[0].resolve({
        ok: false,
        status: 'ok',
        runId: pending[0].runId,
        exitCode: null,
        durationMs: 10,
        stopped: true,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Stop subfinder -d a\.com/i })).toBeNull();
    });
    expect(screen.getByRole('button', { name: /Stop nuclei -u https:\/\/a\.com/i })).toBeTruthy();

    act(() => {
      pending[1].resolve({
        ok: true,
        status: 'ok',
        runId: pending[1].runId,
        exitCode: 0,
        durationMs: 20,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Stop nuclei -u https:\/\/a\.com/i })).toBeNull();
    });
    expect(screen.getByText(/\[stopped\]/)).toBeTruthy();
    expect(screen.getByText(/\[exit 0 in 20ms\]/)).toBeTruthy();
  });

  it('gives interactive shell commands a one-hour timeout for long recon scans', async () => {
    const execSpy = vi.spyOn(runnerClient, 'sandboxExec').mockResolvedValue({
      ok: true,
      status: 'ok',
      runId: 'run-long',
      stdout: 'done\n',
      stderr: '',
      exitCode: 0,
      durationMs: 1,
    });

    const { result } = renderHook(() => useSandboxShell());
    await act(async () => {
      await result.current.runCommand('subfinder -d example.com -all -silent');
    });

    expect(execSpy).toHaveBeenCalledWith(
      expect.any(String),
      'subfinder -d example.com -all -silent',
      expect.objectContaining({ timeoutMs: 3_600_000 })
    );
    expect(result.current.isRunning).toBe(false);
  });
});
