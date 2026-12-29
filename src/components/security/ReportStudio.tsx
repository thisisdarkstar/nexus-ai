import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { eventBus } from '../../core/bus/EventBus';
import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Plus,
  Download,
  Copy,
  Check,
  Sparkles,
  RotateCcw,
} from 'lucide-react';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useDebouncedProjectStorage, useDebouncedSync } from '../../hooks/useDebouncedSync';
import { calculateCVSS, DEFAULT_CVSS } from '../../lib/security/cvss';
import { securityFocusStore } from '../../lib/security/securityFocusStore';
import { getVerificationMeta, resolveVerificationStatus } from '../../lib/security/verificationStatus';
import {
  generateMarkdownReport,
  generateHTMLReport,
  createEmptyVaptReport,
  SAMPLE_VAPT_REPORT,
} from '../../lib/security/reportGenerator';
import {
  generateChainedReportMarkdown,
  generatePlatformReportMarkdown,
  type BountyPlatformTemplate,
} from '../../lib/security/reportTemplates';
import { lintFindingForSubmission, scrubReportSecrets } from '../../lib/security/reportLinter';
import {
  loadHuntingProfile,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import ConfirmModal from '../ConfirmModal';
import CustomSelect from '../common/CustomSelect';
import BountySubmissionPanel from './BountySubmissionPanel';
import FindingDetailEditor from './FindingDetailEditor';
import HtmlReportPreview from './HtmlReportPreview';
import type {
  ScopeItem,
  VAPTReport,
  VulnerabilityFinding,
  CVSSMetrics,
  VulnerabilitySeverity,
} from '../../types';
import ReportPreviewPane from './ReportPreviewPane';
import styles from './ReportStudio.module.css';

const ASSESSMENT_TYPE_OPTIONS: Array<{ value: VAPTReport['assessmentType']; label: string }> = [
  { value: 'web', label: 'Web Application Pentest' },
  { value: 'api', label: 'API Security Assessment' },
  { value: 'mobile', label: 'Mobile Application Security' },
  { value: 'network', label: 'Network Infrastructure Pentest' },
  { value: 'cloud', label: 'Cloud Architecture Review' },
  { value: 'bug_bounty', label: 'Bug Bounty Engagement' },
];

const SEVERITY_LEVEL_OPTIONS: Array<{ value: VulnerabilitySeverity; label: string }> = [
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'info', label: 'Informational' },
];

const REPORT_STORAGE_KEY = 'nexus_security_report';

interface ReportStudioProps {
  initialCode?: string;
  onSendToAI?: (prompt: string) => void;
}

export default function ReportStudio({ initialCode, onSendToAI }: ReportStudioProps) {
  const [report, setReport] = useState<VAPTReport>(() => {
    try {
      const saved = projectLocalStorage.getItem(REPORT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<VAPTReport>;
        return {
          ...createEmptyVaptReport(),
          ...parsed,
          assessmentType: parsed.assessmentType || 'web',
          findings: Array.isArray(parsed.findings) ? parsed.findings : [],
        };
      }
    } catch (e) {
      console.error('Failed to load report from localStorage:', e);
    }
    return createEmptyVaptReport();
  });

  const [subTab, setSubTab] = useState<'editor' | 'markdown' | 'bug_bounty' | 'html'>('editor');
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    report.findings[0]?.id || null
  );
  const [previewMode, setPreviewMode] = useState<'rendered' | 'raw'>('rendered');
  const [htmlTheme, setHtmlTheme] = useState<'dark' | 'light'>('dark');
  const [copied, setCopied] = useState(false);
  const [platformTemplate, setPlatformTemplate] = useState<BountyPlatformTemplate>('hackerone');
  const [chainMode, setChainMode] = useState(false);
  const [chainedIds, setChainedIds] = useState<string[]>([]);
  const [scrubEnabled, setScrubEnabled] = useState(false);
  const [huntingProfile, setHuntingProfile] = useState<HuntingProfile>(() => loadHuntingProfile());
  const [scopeItems, setScopeItems] = useState<ScopeItem[]>(() => {
    try {
      const raw = projectLocalStorage.getItem('nexus_security_scope');
      return raw ? (JSON.parse(raw) as ScopeItem[]) : [];
    } catch {
      return [];
    }
  });

  const isHydratedRef = useRef(false);

  useEffect(() => {
    let active = true;
    const pid = getActiveProjectId();
    const hydrateFromIDB = async () => {
      try {
        const [idbFindings, idbMeta] = await Promise.all([
          storageManager.getFindings(pid),
          storageManager.getReportMeta(pid),
        ]);
        if (!active) return;
        if (idbFindings.length > 0 || idbMeta) {
          setReport((prev) => {
            const byId = new Map(prev.findings.map((f) => [f.id, f]));
            for (const f of idbFindings as unknown as VulnerabilityFinding[]) {
              byId.set(f.id, { ...byId.get(f.id), ...f });
            }
            return {
              ...(idbMeta ? { ...prev, ...idbMeta } : prev),
              findings: Array.from(byId.values()),
            };
          });
        }
      } catch {
        // ignore IDB read failures cleanly
      } finally {
        isHydratedRef.current = true;
      }
    };
    void hydrateFromIDB();

    const unsubImport = eventBus.subscribe('engagement:imported', ({ projectId }) => {
      if (projectId === getActiveProjectId()) {
        void hydrateFromIDB();
      }
    });
    const unsubUpdated = eventBus.subscribe('finding:updated', ({ findingId, patch }) => {
      if (findingId === '*' || Object.keys(patch).length === 0) return;
      setReport((prev) => ({
        ...prev,
        findings: prev.findings.map((f) => (f.id === findingId ? { ...f, ...patch } : f)),
      }));
    });

    return () => {
      active = false;
      unsubImport();
      unsubUpdated();
    };
  }, []);

  useDebouncedProjectStorage(REPORT_STORAGE_KEY, report, 250);

  useDebouncedSync(report, isHydratedRef, (latest) => {
    workbenchBridge.syncReportToIndexedDB(latest);
  }, 300);

  useEffect(() => {
    const u1 = eventBus.subscribe('workbench:add-finding', (finding) => {
      setReport((prev) => {
        const exists = prev.findings.some(
          (f) => f.id === finding.id || f.title.toLowerCase() === finding.title.toLowerCase()
        );
        if (exists) {
          return {
            ...prev,
            findings: prev.findings.map((f) =>
              f.id === finding.id || f.title.toLowerCase() === finding.title.toLowerCase()
                ? { ...f, ...finding }
                : f
            ),
          };
        }
        return { ...prev, findings: [finding, ...prev.findings] };
      });
      setSelectedFindingId(finding.id);
    });
    const u2 = eventBus.subscribe('bounty:hunting-profile', ({ profile, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) setHuntingProfile(profile);
    });
    const u3 = eventBus.subscribe('scope:changed', ({ items, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) setScopeItems(items);
    });
    const u4 = eventBus.subscribe('project:switched', () => {
      setHuntingProfile(loadHuntingProfile());
      try {
        const raw = projectLocalStorage.getItem('nexus_security_scope');
        setScopeItems(raw ? (JSON.parse(raw) as ScopeItem[]) : []);
      } catch {
        setScopeItems([]);
      }
    });
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, []);

  const [modalConfig, setModalConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    variant?: 'danger' | 'primary' | 'warning' | 'info';
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  const handleLoadSampleReport = () => {
    if (report.findings.length === 0) {
      setReport(SAMPLE_VAPT_REPORT);
      setSelectedFindingId(SAMPLE_VAPT_REPORT.findings[0]?.id || null);
      return;
    }
    setModalConfig({
      isOpen: true,
      title: 'Load Sample Report',
      message: 'Replace current report findings with the sample vulnerability report template?',
      confirmLabel: 'Load Sample Data',
      variant: 'warning',
      onConfirm: () => {
        setReport(SAMPLE_VAPT_REPORT);
        setSelectedFindingId(SAMPLE_VAPT_REPORT.findings[0]?.id || null);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleClearReport = () => {
    setModalConfig({
      isOpen: true,
      title: 'Clear Report',
      message: 'Clear all report metadata and findings to start from a blank report?',
      confirmLabel: 'Clear Report',
      variant: 'danger',
      onConfirm: () => {
        setReport(createEmptyVaptReport());
        setSelectedFindingId(null);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  // CVSS Modal state for currently edited finding
  const [isCvssOpen, setIsCvssOpen] = useState(false);
  const [activeCvss, setActiveCvss] = useState<CVSSMetrics>(
    report.findings[0]?.cvss || DEFAULT_CVSS
  );

  const selectedFinding = report.findings.find((f) => f.id === selectedFindingId);

  const lastInitialCodeRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const trimmed = initialCode?.trim();
    if (!trimmed || lastInitialCodeRef.current === trimmed) return;
    lastInitialCodeRef.current = trimmed;
    const draftId = `AI-DRAFT-${Date.now()}`;
    const aiFinding: VulnerabilityFinding = {
      id: draftId,
      title: 'AI Copilot Finding Draft (Requires Verification)',
      severity: 'medium',
      description: trimmed,
      remediation: 'Validate root cause independently and attach reproducible HTTP/code evidence before marking verified.',
      status: 'open',
      verificationStatus: 'ai_hypothesis',
      sourceTool: 'AI Copilot Draft',
    };
    setReport((prev) => ({
      ...prev,
      findings: [aiFinding, ...prev.findings],
      updatedAt: Date.now(),
    }));
    setSelectedFindingId(draftId);
  }, [initialCode]);

  useEffect(() => {
    if (!selectedFinding) return;
    const epistemic = resolveVerificationStatus(selectedFinding);
    securityFocusStore.setFocus({
      tab: 'reports',
      itemId: selectedFinding.id,
      itemLabel: `${selectedFinding.id} (${epistemic})`,
      summary: `Selected Finding: [${selectedFinding.severity.toUpperCase()}] [${epistemic.toUpperCase()}] ${selectedFinding.title}\nEndpoint: ${
        selectedFinding.targetEndpoint || selectedFinding.file || 'N/A'
      }\nCWE: ${selectedFinding.cweId || 'N/A'} | Evidence Hashes: ${selectedFinding.evidenceHashes?.length || 0}`,
    });
  }, [selectedFinding]);

  const handleUpdateFinding = (findingId: string, updates: Partial<VulnerabilityFinding>) => {
    setReport((prev) => ({
      ...prev,
      findings: prev.findings.map((f) => (f.id === findingId ? { ...f, ...updates } : f)),
    }));
  };

  const handleAddFinding = () => {
    const newId = `FINDING-${String(report.findings.length + 1).padStart(3, '0')}`;
    const newFinding: VulnerabilityFinding = {
      id: newId,
      title: 'New Security Finding',
      severity: 'medium',
      cweId: 'CWE-200',
      owaspCategory: 'A01:2021 - Broken Access Control',
      targetEndpoint: '/api/v1/resource',
      description: 'Describe the technical flaw and exposure condition.',
      remediation: 'Implement proper authorization and sanitization routines.',
      pocSteps: ['1. Navigate to target.', '2. Send malicious request.', '3. Verify response.'],
      cvss: DEFAULT_CVSS,
      status: 'open',
    };
    setReport((prev) => ({ ...prev, findings: [...prev.findings, newFinding] }));
    setSelectedFindingId(newId);
  };

  const handleDeleteFinding = (findingId: string, findingTitle: string) => {
    setModalConfig({
      isOpen: true,
      title: 'Delete Finding',
      message: `Are you sure you want to delete finding "${findingTitle}" (${findingId})?`,
      confirmLabel: 'Delete Finding',
      variant: 'danger',
      onConfirm: () => {
        setReport((prev) => ({
          ...prev,
          findings: prev.findings.filter((f) => f.id !== findingId),
        }));
        if (selectedFindingId === findingId) {
          setSelectedFindingId(report.findings[0]?.id || null);
        }
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleCvssMetricChange = (metric: keyof CVSSMetrics, val: string) => {
    const updated = calculateCVSS({
      ...activeCvss,
      [metric]: val,
    } as Omit<CVSSMetrics, 'score' | 'severity' | 'vectorString'>);
    setActiveCvss(updated);
  };

  const handleApplyCvss = () => {
    if (selectedFindingId) {
      handleUpdateFinding(selectedFindingId, {
        cvss: activeCvss,
        severity: activeCvss.severity,
      });
    }
    setIsCvssOpen(false);
  };

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = (content: string, filename: string, type: string) => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const markdownContent = useMemo(
    () => (subTab === 'markdown' ? generateMarkdownReport(report) : ''),
    [subTab, report]
  );
  const bugBountyContent = useMemo(() => {
    if (subTab !== 'bug_bounty') return '';
    const chainedFindings = report.findings.filter((f) => chainedIds.includes(f.id));
    const raw = chainMode
      ? generateChainedReportMarkdown(chainedFindings, report.targetScope)
      : selectedFinding
        ? generatePlatformReportMarkdown(selectedFinding, report.targetScope, platformTemplate)
        : 'No finding selected';
    return scrubEnabled ? scrubReportSecrets(raw) : raw;
  }, [subTab, report.findings, report.targetScope, chainedIds, chainMode, selectedFinding, platformTemplate, scrubEnabled]);
  const lintIssues = useMemo(
    () =>
      subTab === 'bug_bounty' && selectedFinding
        ? lintFindingForSubmission({
            finding: selectedFinding,
            renderedContent: bugBountyContent,
            scopeItems,
            huntingProfile,
          })
        : [],
    [subTab, selectedFinding, bugBountyContent, scopeItems, huntingProfile]
  );
  const htmlContent = useMemo(
    () => (subTab === 'html' ? generateHTMLReport(report, htmlTheme) : ''),
    [subTab, report, htmlTheme]
  );

  const getCurrentMarkdown = () =>
    subTab === 'markdown' ? markdownContent : generateMarkdownReport(report);
  const getCurrentHtml = () =>
    subTab === 'html' ? htmlContent : generateHTMLReport(report, htmlTheme);

  return (
    <div className={styles.reportContainer}>
      {/* Top Header & Sub-Tabs */}
      <div className={styles.topBar}>
        <div className={styles.tabGroup}>
          <button
            className={`${styles.subTab} ${subTab === 'editor' ? styles.active : ''}`}
            onClick={() => setSubTab('editor')}
          >
            Findings Editor
          </button>
          <button
            className={`${styles.subTab} ${subTab === 'markdown' ? styles.active : ''}`}
            onClick={() => setSubTab('markdown')}
          >
            Markdown Report
          </button>
          <button
            className={`${styles.subTab} ${subTab === 'bug_bounty' ? styles.active : ''}`}
            onClick={() => setSubTab('bug_bounty')}
          >
            Bug Bounty Format
          </button>
          <button
            className={`${styles.subTab} ${subTab === 'html' ? styles.active : ''}`}
            onClick={() => setSubTab('html')}
          >
            HTML / Print
          </button>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          <button
            className={styles.btn}
            onClick={handleLoadSampleReport}
            title="Load sample VAPT report data"
          >
            <RotateCcw size={12} /> Sample Data
          </button>
          <button
            className={styles.btn}
            onClick={handleClearReport}
            title="Clear report back to empty draft"
          >
            Clear
          </button>
          {onSendToAI && (
            <button
              className={styles.btn}
              onClick={() =>
                onSendToAI(
                  `Review and enhance this VAPT Report draft:\n\n${getCurrentMarkdown().slice(0, 3000)}`
                )
              }
              title="Send report to AI for executive review and polish"
            >
              <Sparkles size={13} color="var(--accent-color)" /> AI Review
            </button>
          )}
          <button
            className={styles.btn}
            onClick={() =>
              handleCopy(
                subTab === 'markdown'
                  ? markdownContent
                  : subTab === 'bug_bounty'
                    ? bugBountyContent
                    : getCurrentHtml()
              )
            }
          >
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={() =>
              handleDownload(
                subTab === 'html' ? getCurrentHtml() : getCurrentMarkdown(),
                `${(report.title || 'security_report').toLowerCase().replace(/\s+/g, '_')}.${subTab === 'html' ? 'html' : 'md'}`,
                subTab === 'html' ? 'text/html' : 'text/markdown'
              )
            }
          >
            <Download size={13} /> Export
          </button>
        </div>
      </div>

      {subTab === 'editor' && (
        <>
          {/* Assessment Metadata */}
          <div className={styles.metaGrid}>
            <div className={styles.formGroup}>
              <label className={styles.label}>Report Title</label>
              <input
                className={styles.input}
                value={report.title}
                onChange={(e) => setReport({ ...report, title: e.target.value })}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Client Name</label>
              <input
                className={styles.input}
                value={report.clientName}
                onChange={(e) => setReport({ ...report, clientName: e.target.value })}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Assessment Type</label>
              <CustomSelect<VAPTReport['assessmentType']>
                value={report.assessmentType}
                onChange={(val) => setReport({ ...report, assessmentType: val })}
                options={ASSESSMENT_TYPE_OPTIONS}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Target Scope</label>
              <input
                className={styles.input}
                value={report.targetScope}
                onChange={(e) => setReport({ ...report, targetScope: e.target.value })}
              />
            </div>
          </div>

          {/* Findings List & Selected Finding Editor */}
          <div className={styles.findingsHeader}>
            <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>
              Technical Findings ({report.findings.length})
            </span>
            <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleAddFinding}>
              <Plus size={13} /> Add Finding
            </button>
          </div>

          <div className={styles.findingsContainer}>
            {/* Finding Selector Sidebar */}
            <div className={styles.findingSidebar}>
              {report.findings.length === 0 ? (
                <div style={{ padding: '1.25rem 0.85rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.78rem', display: 'flex', flexDirection: 'column', gap: '0.55rem', alignItems: 'center' }}>
                  <span>No findings recorded yet. Add a finding or load sample data.</span>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={handleLoadSampleReport}
                  >
                    Load Sample Report
                  </button>
                </div>
              ) : (
                report.findings.map((f) => {
                  const epistemicMeta = getVerificationMeta(f);
                  return (
                    <div
                      key={f.id}
                      onClick={() => {
                        setSelectedFindingId(f.id);
                        if (f.cvss) setActiveCvss(f.cvss);
                      }}
                      className={`${styles.findingItem} ${selectedFindingId === f.id ? styles.findingItemActive : ''} ${styles[f.severity] || ''}`}
                    >
                      <div className={styles.findingTop}>
                        <span className={`${styles.severityBadge} ${styles[f.severity]}`}>
                          {f.severity}
                        </span>
                        <span
                          style={{
                            fontSize: '0.62rem',
                            fontWeight: 600,
                            color: epistemicMeta.color,
                            background: epistemicMeta.bg,
                            border: `1px solid ${epistemicMeta.border}`,
                            borderRadius: '4px',
                            padding: '1px 5px',
                          }}
                        >
                          {epistemicMeta.shortLabel}
                        </span>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{f.id}</span>
                      </div>
                      <span className={styles.findingTitleText}>
                        {f.title}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            {/* Selected Finding Detail Form */}
            {selectedFinding && (
              <FindingDetailEditor
                finding={selectedFinding}
                severityOptions={SEVERITY_LEVEL_OPTIONS}
                isCvssOpen={isCvssOpen}
                onToggleCvss={() => setIsCvssOpen((prev) => !prev)}
                activeCvss={activeCvss}
                onCvssMetricChange={handleCvssMetricChange}
                onApplyCvss={handleApplyCvss}
                onUpdateFinding={handleUpdateFinding}
                onDeleteFinding={handleDeleteFinding}
              />
            )}
          </div>
        </>
      )}

      {subTab === 'markdown' && (
        <ReportPreviewPane
          mode="markdown"
          previewMode={previewMode}
          onPreviewModeChange={setPreviewMode}
          content={markdownContent}
          copied={copied}
          onCopy={handleCopy}
          onDownload={handleDownload}
          downloadFilename={`${report.title.toLowerCase().replace(/\s+/g, '_')}.md`}
          findingCount={report.findings.length}
        />
      )}

      {subTab === 'bug_bounty' && (
        <>
          <BountySubmissionPanel
            template={platformTemplate}
            onTemplateChange={setPlatformTemplate}
            findings={report.findings}
            selectedFinding={selectedFinding}
            chainMode={chainMode}
            onToggleChainMode={() => setChainMode((prev) => !prev)}
            chainedIds={chainedIds}
            onToggleChainedId={(id) =>
              setChainedIds((prev) =>
                prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
              )
            }
            lintIssues={lintIssues}
            scrubEnabled={scrubEnabled}
            onToggleScrub={() => setScrubEnabled((prev) => !prev)}
          />
          <ReportPreviewPane
            mode="bug_bounty"
            previewMode={previewMode}
            onPreviewModeChange={setPreviewMode}
            content={bugBountyContent}
            copied={copied}
            onCopy={handleCopy}
            onDownload={handleDownload}
            downloadFilename={`${(chainMode ? 'chained_bounty_report' : selectedFinding?.title || 'bounty_report').toLowerCase().replace(/\s+/g, '_')}.md`}
            findings={report.findings}
            selectedFindingId={selectedFindingId}
            onSelectFinding={setSelectedFindingId}
          />
        </>
      )}

      {subTab === 'html' && (
        <HtmlReportPreview
          htmlTheme={htmlTheme}
          onHtmlThemeChange={setHtmlTheme}
          htmlContent={htmlContent}
          reportTitle={report.title}
          onDownload={handleDownload}
        />
      )}

      {modalConfig.isOpen && (
        <ConfirmModal
          title={modalConfig.title}
          message={modalConfig.message}
          confirmLabel={modalConfig.confirmLabel}
          variant={modalConfig.variant}
          onConfirm={modalConfig.onConfirm}
          onCancel={() => setModalConfig((prev) => ({ ...prev, isOpen: false }))}
        />
      )}
    </div>
  );
}
