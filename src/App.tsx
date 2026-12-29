import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { eventBus } from './core/bus/EventBus';
import { deleteEngagement } from './core/storage/ProjectCleanup';
import {
  getActiveProjectId,
  projectLocalStorage,
  setActiveProjectId,
} from './core/storage/projectStorage';
import { storageManager } from './core/storage/StorageManager';
import WorkbenchHeader from './components/workbench/WorkbenchHeader';
import SecurityCanvas from './components/security/SecurityCanvas';
import CopilotDrawer from './components/copilot/CopilotDrawer';
import ConfirmModal from './components/ConfirmModal';
import NoteMapStudio from './components/notemap/NoteMapStudio';
import FloatingDock from './components/workbench/FloatingDock';
import { SandboxExecutionProvider } from './lib/sandbox/SandboxExecutionContext';
import { ToastProvider, useToast } from './lib/toast';
import { useVoice } from './hooks/useVoice';
import { useMediaQuery } from './hooks/useMediaQuery';
import styles from './App.module.css';
import { db } from './lib/db';
import { runStorageMigration } from './core/storage/StorageMigration';
import { readNavSnapshot, updateNavQuery } from './lib/navigation';
import { DEFAULT_OPENAI_BASE_URL } from './lib/constants';
import { adoptLegacyKeys, hydrateApiKeys, sanitizePersistedSettings, saveApiKeys } from './lib/apiKeyStore';
import { DEFAULT_POLICY_CONFIG, executionPolicyGuard } from './core/policy/ExecutionPolicyGuard';
import { providerManager } from './lib/providers/ProviderManager';
import {
  exportEngagementBundle,
  importAnyBackupFile,
} from './lib/security/engagementBundle';
import {
  recoverEngagementsFromDiskVault,
  syncProjectToDiskVault,
  useDiskVaultAutoSync,
  type DiskVaultStatus,
} from './services/persistence/DiskVaultService';
import { isSecurityTab } from './types';
import type {
  Chat,
  Project,
  Settings,
  ProviderStatus,
  VoiceOverlayState,
  ConfirmModalState,
  AvailableModel,
  SecurityTab,
} from './types';

const SettingsModal = lazy(() => import('./components/SettingsModal'));
const QuickAiHud = lazy(() => import('./components/copilot/QuickAiHud'));
const VoiceOverlay = lazy(() => import('./components/VoiceOverlay'));
const CommandPalette = lazy(() => import('./components/CommandPalette'));
const ArtifactIngestModal = lazy(() => import('./components/security/ArtifactIngestModal'));

const DEFAULT_SETTINGS: Settings = {
  provider: 'openai',
  theme: 'dark',
  systemPrompt: '',
  openaiBaseUrl: DEFAULT_OPENAI_BASE_URL,
  openaiApiKey: 'sk-local',
  openaiModel: '',
  temperature: 0.7,
  maxTokens: 4096,
  contextWindow: 16384,
  topP: 0.9,
  topK: 40,
  repeatPenalty: 1.1,
  ttsVoice: '',
  executionPolicy: DEFAULT_POLICY_CONFIG,
};

function getInitialSettings(): Settings {
  const savedSettings = localStorage.getItem('nexus_settings');
  if (savedSettings) {
    try {
      const parsed = JSON.parse(savedSettings) as Record<string, unknown>;
      adoptLegacyKeys(parsed);
      const combined = { ...DEFAULT_SETTINGS, ...parsed } as Settings;
      // Upgrade missing or legacy small contextWindow to 16384 (16K) to prevent 4096 overflows
      if (!combined.contextWindow || combined.contextWindow < 8192) {
        combined.contextWindow = 16384;
      }
      return hydrateApiKeys(combined);
    } catch {
      localStorage.removeItem('nexus_settings');
    }
  }
  return DEFAULT_SETTINGS;
}

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  );
}

function AppContent() {
  const { toast } = useToast();

  const [initialNav] = useState(() => readNavSnapshot());
  const [chats, setChats] = useState<Chat[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProjectId, setCurrentProjectId] = useState(() => {
    if (initialNav.projectId) {
      setActiveProjectId(initialNav.projectId);
      return initialNav.projectId;
    }
    try {
      const saved = localStorage.getItem('nexus_settings');
      if (saved) {
        const parsed = JSON.parse(saved) as { currentProjectId?: unknown };
        if (typeof parsed.currentProjectId === 'string' && parsed.currentProjectId.trim()) {
          setActiveProjectId(parsed.currentProjectId.trim());
          return parsed.currentProjectId.trim();
        }
      }
    } catch {
      // ignore
    }
    setActiveProjectId('default');
    return 'default';
  });
  const [currentChatId, setCurrentChatId] = useState<string | null>(() => initialNav.chatId);

  const selectProject = useCallback((projectId: string, historyMode: 'push' | 'replace' | 'none' = 'push') => {
    setActiveProjectId(projectId);
    setCurrentProjectId(projectId);
    if (historyMode !== 'none') {
      updateNavQuery({ p: projectId, c: null }, historyMode);
    }
  }, []);

  useEffect(() => {
    setActiveProjectId(currentProjectId);
  }, [currentProjectId]);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus>({
    state: 'checking',
    reason: null,
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>(getInitialSettings);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: null,
    variant: 'danger',
  });
  const [availableModels, setAvailableModels] = useState<AvailableModel[]>([]);

  const [voiceOverlay, setVoiceOverlay] = useState<VoiceOverlayState>({
    active: false,
    type: null,
    text: '',
  });

  // Workbench & Copilot Layout State
  const [copilotOpen, setCopilotOpen] = useState<boolean>(() => {
    if (initialNav.copilotOpen !== null) return initialNav.copilotOpen;
    try {
      const saved = localStorage.getItem('nexus_copilot_open');
      if (saved !== null) return saved === 'true';
    } catch {
      // ignore
    }
    return window.innerWidth > 1024;
  });

  const [copilotMaximized, setCopilotMaximized] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('nexus_copilot_maximized');
      return saved === 'true';
    } catch {
      return false;
    }
  });

  // Mount Copilot lazily on first open and keep it mounted across close/reopen & split/fullscreen switches.
  const [hasMountedCopilot, setHasMountedCopilot] = useState<boolean>(copilotOpen);
  if (copilotOpen && !hasMountedCopilot) {
    setHasMountedCopilot(true);
  }

  const [copilotWidthPct, setCopilotWidthPct] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem('nexus_copilot_width_pct') || '');
      if (Number.isFinite(saved) && saved >= 20 && saved <= 50) return saved;
    } catch {
      // ignore
    }
    return 30;
  });

  useEffect(() => {
    try {
      localStorage.setItem('nexus_copilot_width_pct', String(copilotWidthPct));
    } catch {
      // ignore
    }
  }, [copilotWidthPct]);

  const desktopWorkspaceRef = useRef<HTMLDivElement>(null);
  const startSplitResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = desktopWorkspaceRef.current;
    if (!container) return;

    const handleMove = (moveEvent: MouseEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rightPct = ((rect.right - moveEvent.clientX) / rect.width) * 100;
      setCopilotWidthPct(Math.min(50, Math.max(20, rightPct)));
    };

    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  }, []);

  const [quickHudOpen, setQuickHudOpen] = useState(false);
  const [quickHudInitialQuery, setQuickHudInitialQuery] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem('nexus_copilot_maximized', String(copilotMaximized));
    } catch {
      // ignore
    }
  }, [copilotMaximized]);

  useEffect(() => {
    const unsubQuick = eventBus.subscribe('open-quick-hud', (detail) => {
      setQuickHudInitialQuery(detail?.query || '');
      setQuickHudOpen(true);
    });
    return () => unsubQuick();
  }, []);

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [artifactIngestOpen, setArtifactIngestOpen] = useState(false);
  const [pendingCopilotPrompt, setPendingCopilotPrompt] = useState<string | null>(null);
  const [requestedCopilotTab, setRequestedCopilotTab] = useState<'chat' | 'arena' | 'vault' | 'presets' | 'telemetry' | null>(null);
  const [scopeCount, setScopeCount] = useState<number>(1);
  const [activeSecurityTab, setActiveSecurityTab] = useState<SecurityTab>(() => {
    if (initialNav.tab) return initialNav.tab;
    try {
      const saved = localStorage.getItem('nexus_security_active_tab');
      if (isSecurityTab(saved)) return saved;
    } catch {
      // fallback
    }
    return 'dashboard';
  });

  const handleSelectSecurityTab = useCallback((tab: SecurityTab) => {
    setActiveSecurityTab(tab);
    updateNavQuery({ tab }, 'push');
  }, []);

  const handleToggleCopilot = useCallback(() => {
    setCopilotOpen((prev) => {
      const next = !prev;
      updateNavQuery({ copilot: next ? '1' : '0' }, 'push');
      return next;
    });
  }, []);

  const handleSelectChatId = useCallback((id: string | null) => {
    setCurrentChatId(id);
    updateNavQuery({ c: id }, 'push');
  }, []);

  // Normalize initial query params once via replaceState (never pushes a history entry on render).
  const navInitializedRef = useRef(false);
  useEffect(() => {
    if (!navInitializedRef.current) {
      navInitializedRef.current = true;
      updateNavQuery(
        {
          tab: activeSecurityTab,
          p: currentProjectId,
          copilot: copilotOpen ? '1' : '0',
        },
        'replace'
      );
    }
    const onPopState = () => {
      const snap = readNavSnapshot(window.location.search);
      if (snap.tab) setActiveSecurityTab(snap.tab);
      if (snap.projectId) {
        setActiveProjectId(snap.projectId);
        setCurrentProjectId(snap.projectId);
      }
      if (snap.copilotOpen !== null) setCopilotOpen(snap.copilotOpen);
      setCurrentChatId(snap.chatId);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('nexus_security_active_tab', activeSecurityTab);
    } catch (e) {
      console.error(e);
    }
  }, [activeSecurityTab]);

  useEffect(() => {
    try {
      localStorage.setItem('nexus_copilot_open', String(copilotOpen));
    } catch (e) {
      console.error(e);
    }
  }, [copilotOpen]);

  // Scope rules live in both IndexedDB (post-migration/import) and the
  // namespaced localStorage used by ScopeManager. Merge both sources.
  const refreshScopeCount = useCallback(async () => {
    try {
      const [storedScope, legacyScope] = await Promise.all([
        storageManager.getScope(getActiveProjectId()),
        Promise.resolve(projectLocalStorage.getItem('nexus_security_scope')),
      ]);

      const merged = [...storedScope];
      const seen = new Set(merged.map((item) => item.target));
      if (legacyScope) {
        const parsed: unknown = JSON.parse(legacyScope);
        if (Array.isArray(parsed)) {
          parsed.forEach((item) => {
            if (item && typeof item.target === 'string' && !seen.has(item.target)) {
              merged.push(item);
              seen.add(item.target);
            }
          });
        }
      }
      setScopeCount(merged.filter((item) => item.inScope !== false).length);
    } catch {
      setScopeCount(0);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshScopeCount();
    }, 0);
    window.addEventListener('storage', refreshScopeCount);
    const unsubAdded = eventBus.subscribe('scope:added', refreshScopeCount);
    const unsubBridge = eventBus.subscribe('workbench:add-scope', refreshScopeCount);
    const unsubImport = eventBus.subscribe('engagement:imported', refreshScopeCount);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('storage', refreshScopeCount);
      unsubAdded();
      unsubBridge();
      unsubImport();
    };
  }, [refreshScopeCount, activeSecurityTab, currentProjectId]);

  const [securityInitialCode, setSecurityInitialCode] = useState<string | undefined>(undefined);
  const [securityInitialDecoderInput, setSecurityInitialDecoderInput] = useState<string | undefined>(undefined);

  const voice = useVoice();
  const { setPreferredVoice } = voice;
  const isMobile = useMediaQuery('(max-width: 768px)');

  useEffect(() => {
    const unsubscribeSecurity = eventBus.subscribe('open-security', (detail) => {
      if (isSecurityTab(detail?.tab)) {
        setActiveSecurityTab(detail.tab);
        updateNavQuery({ tab: detail.tab }, 'push');
      }
      if (detail?.code) {
        if (detail.tab === 'decoders') {
          setSecurityInitialDecoderInput(detail.code);
        } else {
          setSecurityInitialCode(detail.code);
        }
      }
      if (detail?.input) {
        setSecurityInitialDecoderInput(detail.input);
      }
    });
    const unsubscribeIngest = eventBus.subscribe('open-ingest', () => setArtifactIngestOpen(true));
    const unsubscribeArena = eventBus.subscribe('open-arena', () => {
      setRequestedCopilotTab('arena');
      setCopilotOpen(true);
    });
    return () => {
      unsubscribeSecurity();
      unsubscribeIngest();
      unsubscribeArena();
    };
  }, []);

  // Hand the prompt to the drawer through state instead of a timed window
  // event, so it cannot be dropped while the lazily-mounted drawer starts up.
  const handleSendToAIFromSecurity = (prompt: string) => {
    setPendingCopilotPrompt(prompt);
    setCopilotOpen(true);
  };

  useEffect(() => {
    setPreferredVoice(settings.ttsVoice || '');
  }, [settings.ttsVoice, setPreferredVoice]);

  useEffect(() => {
    async function init() {
      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        void navigator.storage.persist().catch(() => {});
      }

      await db.init();
      runStorageMigration('default').catch(console.error);

      let restoredFromDisk = false;
      if (typeof import.meta !== 'undefined' && import.meta.env?.MODE !== 'test') {
        const recovery = await recoverEngagementsFromDiskVault();
        if (recovery.ok && recovery.recoveredCount > 0) {
          restoredFromDisk = true;
          toast(
            'success',
            `Recovered ${recovery.recoveredCount} engagement(s) from Disk Vault (${recovery.recoveredNames.join(', ')})`
          );
        }
      }

      let savedProjects = await db.getProjects();
      if (savedProjects.length === 0) {
        const defaultProj: Project = {
          id: 'default',
          name: 'Default Engagement',
          createdAt: Date.now(),
        };
        await db.saveProject(defaultProj);
        savedProjects = [defaultProj];
      }
      setProjects(savedProjects);

      const savedChats = await db.getChats();
      setChats(savedChats);

      const savedSettings = localStorage.getItem('nexus_settings');
      if (savedSettings) {
        try {
          const parsed = JSON.parse(savedSettings) as Record<string, unknown>;
          adoptLegacyKeys(parsed);
          setSettings((prev) => hydrateApiKeys({ ...prev, ...parsed } as Settings));
          if (typeof parsed.currentProjectId === 'string' && parsed.currentProjectId.trim()) {
            const exists = savedProjects.some((p) => p.id === parsed.currentProjectId);
            if (exists) {
              setActiveProjectId(parsed.currentProjectId);
              setCurrentProjectId(parsed.currentProjectId);
            }
          }
        } catch {
          localStorage.removeItem('nexus_settings');
        }
      }

      if (restoredFromDisk) {
        void refreshScopeCount();
      }
    }
    init();
  }, [refreshScopeCount, toast]);

  const diskVaultStatus: DiskVaultStatus = useDiskVaultAutoSync(currentProjectId, true);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme || 'dark');
  }, [settings.theme]);

  useEffect(() => {
    executionPolicyGuard.updateConfig(settings.executionPolicy || DEFAULT_POLICY_CONFIG);
  }, [settings.executionPolicy]);

  const {
    provider: providerKind,
    openaiBaseUrl,
    openaiApiKey,
    openaiModel,
    endpoints,
    activeEndpointId,
  } = settings;

  useEffect(() => {
    let active = true;
    async function checkProvider() {
      setProviderStatus({ state: 'checking', reason: null });
      providerManager.updateOpenAISettings({
        ...DEFAULT_SETTINGS,
        provider: providerKind,
        openaiBaseUrl,
        openaiApiKey,
        openaiModel,
        endpoints,
        activeEndpointId,
      });
      providerManager.setProvider(providerKind);
      const provider = providerManager.getProvider();

      if (!provider) {
        if (active) {
          setProviderStatus({ state: 'error', reason: 'Invalid Provider' });
          toast('error', 'No AI provider configured');
        }
        return;
      }
      const status = await provider.checkAvailability();
      if (!active) return;
      if (status.available) {
        setProviderStatus({ state: 'ready', reason: null });
      } else {
        setProviderStatus({ state: 'error', reason: status.reason || null });
        if (providerKind === 'chrome') {
          toast('warning', 'Chrome Built-in AI not detected. Switch to OpenAI/Ollama in Settings (⚙️) or enable Chrome flags.');
        } else {
          toast('error', `Provider unavailable: ${status.reason || 'unknown error'}`);
        }
      }

      const models = await providerManager.fetchAvailableModels();
      if (active && models && models.length > 0) {
        setAvailableModels(models);
      }
    }
    const timer = setTimeout(() => {
      void checkProvider();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    providerKind,
    openaiBaseUrl,
    openaiApiKey,
    openaiModel,
    endpoints,
    activeEndpointId,
    toast,
  ]);

  const saveSettings = (newSettings: Partial<Settings>) => {
    const updated = { ...settings, ...newSettings };
    setSettings(updated);
    saveApiKeys(updated);
    localStorage.setItem(
      'nexus_settings',
      JSON.stringify(sanitizePersistedSettings(updated as unknown as Record<string, unknown>, currentProjectId))
    );
  };

  useEffect(() => {
    if (currentProjectId) {
      try {
        const savedSettings = localStorage.getItem('nexus_settings');
        const parsed = savedSettings ? (JSON.parse(savedSettings) as Record<string, unknown>) : {};
        localStorage.setItem(
          'nexus_settings',
          JSON.stringify(sanitizePersistedSettings(parsed, currentProjectId))
        );
      } catch {
        // ignore
      }
    }
  }, [currentProjectId]);

  const handleNewChat = () => {
    setCurrentChatId(null);
    setCopilotOpen(true);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      if (isCmdOrCtrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setArtifactIngestOpen(true);
      } else if (isCmdOrCtrl && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setQuickHudOpen((prev) => !prev);
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setCopilotOpen((prev) => !prev);
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handleNewChat();
      } else if (e.key === 'Escape') {
        if (quickHudOpen) {
          setQuickHudOpen(false);
          return;
        }
        if (copilotMaximized) {
          setCopilotMaximized(false);
          return;
        }
        if (commandPaletteOpen) setCommandPaletteOpen(false);
        if (artifactIngestOpen) setArtifactIngestOpen(false);
        if (settingsOpen) setSettingsOpen(false);
        if (confirmModal.isOpen) setConfirmModal((c) => ({ ...c, isOpen: false }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, confirmModal.isOpen, commandPaletteOpen, artifactIngestOpen, copilotMaximized, quickHudOpen]);

  const confirmAction = (
    title: string,
    message: string,
    onConfirm: () => Promise<void>,
    variant: 'danger' | 'primary' | 'warning' | 'info' = 'danger'
  ) => {
    setConfirmModal({ isOpen: true, title, message, onConfirm, variant });
  };

  const handleDeleteAll = () => {
    confirmAction(
      'Wipe All Conversations',
      'Are you sure you want to permanently delete all your chats? This action cannot be undone.',
      async () => {
        await db.clearAll();
        setChats([]);
        setCurrentChatId(null);
        toast('success', 'All conversations deleted');
      },
      'danger'
    );
  };

  const requestDeleteChat = (id: string) => {
    confirmAction(
      'Delete Conversation',
      'Are you sure you want to delete this chat history? This cannot be undone.',
      async () => {
        await db.deleteChat(id);
        if (currentChatId === id) setCurrentChatId(null);
        await reloadChats();
        toast('success', 'Conversation deleted');
      },
      'danger'
    );
  };

  const handleCreateProject = async (name: string) => {
    const newProj: Project = { id: Date.now().toString(), name, createdAt: Date.now() };
    await db.saveProject(newProj);
    setProjects(await db.getProjects());
    selectProject(newProj.id);
    setCurrentChatId(null);
    void syncProjectToDiskVault(newProj.id);
    toast('success', `Engagement "${name}" created`);
  };

  const handleExportActiveProject = async () => {
    try {
      const redactSecrets = localStorage.getItem('nexus_bundle_redact_secrets') !== 'false';
      await exportEngagementBundle(currentProjectId, { redactSecrets });
      toast('success', 'Exported active engagement (.bodkin).');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Project export failed.');
    }
  };

  const handleEngagementsRestored = async (primaryProjectId?: string) => {
    const freshProjects = await db.getProjects();
    setProjects(freshProjects);
    await reloadChats();
    if (primaryProjectId && freshProjects.some((p) => p.id === primaryProjectId)) {
      selectProject(primaryProjectId);
      setCurrentChatId(null);
    }
    await refreshScopeCount();
  };

  const handleImportProjectFile = async (file: File) => {
    try {
      const res = await importAnyBackupFile(file);
      await handleEngagementsRestored(res.primaryProjectId);
      void syncProjectToDiskVault(res.primaryProjectId || currentProjectId);
      toast(
        'success',
        `Imported ${res.projectName} (${res.findingsCount} findings, ${res.scopeCount} scope rules).`
      );
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to import project bundle.');
    }
  };

  const requestDeleteProject = () => {
    const project = projects.find((p) => p.id === currentProjectId);
    if (!project || currentProjectId === 'default') return;
    confirmAction(
      'Delete Engagement',
      `Permanently delete "${project.name}" and all of its chats, findings, scope, assets and evidence? This cannot be undone.`,
      async () => {
        await deleteEngagement(currentProjectId);
        setProjects(await db.getProjects());
        selectProject('default');
        setCurrentChatId(null);
        await reloadChats();
        await refreshScopeCount();
        toast('success', `Engagement "${project.name}" deleted`);
      }
    );
  };

  const reloadChats = async () => {
    const savedChats = await db.getChats();
    setChats(savedChats);
  };

  const canvas = (
    <SecurityCanvas
      key={currentProjectId}
      activeTab={activeSecurityTab}
      onTabChange={handleSelectSecurityTab}
      onSendToAI={handleSendToAIFromSecurity}
      initialCode={securityInitialCode}
      initialDecoderInput={securityInitialDecoderInput}
    />
  );

  const activeProjectName =
    projects.find((p) => p.id === currentProjectId)?.name || 'Default Engagement';

  const copilotDrawer = (
    <CopilotDrawer
      currentChatId={currentChatId}
      setCurrentChatId={handleSelectChatId}
      chats={chats}
      currentProjectId={currentProjectId}
      engagementName={activeProjectName}
      providerStatus={providerStatus}
      reloadChats={reloadChats}
      settings={settings}
      onModelChange={(p, m, endpointId) => {
        const updates: Partial<Settings> = {
          provider: p as Settings['provider'],
          openaiModel: m,
        };
        if (endpointId) {
          updates.activeEndpointId = endpointId;
        }
        saveSettings(updates);
      }}
      availableModels={availableModels}
      voice={voice}
      setVoiceOverlay={setVoiceOverlay}
      activeSecurityTab={activeSecurityTab}
      onClose={() => setCopilotOpen(false)}
      onDeleteChat={requestDeleteChat}
      pendingPrompt={pendingCopilotPrompt}
      onPendingPromptConsumed={() => setPendingCopilotPrompt(null)}
      requestedTab={requestedCopilotTab}
      onRequestedTabConsumed={() => setRequestedCopilotTab(null)}
      isMaximized={copilotMaximized}
      onToggleMaximize={() => setCopilotMaximized((prev) => !prev)}
      onSettingsChange={saveSettings}
    />
  );

  return (
    <SandboxExecutionProvider projectId={currentProjectId}>
    <div className={styles.shell}>
      {/* Top Header: Workbench Branding, Engagement Switcher, Scope Badge, ⌘K, Ingest, Copilot & Settings */}
      <WorkbenchHeader
        projects={projects}
        currentProjectId={currentProjectId}
        onSelectProject={(id) => {
          selectProject(id);
          setCurrentChatId(null);
        }}
        onCreateProject={handleCreateProject}
        onDeleteProject={requestDeleteProject}
        canDeleteProject={currentProjectId !== 'default' && projects.length > 1}
        onExportProject={() => void handleExportActiveProject()}
        onImportProjectFile={(file) => void handleImportProjectFile(file)}
        diskVaultStatus={diskVaultStatus}
        activeTab={activeSecurityTab}
        onTabChange={handleSelectSecurityTab}
        scopeCount={scopeCount}
        copilotOpen={copilotOpen}
        onToggleCopilot={handleToggleCopilot}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenIngest={() => setArtifactIngestOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        theme={settings.theme || 'dark'}
        onToggleTheme={() => {
          const next = settings.theme === 'dark' ? 'light' : 'dark';
          saveSettings({ theme: next });
        }}
      />

      {/* Main Area: side-by-side on desktop, bottom-sheet copilot on phones */}
      <main className={styles.main}>
        {isMobile ? (
          <>
            <div className={styles.mobileCanvas}>{canvas}</div>
            {copilotOpen && (
              <>
                <button
                  type="button"
                  className={styles.mobileScrim}
                  onClick={() => setCopilotOpen(false)}
                  aria-label="Close AI copilot"
                />
                <div className={styles.mobileDrawer}>{copilotDrawer}</div>
              </>
            )}
          </>
        ) : (
          <div ref={desktopWorkspaceRef} className={styles.desktopWorkspace}>
            <div
              className={styles.workbenchPane}
              style={{
                display: copilotOpen && copilotMaximized ? 'none' : 'flex',
              }}
            >
              {canvas}
            </div>

            {copilotOpen && !copilotMaximized && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Copilot drawer"
                aria-valuenow={Math.round(copilotWidthPct)}
                aria-valuemin={20}
                aria-valuemax={50}
                tabIndex={0}
                className={styles.splitDivider}
                onMouseDown={startSplitResize}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setCopilotWidthPct((w) => Math.min(50, w + 2));
                  if (e.key === 'ArrowRight') setCopilotWidthPct((w) => Math.max(20, w - 2));
                }}
              />
            )}

            {hasMountedCopilot && (
              <div
                className={copilotMaximized ? styles.focusStudioWrapper : styles.splitCopilotPane}
                style={{
                  display: copilotOpen ? 'flex' : 'none',
                  width: copilotMaximized ? '100%' : `${copilotWidthPct}%`,
                }}
              >
                {copilotDrawer}
              </div>
            )}
          </div>
        )}
      </main>

      {voiceOverlay.active && (
        <Suspense fallback={null}>
          <VoiceOverlay
            isActive={voiceOverlay.active}
            type={voiceOverlay.type}
            text={voiceOverlay.text}
            transcript={voiceOverlay.type === 'stt' ? voice.interimTranscript || voice.transcript : ''}
            onClose={() => {
              if (voice.isListening) voice.stopListening();
              if (voice.isSpeaking) voice.stopSpeaking();
              setVoiceOverlay({ active: false, type: null, text: '' });
            }}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            settings={settings}
            currentProjectId={currentProjectId}
            onSave={saveSettings}
            onClose={() => setSettingsOpen(false)}
            onClearChats={handleDeleteAll}
            reloadChats={reloadChats}
            onEngagementsRestored={handleEngagementsRestored}
            availableVoices={voice.availableVoices}
          />
        </Suspense>
      )}

      {confirmModal.isOpen && (
        <ConfirmModal
          title={confirmModal.title}
          message={confirmModal.message}
          variant={confirmModal.variant || 'danger'}
          onConfirm={async () => {
            try {
              await confirmModal.onConfirm?.();
            } catch (err) {
              console.error('Confirm action failed:', err);
              toast('error', 'Action failed');
            }
            setConfirmModal((c) => ({ ...c, isOpen: false }));
          }}
          onCancel={() => setConfirmModal((c) => ({ ...c, isOpen: false }))}
        />
      )}

      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            isOpen={commandPaletteOpen}
            onClose={() => setCommandPaletteOpen(false)}
            onNewChat={handleNewChat}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenIngest={() => setArtifactIngestOpen(true)}
            onToggleTheme={() => {
              const next = settings.theme === 'dark' ? 'light' : 'dark';
              saveSettings({ theme: next });
            }}
          />
        </Suspense>
      )}

      {artifactIngestOpen && (
        <Suspense fallback={null}>
          <ArtifactIngestModal
            isOpen={artifactIngestOpen}
            onClose={() => setArtifactIngestOpen(false)}
            onSuccess={(summary) => {
              toast('success', `Artifact Ingested: ${summary}`);
            }}
          />
        </Suspense>
      )}

      {quickHudOpen && (
        <Suspense fallback={null}>
          <QuickAiHud
            isOpen={quickHudOpen}
            onClose={() => setQuickHudOpen(false)}
            settings={settings}
            initialQuery={quickHudInitialQuery}
            onOpenFullCopilotWithPrompt={(prompt, initialResponse) => {
              setQuickHudOpen(false);
              const handedOff = initialResponse?.trim()
                ? `${prompt}\n\n[Quick HUD Initial Analysis]:\n${initialResponse.trim()}`
                : prompt;
              setPendingCopilotPrompt(handedOff);
              setCopilotOpen(true);
            }}
          />
        </Suspense>
      )}

      <NoteMapStudio
        projectId={currentProjectId}
        onSendToAI={handleSendToAIFromSecurity}
      />

      {/* Single-icon floating launcher: slides up Notes & Sandbox Terminal */}
      <FloatingDock onSendToAI={handleSendToAIFromSecurity} />
    </div>
    </SandboxExecutionProvider>
  );
}
