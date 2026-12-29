import { useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  FolderArchive,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  exportAllEngagementsArchive,
  exportEngagementBundle,
  importAnyBackupFile,
} from '../../lib/security/engagementBundle';
import {
  recoverEngagementsFromDiskVault,
  subscribeDiskVaultStatus,
  syncAllProjectsToDiskVault,
  type DiskVaultStatus,
} from '../../services/persistence/DiskVaultService';
import { useToast } from '../../lib/toast';
import styles from '../SettingsModal.module.css';

interface DataPersistenceSectionProps {
  currentProjectId?: string;
  onClearChats: () => void;
  reloadChats?: () => void;
  onEngagementsRestored?: (primaryProjectId?: string) => void | Promise<void>;
}

export default function DataPersistenceSection({
  currentProjectId = 'default',
  onClearChats,
  reloadChats,
  onEngagementsRestored,
}: DataPersistenceSectionProps) {
  const { toast } = useToast();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [vaultStatus, setVaultStatus] = useState<DiskVaultStatus>({ state: 'unknown' });
  const [browserPersisted, setBrowserPersisted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeDiskVaultStatus(setVaultStatus), []);

  useEffect(() => {
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
      void navigator.storage
        .persisted()
        .then((persisted) => {
          if (active) setBrowserPersisted(persisted);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  const readRedactPref = () => {
    try {
      return localStorage.getItem('nexus_bundle_redact_secrets') !== 'false';
    } catch {
      return true;
    }
  };

  const handleRequestDurableBrowserStorage = async () => {
    if (!navigator.storage?.persist) {
      toast('info', 'Browser does not expose StorageManager.persist() here.');
      return;
    }
    try {
      const granted = await navigator.storage.persist();
      setBrowserPersisted(granted);
      toast(
        granted ? 'success' : 'info',
        granted
          ? 'Browser marked Bodkin IndexedDB storage as persistent.'
          : 'Browser deferred persistent quota (keep Companion Disk Vault enabled as your durable disk backup).'
      );
    } catch {
      toast('error', 'Failed to request durable browser storage.');
    }
  };

  const handleExportActiveProject = async () => {
    setBusy(true);
    try {
      await exportEngagementBundle(currentProjectId, { redactSecrets: readRedactPref() });
      toast('success', 'Exported active engagement (.bodkin bundle).');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Project export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportAllProjects = async () => {
    setBusy(true);
    try {
      const archive = await exportAllEngagementsArchive({ redactSecrets: readRedactPref() });
      toast('success', `Exported full archive (${archive.engagements.length} engagement(s)).`);
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Archive export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const res = await importAnyBackupFile(file);
      if (reloadChats) reloadChats();
      if (onEngagementsRestored) {
        await onEngagementsRestored(res.primaryProjectId);
      }
      void syncAllProjectsToDiskVault();
      toast(
        'success',
        `Imported ${res.projectName} (${res.findingsCount} findings, ${res.scopeCount} scope rules, ${res.chatsCount} chats).`
      );
    } catch (err) {
      toast('error', 'Import failed: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDiskVault = async () => {
    setBusy(true);
    try {
      const res = await syncAllProjectsToDiskVault();
      if (res.ok) {
        toast(
          'success',
          `Synced ${res.syncedCount} engagement(s) to ${res.vaultDir || '~/.nexus-ai/vault'}.`
        );
      } else {
        toast(
          'warning',
          res.error || 'Companion Runner offline. Run npm run dev or companion/nexus-runner to enable disk persistence.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreDiskVault = async () => {
    setBusy(true);
    try {
      const res = await recoverEngagementsFromDiskVault({ forceRestoreExisting: true });
      if (!res.ok) {
        toast('warning', res.error || 'Companion Disk Vault is offline.');
        return;
      }
      if (res.recoveredCount === 0) {
        toast('info', `Disk vault (${res.vaultDir || '~/.nexus-ai/vault'}) has no saved engagements yet.`);
        return;
      }
      if (reloadChats) reloadChats();
      if (onEngagementsRestored) {
        await onEngagementsRestored();
      }
      toast(
        'success',
        `Restored ${res.recoveredCount} engagement(s) from disk: ${res.recoveredNames.join(', ')}`
      );
    } finally {
      setBusy(false);
    }
  };

  const diskBadgeText =
    vaultStatus.state === 'synced'
      ? `Synced (${vaultStatus.vaultDir || '~/.nexus-ai/vault'})`
      : vaultStatus.state === 'syncing'
        ? 'Syncing to disk...'
        : vaultStatus.state === 'offline'
          ? 'Offline (Browser-only until Dev/Runner starts)'
          : 'Checking Disk Vault...';

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>
          <Database size={14} /> Project Persistence, Disk Vault &amp; Backups
        </h3>
        <span className={styles.voiceCount}>{diskBadgeText}</span>
      </div>

      {/* Durable Storage + Disk Vault Row */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.45rem',
          marginBottom: '0.65rem',
          padding: '0.55rem 0.65rem',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.45)',
          border: '1px solid rgba(148, 163, 184, 0.14)',
          fontSize: '0.74rem',
          color: '#cbd5e1',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <HardDrive size={13} color={vaultStatus.state === 'synced' ? '#10b981' : '#fbbf24'} />
            <strong>Disk Vault Auto-Save:</strong>{' '}
            {vaultStatus.vaultDir || '~/.nexus-ai/vault'} (survives cache clears &amp; port/browser changes)
          </span>
          <div style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSyncDiskVault()}
              className={styles.dataBtn}
            >
              <RefreshCw size={13} /> Sync All to Disk
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRestoreDiskVault()}
              className={styles.dataBtn}
            >
              <Upload size={13} /> Restore from Disk
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <ShieldCheck size={13} color={browserPersisted ? '#10b981' : '#94a3b8'} />
            Browser Durable Storage:{' '}
            <strong>
              {browserPersisted === true
                ? 'Granted (Eviction Protected)'
                : browserPersisted === false
                  ? 'Best-Effort (Not Persistent)'
                  : 'Checking...'}
            </strong>
          </span>
          {browserPersisted !== true && (
            <button
              type="button"
              onClick={() => void handleRequestDurableBrowserStorage()}
              className={styles.dataBtn}
            >
              Request Durable Storage
            </button>
          )}
        </div>
      </div>

      {/* Project Import / Export Buttons */}
      <div className={styles.dataActions}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleExportActiveProject()}
          className={styles.dataBtn}
          title="Export active engagement (scope, findings, report, checklists, HTTP history, notes & chats)"
        >
          <Download size={15} /> Export Active Project (.bodkin)
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleExportAllProjects()}
          className={styles.dataBtn}
          title="Export every engagement and all chats into one portable archive"
        >
          <FolderArchive size={15} /> Export All Projects (.json)
        </button>

        <input
          type="file"
          ref={importInputRef}
          onChange={(e) => void handleImportFile(e)}
          accept=".bodkin,.nexus,.json"
          style={{ display: 'none' }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => importInputRef.current?.click()}
          className={styles.dataBtn}
          title="Import a .bodkin / .nexus project file, full multi-project archive, or legacy backup"
        >
          <Upload size={15} /> Import Project / Archive
        </button>
      </div>

      <button onClick={onClearChats} className={styles.wipeBtn}>
        Wipe All Conversations
      </button>
    </div>
  );
}
