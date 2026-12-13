import type { VerificationStatus, VulnerabilityFinding } from '../../types';

export type WorkerRole =
  | 'planner'
  | 'recon_worker'
  | 'web_api_worker'
  | 'code_secret_worker'
  | 'retester_worker'
  | 'reporter_worker'
  | 'dreamer';

export type NoiseProfile = 'quiet' | 'balanced' | 'aggressive';

export type IntentStatus =
  | 'pending'
  | 'claimed'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type MissionStatus =
  | 'idle'
  | 'planning'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'wrapping_up'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type ExplorationNodeType =
  | 'goal'
  | 'intent'
  | 'action'
  | 'fact'
  | 'finding'
  | 'hint'
  | 'verification';

export type ExplorationEdgeType =
  | 'spawns'
  | 'executes'
  | 'yields'
  | 'derived_from'
  | 'proves'
  | 'negated_by';

export interface ExplorationNode {
  id: string;
  missionId: string;
  type: ExplorationNodeType;
  label: string;
  status?: IntentStatus | VerificationStatus;
  workerRole?: WorkerRole;
  assetIds?: string[];
  evidenceIds?: string[];
  origin?: 'agent' | 'tool' | 'dreamer' | 'retester' | 'human';
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface ExplorationEdge {
  id: string;
  missionId: string;
  sourceId: string;
  targetId: string;
  relationship: ExplorationEdgeType;
  createdAt: number;
}

export interface ExplorationAnchor {
  id: string;
  explorationNodeId: string;
  assetId: string;
  evidenceIds: string[];
  createdAt: number;
}

export interface ExplorationGraphSnapshot {
  version: '1.0';
  missionId: string;
  nodes: ExplorationNode[];
  edges: ExplorationEdge[];
  anchors: ExplorationAnchor[];
}

export type TargetCoverageStatus =
  | 'untested'
  | 'queued'
  | 'attempted'
  | 'verified'
  | 'blocked';

export interface CoverageEntry {
  assetId: string;
  targetLabel: string;
  assetType: string;
  inScope: boolean;
  status: TargetCoverageStatus;
  attemptsCount: number;
  lastAttemptedAt?: number;
  linkedFindingIds: string[];
  notes?: string;
}

export interface CoverageLedgerSnapshot {
  projectId: string;
  entries: CoverageEntry[];
  updatedAt: number;
}

export interface AssessmentGoal {
  id: string;
  projectId: string;
  objective: string;
  constraints: string[];
  createdAt: number;
}

export interface ExecutionBudget {
  maxTurns: number;
  turnsUsed: number;
  maxTokens: number;
  tokensUsed: number;
  wrapUpReserveRatio: number; // e.g., 0.15 -> trigger wrap-up when <= 15% remains
}

export interface ApprovalRequest {
  id: string;
  intentId: string;
  toolId: string;
  actionSummary: string;
  target?: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: number;
  resolvedAt?: number;
  resolvedBy?: 'human' | 'turbo';
}

export interface AgentIntent {
  id: string;
  missionId: string;
  goalId: string;
  title: string;
  description: string;
  workerRole: WorkerRole;
  toolId: string;
  params: Record<string, unknown>;
  targetAssetId?: string;
  targetUrl?: string;
  priority: number; // 1 (lowest) - 100 (highest)
  requiresApproval: boolean;
  isMutating?: boolean;
  status: IntentStatus;
  retries: number;
  maxRetries: number;
  error?: string;
  outputSummary?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
}

export interface AgentLogEntry {
  id: string;
  timestamp: number;
  actor: string;
  level: 'info' | 'warn' | 'error' | 'governance';
  message: string;
  intentId?: string;
}

export interface MissionRunState {
  id: string;
  projectId: string;
  goal: AssessmentGoal;
  status: MissionStatus;
  noiseProfile: NoiseProfile;
  turboMode: boolean;
  maxConcurrency: number;
  budget: ExecutionBudget;
  intents: AgentIntent[];
  approvals: ApprovalRequest[];
  steeringCues: string[];
  logs: AgentLogEntry[];
  explorationGraph: ExplorationGraphSnapshot;
  coverageLedger: CoverageLedgerSnapshot;
  candidateFindings: VulnerabilityFinding[];
  dreamerConsolidationCount: number;
  executiveSummary?: string;
  createdAt: number;
  updatedAt: number;
}
