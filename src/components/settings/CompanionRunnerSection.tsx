import { useEffect, useState } from 'react';
import { Server, Wifi, ShieldCheck } from 'lucide-react';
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
  const [redactBundle, setRedactBundle] = useState(() => {
    try {
      return localStorage.getItem(BUNDLE_REDACT_PREF_KEY) !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    let active = true;
    void runnerClient.ensureAutoConfigured().then(async (paired) => {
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
        const msg = `Connected (v${health.version || '1.0.0'} • ${health.allowedBinaries?.length || 0} bins)`;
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

  const handleToggleBundleRedact = (checked: boolean) => {
    setRedactBundle(checked);
    try {
      localStorage.setItem(BUNDLE_REDACT_PREF_KEY, checked ? 'true' : 'false');
    } catch {
      // ignore storage errors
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
            Redact Bearer tokens, cookies &amp; API keys on `.nexus` bundle exports
          </span>
        </label>

        <button type="button" onClick={() => void handleSaveRunner()} className={styles.dataBtn}>
          <Wifi size={14} /> Verify &amp; Apply Runner
        </button>
      </div>
    </div>
  );
}
