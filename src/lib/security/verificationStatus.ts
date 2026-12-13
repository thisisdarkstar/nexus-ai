import type { VerificationStatus, VulnerabilityFinding } from '../../types';

export interface VerificationMeta {
  value: VerificationStatus;
  label: string;
  shortLabel: string;
  description: string;
  color: string;
  bg: string;
  border: string;
}

export const VERIFICATION_STATUS_META: Record<VerificationStatus, VerificationMeta> = {
  verified: {
    value: 'verified',
    label: 'Verified Exploit / Evidence',
    shortLabel: 'Verified',
    description: 'Independently reproduced or backed by immutable captured evidence.',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(16, 185, 129, 0.35)',
  },
  candidate: {
    value: 'candidate',
    label: 'Candidate (Manual Triage)',
    shortLabel: 'Candidate',
    description: 'Scanner or tester draft awaiting full reproduction proof.',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.35)',
  },
  heuristic: {
    value: 'heuristic',
    label: 'Heuristic Pattern Match',
    shortLabel: 'Heuristic',
    description: 'Automated static regex, OpenAPI lint, or graph heuristic - requires verification.',
    color: '#fbbf24',
    bg: 'rgba(245, 158, 11, 0.14)',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  ai_hypothesis: {
    value: 'ai_hypothesis',
    label: 'AI Hypothesis (Unverified)',
    shortLabel: 'AI Hypothesis',
    description: 'AI-suggested hypothesis or drafted finding - not proof of exploitability.',
    color: '#c084fc',
    bg: 'rgba(168, 85, 247, 0.14)',
    border: 'rgba(168, 85, 247, 0.35)',
  },
  remediated: {
    value: 'remediated',
    label: 'Remediated / Patched',
    shortLabel: 'Remediated',
    description: 'Fix applied or verified resolved against baseline reproduction.',
    color: '#2dd4bf',
    bg: 'rgba(45, 212, 191, 0.14)',
    border: 'rgba(45, 212, 191, 0.35)',
  },
  false_positive: {
    value: 'false_positive',
    label: 'False Positive',
    shortLabel: 'False Positive',
    description: 'Confirmed non-exploitable or mitigated by compensating control.',
    color: '#94a3b8',
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.3)',
  },
  inconclusive: {
    value: 'inconclusive',
    label: 'Inconclusive',
    shortLabel: 'Inconclusive',
    description: 'Testing produced ambiguous results or encountered scope/WAF blocks.',
    color: '#cbd5e1',
    bg: 'rgba(148, 163, 184, 0.12)',
    border: 'rgba(148, 163, 184, 0.25)',
  },
};

export const VERIFICATION_STATUS_OPTIONS: Array<{ value: VerificationStatus; label: string }> = [
  { value: 'verified', label: 'Verified Exploit / Evidence' },
  { value: 'candidate', label: 'Candidate (Manual Triage)' },
  { value: 'heuristic', label: 'Heuristic Pattern Match' },
  { value: 'ai_hypothesis', label: 'AI Hypothesis (Unverified)' },
  { value: 'remediated', label: 'Remediated / Patched' },
  { value: 'false_positive', label: 'False Positive' },
  { value: 'inconclusive', label: 'Inconclusive' },
];

export function resolveVerificationStatus(
  finding: Partial<Pick<VulnerabilityFinding, 'verificationStatus' | 'status' | 'sourceTool' | 'evidenceHashes'>>
): VerificationStatus {
  if (finding.verificationStatus && finding.verificationStatus in VERIFICATION_STATUS_META) {
    return finding.verificationStatus;
  }
  if (finding.status === 'false_positive') return 'false_positive';
  if (finding.status === 'remediated' || finding.status === 'fixed') return 'remediated';

  const source = (finding.sourceTool || '').toLowerCase();
  if (source.includes('copilot') || source.includes('ai')) return 'ai_hypothesis';
  if (source.includes('sast') || source.includes('heuristic') || source.includes('openapi')) {
    return 'heuristic';
  }
  return 'candidate';
}

export function getVerificationMeta(
  finding: Partial<Pick<VulnerabilityFinding, 'verificationStatus' | 'status' | 'sourceTool' | 'evidenceHashes'>>
): VerificationMeta {
  return VERIFICATION_STATUS_META[resolveVerificationStatus(finding)];
}
