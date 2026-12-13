import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { evidenceVault } from '../../domain/evidence/EvidenceVault';
import { replayService, type ReplayDispatchResponse } from '../../services/ReplayService';
import type { ScopeItem, VerificationStatus, VulnerabilityFinding } from '../../types';
import type { HttpMethod } from '../policy/ExecutionPolicyGuard';

export interface FiveAxisChecklist {
  inScopeAuthorized: boolean;
  targetReachable: boolean;
  preconditionsPresent: boolean;
  negativeControlDifferentiated: boolean;
  evidenceIntegrityBound: boolean;
}

export interface RetestResult {
  findingId: string;
  verdict: Extract<VerificationStatus, 'verified' | 'remediated' | 'inconclusive'>;
  axes: FiveAxisChecklist;
  rationale: string;
  evidenceId?: string;
  evidenceHash?: string;
  testedAt: number;
}

export type RetestReplayFn = (
  url: string,
  method: HttpMethod,
  projectId: string
) => Promise<ReplayDispatchResponse>;

export interface RetestInput {
  finding: VulnerabilityFinding;
  projectId: string;
  scopeRules: ScopeItem[];
  negativeControlUrl?: string;
  method?: HttpMethod;
  replayFn?: RetestReplayFn;
}

/**
 * RetesterAgent executes ARTEX-style 5-axis verification paired with a negative control check.
 * It NEVER creates new speculative findings; it only validates candidates or remediations honestly.
 */
export class RetesterAgent {
  public async verifyFinding(input: RetestInput): Promise<RetestResult> {
    const { finding, projectId, scopeRules } = input;
    const testedAt = Date.now();
    const targetUrl = (finding.targetEndpoint || '').trim();

    const axes: FiveAxisChecklist = {
      inScopeAuthorized: false,
      targetReachable: false,
      preconditionsPresent: Boolean(targetUrl && /^https?:\/\//i.test(targetUrl)),
      negativeControlDifferentiated: false,
      evidenceIntegrityBound: Boolean(finding.evidenceHashes && finding.evidenceHashes.length > 0),
    };

    if (!axes.preconditionsPresent) {
      return {
        findingId: finding.id,
        verdict: 'inconclusive',
        axes,
        rationale:
          'Finding lacks an HTTP(S) targetEndpoint required for automated negative-control verification.',
        testedAt,
      };
    }

    // Axis 1: Fail-Closed Scope Check
    const scopeRes = ScopeEvaluator.isTargetInScope(targetUrl, scopeRules);
    axes.inScopeAuthorized = scopeRes.inScope;
    if (!scopeRes.inScope) {
      return {
        findingId: finding.id,
        verdict: 'inconclusive',
        axes,
        rationale: `Verification halted by fail-closed scope gate: ${scopeRes.reason}`,
        testedAt,
      };
    }

    const parsed = new URL(targetUrl);
    const controlUrl =
      input.negativeControlUrl || `${parsed.origin}/?nexus_neg_ctrl=benign_check`;
    const method: HttpMethod = input.method || 'GET';

    const dispatch: RetestReplayFn =
      input.replayFn ||
      ((url, m, pid) =>
        replayService.dispatchAuthorizedRequest(
          {
            id: `retest-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            url,
            method: m,
            headers: {},
            isMutatingApproved: false,
            initiator: 'RetesterAgent',
          },
          pid
        ));

    const [baselineRes, proofRes] = await Promise.all([
      dispatch(controlUrl, 'GET', projectId),
      dispatch(targetUrl, method, projectId),
    ]);

    if (!proofRes.validation.allowed) {
      return {
        findingId: finding.id,
        verdict: 'inconclusive',
        axes,
        rationale: `Verification blocked by ExecutionPolicyGuard [${proofRes.validation.rejectionCode}]: ${proofRes.validation.reason}`,
        testedAt,
      };
    }

    axes.targetReachable = proofRes.success && baselineRes.success;
    if (!axes.targetReachable) {
      return {
        findingId: finding.id,
        verdict: 'inconclusive',
        axes,
        rationale: `Target or negative control unreachable/blocked (proof error: ${proofRes.error || 'none'}, baseline error: ${baselineRes.error || 'none'}).`,
        testedAt,
      };
    }

    const proofStatus = proofRes.status ?? 0;
    const baseStatus = baselineRes.status ?? 0;
    const proofBody = proofRes.body || '';
    const baseBody = baselineRes.body || '';

    // Check explicit blocked/fixed response codes (401/403/404/410)
    if (proofStatus === 401 || proofStatus === 403 || proofStatus === 404 || proofStatus === 410) {
      return {
        findingId: finding.id,
        verdict: 'remediated',
        axes,
        rationale: `Target returned HTTP ${proofStatus} during verification replay; previously reported exposure no longer returns exploitable output.`,
        testedAt,
      };
    }

    // Compare proof response against benign negative control
    const statusDiffers = proofStatus !== baseStatus;
    const bodyDiffersMeaningfully =
      proofBody.length > 0 &&
      proofBody !== baseBody &&
      proofRes.responseHash !== baselineRes.responseHash;

    axes.negativeControlDifferentiated = statusDiffers || bodyDiffersMeaningfully;

    if (!axes.negativeControlDifferentiated) {
      return {
        findingId: finding.id,
        verdict: 'inconclusive',
        axes,
        rationale: `Proof response (HTTP ${proofStatus}) matched negative control baseline (${baseStatus}) identically; cannot confirm exploitability delta.`,
        testedAt,
      };
    }

    // Bind cryptographic verification snapshot to EvidenceVault
    const evRecord = await evidenceVault.recordEvidence({
      projectId,
      title: `Retest Verification Proof: ${finding.id}`,
      type: 'http_trace',
      content: JSON.stringify(
        {
          findingId: finding.id,
          targetUrl,
          controlUrl,
          baselineStatus: baseStatus,
          proofStatus,
          baselineLength: baseBody.length,
          proofLength: proofBody.length,
          proofSnippet: proofBody.slice(0, 1500),
        },
        null,
        2
      ),
    });

    axes.evidenceIntegrityBound = true;

    return {
      findingId: finding.id,
      verdict: 'verified',
      axes,
      rationale: `Verified delta vs negative control (proof HTTP ${proofStatus} vs baseline HTTP ${baseStatus}). Bound SHA-256 evidence: ${evRecord.sha256Hash.slice(0, 16)}…`,
      evidenceId: evRecord.id,
      evidenceHash: evRecord.sha256Hash,
      testedAt,
    };
  }
}

export const retesterAgent = new RetesterAgent();
