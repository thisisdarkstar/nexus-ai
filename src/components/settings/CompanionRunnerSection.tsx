import { useEffect, useState } from 'react';
import { Server, Wifi, ShieldCheck, Copy } from 'lucide-react';
import { isLoopbackRunnerUrl, runnerClient } from '../../services/companion/RunnerClient';
import { useToast } from '../../lib/toast';
import styles from '../SettingsModal.module.css';

const BUNDLE_REDACT_PREF_KEY = 'nexus_bundle_redact_secrets';

/**
 * Configures the optional localhost-only `nexus-runner` CLI companion bridge
 * and the default `.nexus` bundle secret-redaction preference (`SEC-07`).
 */
export default function CompanionRunnerSection() {
  const { toast } = useToast();
  const initialCfg = runnerClient.getConfig();
  const [runnerUrl, setRunnerUrl] = useState(initialCfg.baseUrl);
  const [runnerToken, setRunnerToken] = useState(initialCfg.token);
  const [runnerStatus, setRunnerStatus] = useState<string | null>(null);
  const [sandboxStatus, setSandboxStatus] = useState<string | null>(null);
  const [redactBundle, setRedactBundle] = useState(() => {
    try {
      return localStorage.getItem(BUNDLE_REDACT_PREF_KEY) !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    let active = true;
    void runnerClient.ensureAutoConfigured({ refreshIfOffline: true }).then(async (paired) => {
      if (!active || !paired) return;
      const cfg = runnerClient.getConfig();
      const health = await runnerClient.checkHealth(1000);
      if (!active) return;
      setRunnerUrl(cfg.baseUrl);
      setRunnerToken(cfg.token);
      if (health.available) {
        setRunnerStatus(
          `Auto-Connected (v${health.version || '1.1.0'} • ${health.allowedBinaries?.length || 0} bins)`
        );
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveRunner = async () => {
    if (!isLoopbackRunnerUrl(runnerUrl)) {
      toast('error', 'Runner URL must bind strictly to 127.0.0.1 or localhost.');
      return;
    }
    try {
      runnerClient.setConfig({ baseUrl: runnerUrl, token: runnerToken });
      const health = await runnerClient.checkHealth();
      if (health.available) {
        const sandboxNote = health.capabilities?.includes('sandbox-exec') ? ' • Docker sandbox' : '';
        const msg = `Connected (v${health.version || '1.0.0'} • ${health.allowedBinaries?.length || 0} bins${sandboxNote})`;
        setRunnerStatus(msg);
        toast('success', `Companion Runner ${msg}`);
      } else {
        setRunnerStatus(`Offline (${health.reason || 'start companion/nexus-runner/server.mjs'})`);
        toast('info', 'Loopback runner settings saved for session; local server currently offline.');
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to save runner config.');
    }
  };

  const handleCheckSandbox = async () => {
    await runnerClient.ensureAutoConfigured({ refreshIfOffline: true });
    const res = await runnerClient.sandboxStatus();
    if (res.ok && res.available) {
      const msg = `Docker ${res.version || 'ready'} • image ${res.preferredImage || 'nexus-sandbox:latest'} • default network ${res.defaultNetwork || 'none'}`;
      setSandboxStatus(msg);
      toast('success', `Sandbox backend available: ${msg}`);
    } else {
      const msg = res.error || res.reason || 'Docker/Podman daemon unreachable.';
      const autoNote = res.autoStartSupported
        ? ' Start Sandbox will attempt to launch Docker Desktop automatically.'
        : '';
      setSandboxStatus(`Unavailable — ${msg}${autoNote}`);
      toast('info', 'Docker sandbox backend is unavailable on this machine.');
    }
  };

  const handleToggleBundleRedact = (checked: boolean) => {
    setRedactBundle(checked);
    try {
      localStorage.setItem(BUNDLE_REDACT_PREF_KEY, checked ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  };

  const handleCopyExtensionBridgeConfig = async () => {
    await runnerClient.ensureAutoConfigured({ refreshIfOffline: true });
    const cfg = runnerClient.getConfig();
    if (!cfg.token) {
      toast('warning', 'Start Companion Runner or paste Bearer token first before copying extension config.');
      return;
    }
    const payload = JSON.stringify(
      {
        nexusExtensionBridgeUrl: `${cfg.baseUrl}/api/extension-bridge`,
        bearerToken: cfg.token,
      },
      null,
      2
    );
    try {
      await navigator.clipboard.writeText(payload);
      toast('success', 'Copied Companion Extension Bridge URL & Token for BountyChecklist.');
    } catch {
      toast('error', 'Clipboard write failed.');
    }
  };

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>
          <Server size={14} /> Optional Local Companion Runner &amp; Bundle Hygiene
        </h3>
        {runnerStatus && <span className={styles.voiceCount}>{runnerStatus}</span>}
      </div>

      <div className={styles.endpointGrid}>
        <div className={styles.apiField}>
          <label className={styles.apiLabel}>Loopback Runner URL (127.0.0.1 / localhost only)</label>
          <input
            value={runnerUrl}
            onChange={(e) => setRunnerUrl(e.target.value)}
            className={styles.apiInput}
            placeholder="http://127.0.0.1:8787"
          />
        </div>
        <div className={styles.apiField}>
          <label className={styles.apiLabel}>Session Bearer Token (sessionStorage only)</label>
          <input
            type="password"
            value={runnerToken}
            onChange={(e) => setRunnerToken(e.target.value)}
            className={styles.apiInput}
            placeholder="Paste startup token from companion/nexus-runner"
          />
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem', marginTop: '0.65rem' }}>
        <label className={styles.policyToggleRow}>
          <input
            type="checkbox"
            checked={redactBundle}
            onChange={(e) => handleToggleBundleRedact(e.target.checked)}
          />
          <span>
            <ShieldCheck size={13} style={{ display: 'inline', marginRight: '4px' }} />
            Redact Bearer tokens, cookies &amp; API keys on `.bodkin` bundle exports
          </span>
        </label>

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => void handleCopyExtensionBridgeConfig()}
            className={styles.dataBtn}
            title="Copy Runner Extension Bridge URL + Bearer Token for BountyChecklist"
          >
            <Copy size={14} /> Copy Extension Config
          </button>
          <button type="button" onClick={() => void handleSaveRunner()} className={styles.dataBtn}>
            <Wifi size={14} /> Verify &amp; Apply Runner
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem', marginTop: '0.6rem' }}>
        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted, #94a3b8)' }}>
          {sandboxStatus || 'Docker sandbox runs commands in an isolated per-engagement container (read-only rootfs, cap-drop ALL, network off by default).'}
        </span>
        <button type="button" onClick={() => void handleCheckSandbox()} className={styles.dataBtn}>
          <ShieldCheck size={14} /> Check Docker Sandbox
        </button>
      </div>
    </div>
  );
}
