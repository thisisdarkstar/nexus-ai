import { AssetGraph } from '../../domain/graph/AssetGraph';
import { CoverageLedger } from '../../domain/graph/CoverageLedger';
import { ExplorationGraph } from '../../domain/graph/ExplorationGraph';
import { estimateTokens } from '../../lib/tokens';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { storageManager } from '../storage/StorageManager';
import {
  executeWorkbenchTool,
  type ToolExecutionResult,
  type WorkbenchToolId,
} from '../tools/workbenchTools';
import {
  computePacingDelayMs,
  evaluateBudget,
  evaluateIntentGovernance,
} from './AgentGovernance';
import { dreamerService } from './DreamerService';
import { retesterAgent, type RetestInput, type RetestResult } from './RetesterAgent';
import type { ScopeItem, VulnerabilityFinding } from '../../types';
import type {
  AgentIntent,
  AgentLogEntry,
  ApprovalRequest,
  MissionRunState,
} from './types';

export interface SchedulerHooks {
  toolExecutor?: (
    toolId: WorkbenchToolId,
    params: Record<string, unknown>,
    ctx: { projectId: string; scopeRules: ScopeItem[] }
  ) => Promise<ToolExecutionResult>;
  retestExecutor?: (input: RetestInput) => Promise<RetestResult>;
  pacingDelayOverrideMs?: number;
}

/**
 * Persistent IDB-backed concurrent worker scheduler supporting AbortController
 * pause/resume/cancellation, human approval gates, noise pacing, and Dreamer passes.
 */
export class AgentScheduler {
  private abortControllers = new Map<string, AbortController>();
  private runningMissionLoops = new Map<string, Promise<MissionRunState>>();
  private listeners = new Map<string, Set<(state: MissionRunState) => void>>();

  public subscribe(missionId: string, listener: (state: MissionRunState) => void): () => void {
    if (!this.listeners.has(missionId)) {
      this.listeners.set(missionId, new Set());
    }
    this.listeners.get(missionId)!.add(listener);
    return () => {
      this.listeners.get(missionId)?.delete(listener);
    };
  }

  private emit(state: MissionRunState): void {
    this.listeners.get(state.id)?.forEach((fn) => {
      try {
        fn(state);
      } catch {
        // ignore listener failure
      }
    });
  }

  private appendLog(
    state: MissionRunState,
    actor: string,
    level: AgentLogEntry['level'],
    message: string,
    intentId?: string
  ): void {
    state.logs.push({
      id: `log-${Date.now()}-${state.logs.length}`,
      timestamp: Date.now(),
      actor,
      level,
      message,
      intentId,
    });
  }

  private async persistAndEmit(state: MissionRunState): Promise<void> {
    state.updatedAt = Date.now();
    await storageManager.saveMission(state).catch(() => { });
    this.emit({ ...state });
  }

  public async runMission(
    initialState: MissionRunState,
    options: {
      scopeRules?: ScopeItem[];
      assetGraph?: AssetGraph;
      findings?: VulnerabilityFinding[];
      hooks?: SchedulerHooks;
    } = {}
  ): Promise<MissionRunState> {
    const existingLoop = this.runningMissionLoops.get(initialState.id);
    if (existingLoop) return existingLoop;

    const controller = new AbortController();
    this.abortControllers.set(initialState.id, controller);

    const loopPromise = this.executeLoop(initialState, controller.signal, options).finally(() => {
      this.runningMissionLoops.delete(initialState.id);
      this.abortControllers.delete(initialState.id);
    });

    this.runningMissionLoops.set(initialState.id, loopPromise);
    return loopPromise;
  }

  private async executeLoop(
    rawState: MissionRunState,
    signal: AbortSignal,
    options: {
      scopeRules?: ScopeItem[];
      assetGraph?: AssetGraph;
      findings?: VulnerabilityFinding[];
      hooks?: SchedulerHooks;
    }
  ): Promise<MissionRunState> {
    const state: MissionRunState = structuredClone(rawState);
    if (state.status === 'cancelled' || state.status === 'completed') {
      return state;
    }

    const scopeRules =
      options.scopeRules ?? (await storageManager.getScope(state.projectId).catch(() => []));
    const explorationGraph = new ExplorationGraph(state.id);
    explorationGraph.fromJSON(state.explorationGraph);
    const coverageLedger = new CoverageLedger(state.projectId);
    coverageLedger.fromJSON(state.coverageLedger);

    state.status = 'running';
    await this.persistAndEmit(state);

    let consecutiveThrottles = 0;

    while (!signal.aborted) {
      const latestSaved = await storageManager.getMission(state.id, state.projectId).catch(() => null);
      if (latestSaved && (latestSaved.status === 'paused' || latestSaved.status === 'cancelled')) {
        state.status = latestSaved.status;
        return state;
      }

      const budgetStatus = evaluateBudget(state.budget);
      if (!budgetStatus.allowed) {
        this.appendLog(state, 'AgentGovernance', 'governance', budgetStatus.reason || 'Budget exhausted.');
        break;
      }

      const pending = state.intents.filter((i) => i.status === 'pending');
      if (pending.length === 0) {
        break;
      }

      const batch = pending
        .sort((a, b) => b.priority - a.priority)
        .slice(0, Math.max(1, state.maxConcurrency));

      let gatedAny = false;
      const runnableBatch: AgentIntent[] = [];

      for (const intent of batch) {
        const decision = evaluateIntentGovernance(intent, state.turboMode, scopeRules);
        if (!decision.permitted) {
          intent.status = 'failed';
          intent.error = decision.reason;
          intent.completedAt = Date.now();
          this.appendLog(state, 'AgentGovernance', 'governance', decision.reason, intent.id);
          if (intent.targetAssetId) {
            coverageLedger.recordAttempt(intent.targetAssetId, 'blocked', decision.reason);
          }
          explorationGraph.addNode({
            id: intent.id,
            type: 'intent',
            label: intent.title,
            status: 'failed',
            metadata: { error: decision.reason },
          });
          continue;
        }

        if (decision.requiresApproval) {
          const alreadyApproved = state.approvals.some(
            (a) => a.intentId === intent.id && a.status === 'approved'
          );
          if (!alreadyApproved) {
            intent.status = 'awaiting_approval';
            gatedAny = true;
            const existingReq = state.approvals.find((a) => a.intentId === intent.id);
            if (!existingReq) {
              const req: ApprovalRequest = {
                id: `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                intentId: intent.id,
                toolId: intent.toolId,
                actionSummary: intent.title,
                target: intent.targetUrl,
                reason: decision.reason,
                status: 'pending',
                requestedAt: Date.now(),
              };
              state.approvals.push(req);
            }
            this.appendLog(
              state,
              'AgentGovernance',
              'governance',
              `Paused intent "${intent.title}" awaiting human approval.`,
              intent.id
            );
            continue;
          }
        }

        if (decision.autoApprovedByTurbo) {
          this.appendLog(
            state,
            'AgentGovernance',
            'info',
            `Turbo Mode auto-approved non-mutating check "${intent.title}".`,
            intent.id
          );
        }

        intent.status = 'running';
        intent.startedAt = Date.now();
        runnableBatch.push(intent);
      }

      await this.persistAndEmit(state);

      if (runnableBatch.length === 0) {
        if (gatedAny) {
          state.status = 'awaiting_approval';
          await this.persistAndEmit(state);
          return state;
        }
        continue;
      }

      // Respect pacing delay before firing batch
      const delayMs =
        options.hooks?.pacingDelayOverrideMs ??
        computePacingDelayMs(state.noiseProfile, consecutiveThrottles);
      if (delayMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }

      if (signal.aborted) break;

      await Promise.all(
        runnableBatch.map(async (intent) => {
          const actionId = `act-${intent.id}-${intent.retries}`;
          try {
            if (intent.toolId === 'retester_verify') {
              const findingId = String(intent.params.findingId || '');
              const targetFinding =
                options.findings?.find((f) => f.id === findingId) ||
                state.candidateFindings.find((f) => f.id === findingId);
              if (!targetFinding) {
                throw new Error(`Candidate finding "${findingId}" not found for retesting.`);
              }
              const retester = options.hooks?.retestExecutor || ((inp) => retesterAgent.verifyFinding(inp));
              const res = await retester({
                finding: targetFinding,
                projectId: state.projectId,
                scopeRules,
              });

              intent.status = 'completed';
              intent.outputSummary = `Verdict: ${res.verdict.toUpperCase()} - ${res.rationale}`;
              intent.completedAt = Date.now();
              state.budget.turnsUsed += 1;
              state.budget.tokensUsed += estimateTokens(res.rationale);

              if (res.verdict === 'verified' || res.verdict === 'remediated') {
                workbenchBridge.updateFinding(
                  findingId,
                  {
                    verificationStatus: res.verdict,
                    evidenceHashes: res.evidenceHash
                      ? Array.from(new Set([...(targetFinding.evidenceHashes || []), res.evidenceHash]))
                      : targetFinding.evidenceHashes,
                  },
                  state.projectId
                );
              }

              explorationGraph.addNode({
                id: actionId,
                type: 'action',
                label: `Retester replay on ${targetFinding.targetEndpoint || findingId}`,
                workerRole: 'retester_worker',
                assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
              });
              explorationGraph.addEdge(intent.id, actionId, 'executes');

              const verNodeId = `ver-${intent.id}`;
              explorationGraph.addNode({
                id: verNodeId,
                type: 'verification',
                label: `${res.verdict.toUpperCase()}: ${res.rationale}`,
                status: res.verdict,
                origin: 'retester',
                workerRole: 'retester_worker',
                assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
                evidenceIds: res.evidenceId ? [res.evidenceId] : [],
              });
              explorationGraph.addEdge(
                actionId,
                verNodeId,
                res.verdict === 'remediated' ? 'negated_by' : 'proves'
              );
              if (intent.targetAssetId) {
                coverageLedger.recordAttempt(
                  intent.targetAssetId,
                  res.verdict === 'verified' ? 'verified' : 'attempted',
                  res.rationale
                );
              }
              this.appendLog(state, 'RetesterAgent', 'info', res.rationale, intent.id);
              return;
            }

            const runner = options.hooks?.toolExecutor || executeWorkbenchTool;
            const toolResult = await runner(
              intent.toolId as WorkbenchToolId,
              intent.params,
              { projectId: state.projectId, scopeRules }
            );

            state.budget.turnsUsed += 1;
            state.budget.tokensUsed += estimateTokens(toolResult.summary);

            if (
              toolResult.status === 'error' &&
              /429|503|rate|timeout/i.test(toolResult.summary) &&
              intent.retries < intent.maxRetries
            ) {
              consecutiveThrottles += 1;
              intent.retries += 1;
              intent.status = 'pending';
              this.appendLog(
                state,
                intent.workerRole,
                'warn',
                `Transient error on "${intent.title}" (retry ${intent.retries}/${intent.maxRetries}): ${toolResult.summary}`,
                intent.id
              );
              return;
            }

            consecutiveThrottles = 0;
            intent.status = toolResult.status === 'blocked' ? 'failed' : 'completed';
            intent.outputSummary = toolResult.summary;
            intent.completedAt = Date.now();

            explorationGraph.addNode({
              id: actionId,
              type: 'action',
              label: `${intent.toolId}: ${toolResult.summary}`,
              workerRole: intent.workerRole,
              assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
              evidenceIds: toolResult.evidenceIds || [],
              origin: 'tool',
            });
            explorationGraph.addEdge(intent.id, actionId, 'executes');

            if (toolResult.facts && toolResult.facts.length > 0) {
              toolResult.facts.forEach((factText, fIdx) => {
                const factId = `fact-${intent.id}-${fIdx}`;
                explorationGraph.addNode({
                  id: factId,
                  type: 'fact',
                  label: factText,
                  origin: 'tool',
                  workerRole: intent.workerRole,
                  assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
                  evidenceIds: toolResult.evidenceIds || [],
                });
                explorationGraph.addEdge(actionId, factId, 'yields');
              });
            }

            if (toolResult.findings && toolResult.findings.length > 0) {
              for (const f of toolResult.findings) {
                state.candidateFindings.push(f);
                const findNodeId = `exfind-${f.id}-${Date.now()}`;
                explorationGraph.addNode({
                  id: findNodeId,
                  type: 'finding',
                  label: `[${f.severity.toUpperCase()}] ${f.title}`,
                  status: f.verificationStatus || 'heuristic',
                  origin: 'tool',
                  workerRole: intent.workerRole,
                  assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
                });
                explorationGraph.addEdge(actionId, findNodeId, 'yields');
              }
            }

            if (intent.targetAssetId) {
              coverageLedger.recordAttempt(
                intent.targetAssetId,
                toolResult.status === 'blocked' ? 'blocked' : 'attempted',
                toolResult.summary
              );
            }

            this.appendLog(state, intent.workerRole, 'info', toolResult.summary, intent.id);
          } catch (err) {
            intent.retries += 1;
            const errMsg = err instanceof Error ? err.message : String(err);
            if (intent.retries <= intent.maxRetries && /timeout|network|429|503/i.test(errMsg)) {
              intent.status = 'pending';
              this.appendLog(state, intent.workerRole, 'warn', `Retrying "${intent.title}": ${errMsg}`, intent.id);
            } else {
              intent.status = 'failed';
              intent.error = errMsg;
              intent.completedAt = Date.now();
              this.appendLog(state, intent.workerRole, 'error', `Intent failed: ${errMsg}`, intent.id);
            }
          }
        })
      );

      state.explorationGraph = explorationGraph.toJSON();
      state.coverageLedger = coverageLedger.toJSON();
      await this.persistAndEmit(state);
    }

    if (signal.aborted) {
      const saved = await storageManager.getMission(state.id, state.projectId).catch(() => null);
      if (saved && saved.status === 'paused') {
        state.status = 'paused';
        state.intents.forEach((i) => {
          if (i.status === 'running') i.status = 'pending';
        });
      } else {
        state.status = 'cancelled';
        state.intents.forEach((i) => {
          if (i.status === 'running' || i.status === 'pending' || i.status === 'awaiting_approval') {
            i.status = 'cancelled';
          }
        });
      }
    } else if (state.intents.some((i) => i.status === 'awaiting_approval')) {
      state.status = 'awaiting_approval';
    } else {
      state.status = 'completed';
      const cov = coverageLedger.getCoverageStats();
      state.executiveSummary = `Mission "${state.goal.objective}" completed ${state.intents.filter((i) => i.status === 'completed').length
        }/${state.intents.length} intents (${cov.coveragePercent}% in-scope frontier coverage, ${state.candidateFindings.length
        } candidate finding(s) recorded).`;
      this.appendLog(state, 'PlannerAgent', 'info', state.executiveSummary);
    }

    state.explorationGraph = explorationGraph.toJSON();
    state.coverageLedger = coverageLedger.toJSON();
    await this.persistAndEmit(state);
    return state;
  }

  public async pauseMission(missionId: string, projectId: string): Promise<MissionRunState | null> {
    const saved = await storageManager.getMission(missionId, projectId);
    if (!saved) return null;
    saved.status = 'paused';
    saved.intents = saved.intents.map((i) =>
      i.status === 'running' ? { ...i, status: 'pending' } : i
    );
    this.appendLog(saved, 'Operator', 'governance', 'Mission paused by operator (resumable from IDB).');
    await this.persistAndEmit(saved);
    this.abortControllers.get(missionId)?.abort();
    return saved;
  }

  public async cancelMission(missionId: string, projectId: string): Promise<MissionRunState | null> {
    const saved = await storageManager.getMission(missionId, projectId);
    if (!saved) return null;
    saved.status = 'cancelled';
    saved.intents = saved.intents.map((i) =>
      i.status === 'running' || i.status === 'pending' || i.status === 'awaiting_approval'
        ? { ...i, status: 'cancelled' }
        : i
    );
    this.appendLog(saved, 'Operator', 'governance', 'Mission cancelled by operator.');
    await this.persistAndEmit(saved);
    this.abortControllers.get(missionId)?.abort();
    return saved;
  }

  public async resolveApproval(
    missionId: string,
    projectId: string,
    approvalId: string,
    decision: 'approved' | 'rejected'
  ): Promise<MissionRunState | null> {
    const saved = await storageManager.getMission(missionId, projectId);
    if (!saved) return null;

    const approval = saved.approvals.find((a) => a.id === approvalId);
    if (!approval) return saved;
    approval.status = decision;
    approval.resolvedAt = Date.now();
    approval.resolvedBy = 'human';

    const intent = saved.intents.find((i) => i.id === approval.intentId);
    if (intent) {
      intent.status = decision === 'approved' ? 'pending' : 'cancelled';
    }
    this.appendLog(
      saved,
      'Operator',
      'governance',
      `Approval "${approval.actionSummary}" ${decision.toUpperCase()} by human operator.`,
      approval.intentId
    );
    if (decision === 'approved') {
      saved.status = 'pending' as unknown as MissionRunState['status'];
      saved.status = 'running';
    }
    await this.persistAndEmit(saved);
    return saved;
  }

  public runDreamerPass(mission: MissionRunState): MissionRunState {
    const exGraph = new ExplorationGraph(mission.id);
    exGraph.fromJSON(mission.explorationGraph);
    const ledger = new CoverageLedger(mission.projectId);
    ledger.fromJSON(mission.coverageLedger);

    const report = dreamerService.consolidate({
      missionId: mission.id,
      explorationGraph: exGraph,
      coverageLedger: ledger,
      priorConsolidations: mission.dreamerConsolidationCount,
    });

    const nextState: MissionRunState = {
      ...mission,
      explorationGraph: exGraph.toJSON(),
      dreamerConsolidationCount: report.skippedReason
        ? mission.dreamerConsolidationCount
        : mission.dreamerConsolidationCount + 1,
      logs: [
        ...mission.logs,
        {
          id: `log-dreamer-${Date.now()}`,
          timestamp: Date.now(),
          actor: 'DreamerService',
          level: report.skippedReason ? 'warn' : 'info',
          message:
            report.skippedReason ||
            `Dreamer consolidated worker traces into ${report.generatedHintsCount} unverified hint(s).`,
        },
      ],
      updatedAt: Date.now(),
    };
    return nextState;
  }
}

export const agentScheduler = new AgentScheduler();
