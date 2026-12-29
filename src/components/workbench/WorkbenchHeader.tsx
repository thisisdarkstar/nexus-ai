import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Target,
  Search,
  UploadCloud,
  Sparkles,
  Settings as SettingsIcon,
  Sun,
  Moon,
  FolderKanban,
  Trash2,
  Download,
  FolderUp,
  HardDrive,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import NexusLogo from '../common/NexusLogo';
import type { DiskVaultStatus } from '../../services/persistence/DiskVaultService';
import type { Project, SecurityTab } from '../../types';
import styles from './WorkbenchHeader.module.css';

interface WorkbenchHeaderProps {
  projects: Project[];
  currentProjectId: string;
  onSelectProject: (id: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onDeleteProject: () => void;
  canDeleteProject: boolean;
  onExportProject?: () => void;
  onImportProjectFile?: (file: File) => void;
  diskVaultStatus?: DiskVaultStatus;
  activeTab: SecurityTab;
  onTabChange: (tab: SecurityTab) => void;
  scopeCount: number;
  copilotOpen: boolean;
  onToggleCopilot: () => void;
  onOpenCommandPalette: () => void;
  onOpenIngest: () => void;
  onOpenSettings: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

export default function WorkbenchHeader({
  projects,
  currentProjectId,
  onSelectProject,
  onCreateProject,
  onDeleteProject,
  canDeleteProject,
  onExportProject,
  onImportProjectFile,
  diskVaultStatus,
  activeTab: _activeTab,
  onTabChange,
  scopeCount,
  copilotOpen,
  onToggleCopilot,
  onOpenCommandPalette,
  onOpenIngest,
  onOpenSettings,
  theme,
  onToggleTheme,
}: WorkbenchHeaderProps) {
  const projectOptions = useMemo(() => {
    const opts = projects.map((p) => ({
      value: p.id,
      label: p.name || 'Default Engagement',
    }));
    opts.push({
      value: '__new_project__',
      label: '+ New Engagement...',
    });
    return opts;
  }, [projects]);

  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const projectNameRef = useRef<HTMLInputElement>(null);
  const projectImportInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (creatingProject) projectNameRef.current?.focus();
  }, [creatingProject]);

  const handleProjectChange = (val: string) => {
    if (val === '__new_project__') {
      setNewProjectName('');
      setCreatingProject(true);
    } else {
      onSelectProject(val);
    }
  };

  const submitNewProject = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    setCreatingProject(false);
    await onCreateProject(name);
  };

  return (
    <header className={styles.header}>
      {/* Left: Brand, Engagement Selector, Scope Pill */}
      <div className={styles.leftGroup}>
        <div className={styles.brand} onClick={() => onTabChange('dashboard')} title="Bodkin Security Dashboard">
          <div className={styles.brandIcon}>
            <NexusLogo size={30} variant="badge" title="Bodkin Logo" />
          </div>
          <div className={styles.brandTextGroup}>
            <span className={styles.brandTitle}>BODKIN</span>
            <span className={styles.brandBadge}>SECURITY WORKBENCH</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <FolderKanban size={14} color="#94a3b8" />
          <CustomSelect
            value={currentProjectId}
            onChange={handleProjectChange}
            options={projectOptions}
            style={{ minWidth: 'var(--engagement-select-width, 170px)' }}
            ariaLabel="Active Engagement Target"
          />
          {canDeleteProject && (
            <button
              type="button"
              className={styles.iconBtn}
              onClick={onDeleteProject}
              title="Delete this engagement and all of its data"
              aria-label="Delete current engagement"
            >
              <Trash2 size={13} color="#f87171" />
            </button>
          )}
          {onExportProject && (
            <button
              type="button"
              className={styles.iconBtn}
              onClick={onExportProject}
              title="Export active project (.bodkin bundle)"
              aria-label="Export active project"
            >
              <Download size={13} color="#38bdf8" />
            </button>
          )}
          {onImportProjectFile && (
            <>
              <input
                ref={projectImportInputRef}
                type="file"
                accept=".bodkin,.nexus,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) onImportProjectFile(file);
                }}
              />
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => projectImportInputRef.current?.click()}
                title="Import project bundle or full archive (.bodkin / .nexus / .json)"
                aria-label="Import project"
              >
                <FolderUp size={13} color="#34d399" />
              </button>
            </>
          )}
          {diskVaultStatus && (
            <span
              title={
                diskVaultStatus.state === 'synced'
                  ? `Disk Vault auto-saved (${diskVaultStatus.vaultDir || '~/.nexus-ai/vault'})`
                  : diskVaultStatus.state === 'syncing'
                    ? 'Syncing engagement to disk vault...'
                    : 'Browser-only storage active (start Dev/Runner for disk vault persistence)'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 4px',
              }}
            >
              <HardDrive
                size={13}
                color={
                  diskVaultStatus.state === 'synced'
                    ? '#10b981'
                    : diskVaultStatus.state === 'syncing'
                      ? '#38bdf8'
                      : '#64748b'
                }
              />
            </span>
          )}
        </div>

        <button
          type="button"
          className={styles.scopePill}
          onClick={() => onTabChange('scope')}
          title="Click to view and configure Target Scope Rules"
        >
          <span className={styles.scopeDot} />
          <Target size={12} />
          <span>{scopeCount > 0 ? `${scopeCount} In-Scope` : 'Define Scope'}</span>
        </button>
      </div>

      {/* Center: Quick Search Command Palette Trigger */}
      <div className={styles.centerGroup}>
        <button
          type="button"
          className={styles.commandSearchBtn}
          onClick={onOpenCommandPalette}
          title="Open Command Palette (Ctrl+K / ⌘K)"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Search size={13} />
            <span>Search attack surface, tools, or advisories...</span>
          </div>
          <span className={styles.kbd}>⌘K</span>
        </button>
      </div>

      {/* Right: Ingest, Copilot Toggle, Settings, Theme */}
      <div className={styles.rightGroup}>
        <button
          type="button"
          className={styles.btn}
          onClick={onOpenIngest}
          title="Ingest Scan Artifacts (Burp, HTTPX, Nuclei, Semgrep, SARIF)"
        >
          <UploadCloud size={13} color="#38bdf8" />
          <span>Import Scan</span>
        </button>

        <button
          type="button"
          className={`${styles.btn} ${styles.copilotToggle} ${copilotOpen ? styles.copilotToggleActive : ''}`}
          onClick={onToggleCopilot}
          title="Toggle AI Security Copilot Drawer (Ctrl+J / ⌘J)"
        >
          <Sparkles size={13} />
          <span>AI Copilot</span>
          <span className={styles.kbd} style={{ background: 'var(--inset-20)', color: 'currentColor' }}>
            Ctrl+J
          </span>
        </button>

        <button
          type="button"
          className={styles.iconBtn}
          onClick={onOpenSettings}
          title="System & AI Model Configuration"
          aria-label="Open settings"
        >
          <SettingsIcon size={15} />
        </button>

        <button
          type="button"
          className={styles.iconBtn}
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`}
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>

      {creatingProject && (
        <div className={styles.modalBackdrop} onMouseDown={() => setCreatingProject(false)}>
          <div className={styles.modal} onMouseDown={(e) => e.stopPropagation()}>
            <h3>New Engagement</h3>
            <p>Give this assessment engagement a recognizable name.</p>
            <input
              ref={projectNameRef}
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitNewProject();
                if (e.key === 'Escape') setCreatingProject(false);
              }}
              placeholder="e.g. ACME Corp - Q4 Web App Test"
              aria-label="Engagement name"
            />
            <div className={styles.modalActions}>
              <button type="button" className={styles.btn} onClick={() => setCreatingProject(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.primaryBtn}`}
                disabled={!newProjectName.trim()}
                onClick={() => void submitNewProject()}
              >
                Create Engagement
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
