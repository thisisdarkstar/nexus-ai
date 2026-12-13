import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { AssetGraph } from '../../domain/graph/AssetGraph';
import { CoverageLedger } from '../../domain/graph/CoverageLedger';
import { ExplorationGraph } from '../../domain/graph/ExplorationGraph';
import type { ScopeItem, VulnerabilityFinding } from '../../types';
import { evaluateBudget } from './AgentGovernance';
import type {
  AgentIntent,
  MissionRunState,
  NoiseProfile,
} from './types';

export interface CreateMissionParams {
  projectId: string;
  objective: string;
  constraints?: string[];
  scopeRules: ScopeItem[];
  assetGraph: AssetGraph;
  findings?: VulnerabilityFinding[];
  noiseProfile?: NoiseProfile;
  turboMode?: boolean;
  maxConcurrency?: number;
  maxTurns?: number;
  maxTokens?: number;
  codeSnippet?: string;
  openApiSpec?: string;
}

/**
 * PlannerAgent converts a natural-language objective plus canonical AssetGraph/Scope/Findings
 * into a deduplicated, scoped priority queue of AgentIntents tracked on ExplorationGraph.
 */
export class PlannerAgent {
  public createInitialMission(params: CreateMissionParams): MissionRunState {
    const now = Date.now();
    const missionId = `msn-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const goalId = `goal-${missionId}`;
    const explorationGraph = new ExplorationGraph(missionId);
    const coverageLedger = new CoverageLedger(params.projectId);
    coverageLedger.syncFromGraphs(params.assetGraph, explorationGraph, params.findings || []);

    explorationGraph.addNode({
      id: goalId,
      type: 'goal',
      label: params.objective,
      metadata: {
        constraints: params.constraints || [],
        createdAt: now,
      },
    });

    const initialState: MissionRunState = {
      id: missionId,
      projectId: params.projectId,
      goal: {
        id: goalId,
        projectId: params.projectId,
        objective: params.objective,
        constraints: params.constraints || [],
        createdAt: now,
      },
      status: 'planning',
      noiseProfile: params.noiseProfile || 'balanced',
      turboMode: Boolean(params.turboMode),
      maxConcurrency: Math.max(1, Math.min(4, params.maxConcurrency ?? 2)),
      budget: {
        maxTurns: params.maxTurns ?? 20,
        turnsUsed: 0,
        maxTokens: params.maxTokens ?? 40000,
        tokensUsed: 0,
        wrapUpReserveRatio: 0.15,
      },
      intents: [],
      approvals: [],
      steeringCues: [],
      logs: [
        {
          id: `log-init-${now}`,
          timestamp: now,
          actor: 'PlannerAgent',
          level: 'info',
          message: `Initialized autonomous mission "${params.objective}" across ${
            coverageLedger.getCoverageStats().totalInScope
          } in-scope target(s).`,
        },
      ],
      explorationGraph: explorationGraph.toJSON(),
      coverageLedger: coverageLedger.toJSON(),
      candidateFindings: [],
      dreamerConsolidationCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    return this.planNextIntents(initialState, {
      assetGraph: params.assetGraph,
      scopeRules: params.scopeRules,
      findings: params.findings || [],
      codeSnippet: params.codeSnippet,
      openApiSpec: params.openApiSpec,
    });
  }

  public planNextIntents(
    state: MissionRunState,
    context: {
      assetGraph: AssetGraph;
      scopeRules: ScopeItem[];
      findings?: VulnerabilityFinding[];
      codeSnippet?: string;
      openApiSpec?: string;
    }
  ): MissionRunState {
    const explorationGraph = new ExplorationGraph(state.id);
    explorationGraph.fromJSON(state.explorationGraph);
    const coverageLedger = new CoverageLedger(state.projectId);
    coverageLedger.fromJSON(state.coverageLedger);
    coverageLedger.syncFromGraphs(context.assetGraph, explorationGraph, context.findings || []);

    const existingSignatures = new Set(
      state.intents.map((i) => `${i.toolId}::${i.targetAssetId || i.targetUrl || i.title}`)
    );

    const budgetEval = evaluateBudget(state.budget);
    const addedIntents: AgentIntent[] = [];
    const objectiveLower = `${state.goal.objective} ${state.steeringCues.join(' ')}`.toLowerCase();

    const enqueueIntent = (
      spec: Omit<AgentIntent, 'id' | 'missionId' | 'goalId' | 'status' | 'retries' | 'maxRetries' | 'createdAt'>
    ) => {
      const sig = `${spec.toolId}::${spec.targetAssetId || spec.targetUrl || spec.title}`;
      if (existingSignatures.has(sig)) return;
      existingSignatures.add(sig);

      const intentId = `int-${Date.now()}-${state.intents.length + addedIntents.length}`;
      const intent: AgentIntent = {
        ...spec,
        id: intentId,
        missionId: state.id,
        goalId: state.goal.id,
        status: 'pending',
        retries: 0,
        maxRetries: 2,
        createdAt: Date.now(),
      };
      addedIntents.push(intent);

      explorationGraph.addNode({
        id: intentId,
        type: 'intent',
        label: `[${intent.workerRole}] ${intent.title}`,
        status: 'pending',
        workerRole: intent.workerRole,
        assetIds: intent.targetAssetId ? [intent.targetAssetId] : [],
      });
      explorationGraph.addEdge(state.goal.id, intentId, 'spawns');
    };

    if (budgetEval.wrapUpRequired) {
      enqueueIntent({
        title: 'Compile Final Mission Debrief (Wrap-Up Reserve)',
        description: 'Summarize verified findings, coverage frontier gaps, and remediation priorities within remaining budget reserve.',
        workerRole: 'reporter_worker',
        toolId: 'correlate_surface',
        params: {},
        priority: 99,
        requiresApproval: false,
      });
    } else {
      // 1. Always correlate surface advisories once per mission
      if (context.assetGraph.getAllNodes().length > 0) {
        enqueueIntent({
          title: 'Correlate Attack Surface Advisories',
          description: 'Map in-scope endpoints and technology stacks to local CWE advisory patterns.',
          workerRole: 'recon_worker',
          toolId: 'correlate_surface',
          params: {},
          priority: 92,
          requiresApproval: false,
        });
      }

      // 2. OpenAPI spec audit if provided or requested
      if (
        (context.openApiSpec && context.openApiSpec.trim()) ||
        /\b(openapi|swagger|api spec|contract)\b/i.test(objectiveLower)
      ) {
        if (context.openApiSpec?.trim()) {
          enqueueIntent({
            title: 'Audit OpenAPI / Swagger Auth & Risk Matrix',
            description: 'Inspect schema security definitions, unauthenticated routes, and BOLA indicators.',
            workerRole: 'web_api_worker',
            toolId: 'openapi_audit',
            params: { spec: context.openApiSpec },
            priority: 88,
            requiresApproval: false,
          });
        }
      }

      // 3. SAST code scan if code supplied
      if (context.codeSnippet?.trim()) {
        enqueueIntent({
          title: 'Run Heuristic SAST Pattern Audit',
          description: 'Scan supplied code snippet for unsafe sinks and secrets.',
          workerRole: 'code_secret_worker',
          toolId: 'sast_scan',
          params: { code: context.codeSnippet, language: 'python' },
          priority: 85,
          requiresApproval: false,
        });
      }

      // 4. Retest unverified candidates/heuristics if targetEndpoint is in scope
      const candidatePool = [...(context.findings || []), ...state.candidateFindings].filter(
        (f) =>
          f.targetEndpoint &&
          /^https?:\/\//i.test(f.targetEndpoint) &&
          (f.verificationStatus === 'candidate' ||
            f.verificationStatus === 'heuristic' ||
            f.verificationStatus === 'ai_hypothesis') &&
          ScopeEvaluator.isTargetInScope(f.targetEndpoint, context.scopeRules).inScope
      );
      for (const cand of candidatePool.slice(0, 4)) {
        enqueueIntent({
          title: `Retest & Verify Candidate (${cand.id})`,
          description: `Perform 5-axis negative-control verification against ${cand.targetEndpoint}.`,
          workerRole: 'retester_worker',
          toolId: 'retester_verify',
          params: { findingId: cand.id },
          targetUrl: cand.targetEndpoint,
          targetAssetId: `ep:${cand.targetEndpoint}`,
          priority: 90,
          requiresApproval: false,
        });
      }

      // 5. Frontier HTTP probing for untested in-scope endpoints
      const untestedEndpoints = coverageLedger
        .getUntestedTargets(true)
        .filter((e) => e.assetType === 'http_endpoint')
        .slice(0, 6);

      for (const entry of untestedEndpoints) {
        const rawUrl = entry.assetId.startsWith('ep:') ? entry.assetId.slice(3) : entry.targetLabel;
        if (!/^https?:\/\//i.test(rawUrl)) continue;
        if (!ScopeEvaluator.isTargetInScope(rawUrl, context.scopeRules).inScope) continue;
        const highInterest = /(admin|actuator|\.env|auth|login|token|graphql|redirect|url=|id=)/i.test(
          rawUrl
        );
        enqueueIntent({
          title: `Inspect In-Scope Endpoint (${entry.targetLabel})`,
          description: `Perform read-only policy-guarded HTTP replay & evidence fingerprinting against ${rawUrl}.`,
          workerRole: 'web_api_worker',
          toolId: 'http_safe_replay',
          params: { url: rawUrl, method: 'GET' },
          targetAssetId: entry.assetId,
          targetUrl: rawUrl,
          priority: highInterest ? 84 : 62,
          requiresApproval: false,
          isMutating: false,
        });
      }

      // 6. Optional gated external CLI suggestion if explicitly requested by operator
      const firstInScopeDomain = context.scopeRules.find((r) => r.inScope)?.target;
      if (
        firstInScopeDomain &&
        /\b(nmap|nuclei|subfinder|httpx|amass)\b/i.test(objectiveLower)
      ) {
        const toolName = objectiveLower.match(/\b(nmap|nuclei|subfinder|httpx|amass)\b/i)?.[1]?.toLowerCase() || 'nuclei';
        const cleanDomain = firstInScopeDomain.replace(/^\*\./, '');
        enqueueIntent({
          title: `Prepare External ${toolName.toUpperCase()} Scan Command`,
          description: `Validate external scanner argv safety gate and report runner availability for ${cleanDomain}.`,
          workerRole: 'recon_worker',
          toolId: 'external_cli_runner',
          params: { argv: [toolName, '-u', `https://${cleanDomain}`] },
          targetUrl: `https://${cleanDomain}`,
          priority: 75,
          requiresApproval: true,
        });
      }
    }

    coverageLedger.syncFromGraphs(context.assetGraph, explorationGraph, context.findings || []);

    return {
      ...state,
      intents: [...state.intents, ...addedIntents].sort((a, b) => b.priority - a.priority),
      explorationGraph: explorationGraph.toJSON(),
      coverageLedger: coverageLedger.toJSON(),
      updatedAt: Date.now(),
    };
  }
}

export const plannerAgent = new PlannerAgent();
