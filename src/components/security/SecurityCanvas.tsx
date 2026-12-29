import { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import {
  Sparkles,
  X,
  Maximize2,
  Minimize2,
  UploadCloud,
  Download,
  PanelLeftOpen,
  PanelLeftClose,
} from 'lucide-react';
import ModuleErrorBoundary from '../common/ModuleErrorBoundary';
import WorkbenchSidebar, { SIDEBAR_CATEGORIES } from './WorkbenchSidebar';

const CodeAuditor = lazy(() => import('./CodeAuditor'));
const SandboxTerminal = lazy(() => import('./SandboxTerminal'));
const DecoderHub = lazy(() => import('./DecoderHub'));
const DetectionStudio = lazy(() => import('./DetectionStudio'));
const ReportStudio = lazy(() => import('./ReportStudio'));
const ScopeManager = lazy(() => import('./ScopeManager'));
const ChecklistTracker = lazy(() => import('./ChecklistTracker'));
const HttpStudio = lazy(() => import('./HttpStudio'));
const PayloadCrafter = lazy(() => import('./PayloadCrafter'));
const ReconHub = lazy(() => import('./ReconHub'));
const AssetGraphViewer = lazy(() => import('./AssetGraphViewer'));
const NucleiStudio = lazy(() => import('./NucleiStudio'));
const RemediationHub = lazy(() => import('./RemediationHub'));
const ApiStudio = lazy(() => import('./ApiStudio'));
const WorkflowStudio = lazy(() => import('./WorkflowStudio'));
const SecurityDashboard = lazy(() => import('./SecurityDashboard'));
const KnowledgeBase = lazy(() => import('./KnowledgeBase'));
import type { SecurityTab } from '../../types';
import { eventBus } from '../../core/bus/EventBus';
import { SECURITY_TABS } from '../../lib/security/tabRegistry';
import { getAskAiContext } from '../../lib/security/aiContextRegistry';
import { useExtensionBridgeSync } from '../../lib/security/useExtensionBridgeSync';
import styles from './SecurityCanvas.module.css';

interface SecurityCanvasProps {
  activeTab: SecurityTab;
  onTabChange: (tab: SecurityTab) => void;
  onClose?: () => void;
  onSendToAI?: (prompt: string) => void;
  initialCode?: string;
  initialDecoderInput?: string;
}

const SIDEBAR_COLLAPSED_KEY = 'nexus_workbench_sidebar_collapsed_v1';

function readInitialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export default function SecurityCanvas({
  activeTab,
  onTabChange,
  onClose,
  onSendToAI = () => {},
  initialCode,
  initialDecoderInput,
}: SecurityCanvasProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const { syncing: syncingExtension, pullNow: pullExtensionInbox } = useExtensionBridgeSync(true);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readInitialCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await canvasRef.current?.requestFullscreen();
      }
    } catch (err) {
      console.error('Fullscreen request failed:', err);
    }
  };

  const [sandboxCode, setSandboxCode] = useState<string | undefined>(undefined);

  // Lazy-mount each security module on first visit and keep it mounted so
  // background scans, drafts, Wasm runtime state, and scroll positions persist.
  const [visitedTabs, setVisitedTabs] = useState<Set<SecurityTab>>(() => new Set([activeTab]));
  if (!visitedTabs.has(activeTab)) {
    setVisitedTabs((prev) => new Set(prev).add(activeTab));
  }

  const activeTabInfo = SECURITY_TABS.find((t) => t.id === activeTab);
  const ActiveIcon = activeTabInfo?.icon || SECURITY_TABS[0].icon;

  const activeCategoryLabel = useMemo(() => {
    const cat = SIDEBAR_CATEGORIES.find((c) => c.id === activeTabInfo?.category);
    return cat ? cat.label : 'Workbench';
  }, [activeTabInfo]);

  const handleToggleSidebar = () => {
    if (window.matchMedia?.('(max-width: 768px)').matches) {
      setMobileNavOpen((prev) => !prev);
    } else {
      toggleSidebarCollapsed();
    }
  };

  const handleSendToSandbox = (code: string) => {
    setSandboxCode(code);
    onTabChange('sandbox');
  };

  const handleAskAIWithActiveContext = () => {
    onSendToAI(getAskAiContext(activeTab));
  };

  const renderSecurityModule = (tabId: SecurityTab) => {
    switch (tabId) {
      case 'dashboard':
        return <SecurityDashboard onTabChange={onTabChange} onSendToAI={onSendToAI} />;
      case 'auditor':
        return <CodeAuditor initialCode={initialCode} onSendToAI={onSendToAI} />;
      case 'remediation':
        return <RemediationHub onSendToAI={onSendToAI} />;
      case 'knowledge_base':
        return <KnowledgeBase onSendToAI={onSendToAI} />;
      case 'sandbox':
        return (
          <SandboxTerminal
            initialCode={sandboxCode || (activeTab === 'sandbox' ? initialCode : undefined)}
            onSendToAI={onSendToAI}
          />
        );
      case 'decoders':
        return (
          <DecoderHub
            initialInput={initialDecoderInput}
            onSendToSandbox={handleSendToSandbox}
            onSendToAI={onSendToAI}
          />
        );
      case 'threat_studio':
        return <DetectionStudio onSendToAI={onSendToAI} />;
      case 'reports':
        return (
          <ReportStudio
            initialCode={activeTab === 'reports' ? initialCode : undefined}
            onSendToAI={onSendToAI}
          />
        );
      case 'scope':
        return <ScopeManager onSendToAI={onSendToAI} />;
      case 'checklists':
        return <ChecklistTracker onSendToAI={onSendToAI} />;
      case 'http_studio':
        return <HttpStudio onSendToAI={onSendToAI} />;
      case 'api_studio':
        return <ApiStudio onSendToAI={onSendToAI} />;
      case 'payloads':
        return <PayloadCrafter onSendToAI={onSendToAI} />;
      case 'recon':
        return <ReconHub onSendToAI={onSendToAI} />;
      case 'graph':
        return <AssetGraphViewer onSendToAI={onSendToAI} onTabChange={onTabChange} />;
      case 'workflow':
        return <WorkflowStudio onSendToAI={onSendToAI} />;
      case 'nuclei':
        return <NucleiStudio onSendToAI={onSendToAI} />;
      default:
        return null;
    }
  };

  return (
    <div ref={canvasRef} className={styles.canvasContainer}>
      {mobileNavOpen && (
        <button
          type="button"
          className={styles.sidebarScrim}
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
        />
      )}

      {/* Persistent Left Sidebar Navigation */}
      <WorkbenchSidebar
        activeTab={activeTab}
        onSelectTab={onTabChange}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={toggleSidebarCollapsed}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      {/* Right Main Pane: Slim Module Header + Active Module */}
      <div className={styles.canvasMain}>
        <div className={styles.canvasHeader}>
          <div className={styles.headerTitleGroup}>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={handleToggleSidebar}
              title={sidebarCollapsed ? 'Expand modules sidebar' : 'Toggle modules sidebar'}
              aria-label="Toggle modules sidebar"
            >
              {sidebarCollapsed && !mobileNavOpen ? (
                <PanelLeftOpen size={14} />
              ) : (
                <PanelLeftClose size={14} />
              )}
            </button>

            <div className={styles.activeBreadcrumb}>
              <div
                className={`${styles.activeIconTile} ${styles[`tile_${activeTabInfo?.category || 'assess'}`]}`}
              >
                <ActiveIcon size={14} />
              </div>
              <div className={styles.activeTitleText}>
                <span className={styles.activeTitleName}>{activeTabInfo?.name || 'Dashboard'}</span>
                <span className={styles.activeTitleCategory}>{activeCategoryLabel}</span>
              </div>
            </div>
          </div>

          <div className={styles.controlsGroup}>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => void pullExtensionInbox(true)}
              disabled={syncingExtension}
              title="Pull queued Workspace / HAR push from BountyChecklist browser extension"
              aria-label="Sync from browser extension"
            >
              <Download size={14} color={syncingExtension ? '#94a3b8' : '#34d399'} />
            </button>

            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => eventBus.publish('open-ingest', undefined)}
              title="Ingest Scan Artifact (Burp, HAR, BountyChecklist, Nmap, Nuclei, SARIF)"
              aria-label="Ingest scan artifact"
            >
              <UploadCloud size={14} color="#38bdf8" />
            </button>

            <button
              type="button"
              className={styles.aiCoPilotBtn}
              onClick={handleAskAIWithActiveContext}
              title="Ask AI with automatic context of active tool and current inputs"
            >
              <Sparkles size={13} />
              <span>Ask AI</span>
            </button>

            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Exit Fullscreen' : 'Maximize Canvas'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Maximize canvas'}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>

            {onClose && (
              <button
                type="button"
                className={styles.iconBtn}
                onClick={onClose}
                title="Close Security Workbench"
                aria-label="Close security workbench"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Tab Panels */}
        <div className={styles.tabContent}>
          <Suspense
            fallback={
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '100%',
                  color: 'var(--text-muted, #94a3b8)',
                  fontSize: '0.85rem',
                  gap: '0.5rem',
                }}
              >
                <div
                  style={{
                    width: '18px',
                    height: '18px',
                    border: '2px solid rgba(16, 185, 129, 0.2)',
                    borderTopColor: '#10b981',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite',
                  }}
                />
                Loading Security Module...
              </div>
            }
          >
            {SECURITY_TABS.map((t) => {
              if (!visitedTabs.has(t.id)) return null;
              const isActive = activeTab === t.id;
              return (
                <div
                  key={t.id}
                  className={styles.modulePanel}
                  style={{ display: isActive ? 'flex' : 'none' }}
                  aria-hidden={!isActive}
                >
                  <ModuleErrorBoundary moduleName={t.name}>
                    {renderSecurityModule(t.id)}
                  </ModuleErrorBoundary>
                </div>
              );
            })}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
