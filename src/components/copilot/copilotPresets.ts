import type React from 'react';
import {
  Activity,
  FileCheck,
  FileText,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import type { SecurityTab } from '../../types';

export interface SecurityPersonaPreset {
  id: string;
  name: string;
  icon: React.ComponentType<{ size?: number; color?: string; className?: string }>;
  color: string;
  description: string;
  systemPrompt: string;
  samplePrompt: string;
}

export const SECURITY_PERSONA_PRESETS: SecurityPersonaPreset[] = [
  {
    id: 'web_appsec',
    name: 'Web AppSec Specialist',
    icon: ShieldAlert,
    color: '#38bdf8',
    description: 'Expert in OWASP Top 10, IDOR, SSRF, injection vectors, and broken access controls.',
    systemPrompt:
      'You are an elite application security engineer. Analyze HTTP requests, API schemas, and vulnerabilities with deep rigor. Provide realistic attack vectors, curl PoCs, and actionable remediation guidance adhering to OWASP WSTG.',
    samplePrompt:
      'Review my target scope and suggest a methodical testing checklist for broken object level authorization (BOLA) and injection vectors.',
  },
  {
    id: 'exploit_dev',
    name: 'Exploit & PoC Crafter',
    icon: Terminal,
    color: '#f59e0b',
    description: 'Specializes in crafting weaponized Nuclei templates, Python exploit scripts, and filter bypasses.',
    systemPrompt:
      'You are a senior red-team exploit developer and vulnerability researcher. Help debug and craft robust, accurate exploit PoCs, Nuclei v3 YAML templates, and custom payloads with safe verification safeguards.',
    samplePrompt:
      'I need a custom Nuclei v3 template with precise DSL matchers and extractors for detecting an unauthenticated administrative endpoint.',
  },
  {
    id: 'soc_detection',
    name: 'SOC & Detection Engineer',
    icon: Activity,
    color: '#10b981',
    description: 'Generates high-fidelity Sigma, YARA, Snort, and SIEM correlation rules for threat telemetry.',
    systemPrompt:
      'You are a principal threat detection engineer. Translate threat intelligence, CVEs, and adversary attack paths into robust Sigma, YARA, and SIEM detection rules with zero false positives.',
    samplePrompt:
      'Draft a production-grade Sigma detection rule for detecting web exploit command injection attempts in web access logs.',
  },
  {
    id: 'compliance_audit',
    name: 'Compliance & Audit Reviewer',
    icon: FileCheck,
    color: '#818cf8',
    description: 'Evaluates CVSS v3.1 vector scores, risk ratings, and maps findings to NIST SP 800-53 & ISO 27001.',
    systemPrompt:
      'You are an accredited cybersecurity auditor and compliance assessor. Guide CVSS v3.1 base scoring, calculate temporal metrics, and map findings to security control frameworks (NIST SP 800-53, ISO 27001, SOC 2).',
    samplePrompt:
      'Help me calculate an accurate CVSS v3.1 vector string and score for an unauthenticated server-side request forgery (SSRF).',
  },
  {
    id: 'executive_report',
    name: 'Executive Report Writer',
    icon: FileText,
    color: '#ec4899',
    description: 'Translates technical vulnerabilities into polished executive risk summaries for leadership.',
    systemPrompt:
      'You are an executive security advisor and technical writer. Translate complex technical vulnerabilities, exploit chains, and findings into clear, impactful executive summaries and remediation roadmaps for CISOs and board members.',
    samplePrompt:
      'Draft an executive briefing summarizing critical engagement risks, potential business impact, and a 30-day prioritized remediation roadmap.',
  },
  {
    id: 'strix_api_playbook',
    name: 'Playbook: API Security (Strix)',
    icon: ShieldAlert,
    color: '#06b6d4',
    description: 'Structured REST/GraphQL testing playbook covering BOLA, BFLA, BOPLA, rate limits & JWT/OAuth.',
    systemPrompt:
      'Follow the API Security Testing playbook: enumerate endpoints, build an auth matrix (Account A / Account B / Unauthenticated), test BOLA/BFLA/BOPLA and mass assignment, inspect JWT/OAuth validation, and require concrete HTTP proof before confirming any finding.',
    samplePrompt:
      'Execute the API Security Testing playbook against my current target scope and output a prioritized test matrix.',
  },
  {
    id: 'strix_owasp_playbook',
    name: 'Playbook: OWASP Top 10 (Strix)',
    icon: FileCheck,
    color: '#22c55e',
    description: 'Negative-space OWASP Top 10 walkthrough tracking both confirmed issues and ruled-out surfaces.',
    systemPrompt:
      'Follow the OWASP Top 10 Testing playbook. For every risk category (A01–A10), track outcomes explicitly (reported, needs_follow_up, no_issue_found, ruled_out, not_applicable). Never mark untested areas as clean.',
    samplePrompt:
      'Map my current engagement assets against OWASP Top 10 and list which surfaces remain untested.',
  },
  {
    id: 'strix_code_fix_playbook',
    name: 'Playbook: Find & Fix Code (Strix)',
    icon: Terminal,
    color: '#a855f7',
    description: 'Source-to-sink code audit + minimal secure diff patch + regression test verification.',
    systemPrompt:
      'Follow the Find-and-Fix Security Playbook: identify taint flows from untrusted source to dangerous sink, classify by CWE, distinguish heuristic hits from confirmed flaws, supply a minimal diff patch, and suggest one regression test.',
    samplePrompt:
      'Audit my active code snippet using the source-to-sink playbook and propose a minimal patch plus regression test.',
  },
];

export const TAB_SUGGESTIONS: Record<SecurityTab, string[]> = {
  dashboard: ['Summarize overall engagement risk posture', 'Identify highest priority remediation items'],
  reports: ['Draft an executive summary for this engagement', 'Review CVSS scoring for the top finding'],
  scope: ['Suggest a test plan for in-scope assets', 'Find scope gaps and blind spots'],
  checklists: ['Explain verification steps for OWASP WSTG-INPV-01', 'Generate test cases for API authentication checks'],
  http_studio: ['Review this request for BOLA and injection risks', 'Propose security header improvements'],
  api_studio: ['Find broken authorization in this API contract', 'Map endpoints to OWASP API Top 10 risks'],
  payloads: ['Suggest safe payload variations for this target', 'Explain when each reverse shell technique works'],
  decoders: ['Identify the encoding on this artifact', 'Analyze JWT claims and signature weaknesses'],
  graph: ['Suggest realistic multi-stage attack paths', 'Prioritize nodes by blast radius'],
  recon: ['Generate advanced dork queries for this domain', 'Recommend an enumeration pipeline'],
  workflow: ['Review this pipeline for missing verification steps', 'Suggest a safer execution order'],
  nuclei: ['Improve matchers in this Nuclei template', 'Suggest extractors for this response pattern'],
  sandbox: ['Debug this Python security script', 'Add error handling to this PoC'],
  auditor: ['Find CWE vulnerabilities in this code', 'Propose a secure diff patch'],
  remediation: ['Check this patch for completeness', 'Suggest regression tests for this fix'],
  knowledge_base: ['Explain attack vectors for this weakness', 'List defensive controls for my stack'],
  threat_studio: ['Draft a Sigma detection rule for web exploit attempts', 'Model STRIDE threats for a payment gateway'],
};
