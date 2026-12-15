import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Sparkles,
  X,
  History,
  Plus,
  Trash2,
  Download,
  Maximize2,
  Minimize2,
  MessageSquare,
  FolderArchive,
  Zap,
  Activity,
  ShieldAlert,
  Terminal,
  FileCheck,
  FileText,
  Swords,
  PanelLeftClose,
  PanelLeft,
} from 'lucide-react';
import { Virtuoso } from 'react-virtuoso';
import TelemetryPanel from './TelemetryPanel';
import VaultPanel from './VaultPanel';
import PresetsPanel from './PresetsPanel';
import { CopilotFocusSidebar, CopilotHistoryFlyout } from './CopilotFocusSidebar';
import CopilotInputDock from './CopilotInputDock';
import NexusLogo from '../common/NexusLogo';
import { useChatEngine } from '../../hooks/useChatEngine';
import MessageItem from '../chat/MessageItem';
import AttachModal from '../chat/AttachModal';
import SkeletonBubble from '../chat/SkeletonBubble';
import CustomSelect, { SelectOption } from '../common/CustomSelect';
import { vaultStore } from '../../lib/rag/vaultStore';
import { providerManager } from '../../lib/providers/ProviderManager';
import { eventBus } from '../../core/bus/EventBus';
import { securityFocusStore } from '../../lib/security/securityFocusStore';
import {
  buildCopilotWorkflowPrompt,
  securityContextBuilder,
  type CopilotWorkflowKind,
} from '../../lib/security/SecurityContextBuilder';
import ModelArena from './ModelArena';
import type {
  Chat,
  Settings,
  AvailableModel,
  ProviderStatus,
  VoiceHook,
  VoiceOverlayState,
  SecurityTab,
} from '../../types';
import { SECURITY_TAB_META } from '../../lib/security/tabRegistry';
import { getQuickPromptContext } from '../../lib/security/aiContextRegistry';
import styles from './CopilotDrawer.module.css';

export type CopilotTab = 'chat' | 'arena' | 'vault' | 'presets' | 'telemetry';

const COPILOT_TABS: Array<{
  id: CopilotTab;
  label: string;
  icon: React.ComponentType<{ size?: number }>;
  title?: string;
}> = [
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'arena', label: 'Arena', icon: Swords, title: 'Dual-Model Comparison Arena' },
    { id: 'vault', label: 'Vault', icon: FolderArchive },
    { id: 'presets', label: 'Presets', icon: Zap },
    { id: 'telemetry', label: 'Telemetry', icon: Activity },
  ];

export interface SecurityPersonaPreset {
  id: string;
  name: string;
  icon: React.ComponentType<{ size?: number; color?: string; className?: string }>;
  color: string;
  description: string;
  systemPrompt: string;
  samplePrompt: string;
}

export const SECURITY_PERSONA_PRESETS: SecurityPersonaPreset[] = [
  {
    id: 'web_appsec',
    name: 'Web AppSec Specialist',
    icon: ShieldAlert,
    color: '#38bdf8',
    description: 'Expert in OWASP Top 10, IDOR, SSRF, injection vectors, and broken access controls.',
    systemPrompt: 'You are an elite application security engineer. Analyze HTTP requests, API schemas, and vulnerabilities with deep rigor. Provide realistic attack vectors, curl PoCs, and actionable remediation guidance adhering to OWASP WSTG.',
    samplePrompt: 'Review my target scope and suggest a methodical testing checklist for broken object level authorization (BOLA) and injection vectors.',
  },
  {
    id: 'exploit_dev',
    name: 'Exploit & PoC Crafter',
    icon: Terminal,
    color: '#f59e0b',
    description: 'Specializes in crafting weaponized Nuclei templates, Python exploit scripts, and filter bypasses.',
    systemPrompt: 'You are a senior red-team exploit developer and vulnerability researcher. Help debug and craft robust, accurate exploit PoCs, Nuclei v3 YAML templates, and custom payloads with safe verification safeguards.',
    samplePrompt: 'I need a custom Nuclei v3 template with precise DSL matchers and extractors for detecting an unauthenticated administrative endpoint.',
  },
  {
    id: 'soc_detection',
    name: 'SOC & Detection Engineer',
    icon: Activity,
    color: '#10b981',
    description: 'Generates high-fidelity Sigma, YARA, Snort, and SIEM correlation rules for threat telemetry.',
    systemPrompt: 'You are a principal threat detection engineer. Translate threat intelligence, CVEs, and adversary attack paths into robust Sigma, YARA, and SIEM detection rules with zero false positives.',
    samplePrompt: 'Draft a production-grade Sigma detection rule for detecting web exploit command injection attempts in web access logs.',
  },
  {
    id: 'compliance_audit',
    name: 'Compliance & Audit Reviewer',
    icon: FileCheck,
    color: '#818cf8',
    description: 'Evaluates CVSS v3.1 vector scores, risk ratings, and maps findings to NIST SP 800-53 & ISO 27001.',
    systemPrompt: 'You are an accredited cybersecurity auditor and compliance assessor. Guide CVSS v3.1 base scoring, calculate temporal metrics, and map findings to security control frameworks (NIST SP 800-53, ISO 27001, SOC 2).',
    samplePrompt: 'Help me calculate an accurate CVSS v3.1 vector string and score for an unauthenticated server-side request forgery (SSRF).',
  },
  {
    id: 'executive_report',
    name: 'Executive Report Writer',
    icon: FileText,
    color: '#ec4899',
    description: 'Translates technical vulnerabilities into polished executive risk summaries for leadership.',
    systemPrompt: 'You are an executive security advisor and technical writer. Translate complex technical vulnerabilities, exploit chains, and findings into clear, impactful executive summaries and remediation roadmaps for CISOs and board members.',
    samplePrompt: 'Draft an executive briefing summarizing critical engagement risks, potential business impact, and a 30-day prioritized remediation roadmap.',
  },
];

interface CopilotDrawerProps {
  currentChatId: string | null;
  setCurrentChatId: (id: string | null) => void;
  chats: Chat[];
  currentProjectId: string;
  engagementName?: string;
  providerStatus: ProviderStatus;
  reloadChats: () => Promise<void>;
  settings: Settings;
  onModelChange: (provider: string, model: string, endpointId?: string) => void;
  onSettingsChange?: (newSettings: Partial<Settings>) => void;
  availableModels: AvailableModel[];
  voice: VoiceHook;
  setVoiceOverlay: (overlay: VoiceOverlayState) => void;
  activeSecurityTab: SecurityTab;
  onClose: () => void;
  onDeleteChat?: (id: string) => void;
  pendingPrompt?: string | null;
  onPendingPromptConsumed?: () => void;
  requestedTab?: 'chat' | 'arena' | 'vault' | 'presets' | 'telemetry' | null;
  onRequestedTabConsumed?: () => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
}

const TAB_SUGGESTIONS: Record<SecurityTab, string[]> = {
  dashboard: ['Summarize overall engagement risk posture', 'Identify highest priority remediation items'],
  reports: ['Draft an executive summary for this engagement', 'Review CVSS scoring for the top finding'],
  scope: ['Suggest a test plan for in-scope assets', 'Find scope gaps and blind spots'],
  checklists: ['Explain verification steps for OWASP WSTG-INPV-01', 'Generate test cases for API authentication checks'],
  http_studio: ['Review this request for BOLA and injection risks', 'Propose security header improvements'],
  api_studio: ['Find broken authorization in this API contract', 'Map endpoints to OWASP API Top 10 risks'],
  payloads: ['Suggest safe payload variations for this target', 'Explain when each reverse shell technique works'],
  decoders: ['Identify the encoding on this artifact', 'Analyze JWT claims and signature weaknesses'],
  graph: ['Suggest realistic multi-stage attack paths', 'Prioritize nodes by blast radius'],
  recon: ['Generate advanced dork queries for this domain', 'Recommend an enumeration pipeline'],
  workflow: ['Review this pipeline for missing verification steps', 'Suggest a safer execution order'],
  nuclei: ['Improve matchers in this Nuclei template', 'Suggest extractors for this response pattern'],
  sandbox: ['Debug this Python security script', 'Add error handling to this PoC'],
  auditor: ['Find CWE vulnerabilities in this code', 'Propose a secure diff patch'],
  remediation: ['Check this patch for completeness', 'Suggest regression tests for this fix'],
  knowledge_base: ['Explain attack vectors for this weakness', 'List defensive controls for my stack'],
  threat_studio: ['Draft a Sigma detection rule for web exploit attempts', 'Model STRIDE threats for a payment gateway'],
};


export default function CopilotDrawer({
  currentChatId,
  setCurrentChatId,
  chats,
  currentProjectId,
  engagementName,
  providerStatus,
  reloadChats,
  settings,
  onModelChange,
  onSettingsChange,
  availableModels,
  voice,
  setVoiceOverlay,
  activeSecurityTab,
  onClose,
  onDeleteChat,
  pendingPrompt,
  onPendingPromptConsumed,
  requestedTab,
  onRequestedTabConsumed,
  isMaximized = false,
  onToggleMaximize,
}: CopilotDrawerProps) {
  const [activeCopilotTab, setActiveCopilotTab] = useState<CopilotTab>(() => {
    try {
      const saved = localStorage.getItem('nexus_copilot_active_tab');
      if (
        saved === 'chat' ||
        saved === 'arena' ||
        saved === 'vault' ||
        saved === 'presets' ||
        saved === 'telemetry'
      ) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'chat';
  });
  const [visitedTabs, setVisitedTabs] = useState<Set<CopilotTab>>(
    () => new Set<CopilotTab>(['chat', activeCopilotTab])
  );
  const [focusSidebarOpen, setFocusSidebarOpen] = useState(true);

  const selectCopilotTab = useCallback((tab: CopilotTab) => {
    setActiveCopilotTab(tab);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('nexus_copilot_active_tab', activeCopilotTab);
    } catch {
      // ignore storage errors
    }
  }, [activeCopilotTab]);

  const [contextEnabled, setContextEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nexus_copilot_context_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  const [contextTelemetry, setContextTelemetry] = useState({
    scopeCount: 0,
    verifiedCount: 0,
    unverifiedCount: 0,
    focusLabel: '',
  });

  useEffect(() => {
    try {
      localStorage.setItem('nexus_copilot_context_enabled', String(contextEnabled));
    } catch {
      // ignore
    }
  }, [contextEnabled]);

  useEffect(() => {
    if (!requestedTab) return;
    const timer = setTimeout(() => {
      selectCopilotTab(requestedTab);
      onRequestedTabConsumed?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [requestedTab, onRequestedTabConsumed, selectCopilotTab]);

  useEffect(() => {
    return eventBus.subscribe('open-arena', () => selectCopilotTab('arena'));
  }, [selectCopilotTab]);

  useEffect(() => {
    let active = true;
    const refreshTelemetry = async () => {
      try {
        const snap = await securityContextBuilder.collectSnapshot({
          projectId: currentProjectId,
          engagementName,
          activeTab: activeSecurityTab,
        });
        if (!active) return;
        setContextTelemetry({
          scopeCount: snap.scopeIn.length,
          verifiedCount: snap.counts.verified,
          unverifiedCount: snap.counts.unverified,
          focusLabel: snap.activeFocus?.itemLabel || '',
        });
      } catch {
        // ignore telemetry refresh errors
      }
    };
    void refreshTelemetry();
    const unsubs = [
      eventBus.subscribe('finding:added', () => void refreshTelemetry()),
      eventBus.subscribe('finding:updated', () => void refreshTelemetry()),
      eventBus.subscribe('finding:deleted', () => void refreshTelemetry()),
      eventBus.subscribe('scope:added', () => void refreshTelemetry()),
      eventBus.subscribe('scope:deleted', () => void refreshTelemetry()),
      eventBus.subscribe('workbench:add-finding', () => void refreshTelemetry()),
      eventBus.subscribe('workbench:add-scope', () => void refreshTelemetry()),
      eventBus.subscribe('checklist:updated', () => void refreshTelemetry()),
      eventBus.subscribe('engagement:imported', () => void refreshTelemetry()),
      securityFocusStore.subscribe(() => void refreshTelemetry()),
    ];
    return () => {
      active = false;
      unsubs.forEach((u) => u());
    };
  }, [currentProjectId, engagementName, activeSecurityTab]);

  useEffect(() => {
    vaultStore.reloadForProject();
  }, [currentProjectId]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [attachModalOpen, setAttachModalOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [modelDetails, setModelDetails] = useState<{
    format?: string;
    family?: string;
    parameterSize?: string;
    quantization?: string;
    sizeBytes?: number;
    capabilities?: string[];
  } | null>(null);

  useEffect(() => {
    let isMounted = true;
    async function loadModelDetails() {
      if (settings.provider !== 'openai' || !settings.openaiModel) {
        setModelDetails(null);
        return;
      }
      const openai = providerManager.getOpenAIProvider();
      const activeEp = openai?.getEndpointById(settings.activeEndpointId);
      const details = await openai?.fetchOllamaModelDetails(activeEp, settings.openaiModel);
      if (isMounted) {
        setModelDetails(details ?? null);
      }
    }
    void loadModelDetails();
    return () => {
      isMounted = false;
    };
  }, [settings.provider, settings.openaiModel, settings.openaiBaseUrl, settings.activeEndpointId]);

  const {
    messages,
    setMessages,
    input,
    setInput,
    isGenerating,
    copiedIndex,
    isSttActive,
    speakingMessageIndex,
    chatSystemPrompt,
    setChatSystemPrompt,
    hasQueuedPrompt,
    queuedPromptDisplay,
    handleSend,
    handleStop,
    handleRegenerate,
    handleEditMessage,
    handleCopy,
    handleExportChat,
    handleSttToggle,
    handleSpeakMessage,
    handleSwitchBranch,
    cancelQueue,
  } = useChatEngine({
    currentChatId,
    setCurrentChatId,
    currentProjectId,
    engagementName,
    activeSecurityTab,
    includeEngagementContext: contextEnabled,
    settings,
    reloadChats,
    voice,
    setVoiceOverlay,
    onModelChange,
  });

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  // Consume a prompt handed over by the workbench. State-based handoff avoids
  // the old timed CustomEvent, which could be lost while this drawer mounted.
  // Instead of directly sending the message, load it into the input textarea and focus it
  // so the researcher can inspect, add details, or customize the prompt before sending.
  const consumedPromptRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingPrompt) {
      consumedPromptRef.current = null;
      return;
    }
    if (consumedPromptRef.current === pendingPrompt) return;
    consumedPromptRef.current = pendingPrompt;
    onPendingPromptConsumed?.();
    setInput((prev) => (prev.trim() ? `${prev.trim()}\n\n${pendingPrompt}` : pendingPrompt));
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = textareaRef.current.value.length;
        textareaRef.current.selectionEnd = textareaRef.current.value.length;
      }
    });
  }, [pendingPrompt, onPendingPromptConsumed, setInput]);

  // Project chats
  const projectChats = useMemo(
    () => chats.filter((c) => (c.workspaceId || 'default') === currentProjectId),
    [chats, currentProjectId]
  );

  const threadOptions = useMemo(() => {
    const opts: SelectOption<string>[] = projectChats.map((c) => ({
      value: c.id,
      label: c.title || 'Untitled Thread',
      onAction: onDeleteChat ? (id: string) => onDeleteChat(id) : undefined,
      actionTitle: 'Delete Thread',
    }));
    opts.unshift({
      value: '__new_chat__',
      label: '+ New Research Thread',
    });
    return opts;
  }, [projectChats, onDeleteChat]);

  const handleThreadSelect = (val: string) => {
    if (val === '__new_chat__') {
      setCurrentChatId(null);
    } else {
      setCurrentChatId(val);
    }
    setHistoryOpen(false);
  };

  const filteredHistoryChats = useMemo(() => {
    if (!historySearch.trim()) return projectChats;
    const q = historySearch.toLowerCase();
    return projectChats.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.messages?.some((m) => m.content?.toLowerCase().includes(q))
    );
  }, [projectChats, historySearch]);

  const meta = SECURITY_TAB_META[activeSecurityTab];
  const activeMeta = {
    name: meta.name,
    icon: meta.icon,
    suggestions: TAB_SUGGESTIONS[activeSecurityTab],
  };
  const ActiveTabIcon = activeMeta.icon;

  const handleQuickChipClick = (suggestion: string) => {
    const prompt = getQuickPromptContext(activeSecurityTab, suggestion);
    setInput((prev) => (prev.trim() ? `${prev.trim()}\n\n${prompt}` : prompt));
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = textareaRef.current.value.length;
        textareaRef.current.selectionEnd = textareaRef.current.value.length;
      }
    });
  };

  const handleRunWorkflow = async (kind: CopilotWorkflowKind) => {
    const snap = await securityContextBuilder.collectSnapshot({
      projectId: currentProjectId,
      engagementName,
      activeTab: activeSecurityTab,
    });
    const prompt = buildCopilotWorkflowPrompt(kind, snap);
    setActiveCopilotTab('chat');
    setInput((prev) => (prev.trim() ? `${prev.trim()}\n\n${prompt}` : prompt));
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = textareaRef.current.value.length;
        textareaRef.current.selectionEnd = textareaRef.current.value.length;
      }
    });
  };

  const handleSendMessage = (textToSend?: string) => {
    const text = (textToSend !== undefined ? textToSend : input).trim();
    if (!text) return;
    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    handleSend(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter') {
      if (!e.shiftKey && !e.ctrlKey) {
        e.preventDefault();
        if (input.trim()) {
          handleSendMessage(input);
        }
      }
    }
  };

  // Drag and drop support
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragging(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const fileExt = file.name.split('.').pop();
      setInput(
        (prev) => prev + `\n\n\`\`\`${fileExt}\n// ${file.name}\n${event.target?.result}\n\`\`\`\n`
      );
    };
    reader.readAsText(file);
  };

  const estimatedTokens = useMemo(() => {
    let chars = (chatSystemPrompt || settings.systemPrompt || '').length;
    for (const m of messages) {
      chars += (m.content || '').length;
    }
    chars += input.length;
    return Math.max(1, Math.round(chars / 3.8));
  }, [messages, chatSystemPrompt, settings.systemPrompt, input]);

  const contextLimit = settings.contextWindow || 16384;
  const contextPercent = Math.min(100, Math.round((estimatedTokens / contextLimit) * 100));

  const handleActivatePreset = (preset: SecurityPersonaPreset) => {
    setChatSystemPrompt(preset.systemPrompt);
    setInput(preset.samplePrompt);
    selectCopilotTab('chat');
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const renderTabButtons = (buttonClassName: string, activeClassName: string) =>
    COPILOT_TABS.map(({ id, label, icon: TabIcon, title: tabTitle }) => (
      <button
        key={id}
        type="button"
        className={`${buttonClassName} ${activeCopilotTab === id ? activeClassName : ''}`}
        onClick={() => selectCopilotTab(id)}
        title={tabTitle}
      >
        <TabIcon size={13} />
        <span>{label}</span>
      </button>
    ));

  return (
    <div
      className={`${styles.copilotContainer} ${isMaximized ? styles.maximized : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className={styles.dropOverlay}>
          <div>Drop file to analyze in Copilot</div>
        </div>
      )}

      {/* Full Screen Focus Studio Left Sidebar for Research Threads */}
      {isMaximized && focusSidebarOpen && (
        <CopilotFocusSidebar
          projectChatsCount={projectChats.length}
          filteredHistoryChats={filteredHistoryChats}
          currentChatId={currentChatId}
          historySearch={historySearch}
          onHistorySearchChange={setHistorySearch}
          onSelectChat={(chatId) => {
            setCurrentChatId(chatId);
            selectCopilotTab('chat');
          }}
          onDeleteChat={onDeleteChat}
        />
      )}

      <div className={styles.focusMainArea}>
        {/* Header: Single clean unified bar in Focus Mode, compact drawer bar in Split View */}
        {isMaximized ? (
          <div className={styles.focusHeader}>
            <div className={styles.focusHeaderLeft}>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setFocusSidebarOpen((prev) => !prev)}
                title={focusSidebarOpen ? 'Hide Threads Sidebar' : 'Show Threads Sidebar'}
                aria-label={focusSidebarOpen ? 'Hide Threads Sidebar' : 'Show Threads Sidebar'}
              >
                {focusSidebarOpen ? <PanelLeftClose size={15} /> : <PanelLeft size={15} />}
              </button>

              <div className={styles.copilotBadge}>
                <Sparkles size={14} className={styles.copilotBadgeIcon} />
                <span>Copilot Focus</span>
              </div>

              <span className={styles.contextPill}>
                <ActiveTabIcon size={12} />
                <span>{activeMeta.name}</span>
              </span>

              <button
                type="button"
                className={styles.chip}
                onClick={() => setContextEnabled((prev) => !prev)}
                title="Toggle live engagement context injection (scope, findings, checklist, and active module focus)"
              >
                <ShieldAlert size={11} color={contextEnabled ? '#10b981' : '#64748b'} />
                <span>
                  Ctx: {contextEnabled ? 'ON' : 'OFF'} · {contextTelemetry.scopeCount}S /{' '}
                  {contextTelemetry.verifiedCount}V+{contextTelemetry.unverifiedCount}U
                </span>
              </button>
            </div>

            <div className={styles.focusTabGroup} role="tablist" aria-label="Copilot workspaces">
              {renderTabButtons(styles.focusTabBtn, styles.focusTabActive)}
            </div>

            <div className={styles.actionsGroup}>
              {!focusSidebarOpen && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => {
                    setCurrentChatId(null);
                    setActiveCopilotTab('chat');
                  }}
                  title="Start New Research Thread"
                >
                  <Plus size={14} />
                </button>
              )}

              {messages.length > 0 && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={handleExportChat}
                  title="Export Conversation as Markdown"
                >
                  <Download size={14} />
                </button>
              )}

              {currentChatId && onDeleteChat && (
                <button
                  type="button"
                  className={`${styles.iconBtn} ${styles.deleteHeaderBtn}`}
                  onClick={() => onDeleteChat(currentChatId)}
                  title="Delete Conversation Thread"
                  aria-label="Delete Conversation Thread"
                >
                  <Trash2 size={14} />
                </button>
              )}

              {onToggleMaximize && (
                <button
                  type="button"
                  className={`${styles.iconBtn} ${styles.iconBtnActive}`}
                  onClick={onToggleMaximize}
                  title="Restore Split View (Esc)"
                  aria-label="Restore Split View"
                >
                  <Minimize2 size={14} />
                </button>
              )}

              <button
                type="button"
                className={styles.iconBtn}
                onClick={onClose}
                title="Collapse AI Copilot Drawer (Ctrl+J / ⌘J)"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Compact Split-View Drawer Header */}
            <div className={styles.header}>
              <div className={styles.brandGroup}>
                <div className={styles.copilotBadge}>
                  <Sparkles size={14} className={styles.copilotBadgeIcon} />
                  <span>Copilot</span>
                </div>

                <div className={styles.threadSelectWrapper}>
                  <CustomSelect
                    value={currentChatId || '__new_chat__'}
                    onChange={handleThreadSelect}
                    options={threadOptions}
                    style={{ fontSize: '0.74rem', padding: '0.2rem 0.45rem', minWidth: 0, width: '100%' }}
                    ariaLabel="Select Thread"
                  />
                </div>
              </div>

              <div className={styles.actionsGroup}>
                <button
                  type="button"
                  className={`${styles.iconBtn} ${historyOpen ? styles.iconBtnActive : ''}`}
                  onClick={() => setHistoryOpen(!historyOpen)}
                  title="Thread History & Past Inquiries"
                >
                  <History size={14} />
                </button>

                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => setCurrentChatId(null)}
                  title="Start New Research Thread"
                >
                  <Plus size={14} />
                </button>

                {messages.length > 0 && (
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={handleExportChat}
                    title="Export Conversation as Markdown"
                  >
                    <Download size={14} />
                  </button>
                )}

                {currentChatId && onDeleteChat && (
                  <button
                    type="button"
                    className={`${styles.iconBtn} ${styles.deleteHeaderBtn}`}
                    onClick={() => onDeleteChat(currentChatId)}
                    title="Delete Conversation Thread"
                    aria-label="Delete Conversation Thread"
                  >
                    <Trash2 size={14} />
                  </button>
                )}

                {onToggleMaximize && (
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={onToggleMaximize}
                    title="Expand to Focus Studio (Full Screen)"
                    aria-label="Expand to Focus Studio"
                  >
                    <Maximize2 size={14} />
                  </button>
                )}

                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={onClose}
                  title="Collapse AI Copilot Drawer (Ctrl+J / ⌘J)"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* History Drawer Flyout (Split View) */}
            {historyOpen && (
              <CopilotHistoryFlyout
                projectChatsCount={projectChats.length}
                filteredHistoryChats={filteredHistoryChats}
                currentChatId={currentChatId}
                historySearch={historySearch}
                onHistorySearchChange={setHistorySearch}
                onSelectChat={(chatId) => setCurrentChatId(chatId)}
                onDeleteChat={onDeleteChat}
                onClose={() => setHistoryOpen(false)}
              />
            )}

            {/* Sub-Tab Navigation Bar (Split View) */}
            <div className={styles.subTabBar}>{renderTabButtons(styles.subTabBtn, styles.subTabActive)}</div>
          </>
        )}

        <div
          className={styles.tabPane}
          style={{ display: activeCopilotTab === 'chat' ? 'flex' : 'none' }}
          aria-hidden={activeCopilotTab !== 'chat'}
        >
          {/* Compact Security Context Bar (Split Drawer View only - Focus Mode keeps this clean in FocusBar + bottom chips) */}
          {!isMaximized && (
            <div className={styles.contextBar}>
              <div className={styles.contextBarInner}>
                <div className={styles.contextHeader}>
                  <span
                    className={styles.contextPill}
                    title={`Active Module: ${activeMeta.name}${contextTelemetry.focusLabel ? ` · ${contextTelemetry.focusLabel}` : ''}`}
                  >
                    <ActiveTabIcon size={11} />
                    <span className={styles.contextPillText}>
                      {activeMeta.name}
                      {contextTelemetry.focusLabel ? ` · ${contextTelemetry.focusLabel}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={styles.contextToggleChip}
                    onClick={() => setContextEnabled((prev) => !prev)}
                    title={`Engagement Context Injection ${contextEnabled ? 'Enabled' : 'Disabled'} (${contextTelemetry.scopeCount} Scope, ${contextTelemetry.verifiedCount} Verified, ${contextTelemetry.unverifiedCount} Unverified)`}
                  >
                    <span>
                      Ctx {contextEnabled ? 'ON' : 'OFF'} · {contextTelemetry.scopeCount}S/
                      {contextTelemetry.verifiedCount}V+{contextTelemetry.unverifiedCount}U
                    </span>
                  </button>
                </div>

                {messages.length > 0 && (
                  <div className={styles.quickChips}>
                    {activeMeta.suggestions.map((sug, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={styles.chip}
                        onClick={() => handleQuickChipClick(sug)}
                        title={sug}
                      >
                        <Sparkles size={10} color="#38bdf8" />
                        <span>{sug}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      className={styles.chip}
                      onClick={() => void handleRunWorkflow('correlate_findings')}
                      title="Correlate findings & attack chains across persisted assets"
                    >
                      <span>Correlate</span>
                    </button>
                    <button
                      type="button"
                      className={styles.chip}
                      onClick={() => void handleRunWorkflow('coverage_gaps')}
                      title="Identify missing OWASP & scope test coverage"
                    >
                      <span>Coverage Gaps</span>
                    </button>
                    <button
                      type="button"
                      className={styles.chip}
                      onClick={() => void handleRunWorkflow('executive_summary')}
                      title="Generate grounded Executive Summary distinguishing verified vs unverified findings"
                    >
                      <span>Exec Summary</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Messages Stream */}
          <div className={styles.messagesContainer}>
            {messages.length === 0 ? (
              <div className={styles.welcomeState}>
                <div className={styles.welcomeIconWrapper}>
                  <NexusLogo size={22} variant="mark" title="Nexus Security Copilot" />
                </div>
                <div>
                  <h3 className={styles.welcomeTitle}>Nexus Security Copilot</h3>
                  <p className={styles.welcomeDesc}>
                    Context-aware triage, scope verification, PoC crafting, and safe remediation.
                  </p>
                </div>

                <div className={styles.welcomeSuggestions}>
                  {activeMeta.suggestions.slice(0, 2).map((sug, i) => (
                    <button
                      key={i}
                      type="button"
                      className={styles.suggestionCard}
                      onClick={() => handleQuickChipClick(sug)}
                    >
                      <Sparkles size={12} color="#10b981" />
                      <span>{sug}</span>
                    </button>
                  ))}
                </div>

                <div className={styles.welcomeWorkflowPills}>
                  <button
                    type="button"
                    className={styles.workflowMiniPill}
                    onClick={() => void handleRunWorkflow('explain_selected_finding')}
                    title="Root Cause Selected Finding"
                  >
                    <ShieldAlert size={11} color="#38bdf8" />
                    <span>Root Cause Finding</span>
                  </button>
                  <button
                    type="button"
                    className={styles.workflowMiniPill}
                    onClick={() => void handleRunWorkflow('analyze_http_exchange')}
                    title="Audit Active HTTP Request"
                  >
                    <Terminal size={11} color="#f59e0b" />
                    <span>Audit HTTP</span>
                  </button>
                  <button
                    type="button"
                    className={styles.workflowMiniPill}
                    onClick={() => void handleRunWorkflow('coverage_gaps')}
                    title="Find Missing OWASP Coverage"
                  >
                    <FileCheck size={11} color="#a855f7" />
                    <span>OWASP Gaps</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className={styles.srOnly} role="status" aria-live="polite">
                  {isGenerating ? 'AI is generating a response' : ''}
                </div>
                <Virtuoso
                  style={{ height: '100%' }}
                  data={messages}
                  initialTopMostItemIndex={messages.length - 1}
                  followOutput="smooth"
                  itemContent={(index, msg) => (
                    <div className={styles.messageRowInner}>
                      <MessageItem
                        key={index}
                        msg={msg}
                        i={index}
                        isLatest={index === messages.length - 1}
                        copiedIndex={copiedIndex}
                        isSpeaking={speakingMessageIndex === index}
                        isGenerating={isGenerating}
                        onCopy={handleCopy}
                        onSpeak={handleSpeakMessage}
                        onRegenerate={handleRegenerate}
                        onEdit={handleEditMessage}
                        onSwitchBranch={handleSwitchBranch}
                        availableModels={availableModels}
                        settings={settings}
                      />
                    </div>
                  )}
                  components={{
                    Header: () => <div className={styles.streamHeaderSpacer} />,
                    Footer: () => {
                      const lastMsg = messages[messages.length - 1];
                      const showFooterSkeleton = isGenerating && lastMsg?.role !== 'ai';
                      return (
                        <div className={styles.streamFooterWrap}>
                          {showFooterSkeleton ? <SkeletonBubble /> : null}
                        </div>
                      );
                    },
                  }}
                />
              </>
            )}
          </div>

          <CopilotInputDock
            isMaximized={isMaximized}
            hasMessages={messages.length > 0}
            activeTabName={activeMeta.name}
            suggestions={activeMeta.suggestions}
            hasQueuedPrompt={hasQueuedPrompt}
            queuedPromptDisplay={queuedPromptDisplay}
            input={input}
            isGenerating={isGenerating}
            isSttActive={isSttActive}
            providerStatus={providerStatus}
            settings={settings}
            availableModels={availableModels}
            textareaRef={textareaRef}
            onInputChange={setInput}
            onKeyDown={handleKeyDown}
            onQuickChipClick={handleQuickChipClick}
            onCancelQueue={cancelQueue}
            onOpenAttach={() => setAttachModalOpen(true)}
            onToggleStt={handleSttToggle}
            onModelChange={onModelChange}
            onStop={handleStop}
            onSend={handleSendMessage}
          />
        </div>

        {/* Dual-Model Comparison Arena (kept alive once visited so running comparisons survive tab switches) */}
        {visitedTabs.has('arena') && (
          <div
            className={styles.tabPane}
            style={{ display: activeCopilotTab === 'arena' ? 'flex' : 'none' }}
            aria-hidden={activeCopilotTab !== 'arena'}
          >
            <div className={`${styles.subTabContent} ${styles.subTabContentWide}`}>
              <ModelArena
                availableModels={availableModels}
                currentModel={settings.openaiModel || ''}
                settings={settings}
                onAdoptResponse={(content, modelName) => {
                  selectCopilotTab('chat');
                  setMessages((prev) => [
                    ...prev,
                    {
                      role: 'ai',
                      content: `*(Adopted from ${modelName} in Model Arena)*\n\n${content}`,
                      createdAt: Date.now(),
                    },
                  ]);
                }}
              />
            </div>
          </div>
        )}

        {/* Engagement Document & Evidence Vault */}
        {visitedTabs.has('vault') && (
          <div
            className={styles.tabPane}
            style={{ display: activeCopilotTab === 'vault' ? 'flex' : 'none' }}
            aria-hidden={activeCopilotTab !== 'vault'}
          >
            <VaultPanel
              activeWorkbenchName={activeMeta.name}
              hasCustomSystemPrompt={Boolean(chatSystemPrompt)}
              messageCount={messages.length}
            />
          </div>
        )}

        {/* Security Personas & Presets */}
        {visitedTabs.has('presets') && (
          <div
            className={styles.tabPane}
            style={{ display: activeCopilotTab === 'presets' ? 'flex' : 'none' }}
            aria-hidden={activeCopilotTab !== 'presets'}
          >
            <PresetsPanel
              presets={SECURITY_PERSONA_PRESETS}
              chatSystemPrompt={chatSystemPrompt}
              onActivatePreset={handleActivatePreset}
            />
          </div>
        )}

        {/* Model & Hardware Telemetry */}
        {visitedTabs.has('telemetry') && (
          <div
            className={styles.tabPane}
            style={{ display: activeCopilotTab === 'telemetry' ? 'flex' : 'none' }}
            aria-hidden={activeCopilotTab !== 'telemetry'}
          >
            <TelemetryPanel
              settings={settings}
              modelDetails={modelDetails}
              estimatedTokens={estimatedTokens}
              contextLimit={contextLimit}
              contextPercent={contextPercent}
              onSettingsChange={onSettingsChange}
            />
          </div>
        )}

      </div>

      {/* Attach Modal */}
      {attachModalOpen && (
        <AttachModal
          onClose={() => setAttachModalOpen(false)}
          onAttach={(content) => {
            setInput((prev) => (prev ? `${prev}\n\n${content}` : content));
          }}
        />
      )}
    </div>
  );
}
