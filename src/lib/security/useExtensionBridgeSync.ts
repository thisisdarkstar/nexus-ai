import { useCallback, useEffect, useState } from 'react';
import { runnerClient } from '../../services/companion/RunnerClient';
import { workbenchBridge } from './workbenchBridge';
import { useToast } from '../toast';

export interface ExtensionSyncSummary {
  ok: boolean;
  syncedCount: number;
  summaries: string[];
  error?: string;
}

let pollInFlight = false;

export async function syncExtensionBridgeOnce(): Promise<ExtensionSyncSummary> {
  if (pollInFlight) {
    return { ok: true, syncedCount: 0, summaries: [] };
  }
  pollInFlight = true;
  try {
    const res = await runnerClient.fetchExtensionBridgeQueue(true, 2500);
    if (!res.ok) {
      return { ok: false, syncedCount: 0, summaries: [], error: res.error };
    }
    if (res.items.length === 0) {
      return { ok: true, syncedCount: 0, summaries: [] };
    }

    const { parseSecurityArtifact } = await import('./artifactParsers');
    const summaries: string[] = [];
    for (const item of res.items) {
      const rawText =
        typeof item.rawJson === 'string' && item.rawJson.trim()
          ? item.rawJson
          : JSON.stringify(item.data ?? {});
      const ext = item.kind === 'har' ? 'har' : 'json';
      const parsed = parseSecurityArtifact(rawText, `${item.source || 'extension'}-${item.kind}.${ext}`);
      if (parsed.sourceType !== 'unknown') {
        workbenchBridge.ingestParsedArtifact(parsed, { switchToHttpTab: false });
        summaries.push(parsed.summary);
      }
    }

    return { ok: true, syncedCount: summaries.length, summaries };
  } finally {
    pollInFlight = false;
  }
}

export function useExtensionBridgeSync(enabled = true) {
  const { toast } = useToast();
  const [syncing, setSyncing] = useState(false);
  const [lastSyncCount, setLastSyncCount] = useState(0);

  const pullNow = useCallback(
    async (notifyIfEmpty = false) => {
      setSyncing(true);
      try {
        const res = await syncExtensionBridgeOnce();
        if (res.syncedCount > 0) {
          setLastSyncCount((prev) => prev + res.syncedCount);
          toast('success', `Synced ${res.syncedCount} bundle(s) from BountyChecklist extension.`);
        } else if (notifyIfEmpty) {
          toast(
            res.ok ? 'info' : 'warning',
            res.ok
              ? 'No pending pushes in extension inbox. Click "Push to Nexus AI" inside BountyChecklist first.'
              : res.error || 'Companion Runner offline. Use JSON import or start nexus-runner.'
          );
        }
        return res;
      } finally {
        setSyncing(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!enabled) return;
    if (typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test') return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let offlineStreak = 0;

    const scheduleNext = (delayMs: number) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleNext(15000);
        return;
      }
      const res = await syncExtensionBridgeOnce();
      if (!active) return;
      if (res.syncedCount > 0) {
        offlineStreak = 0;
        setLastSyncCount((prev) => prev + res.syncedCount);
        toast('success', `Synced ${res.syncedCount} push(es) from BountyChecklist extension.`);
        scheduleNext(5000);
      } else if (res.ok) {
        offlineStreak = 0;
        scheduleNext(6000);
      } else {
        offlineStreak = Math.min(offlineStreak + 1, 4);
        scheduleNext(Math.min(30000, 8000 * offlineStreak));
      }
    };

    const onFocusOrVisible = () => {
      if (!active) return;
      if (document.visibilityState === 'visible') {
        offlineStreak = 0;
        scheduleNext(250);
      }
    };

    scheduleNext(1500);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    window.addEventListener('focus', onFocusOrVisible);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.removeEventListener('focus', onFocusOrVisible);
    };
  }, [enabled, toast]);

  return { syncing, lastSyncCount, pullNow };
}
