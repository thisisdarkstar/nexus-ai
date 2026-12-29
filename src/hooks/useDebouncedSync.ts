import { useEffect, useRef } from 'react';
import { getActiveProjectId, setItemForProject } from '../core/storage/projectStorage';

/**
 * Coalesces rapid IndexedDB replacement syncs behind a trailing delay
 * while flushing any pending snapshot cleanly on unmount, pagehide, or tab hide.
 * Executes synchronously when running under Vitest (`MODE === 'test'`).
 */
export function useDebouncedSync<T>(
  value: T,
  isHydratedRef: { current: boolean },
  syncFn: (latest: T) => void,
  delayMs = 250
): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef<T>(value);
  const syncFnRef = useRef(syncFn);

  useEffect(() => {
    latestRef.current = value;
  }, [value]);

  useEffect(() => {
    syncFnRef.current = syncFn;
  }, [syncFn]);

  useEffect(() => {
    if (!isHydratedRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);

    const effectiveDelay =
      typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test' ? 0 : delayMs;

    if (effectiveDelay <= 0) {
      syncFnRef.current(value);
      return;
    }

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      syncFnRef.current(latestRef.current);
    }, effectiveDelay);
  }, [value, isHydratedRef, delayMs]);

  useEffect(() => {
    const hydratedRef = isHydratedRef;
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        if (hydratedRef.current) {
          syncFnRef.current(latestRef.current);
        }
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, [isHydratedRef]);
}

/**
 * Coalesces expensive synchronous JSON.stringify + localStorage writes behind a
 * trailing delay while capturing the active projectId at edit time and flushing
 * cleanly on unmount, pagehide, or tab hide. Synchronous under Vitest.
 */
export function useDebouncedProjectStorage<T>(
  key: string,
  value: T,
  delayMs = 250
): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ projectId: string; key: string; value: T } | null>(null);

  useEffect(() => {
    const projectId = getActiveProjectId();
    const serializeAndWrite = (targetPid: string, targetKey: string, payload: T) => {
      try {
        const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
        setItemForProject(targetPid, targetKey, serialized);
      } catch (err) {
        console.error(`Failed to persist "${targetKey}" to localStorage:`, err);
      }
    };

    const effectiveDelay =
      typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test' ? 0 : delayMs;

    if (effectiveDelay <= 0) {
      pendingRef.current = null;
      serializeAndWrite(projectId, key, value);
      return;
    }

    pendingRef.current = { projectId, key, value };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) {
        serializeAndWrite(pending.projectId, pending.key, pending.value);
      }
    }, effectiveDelay);
  }, [key, value, delayMs]);

  useEffect(() => {
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (!pending) return;
      try {
        const serialized =
          typeof pending.value === 'string' ? pending.value : JSON.stringify(pending.value);
        setItemForProject(pending.projectId, pending.key, serialized);
      } catch (err) {
        console.error(`Failed to flush "${pending.key}" to localStorage:`, err);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, []);
}
