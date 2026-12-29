import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runnerClient } from '../services/companion/RunnerClient';
import { executeWorkbenchTool } from '../core/tools/workbenchTools';
import { evaluateIntentGovernance } from '../core/agents/AgentGovernance';
import type { AgentIntent } from '../core/agents/types';

function ndjsonResponse(lines: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Sandbox shell client & agent tools', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('streams NDJSON stdout/stderr/exit events from sandboxExec', async () => {
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-token' });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ndjsonResponse([
        { type: 'started', runId: 'run-1' },
        { type: 'stdout', runId: 'run-1', data: 'hello ' },
        { type: 'stdout', runId: 'run-1', data: 'world' },
        { type: 'stderr', runId: 'run-1', data: 'warn' },
        { type: 'exit', runId: 'run-1', exitCode: 0, durationMs: 42 },
      ])
    );

    const eventTypes: string[] = [];
    let seenRunId = '';
    const res = await runnerClient.sandboxExec('proj-a', 'echo hi', {
      onRunId: (id) => {
        seenRunId = id;
      },
      onEvent: (event) => eventTypes.push(event.type),
    });

    expect(eventTypes).toEqual(['started', 'stdout', 'stdout', 'stderr', 'exit']);
    expect(seenRunId).toBe('run-1');
    expect(res.ok).toBe(true);
    expect(res.status).toBe('ok');
    expect(res.runId).toBe('run-1');
    expect(res.stdout).toBe('hello world');
    expect(res.stderr).toBe('warn');
    expect(res.exitCode).toBe(0);
    expect(res.durationMs).toBe(42);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/sandbox/sessions/proj-a/exec');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');
  });

  it('reports a non-zero exit code without losing output', async () => {
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-token' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ndjsonResponse([
        { type: 'started', runId: 'run-2' },
        { type: 'stdout', runId: 'run-2', data: 'partial' },
        { type: 'stderr', runId: 'run-2', data: 'boom' },
        { type: 'exit', runId: 'run-2', exitCode: 7, durationMs: 11 },
      ])
    );

    const res = await runnerClient.sandboxExec('proj-a', 'false', {});
    expect(res.ok).toBe(false);
    expect(res.status).toBe('ok');
    expect(res.exitCode).toBe(7);
    expect(res.stdout).toBe('partial');
    expect(res.stderr).toBe('boom');
  });

  it('degrades honestly when the companion runner token is absent', async () => {
    const res = await runnerClient.sandboxExec('proj-a', 'ls', {});
    expect(res.ok).toBe(false);
    expect(res.status).toBe('requires_local_runner');

    const toolRes = await executeWorkbenchTool(
      'sandbox_exec',
      { command: 'ls -la' },
      { projectId: 'proj-a' }
    );
    expect(toolRes.executed).toBe(false);
    expect(toolRes.status).toBe('requires_local_runner');
    expect(toolRes.suggestedCommand).toBe('ls -la');
    expect(toolRes.summary).toMatch(/not connected/i);
  });

  it('sandbox_exec tool executes via the runner and records evidence', async () => {
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-token' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ndjsonResponse([
        { type: 'started', runId: 'run-3' },
        { type: 'stdout', runId: 'run-3', data: 'uid=1000(sandbox)' },
        { type: 'exit', runId: 'run-3', exitCode: 0, durationMs: 25 },
      ])
    );

    const res = await executeWorkbenchTool(
      'sandbox_exec',
      { command: 'id' },
      { projectId: 'proj-a' }
    );
    expect(res.executed).toBe(true);
    expect(res.status).toBe('ok');
    expect(res.evidenceHashes?.length).toBe(1);
    expect((res.data as Record<string, unknown>).exitCode).toBe(0);
    expect((res.data as Record<string, unknown>).stdout).toBe('uid=1000(sandbox)');
    expect(res.facts?.[0]).toMatch(/Sandbox ran: id/);
  });

  it('sandbox_exec maps non-zero exit codes to an error tool status', async () => {
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-token' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ndjsonResponse([
        { type: 'started', runId: 'run-4' },
        { type: 'stderr', runId: 'run-4', data: 'not found' },
        { type: 'exit', runId: 'run-4', exitCode: 127, durationMs: 5 },
      ])
    );

    const res = await executeWorkbenchTool(
      'sandbox_exec',
      { command: 'missing-bin' },
      { projectId: 'proj-a' }
    );
    expect(res.executed).toBe(true);
    expect(res.status).toBe('error');
    expect((res.data as Record<string, unknown>).exitCode).toBe(127);
  });

  it('sandbox file tools read, write and list inside the workspace', async () => {
    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-token' });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/api/sandbox/sessions/proj-a/files')) {
        return jsonResponse({ ok: true, path: '/workspace', listing: 'total 4\n-rw-r--r-- notes.txt' });
      }
      if (url.includes('/api/sandbox/sessions/proj-a/file') && method === 'PUT') {
        return jsonResponse({ ok: true, path: '/workspace/notes.txt', bytes: 5 });
      }
      if (url.includes('/api/sandbox/sessions/proj-a/file')) {
        return jsonResponse({ ok: true, path: '/workspace/notes.txt', content: 'hello' });
      }
      return jsonResponse({ ok: false, error: 'unexpected request' }, 404);
    });

    const writeRes = await executeWorkbenchTool(
      'sandbox_write_file',
      { path: 'notes.txt', content: 'hello' },
      { projectId: 'proj-a' }
    );
    expect(writeRes.executed).toBe(true);
    expect(writeRes.status).toBe('ok');
    expect(writeRes.evidenceHashes?.length).toBe(1);

    const readRes = await executeWorkbenchTool(
      'sandbox_read_file',
      { path: 'notes.txt' },
      { projectId: 'proj-a' }
    );
    expect(readRes.executed).toBe(true);
    expect((readRes.data as Record<string, unknown>).content).toBe('hello');

    const listRes = await executeWorkbenchTool(
      'sandbox_list_files',
      { path: '/workspace' },
      { projectId: 'proj-a' }
    );
    expect(listRes.executed).toBe(true);
    expect((listRes.data as Record<string, unknown>).listing).toMatch(/notes\.txt/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects empty sandbox commands in the tool layer', async () => {
    const res = await executeWorkbenchTool('sandbox_exec', { command: '   ' }, { projectId: 'proj-a' });
    expect(res.executed).toBe(false);
    expect(res.status).toBe('error');
    expect(res.summary).toMatch(/non-empty/i);
  });

  it('gates sandbox tool intents behind explicit approval by default', () => {
    const base: AgentIntent = {
      id: 'intent-sandbox-1',
      missionId: 'mission-1',
      goalId: 'goal-1',
      title: 'Run command in sandbox',
      description: 'Execute id inside the isolated sandbox.',
      workerRole: 'recon_worker',
      toolId: 'sandbox_exec',
      params: { command: 'id' },
      priority: 80,
      requiresApproval: false,
      isMutating: false,
      status: 'pending',
      retries: 0,
      maxRetries: 0,
      createdAt: Date.now(),
    };

    const execDecision = evaluateIntentGovernance(base, true, []);
    expect(execDecision.requiresApproval).toBe(true);
    expect(execDecision.autoApprovedByTurbo).toBe(false);

    const writeDecision = evaluateIntentGovernance(
      { ...base, toolId: 'sandbox_write_file' },
      true,
      []
    );
    expect(writeDecision.requiresApproval).toBe(true);
    expect(writeDecision.autoApprovedByTurbo).toBe(false);

    const readDecision = evaluateIntentGovernance(
      { ...base, toolId: 'sandbox_read_file' },
      false,
      []
    );
    expect(readDecision.requiresApproval).toBe(true);

    const readTurbo = evaluateIntentGovernance(
      { ...base, toolId: 'sandbox_list_files' },
      true,
      []
    );
    expect(readTurbo.requiresApproval).toBe(false);
    expect(readTurbo.autoApprovedByTurbo).toBe(true);
  });
});
