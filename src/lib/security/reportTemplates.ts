import type { VulnerabilityFinding } from '../../types';
import { resolveVerificationStatus } from './verificationStatus';

export type BountyPlatformTemplate =
  | 'standard'
  | 'hackerone'
  | 'bugcrowd'
  | 'intigriti'
  | 'yeswehack'
  | 'immunefi';

export const PLATFORM_TEMPLATE_OPTIONS: Array<{ value: BountyPlatformTemplate; label: string }> = [
  { value: 'hackerone', label: 'HackerOne Format' },
  { value: 'bugcrowd', label: 'Bugcrowd Format (with VRT)' },
  { value: 'intigriti', label: 'Intigriti Format' },
  { value: 'yeswehack', label: 'YesWeHack Format' },
  { value: 'immunefi', label: 'Immunefi (Web3 / Smart Contract)' },
  { value: 'standard', label: 'Classic Bug Bounty Markdown' },
];

const VRT_MAPPINGS: Array<{ match: RegExp; vrt: string }> = [
  { match: /cwe-639|idor|bola|insecure direct object/, vrt: 'Broken Access Control (BAC) > Insecure Direct Object References (IDOR)' },
  { match: /cwe-863|cwe-285|bfla|privilege escalation|403 bypass/, vrt: 'Broken Access Control (BAC) > Privilege Escalation' },
  { match: /cwe-89|sql injection|sqli/, vrt: 'Server-Side Injection > SQL Injection (SQLi)' },
  { match: /cwe-79|\bxss\b|cross-site scripting/, vrt: 'Cross-Site Scripting (XSS) > Reflected / Stored XSS' },
  { match: /cwe-918|ssrf|server-side request/, vrt: 'Server-Side Injection > Server-Side Request Forgery (SSRF)' },
  { match: /cwe-78|cwe-94|command injection|\brce\b/, vrt: 'Server-Side Injection > Remote Code Execution (RCE)' },
  { match: /cwe-1336|ssti|template injection/, vrt: 'Server-Side Injection > Server-Side Template Injection (SSTI)' },
  { match: /cwe-22|cwe-98|path traversal|\blfi\b/, vrt: 'Server Security Misconfiguration > Path Traversal / LFI' },
  { match: /cwe-352|csrf|cross-site request forgery/, vrt: 'Cross-Site Request Forgery (CSRF)' },
  { match: /cwe-601|open redirect/, vrt: 'Unvalidated Redirects and Forwards > Open Redirect' },
  { match: /cwe-611|xxe|external entity/, vrt: 'Server-Side Injection > XML External Entity Injection (XXE)' },
  { match: /cwe-434|file upload/, vrt: 'Server Security Misconfiguration > Unrestricted File Upload' },
  { match: /cwe-347|jwt|oauth|saml/, vrt: 'Broken Authentication and Session Management > Authentication Bypass' },
  { match: /cwe-308|2fa|mfa/, vrt: 'Broken Authentication and Session Management > 2FA Bypass' },
  { match: /cwe-942|cors/, vrt: 'Server Security Misconfiguration > Misconfigured CORS' },
  { match: /cwe-502|deserial/, vrt: 'Server-Side Injection > Insecure Deserialization' },
  { match: /cwe-1321|prototype pollution/, vrt: 'Client-Side Injection > Prototype Pollution' },
  { match: /cwe-362|race condition/, vrt: 'Application-Level Denial / Business Logic > Race Condition' },
  { match: /subdomain takeover|dangling dns/, vrt: 'Server Security Misconfiguration > Subdomain Takeover' },
  { match: /cwe-200|secret|api key|credential leak/, vrt: 'Sensitive Data Exposure > Disclosure of Secrets' },
];

export function mapFindingToBugcrowdVrt(finding: VulnerabilityFinding): string {
  const hay = `${finding.cweId || ''} ${finding.title} ${finding.owaspCategory || ''}`.toLowerCase();
  const match = VRT_MAPPINGS.find((r) => r.match.test(hay));
  return match ? match.vrt : 'Other > Manual VRT Selection Required';
}

function formatSteps(finding: VulnerabilityFinding): string {
  if (finding.pocSteps && finding.pocSteps.length > 0) {
    return finding.pocSteps.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
  }
  return '1. Reproduce against the affected endpoint.\n2. Observe the vulnerable response.';
}

function formatRefs(finding: VulnerabilityFinding): string {
  if (finding.references && finding.references.length > 0) {
    return finding.references.map((r) => `- ${r}`).join('\n');
  }
  return `- ${finding.cweId || 'OWASP Top 10'}`;
}

export function generatePlatformReportMarkdown(
  finding: VulnerabilityFinding,
  targetScope: string,
  template: BountyPlatformTemplate
): string {
  const asset = finding.targetEndpoint || finding.file || targetScope || 'In-Scope Asset';
  const cvssLine = finding.cvss
    ? `CVSS v${finding.cvss.version === '4.0' ? '4.0' : '3.1'}: ${finding.cvss.score} (${finding.cvss.vectorString})`
    : `Severity: ${finding.severity.toUpperCase()}`;
  const statusTag = resolveVerificationStatus(finding).toUpperCase();
  const steps = formatSteps(finding);
  const refs = formatRefs(finding);
  const evidence =
    finding.evidenceHashes && finding.evidenceHashes.length > 0
      ? `\n\n### Evidence Integrity (SHA-256)\n${finding.evidenceHashes.map((h) => `- \`${h}\``).join('\n')}`
      : '';

  switch (template) {
    case 'hackerone':
      return `## Title
${finding.title}

## Summary
${finding.description}

- **Asset:** \`${asset}\`
- **Weakness:** ${finding.cweId || 'N/A'} ${finding.owaspCategory ? `(${finding.owaspCategory})` : ''}
- **Severity / Score:** ${cvssLine}
- **Internal Verification Status:** \`${statusTag}\`

## Steps To Reproduce
${steps}

## Supporting Material/References
${refs}${evidence}

## Impact
Successful exploitation allows an attacker to compromise the confidentiality, integrity, or availability of \`${asset}\` consistent with **${finding.severity.toUpperCase()}** risk.

## Recommended Remediation
${finding.remediation}
`;

    case 'bugcrowd': {
      const vrt = mapFindingToBugcrowdVrt(finding);
      return `# ${finding.title}

| Field | Value |
| :--- | :--- |
| **VRT Category** | ${vrt} |
| **Target** | \`${asset}\` |
| **Priority / CVSS** | ${finding.severity.toUpperCase()} · ${cvssLine} |
| **CWE** | ${finding.cweId || 'N/A'} |
| **Verification** | \`${statusTag}\` |

### Description
${finding.description}

### Proof of Concept & Reproduction Steps
${steps}${evidence}

### Impact
This vulnerability exposes \`${asset}\` to unauthorized impact aligned with **${finding.severity.toUpperCase()}** severity.

### Remediation
${finding.remediation}

### References
${refs}
`;
    }

    case 'intigriti':
      return `# ${finding.title}

- **Endpoint:** \`${asset}\`
- **Category:** ${finding.owaspCategory || finding.cweId || 'Web Security'}
- **Severity:** ${cvssLine}
- **Verification Status:** \`${statusTag}\`

## Description
${finding.description}

## Impact
Exploiting this flaw against \`${asset}\` exposes the program to **${finding.severity.toUpperCase()}** risk.

## Reproduction Steps
${steps}

## Proof of Concept
${finding.pocSteps?.join('\n') || 'Attach HTTP request/response trace or screenshot.'}${evidence}

## Remediation
${finding.remediation}

## References
${refs}
`;

    case 'yeswehack':
      return `# ${finding.title}

**Scope:** \`${asset}\`  
**Severity:** **${finding.severity.toUpperCase()}** (${cvssLine})  
**CWE:** ${finding.cweId || 'N/A'}  

## Vulnerability Details
${finding.description}

## Proof of Concept (PoC)
${steps}${evidence}

## Risk & Impact
Impact on \`${asset}\` evaluated at **${finding.severity.toUpperCase()}** severity.

## Fix Recommendation
${finding.remediation}
`;

    case 'immunefi':
      return `# ${finding.title}

## Brief/Intro
${finding.description}

**Affected Asset / Contract:** \`${asset}\`  
**Severity:** ${finding.severity.toUpperCase()} (${cvssLine})  
**Verification Status:** \`${statusTag}\`

## Vulnerability Details
${finding.description}

- **Classification:** ${finding.cweId || 'N/A'} ${finding.owaspCategory ? `· ${finding.owaspCategory}` : ''}

## Impact Details
Confirm exact funds-at-risk or protocol invariant violation affecting \`${asset}\`.

## References
${refs}

## Proof of Concept
${steps}${evidence}

## Remediation Recommendation
${finding.remediation}
`;

    case 'standard':
    default:
      return `# ${finding.title}

**Severity:** ${finding.severity.toUpperCase()} (${cvssLine})  
**Target:** \`${asset}\`  
**CWE:** ${finding.cweId || 'N/A'}  
**Verification:** \`${statusTag}\`

## Summary
${finding.description}

## Steps to Reproduce
${steps}${evidence}

## Remediation
${finding.remediation}

## References
${refs}
`;
  }
}

/**
 * Combines 2+ findings into a single escalated attack-chain bug bounty submission draft.
 */
export function generateChainedReportMarkdown(
  findings: VulnerabilityFinding[],
  targetScope: string
): string {
  if (findings.length === 0) return 'Select at least 2 findings to build an attack chain.';
  const chainTitle = `Chained Attack: ${findings.map((f) => f.title).join(' → ')}`;
  const allRefs = Array.from(new Set(findings.flatMap((f) => f.references || [])));
  const allHashes = Array.from(new Set(findings.flatMap((f) => f.evidenceHashes || [])));
  const severityOrder = ['critical', 'high', 'medium', 'low', 'info'];
  const highestSev = findings.reduce((best, f) =>
    severityOrder.indexOf(f.severity) < severityOrder.indexOf(best) ? f.severity : best
  , 'info');

  return `# ${chainTitle}

**Target Scope:** \`${targetScope || 'Authorized Scope'}\`  
**Chain Components:** ${findings.length} linked vulnerabilities  
**Base Highest Severity:** **${highestSev.toUpperCase()}** (evaluate escalated combined CVSS before submitting)

## Executive Chain Summary
${findings.map((f, i) => `${i + 1}. **[${f.severity.toUpperCase()}] ${f.title}** (\`${f.cweId || 'N/A'}\` · \`${f.targetEndpoint || targetScope}\`)`).join('\n')}

## Combined Steps to Reproduce
${findings
  .map(
    (f, i) => `### Stage ${i + 1}: ${f.title}
${f.description}

${(f.pocSteps || []).map((s, si) => `${si + 1}. ${s}`).join('\n') || 'Add reproduction step for this stage.'}`
  )
  .join('\n\n')}

## Escalated Business Impact
Chaining these ${findings.length} weaknesses amplifies individual severity into a full end-to-end attack path against \`${targetScope || 'the target'}\`.

## Remediation (Break Any Link in the Chain)
${findings.map((f, i) => `- **Stage ${i + 1} (${f.cweId || f.id}):** ${f.remediation}`).join('\n')}
${allHashes.length > 0 ? `\n## Evidence Hashes (SHA-256)\n${allHashes.map((h) => `- \`${h}\``).join('\n')}` : ''}
${allRefs.length > 0 ? `\n## References\n${allRefs.map((r) => `- ${r}`).join('\n')}` : ''}
`;
}
