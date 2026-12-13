import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePyodide } from '../lib/sandbox/usePyodide';

class MockWorker {
  public onmessage: ((e: MessageEvent) => void) | null = null;
  public terminated = false;
  public messages: unknown[] = [];

  postMessage = vi.fn((data: { id: string; type: string }) => {
    this.messages.push(data);
    if (data.type === 'INIT') {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.onmessage?.({ data: { id: 'init', type: 'INIT_SUCCESS' } } as MessageEvent);
        }
      });
    }
  });

  terminate = vi.fn(() => {
    this.terminated = true;
  });
}

describe('usePyodide Worker Hard Termination & Timeout Recovery', () => {
  const originalWorker = globalThis.Worker;
  let createdWorkers: MockWorker[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    createdWorkers = [];
    // @ts-expect-error test mock constructor
    globalThis.Worker = function WorkerStub() {
      const w = new MockWorker();
      createdWorkers.push(w);
      return w;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.Worker = originalWorker;
  });

  it('forcibly calls worker.terminate() and respawns a clean worker when tight loops exceed timeout', async () => {
    const { result } = renderHook(() => usePyodide());
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(createdWorkers).toHaveLength(1);
    const firstWorker = createdWorkers[0];

    let execPromise!: ReturnType<typeof result.current.executeCode>;
    await act(async () => {
      execPromise = result.current.executeCode('while True: pass', 1000);
    });

    await act(async () => {
      vi.advanceTimersByTime(1600);
      await Promise.resolve();
    });

    const execRes = await execPromise;
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(firstWorker.terminate).toHaveBeenCalledTimes(1);
    expect(execRes.status).toBe('error');
    expect(execRes.stderr).toContain('worker forcibly terminated');
    expect(createdWorkers).toHaveLength(2);
    expect(result.current.isExecuting).toBe(false);
  });

  it('immediately terminates worker on operator cancelExecution()', async () => {
    const { result } = renderHook(() => usePyodide());
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    let execPromise!: ReturnType<typeof result.current.executeCode>;
    await act(async () => {
      execPromise = result.current.executeCode('while True: pass', 15000);
    });
    expect(result.current.isExecuting).toBe(true);

    await act(async () => {
      result.current.cancelExecution();
      await vi.runAllTimersAsync();
    });

    const execRes = await execPromise;
    expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(execRes.status).toBe('error');
    expect(execRes.stderr).toContain('aborted by operator');
    expect(createdWorkers).toHaveLength(2);
    expect(result.current.isExecuting).toBe(false);
  });
});
