import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { redactSensitiveContextText } from './securityFocusStore';
import { resolveVerificationStatus } from './verificationStatus';
import type { HuntingProfile } from '../../services/bounty/huntingProfileStore';
import type { ScopeItem, VulnerabilityFinding } from '../../types';

export interface ReportLintIssue {
  id: string;
  level: 'error' | 'warning';
  code: string;
  message: string;
}

const SECRET_PATTERNS: Array<{ code: string; label: string; re: RegExp }> = [
  { code: 'LEAKED_JWT', label: 'Raw JWT token (eyJ...)', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { code: 'LEAKED_BEARER', label: 'Authorization Bearer token', re: /Bearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/-]{16,}/i },
  { code: 'LEAKED_COOKIE', label: 'Raw Cookie header value', re: /^Cookie:\s*(?!\[REDACTED\]).{10,}/im },
  { code: 'LEAKED_AWS_KEY', label: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { code: 'LEAKED_GITHUB_TOKEN', label: 'GitHub token', re: /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { code: 'LEAKED_PRIVATE_KEY', label: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export function lintFindingForSubmission(params: {
  finding: VulnerabilityFinding;
  renderedContent: string;
  scopeItems: ScopeItem[];
  huntingProfile: HuntingProfile;
}): ReportLintIssue[] {
  const { finding, renderedContent, scopeItems, huntingProfile } = params;
  const issues: ReportLintIssue[] = [];

  // 1. Secret / credential leak scan
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(renderedContent)) {
      issues.push({
        id: `sec-${pat.code}`,
        level: 'error',
        code: pat.code,
        message: `Possible unredacted secret detected: ${pat.label}. Use "Scrub Secrets" before submitting.`,
      });
    }
  }

  // 2. Out-of-scope collision check
  if (finding.targetEndpoint && scopeItems.length > 0) {
    const evalTarget = /^https?:\/\//i.test(finding.targetEndpoint)
      ? finding.targetEndpoint
      : finding.targetEndpoint.includes('.')
      ? `https://${finding.targetEndpoint}`
      : '';
    if (evalTarget) {
      const check = ScopeEvaluator.isTargetInScope(evalTarget, scopeItems);
      if (!check.inScope) {
        issues.push({
          id: 'scope-mismatch',
          level: 'warning',
          code: 'OUT_OF_SCOPE',
          message: `Target "${finding.targetEndpoint}" appears outside authorized scope (${check.reason}).`,
        });
      }
    }
  }

  // 3. Program exclusion check
  const hay = `${finding.title} ${finding.description} ${finding.cweId || ''} ${finding.owaspCategory || ''}`.toLowerCase();
  for (const excl of huntingProfile.excludedVulnClasses) {
    const keywords = excl
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !['with', 'from', 'that', 'this', 'non'].includes(w));
    if (keywords.some((kw) => hay.includes(kw))) {
      issues.push({
        id: `excl-${excl}`,
        level: 'warning',
        code: 'PROGRAM_EXCLUSION',
        message: `May overlap excluded program class: "${excl}". Verify program rules before submitting.`,
      });
    }
  }

  // 4. Quality & epistemic checks
  const verStatus = resolveVerificationStatus(finding);
  if (verStatus !== 'verified') {
    issues.push({
      id: 'epistemic-unverified',
      level: 'warning',
      code: 'UNVERIFIED_STATUS',
      message: `Finding status is "${verStatus}". Confirm reproduction and attach HTTP evidence before submitting.`,
    });
  }

  if (!finding.title || finding.title.trim().length < 10) {
    issues.push({
      id: 'short-title',
      level: 'warning',
      code: 'WEAK_TITLE',
      message: 'Title is very short — include bug class, affected endpoint, and impact.',
    });
  }

  if (!finding.pocSteps || finding.pocSteps.length < 2) {
    issues.push({
      id: 'missing-poc',
      level: 'warning',
      code: 'THIN_POC',
      message: 'Add at least 2 clear reproduction steps for triage engineers.',
    });
  }

  if (!finding.description || finding.description.trim().length < 30) {
    issues.push({
      id: 'thin-desc',
      level: 'warning',
      code: 'THIN_DESCRIPTION',
      message: 'Description is brief — expand root cause and exploit prerequisites.',
    });
  }

  return issues;
}

export function scrubReportSecrets(text: string): string {
  return redactSensitiveContextText(text)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED_JWT]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]')
    .replace(/\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
}
