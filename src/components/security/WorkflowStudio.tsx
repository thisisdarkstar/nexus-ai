import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Workflow,
  Play,
  Pause,
  Square,
  RotateCcw,
  CheckCircle,
  AlertCircle,
  Clock,
  ShieldCheck,
  Sparkles,
  Terminal,
  ChevronDown,
  ChevronUp,
  Bot,
  Compass,
} from 'lucide-react';
import {
  PipelineRunner,
  PRESET_PIPELINES,
  type PipelineDefinition,
} from '../../domain/workflow/PipelineRunner';
import { AssetGraph } from '../../domain/graph/AssetGraph';
import { plannerAgent } from '../../core/agents/PlannerAgent';
import { agentScheduler } from '../../core/agents/AgentScheduler';
import type { MissionRunState, NoiseProfile } from '../../core/agents/types';
import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { eventBus } from '../../core/bus/EventBus';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import CustomSelect from '../common/CustomSelect';
import ExplorationGraphViewer from './ExplorationGraphViewer';
import type { ReconAsset, ScopeItem, VAPTReport, VulnerabilityFinding } from '../../types';
import styles from './WorkflowStudio.module.css';

const SAMPLE_WORKFLOW_ASSETS: ReconAsset[] = [
  {
    id: 'ast-demo-1',
    url: 'https://api.acme.corp/actuator/env',
    host: 'api.acme.corp',
    technologies: ['Spring Boot Actuator', 'Java'],
    riskScore: 'high',
    statusCode: 200,
  },
  {
    id: 'ast-demo-2',
    url: 'https://staging.acme.corp/.env',
    host: 'staging.acme.corp',
    technologies: ['Nginx'],
    riskScore: 'critical',
    statusCode: 200,
  },
  {
    id: 'ast-demo-3',
    url: 'https://thirdparty-cdn.external.net/lib.js',
    host: 'thirdparty-cdn.external.net',
    technologies: ['React'],
    riskScore: 'low',
    statusCode: 200,
  },
];

const SAMPLE_WORKFLOW_SCOPE: ScopeItem[] = [
  {
    id: 'scp-1',
    target: '*.acme.corp',
    type: 'domain',
    inScope: true,
    status: 'in_progress',
  },
  {
    id: 'scp-2',
    target: 'thirdparty-cdn.external.net',
    type: 'domain',
    inScope: false,
    status: 'verified_clean',
  },
];

function readApiStudioSpec(): string {
  try {
    const raw = projectLocalStorage.getItem('nexus_security_api_studio_v1');
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { specInput?: string };
    return typeof parsed.specInput === 'string' ? parsed.specInput : '';
  } catch {
    return '';
  }
}

function readLocalScopeItems(): ScopeItem[] {
  try {
    const raw = projectLocalStorage.getItem('nexus_security_scope');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ScopeItem[]) : [];
  } catch {
    return [];
  }
}

function readExistingReportFindings(): VulnerabilityFinding[] {
  try {
    const raw = projectLocalStorage.getItem('nexus_security_report');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<VAPTReport>;
    return Array.isArray(parsed.findings) ? parsed.findings : [];
  } catch {
    return [];
  }
}

interface WorkflowStudioProps {
  onSendToAI?: (prompt: string) => void;
}

export default function WorkflowStudio({ onSendToAI }: WorkflowStudioProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(PRESET_PIPELINES[0].id);
  const [currentDefinition, setCurrentDefinition] = useState<PipelineDefinition>(PRESET_PIPELINES[0]);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isWaitingApproval, setIsWaitingApproval] = useState<boolean>(false);
  const [allLogs, setAllLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState<boolean>(true);
  const [studioMode, setStudioMode] = useState<'pipeline' | 'autonomous'>('pipeline');
  const [objectiveInput, setObjectiveInput] = useState<string>(
    'Correlate in-scope attack surface, probe safe HTTP endpoints, and verify unconfirmed findings.'
  );
  const [noiseProfile, setNoiseProfile] = useState<NoiseProfile>('balanced');
  const [turboMode, setTurboMode] = useState<boolean>(false);
  const [steeringInput, setSteeringInput] = useState<string>('');
  const [activeMission, setActiveMission] = useState<MissionRunState | null>(null);

  const [contextMetrics, setContextMetrics] = useState<{
    inScopeCount: number;
    advisoryCount: number;
    findingsCount: number;
    graphNodesCount?: number;
    prioritizedCount?: number;
    regressionCount?: number;
  }>({
    inScopeCount: 0,
    advisoryCount: 0,
    findingsCount: 0,
  });
  const [useSampleData, setUseSampleData] = useState<boolean>(false);
  const [dataSummary, setDataSummary] = useState<{
    assets: number;
    scope: number;
    hasApiSpec: boolean;
  }>({ assets: 0, scope: 0, hasApiSpec: false });
  const [dataVersion, setDataVersion] = useState<number>(0);

  const runnerRef = useRef<PipelineRunner | null>(null);
  const useSampleDataRef = useRef<boolean>(useSampleData);
  useEffect(() => {
    useSampleDataRef.current = useSampleData;
  }, [useSampleData]);

  useEffect(() => {
    const bump = () => setDataVersion((v) => v + 1);
    const unsubs = [
      eventBus.subscribe('project:switched', () => {
        setUseSampleData(false);
        bump();
      }),
      eventBus.subscribe('engagement:imported', bump),
      eventBus.subscribe('recon:assets-added', bump),
      eventBus.subscribe('workbench:add-recon-assets', bump),
      eventBus.subscribe('scope:added', bump),
      eventBus.subscribe('scope:changed', bump),
      eventBus.subscribe('workbench:add-scope', bump),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  useEffect(() => {
    const pid = getActiveProjectId();
    storageManager
      .getMissions(pid)
      .then((list) => {
        if (list[0]) setActiveMission(list[0]);
      })
      .catch(() => { });
  }, []);

  useEffect(() => {
    if (!activeMission?.id) return;
    return agentScheduler.subscribe(activeMission.id, (updated) => {
      setActiveMission(updated);
    });
  }, [activeMission?.id]);

  const handleLaunchAutonomousMission = async () => {
    const pid = getActiveProjectId();
    const [storedAssets, storedScope, storedFindings] = await Promise.all([
      storageManager.getAssets(pid).catch(() => []),
      storageManager.getScope(pid).catch(() => []),
      storageManager.getFindings(pid).catch(() => []),
    ]);
    const graph = new AssetGraph(pid);
    graph.buildFromFlatAssets(
      storedAssets as unknown as ReconAsset[],
      pid,
      storedScope
    );
    const mission = plannerAgent.createInitialMission({
      projectId: pid,
      objective: objectiveInput.trim() || 'Evaluate engagement scope and findings',
      scopeRules: storedScope,
      assetGraph: graph,
      findings: storedFindings as unknown as VulnerabilityFinding[],
      noiseProfile,
      turboMode,
    });
    setActiveMission(mission);
    await storageManager.saveMission(mission).catch(() => { });
    void agentScheduler.runMission(mission, {
      scopeRules: storedScope,
      assetGraph: graph,
      findings: storedFindings as unknown as VulnerabilityFinding[],
    });
  };

  const handleResumeMission = async () => {
    if (!activeMission) return;
    const pid = activeMission.projectId;
    const [storedScope, storedFindings] = await Promise.all([
      storageManager.getScope(pid).catch(() => []),
      storageManager.getFindings(pid).catch(() => []),
    ]);
    const resumed: MissionRunState = { ...activeMission, status: 'running' };
    setActiveMission(resumed);
    void agentScheduler.runMission(resumed, {
      scopeRules: storedScope,
      findings: storedFindings as unknown as VulnerabilityFinding[],
    });
  };

  const handleInjectSteering = async () => {
    if (!activeMission || !steeringInput.trim()) return;
    const pid = activeMission.projectId;
    const [storedAssets, storedScope, storedFindings] = await Promise.all([
      storageManager.getAssets(pid).catch(() => []),
      storageManager.getScope(pid).catch(() => []),
      storageManager.getFindings(pid).catch(() => []),
    ]);
    const graph = new AssetGraph(pid);
    graph.buildFromFlatAssets(storedAssets as unknown as ReconAsset[], pid, storedScope);
    const updated = plannerAgent.planNextIntents(
      {
        ...activeMission,
        steeringCues: [...activeMission.steeringCues, steeringInput.trim()],
      },
      {
        assetGraph: graph,
        scopeRules: storedScope,
        findings: storedFindings as unknown as VulnerabilityFinding[],
      }
    );
    setSteeringInput('');
    setActiveMission(updated);
    await storageManager.saveMission(updated).catch(() => { });
  };

  const handleDreamerConsolidate = async () => {
    if (!activeMission) return;
    const next = agentScheduler.runDreamerPass(activeMission);
    setActiveMission(next);
    await storageManager.saveMission(next).catch(() => { });
  };

  const presetOptions = useMemo(() => {
    return PRESET_PIPELINES.map((p) => ({
      value: p.id,
      label: p.name,
    }));
  }, []);

  const [prevPresetId, setPrevPresetId] = useState(selectedPresetId);
  if (selectedPresetId !== prevPresetId) {
    setPrevPresetId(selectedPresetId);
    const nextPreset = PRESET_PIPELINES.find((p) => p.id === selectedPresetId) || PRESET_PIPELINES[0];
    setCurrentDefinition(nextPreset);
  }

  // Initialize runner from real engagement data (or explicit Sample Data mode)
  useEffect(() => {
    let active = true;
    const preset = PRESET_PIPELINES.find((p) => p.id === selectedPresetId) || PRESET_PIPELINES[0];

    const initRunner = async () => {
      const pid = getActiveProjectId();
      let assets: ReconAsset[] = [];
      let scopeRules: ScopeItem[] = [];
      const apiSpecText = useSampleData ? '' : readApiStudioSpec();

      if (useSampleData) {
        assets = SAMPLE_WORKFLOW_ASSETS;
        scopeRules = SAMPLE_WORKFLOW_SCOPE;
      } else {
        try {
          const [storedAssets, storedScope] = await Promise.all([
            storageManager.getAssets(pid).catch(() => []),
            storageManager.getScope(pid).catch(() => []),
          ]);
          assets = storedAssets.map((a) => ({
            id: a.id,
            url: a.url,
            host: a.host,
            technologies: a.technologies,
            highInterestFlags: a.highInterestFlags,
            statusCode: a.statusCode,
            riskScore: a.riskScore,
          }));

          const scopeByTarget = new Map<string, ScopeItem>();
          for (const s of storedScope) scopeByTarget.set(s.target.toLowerCase(), s);
          for (const s of readLocalScopeItems()) {
            if (!scopeByTarget.has(s.target.toLowerCase())) {
              scopeByTarget.set(s.target.toLowerCase(), s);
            }
          }
          scopeRules = Array.from(scopeByTarget.values());
        } catch {
          // Leave empty cleanly on storage error
        }
      }

      if (!active) return;
      setDataSummary({
        assets: assets.length,
        scope: scopeRules.length,
        hasApiSpec: Boolean(apiSpecText.trim()),
      });

      const newRunner = new PipelineRunner(
        preset,
        {
          projectId: pid,
          rawInput: apiSpecText,
          assets,
          scopeRules,
        },
        (step) => {
          setCurrentDefinition((prev) => ({
            ...prev,
            steps: prev.steps.map((s) => (s.id === step.id ? { ...step } : s)),
          }));
          if (step.logs.length > 0) {
            setAllLogs((prev) => [...prev, ...step.logs]);
          }
        }
      );

      runnerRef.current = newRunner;
      setAllLogs([]);
      setIsWaitingApproval(false);
      setIsRunning(false);
    };

    void initRunner();
    return () => {
      active = false;
    };
  }, [selectedPresetId, useSampleData, dataVersion]);

  const persistDraftFindings = (drafts: VulnerabilityFinding[]) => {
    if (drafts.length === 0) return;
    if (useSampleDataRef.current) {
      setAllLogs((prev) => [
        ...prev,
        `[PREVIEW] Sample Data mode active — ${drafts.length} draft finding(s) kept in memory only (not saved to Report Studio).`,
      ]);
      return;
    }

    const existing = readExistingReportFindings();
    const existingKeys = new Set(
      existing.map((f) => `${(f.title || '').toLowerCase()}|${(f.targetEndpoint || '').toLowerCase()}`)
    );
    let added = 0;
    let skipped = 0;
    const pid = getActiveProjectId();
    for (const draft of drafts) {
      const key = `${draft.title.toLowerCase()}|${(draft.targetEndpoint || '').toLowerCase()}`;
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(key);
      workbenchBridge.addFinding(draft, pid);
      added += 1;
    }
    setAllLogs((prev) => [
      ...prev,
      `[REPORT STUDIO] Filed ${added} heuristic draft finding(s) to Report Studio${skipped > 0 ? ` (${skipped} already existed)` : ''}.`,
    ]);
  };

  const handleRunPipeline = async () => {
    if (!runnerRef.current) return;
    setIsRunning(true);
    setAllLogs((prev) => [...prev, `[PIPELINE] Execution initiated for '${currentDefinition.name}'...`]);

    try {
      const ctx = await runnerRef.current.execute();
      const waiting = runnerRef.current.isWaitingForApproval();
      setIsWaitingApproval(waiting);
      setContextMetrics({
        inScopeCount: ctx.inScopeAssets.length,
        advisoryCount: ctx.flaggedAdvisories.length,
        findingsCount: ctx.draftFindings.length,
        graphNodesCount: ctx.assetGraph ? ctx.assetGraph.getStats().nodeCount : undefined,
        prioritizedCount: ctx.prioritizedItems ? ctx.prioritizedItems.length : undefined,
        regressionCount: ctx.regressionSuites ? ctx.regressionSuites.length : undefined,
      });
      if (!waiting) {
        persistDraftFindings(ctx.draftFindings);
        setAllLogs((prev) => [...prev, `[PIPELINE] Execution completed successfully.`]);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAllLogs((prev) => [...prev, `[PIPELINE ERROR] Execution aborted: ${msg}`]);
    } finally {
      setIsRunning(false);
    }
  };

  const handleApproveCheckpoint = async () => {
    if (!runnerRef.current) return;
    setIsRunning(true);
    setAllLogs((prev) => [...prev, '[APPROVAL] Tester confirmed boundary requirements. Resuming pipeline...']);

    try {
      const ctx = await runnerRef.current.approveAndContinue();
      const waiting = runnerRef.current.isWaitingForApproval();
      setIsWaitingApproval(waiting);
      setContextMetrics({
        inScopeCount: ctx.inScopeAssets.length,
        advisoryCount: ctx.flaggedAdvisories.length,
        findingsCount: ctx.draftFindings.length,
        graphNodesCount: ctx.assetGraph ? ctx.assetGraph.getStats().nodeCount : undefined,
        prioritizedCount: ctx.prioritizedItems ? ctx.prioritizedItems.length : undefined,
        regressionCount: ctx.regressionSuites ? ctx.regressionSuites.length : undefined,
      });
      if (!waiting) {
        persistDraftFindings(ctx.draftFindings);
        setAllLogs((prev) => [...prev, '[PIPELINE] All stages finished.']);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAllLogs((prev) => [...prev, `[PIPELINE ERROR] Execution aborted: ${msg}`]);
    } finally {
      setIsRunning(false);
    }
  };

  const handleReset = () => {
    if (runnerRef.current) {
      runnerRef.current.reset();
      setCurrentDefinition({ ...runnerRef.current.getDefinition() });
      setIsWaitingApproval(false);
      setIsRunning(false);
      setAllLogs([]);
      setContextMetrics({ inScopeCount: 0, advisoryCount: 0, findingsCount: 0 });
    }
  };

  return (
    <div className={styles.container}>
      {/* Top Header */}
      <div className={styles.header}>
        <div className={styles.titleArea}>
          <Workflow size={28} className={styles.titleIcon} />
          <div>
            <h2 className={styles.title}>Assessment Workflow & Pipeline Studio</h2>
            <p className={styles.subtitle}>
              Automated multi-stage assessment orchestration with interactive manual approval checkpoints
            </p>
          </div>
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.btn} ${studioMode === 'pipeline' ? styles.btnPrimary : ''}`}
            onClick={() => setStudioMode('pipeline')}
          >
            Standard Pipelines
          </button>
          <button
            type="button"
            className={`${styles.btn} ${studioMode === 'autonomous' ? styles.btnPrimary : ''}`}
            onClick={() => setStudioMode('autonomous')}
          >
            <Bot size={14} /> Autonomous Mission Control
          </button>
          {studioMode === 'pipeline' && (
            <>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setUseSampleData((prev) => !prev)}
                disabled={isRunning}
                title={
                  useSampleData
                    ? 'Switch back to real engagement data'
                    : 'Load sample acme.corp preview data (findings stay in memory only)'
                }
              >
                {useSampleData ? 'Use Project Data' : 'Sample Data'}
              </button>

              <button
                type="button"
                className={styles.btn}
                onClick={handleReset}
                disabled={isRunning}
                title="Reset all pipeline steps"
              >
                <RotateCcw size={14} /> Reset
              </button>

              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={handleRunPipeline}
                disabled={isRunning || isWaitingApproval}
              >
                <Play size={14} /> {isRunning ? 'Running Stages...' : 'Execute Pipeline'}
              </button>
            </>
          )}

          {onSendToAI && (
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                const stepSummaries = currentDefinition.steps
                  .map((s) => `- ${s.name} [${s.status.toUpperCase()}]: ${s.outputSummary || 'N/A'}`)
                  .join('\n');
                onSendToAI(
                  `Review the execution results of workflow '${currentDefinition.name}':\n\nPipeline Stages:\n${stepSummaries}\n\nMetrics:\n- In-Scope Retained: ${contextMetrics.inScopeCount}\n- Advisories Flagged: ${contextMetrics.advisoryCount}\n- Draft Findings: ${contextMetrics.findingsCount}\n\nPlease generate an assessment debriefing summary.`
                );
              }}
            >
              <Sparkles size={14} color="#a855f7" /> AI Debrief
            </button>
          )}
        </div>
      </div>

      {studioMode === 'autonomous' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {/* Mission Goal Launcher */}
          <div
            style={{
              padding: '0.85rem',
              borderRadius: '10px',
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid rgba(56, 189, 248, 0.22)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
            }}
          >
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                value={objectiveInput}
                onChange={(e) => setObjectiveInput(e.target.value)}
                placeholder="Enter scoped assessment objective (e.g., Audit OpenAPI & verify HTTP endpoints)..."
                style={{
                  flex: '1 1 320px',
                  background: '#020617',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '6px',
                  color: '#f8fafc',
                  padding: '0.45rem 0.65rem',
                  fontSize: '0.82rem',
                }}
              />
              <select
                value={noiseProfile}
                onChange={(e) => setNoiseProfile(e.target.value as NoiseProfile)}
                aria-label="Noise profile"
                style={{
                  background: '#0f172a',
                  color: '#cbd5e1',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '6px',
                  padding: '0.45rem 0.6rem',
                  fontSize: '0.78rem',
                }}
              >
                <option value="quiet">Noise: Quiet (1.2s)</option>
                <option value="balanced">Noise: Balanced (350ms)</option>
                <option value="aggressive">Noise: Aggressive (50ms)</option>
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.75rem', color: '#cbd5e1' }}>
                <input
                  type="checkbox"
                  checked={turboMode}
                  onChange={(e) => setTurboMode(e.target.checked)}
                />
                Guarded Turbo (Read-Only)
              </label>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={() => void handleLaunchAutonomousMission()}
              >
                <Play size={13} /> Launch Autonomous Mission
              </button>
            </div>

            {activeMission && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.76rem', color: '#94a3b8' }}>
                <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                  Status: {activeMission.status.toUpperCase()}
                </span>
                <span>•</span>
                <span>
                  Turns: {activeMission.budget.turnsUsed}/{activeMission.budget.maxTurns}
                </span>
                <span>•</span>
                <span>Tokens: {activeMission.budget.tokensUsed}/{activeMission.budget.maxTokens}</span>
                <span>•</span>
                <span>
                  Intents: {activeMission.intents.filter((i) => i.status === 'completed').length}/
                  {activeMission.intents.length} completed
                </span>

                <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.35rem' }}>
                  {activeMission.status === 'running' && (
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => void agentScheduler.pauseMission(activeMission.id, activeMission.projectId)}
                    >
                      <Pause size={12} /> Pause
                    </button>
                  )}
                  {(activeMission.status === 'paused' || activeMission.status === 'awaiting_approval') && (
                    <button type="button" className={styles.btn} onClick={() => void handleResumeMission()}>
                      <Play size={12} /> Resume
                    </button>
                  )}
                  {activeMission.status !== 'completed' && activeMission.status !== 'cancelled' && (
                    <button
                      type="button"
                      className={styles.btn}
                      style={{ color: '#f87171' }}
                      onClick={() => void agentScheduler.cancelMission(activeMission.id, activeMission.projectId)}
                    >
                      <Square size={12} /> Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => void handleDreamerConsolidate()}
                    title="Consolidate redacted traces into unverified hypotheses (bounded quota)"
                  >
                    <Sparkles size={12} color="#f59e0b" /> Dreamer ({activeMission.dreamerConsolidationCount}/3)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Pending Human Approval Requests */}
          {activeMission && activeMission.approvals.some((a) => a.status === 'pending') && (
            <div className={styles.checkpointBanner}>
              <div className={styles.checkpointContent}>
                <ShieldCheck size={22} color="#fbbf24" />
                <div>
                  <h4 className={styles.checkpointTitle}>Gove-nance Approval Required</h4>
                  {activeMission.approvals
                    .filter((a) => a.status === 'pending')
                    .map((apr) => (
                      <div key={apr.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.35rem' }}>
                        <span style={{ fontSize: '0.78rem', color: '#f8fafc' }}>
                          [{apr.toolId}] {apr.actionSummary} — {apr.reason}
                        </span>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSuccess}`}
                          onClick={async () => {
                            await agentScheduler.resolveApproval(activeMission.id, activeMission.projectId, apr.id, 'approved');
                            await handleResumeMission();
                          }}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className={styles.btn}
                          style={{ color: '#f87171' }}
                          onClick={() =>
                            void agentScheduler.resolveApproval(activeMission.id, activeMission.projectId, apr.id, 'rejected')
                          }
                        >
                          Reject
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* Operator Steering + Active Mission Telemetry */}
          {activeMission && (
            <>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  type="text"
                  value={steeringInput}
                  onChange={(e) => setSteeringInput(e.target.value)}
                  placeholder="Inject live steering directive (e.g., Prioritise openapi contract audit)..."
                  style={{
                    flex: 1,
                    background: '#0f172a',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: '6px',
                    color: '#e2e8f0',
                    padding: '0.38rem 0.6rem',
                    fontSize: '0.78rem',
                  }}
                />
                <button type="button" className={styles.btn} onClick={() => void handleInjectSteering()}>
                  <Compass size={13} /> Steer Planner
                </button>
              </div>

              <ExplorationGraphViewer mission={activeMission} />

              <div className={styles.logConsole}>
                <div className={styles.logHeader}>
                  <span>
                    <Terminal size={14} /> Mission Governance & Worker Audit Log ({activeMission.logs.length})
                  </span>
                </div>
                <div className={styles.logLines}>
                  {activeMission.logs.slice(-15).map((entry) => (
                    <div key={entry.id} className={styles.logLine}>
                      [{entry.actor}] [{entry.level.toUpperCase()}] {entry.message}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Preset Selector */}
          <div className={styles.presetBar}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#94a3b8' }}>Workflow Template:</span>
              <CustomSelect
                value={selectedPresetId}
                onChange={(val) => setSelectedPresetId(val)}
                options={presetOptions}
                disabled={isRunning}
                style={{ minWidth: '320px' }}
              />
            </div>

            <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              {currentDefinition.description}
            </div>
          </div>

          {/* Data Source Status */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              flexWrap: 'wrap',
              padding: '0.45rem 0.75rem',
              borderRadius: '7px',
              background: useSampleData
                ? 'rgba(245, 158, 11, 0.08)'
                : 'rgba(15, 23, 42, 0.45)',
              border: useSampleData
                ? '1px solid rgba(245, 158, 11, 0.3)'
                : '1px solid rgba(148, 163, 184, 0.14)',
              fontSize: '0.74rem',
              color: useSampleData ? '#fde68a' : '#94a3b8',
              flexShrink: 0,
            }}
          >
            <span>
              {useSampleData
                ? 'Preview mode: using sample acme.corp assets & scope (draft findings are not saved to Report Studio).'
                : selectedPresetId === 'pipeline-api-contract'
                  ? dataSummary.hasApiSpec
                    ? 'Connected to active OpenAPI specification from API Studio.'
                    : 'No OpenAPI spec loaded in API Studio yet. Paste or load a spec in API Studio first.'
                  : dataSummary.assets === 0 && dataSummary.scope === 0
                    ? 'No recon assets or scope rules loaded for this project yet. Add data in Recon Hub / Scope Manager, or click Sample Data to preview.'
                    : `Using project data: ${dataSummary.assets} recon asset(s), ${dataSummary.scope} scope rule(s).`}
            </span>
          </div>

          {/* Checkpoint Alert Banner (Waiting for Approval) */}
          {isWaitingApproval && (
            <div className={styles.checkpointBanner}>
              <div className={styles.checkpointContent}>
                <ShieldCheck size={26} color="#fbbf24" />
                <div>
                  <h4 className={styles.checkpointTitle}>Manual Verification Checkpoint Reached</h4>
                  <p className={styles.checkpointText}>
                    The pipeline has paused execution before proceeding to finding generation. Confirm that scope boundaries and correlated advisories are authorized.
                  </p>
                </div>
              </div>

              <button
                type="button"
                className={`${styles.btn} ${styles.btnSuccess}`}
                onClick={handleApproveCheckpoint}
              >
                <CheckCircle size={14} /> Approve Checkpoint & Proceed
              </button>
            </div>
          )}

          {/* Step Flow List */}
          <div className={styles.stepsFlow}>
            {currentDefinition.steps.map((step, idx) => {
              const isCompleted = step.status === 'completed';
              const isRunningStep = step.status === 'running';
              const isWaitingStep = step.status === 'waiting_approval';
              const isFailedStep = step.status === 'failed';

              let cardClass = styles.stepCard;
              if (isRunningStep) cardClass += ` ${styles.stepCardRunning}`;
              if (isWaitingStep) cardClass += ` ${styles.stepCardWaiting}`;
              if (isCompleted) cardClass += ` ${styles.stepCardCompleted}`;
              if (isFailedStep) cardClass += ` ${styles.stepCardFailed}`;

              return (
                <div key={step.id} className={cardClass}>
                  <div className={styles.stepLeft}>
                    <div className={`${styles.stepNumber} ${isCompleted ? styles.stepNumberCompleted : ''}`}>
                      {isCompleted ? '✓' : idx + 1}
                    </div>
                    <div className={styles.stepInfo}>
                      <span className={styles.stepTitle}>{step.name}</span>
                      <span className={styles.stepDesc}>{step.description}</span>
                      {step.outputSummary && (
                        <span className={styles.stepSummary}>→ {step.outputSummary}</span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    {step.executionTimeMs !== undefined && (
                      <span style={{ fontSize: '0.72rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
                        <Clock size={11} /> {step.executionTimeMs}ms
                      </span>
                    )}

                    <span
                      className={`${styles.statusBadge} ${isCompleted
                          ? styles.statusCompleted
                          : isRunningStep
                            ? styles.statusRunning
                            : isWaitingStep
                              ? styles.statusWaiting
                              : isFailedStep
                                ? styles.statusFailed
                                : styles.statusIdle
                        }`}
                    >
                      {isCompleted && <CheckCircle size={11} />}
                      {isFailedStep && <AlertCircle size={11} />}
                      {step.status}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Real-time Execution Logs Drawer */}
          <div className={styles.logConsole}>
            <div className={styles.logHeader}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Terminal size={14} /> Pipeline Execution Console
              </span>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                onClick={() => setShowLogs(!showLogs)}
              >
                {showLogs ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>

            {showLogs && (
              <div className={styles.logLines}>
                {allLogs.length === 0 ? (
                  <span style={{ color: '#64748b' }}>Pipeline engine ready. Click "Execute Pipeline" to start.</span>
                ) : (
                  allLogs.map((log, i) => (
                    <div key={i} className={styles.logLine}>
                      {log}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

