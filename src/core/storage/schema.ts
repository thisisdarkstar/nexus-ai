import type { MissionRunState } from '../../core/agents/types';
import type {
  CVSSMetrics,
  SecurityChecklistItem,
  VAPTReport,
  VerificationStatus,
} from '../../types';

export const DB_NAME = 'nexus_security_workbench_db';
export const DB_VERSION = 3;

export interface StorageProject {
  id: string;
  name: string;
  clientName?: string;
  targetDomain?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StorageAsset {
  id: string;
  projectId: string;
  url: string;
  host: string;
  port?: number;
  protocol?: 'http' | 'https';
  statusCode?: number;
  title?: string;
  webserver?: string;
  technologies?: string[];
  contentLength?: number;
  highInterestFlags?: string[];
  riskScore?: 'critical' | 'high' | 'medium' | 'low' | 'info';
  source?: string;
  createdAt: number;
}

export interface StorageFinding {
  id: string;
  projectId: string;
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  cweId?: string;
  owaspCategory?: string;
  targetEndpoint?: string;
  file?: string;
  lineStart?: number;
  lineEnd?: number;
  description: string;
  remediation: string;
  pocSteps?: string[];
  references?: string[];
  status:
    | 'open'
    | 'confirmed'
    | 'remediated'
    | 'false_positive'
    | 'wont_fix'
    | 'triaged'
    | 'fixed'
    | 'retested'
    | 'accepted';
  verificationStatus?: VerificationStatus;
  sourceTool?: string;
  cvss?: CVSSMetrics | {
    score: number;
    vectorString: string;
    version: '3.1' | '4.0';
  };
  patchDiff?: {
    original: string;
    patched: string;
  };
  evidenceHashes?: string[];
  evidenceIds?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface StorageEvidence {
  id: string;
  projectId: string;
  title: string;
  type: 'http_trace' | 'source_snippet' | 'screenshot' | 'log_output' | 'raw_record';
  sha256Hash: string;
  timestamp: number;
  content: string;
}

export interface StorageChecklist extends SecurityChecklistItem {
  projectId: string;
  updatedAt: number;
}

export interface StorageReportMeta {
  projectId: string;
  id: string;
  title: string;
  clientName: string;
  targetScope: string;
  assessmentType: VAPTReport['assessmentType'];
  leadTester: string;
  startDate: string;
  endDate: string;
  executiveSummary: string;
  methodology: string;
  status: VAPTReport['status'];
  createdAt: number;
  updatedAt: number;
}

export interface StorageHttpExchange {
  id: string;
  projectId: string;
  method: string;
  url: string;
  requestRaw: string;
  status?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  responseHash?: string;
  timingMs?: number;
  timestamp: number;
}

export type StorageMission = MissionRunState;
