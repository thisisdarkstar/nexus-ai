import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { correlationService } from '../../domain/intelligence/CorrelationService';
import { OpenApiParser } from '../../domain/api/OpenApiParser';
import { evidenceVault } from '../../domain/evidence/EvidenceVault';
import { scanSourceCode } from '../../lib/security/sastScanner';
import { parseJWT } from '../../lib/security/transformers';
import { calculateCVSS } from '../../lib/security/cvss';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { runnerClient } from '../../services/companion/RunnerClient';
import { replayService, type ReplayDispatchResponse } from '../../services/ReplayService';
import { storageManager } from '../storage/StorageManager';
import type { HttpMethod } from '../policy/ExecutionPolicyGuard';
import type { CVSSMetrics, ReconAsset, ScopeItem, VulnerabilityFinding } from '../../types';

export type WorkbenchToolId =
  | 'scope_evaluate'
  | 'correlate_surface'
  | 'sast_scan'
  | 'openapi_audit'
  | 'jwt_audit'
  | 'http_safe_replay'
  | 'cvss_calculate'
  | 'evidence_record'
  | 'checklist_update'
  | 'notemap_record'
  | 'external_cli_runner'
  | 'sandbox_exec'
  | 'sandbox_read_file'
  | 'sandbox_write_file'
  | 'sandbox_list_files';

export interface ToolExecutionResult {
  executed: boolean;
  status: 'ok' | 'blocked' | 'error' | 'requires_local_runner';
  summary: string;
  data?: Record<string, unknown>;
  findings?: VulnerabilityFinding[];
  facts?: string[];
  evidenceIds?: string[];
  evidenceHashes?: string[];
  suggestedCommand?: string;
}

const ALLOWED_EXTERNAL_BINARIES = new Set([
  'nmap',
  'nuclei',
  'subfinder',
  'amass',
  'httpx',
  'semgrep',
  'gitleaks',
  'playwright',
]);

const FORBIDDEN_SHELL_META = /[;|&`<>]|\$\(/;
const FORBIDDEN_WRAPPERS = new Set(['sh', 'bash', 'zsh', 'cmd', 'powershell', 'pwsh', 'sudo', 'env', 'xargs']);

/**
 * Validates external CLI argument arrays against strict binary allowlists and shell-injection guards.
 */
export function validateExternalArgv(argv: string[]): { valid: boolean; reason?: string } {
  if (!Array.isArray(argv) || argv.length === 0) {
    return { valid: false, reason: 'Command argv must be a non-empty array of strings.' };
  }
  const binary = String(argv[0] || '').trim().toLowerCase();
  if (FORBIDDEN_WRAPPERS.has(binary)) {
    return { valid: false, reason: `Shell/privilege wrapper "${binary}" is prohibited by policy.` };
  }
  if (!ALLOWED_EXTERNAL_BINARIES.has(binary)) {
    return { valid: false, reason: `Binary "${binary}" is not in the approved scanner allowlist.` };
  }
  for (const arg of argv) {
    const str = String(arg);
    if (FORBIDDEN_SHELL_META.test(str) || str.includes('\n') || str.includes('\r')) {
      return { valid: false, reason: `Disallowed shell metacharacter detected in argument "${str}".` };
    }
  }
  return { valid: true };
}

export interface ToolContext {
  projectId: string;
  scopeRules?: ScopeItem[];
}

/**
 * Canonical Workbench Tool Registry shared by human workflows and autonomous workers.
 */
export async function executeWorkbenchTool(
  toolId: WorkbenchToolId,
  params: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolExecutionResult> {
  const projectId = ctx.projectId || 'default';
  const scopeRules =
    ctx.scopeRules ?? (await storageManager.getScope(projectId).catch(() => []));

  switch (toolId) {
    case 'scope_evaluate': {
      const target = String(params.target || params.url || '').trim();
      if (!target) {
        return { executed: false, status: 'error', summary: 'Missing target to evaluate.' };
      }
      const res = ScopeEvaluator.isTargetInScope(target, scopeRules);
      return {
        executed: true,
        status: res.inScope ? 'ok' : 'blocked',
        summary: `Scope evaluation for "${target}": ${res.inScope ? 'IN SCOPE' : 'OUT OF SCOPE'} (${res.reason})`,
        data: { inScope: res.inScope, reason: res.reason, matchedRule: res.matchedRule },
        facts: [`Scope[${target}]: ${res.inScope ? 'IN_SCOPE' : 'OUT_OF_SCOPE'} - ${res.reason}`],
      };
    }

    case 'correlate_surface': {
      const storedAssets = await storageManager.getAssets(projectId).catch(() => []);
      const reconAssets: ReconAsset[] = storedAssets.map((a) => ({
        id: a.id,
        url: a.url,
        host: a.host,
        technologies: a.technologies,
        highInterestFlags: a.highInterestFlags,
        statusCode: a.statusCode,
        riskScore: a.riskScore,
      }));
      const inScopeAssets = reconAssets.filter(
        (a) => ScopeEvaluator.isTargetInScope(a.url || a.host, scopeRules).inScope
      );
      const observations = inScopeAssets.flatMap((a) => correlationService.correlateAsset(a));
      return {
        executed: true,
        status: 'ok',
        summary: `Correlated ${inScopeAssets.length}/${reconAssets.length} in-scope assets: ${observations.length} advisory observation(s) flagged.`,
        data: { inScopeCount: inScopeAssets.length, observationsCount: observations.length, observations },
        facts: observations
          .slice(0, 8)
          .map((obs) => `[${obs.advisory.severity.toUpperCase()}] ${obs.advisory.title} @ ${obs.url}`),
      };
    }

    case 'sast_scan': {
      const code = String(params.code || '');
      const language = String(params.language || 'python');
      const findings = scanSourceCode(code, language);
      return {
        executed: true,
        status: 'ok',
        summary: `SAST scan (${language}) detected ${findings.length} heuristic candidate(s).`,
        findings,
        facts: findings.map((f) => `[HEURISTIC] ${f.cweId || ''} ${f.title} (line ${f.lineStart || '?'})`),
      };
    }

    case 'openapi_audit': {
      const specContent = String(params.spec || params.content || '');
      if (!specContent.trim()) {
        return { executed: false, status: 'error', summary: 'OpenAPI specification content is empty.' };
      }
      const audit = OpenApiParser.parse(specContent);
      const highRisk = audit.endpoints.filter(
        (e) => e.riskLevel === 'critical' || e.riskLevel === 'high'
      );
      return {
        executed: true,
        status: 'ok',
        summary: `OpenAPI "${audit.title}": ${audit.endpoints.length} endpoint(s) analyzed, ${highRisk.length} high/critical auth or risk gap(s).`,
        data: { title: audit.title, endpointCount: audit.endpoints.length, highRiskCount: highRisk.length },
        facts: highRisk
          .slice(0, 8)
          .map((e) => `[${e.riskLevel.toUpperCase()}] ${e.method} ${e.path}: ${e.riskReasons[0] || 'Risk flagged'}`),
      };
    }

    case 'jwt_audit': {
      const token = String(params.token || '').trim();
      const decoded = parseJWT(token);
      if (!decoded) {
        return { executed: false, status: 'error', summary: 'Invalid JWT token format.' };
      }
      return {
        executed: true,
        status: 'ok',
        summary: `JWT alg=${decoded.algorithm || 'unknown'}, expired=${Boolean(decoded.isExpired)}, warnings=${decoded.warnings?.length || 0}`,
        data: { decoded },
        facts: decoded.warnings || [],
      };
    }

    case 'http_safe_replay': {
      const url = String(params.url || '').trim();
      const method = (String(params.method || 'GET').toUpperCase() || 'GET') as HttpMethod;
      const headers = (params.headers && typeof params.headers === 'object'
        ? params.headers
        : {}) as Record<string, string>;
      const body = typeof params.body === 'string' ? params.body : undefined;
      const isMutatingApproved = Boolean(params.isMutatingApproved);

      const dispatchRes: ReplayDispatchResponse = await replayService.dispatchAuthorizedRequest(
        {
          id: `tool-http-${Date.now()}`,
          url,
          method,
          headers,
          body,
          isMutatingApproved,
          initiator: 'AutonomousWorker',
        },
        projectId
      );

      if (!dispatchRes.validation.allowed) {
        return {
          executed: false,
          status: 'blocked',
          summary: `HTTP Replay blocked [${dispatchRes.validation.rejectionCode}]: ${dispatchRes.validation.reason}`,
          data: { validation: dispatchRes.validation },
        };
      }

      if (!dispatchRes.success) {
        return {
          executed: true,
          status: 'error',
          summary: `HTTP Replay error against ${url}: ${dispatchRes.error || 'Network/CORS blocked'}`,
          data: { timingMs: dispatchRes.timingMs, error: dispatchRes.error },
        };
      }

      const ev = await evidenceVault.recordEvidence({
        projectId,
        title: `Worker HTTP Trace: ${method} ${url}`,
        type: 'http_trace',
        content: `HTTP ${dispatchRes.status} ${dispatchRes.statusText}\nSHA-256: ${dispatchRes.responseHash || ''}\n\n${(dispatchRes.body || '').slice(0, 4000)}`,
      });

      return {
        executed: true,
        status: 'ok',
        summary: `HTTP ${method} ${url} -> ${dispatchRes.status} ${dispatchRes.statusText} (${dispatchRes.timingMs}ms)`,
        data: {
          status: dispatchRes.status,
          statusText: dispatchRes.statusText,
          timingMs: dispatchRes.timingMs,
          responseHash: dispatchRes.responseHash,
        },
        evidenceIds: [ev.id],
        evidenceHashes: [ev.sha256Hash],
        facts: [
          `${method} ${url} responded HTTP ${dispatchRes.status} (sha256:${ev.sha256Hash.slice(0, 12)})`,
        ],
      };
    }

    case 'cvss_calculate': {
      const metrics = params as unknown as Omit<CVSSMetrics, 'score' | 'severity' | 'vectorString'>;
      const computed = calculateCVSS(metrics);
      return {
        executed: true,
        status: 'ok',
        summary: `CVSS v${computed.version}: ${computed.score} (${computed.severity.toUpperCase()}) ${computed.vectorString}`,
        data: { cvss: computed },
      };
    }

    case 'evidence_record': {
      const title = String(params.title || 'Agent Captured Evidence');
      const content = String(params.content || '');
      const type = (params.type as 'http_trace' | 'source_snippet' | 'log_output' | 'raw_record') || 'raw_record';
      if (!content) {
        return { executed: false, status: 'error', summary: 'Cannot record empty evidence payload.' };
      }
      const ev = await evidenceVault.recordEvidence({ projectId, title, type, content });
      return {
        executed: true,
        status: 'ok',
        summary: `Recorded SHA-256 evidence "${title}" (${ev.sha256Hash.slice(0, 12)}…)`,
        evidenceIds: [ev.id],
        evidenceHashes: [ev.sha256Hash],
      };
    }

    case 'checklist_update': {
      const testId = String(params.testId || '');
      const status = (params.status as 'pass' | 'fail' | 'untested' | 'na') || 'untested';
      const evidence = typeof params.evidence === 'string' ? params.evidence : undefined;
      workbenchBridge.updateChecklistItem(testId, status, evidence);
      return {
        executed: true,
        status: 'ok',
        summary: `Updated checklist item "${testId}" -> ${status.toUpperCase()}`,
      };
    }

    case 'notemap_record': {
      workbenchBridge.addNodeToMindmap({
        text: String(params.text || 'Agent Observation'),
        tag: typeof params.tag === 'string' ? params.tag : 'AGENT',
        notes: typeof params.notes === 'string' ? params.notes : undefined,
        accent: 'sky',
      });
      return {
        executed: true,
        status: 'ok',
        summary: `Added node "${String(params.text || 'Agent Observation')}" to engagement Mindmap.`,
      };
    }

    case 'external_cli_runner': {
      const argv = Array.isArray(params.argv) ? params.argv.map(String) : [];
      const check = validateExternalArgv(argv);
      if (!check.valid) {
        return {
          executed: false,
          status: 'blocked',
          summary: `Command rejected by argv safety gate: ${check.reason}`,
        };
      }
      const cmdPreview = argv.join(' ');
      if (runnerClient.isConfigured()) {
        const res = await runnerClient.executeCommand(argv, projectId);
        if (res.executed) {
          const outputText = [res.stdout || '', res.stderr || ''].filter(Boolean).join('\n--- stderr ---\n');
          const ev = await evidenceVault.recordEvidence({
            projectId,
            title: `CLI Runner: ${argv[0]}`,
            type: 'log_output',
            content: `$ ${cmdPreview}\nExit Code: ${res.exitCode ?? 0}\n\n${outputText}`.slice(0, 64_000),
          });
          return {
            executed: true,
            status: res.exitCode === 0 ? 'ok' : 'error',
            suggestedCommand: cmdPreview,
            summary: `Executed \`${argv[0]}\` via local companion runner (exit=${res.exitCode ?? 0}, ${res.durationMs ?? 0}ms).`,
            data: { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr },
            evidenceIds: [ev.id],
            evidenceHashes: [ev.sha256Hash],
            facts: [`Runner executed: ${argv[0]} (exit=${res.exitCode ?? 0}, sha256:${ev.sha256Hash.slice(0, 12)})`],
          };
        }
        return {
          executed: false,
          status: res.status === 'blocked' ? 'blocked' : 'requires_local_runner',
          suggestedCommand: cmdPreview,
          summary: `${res.reason || 'Local companion runner unavailable.'} Run manually inside authorized scope: \`${cmdPreview}\``,
        };
      }
      return {
        executed: false,
        status: 'requires_local_runner',
        suggestedCommand: cmdPreview,
        summary: `Local companion runner is not connected in Browser Core mode. Run manually inside authorized scope and import output via Ingest Artifact: \`${cmdPreview}\``,
      };
    }

    case 'sandbox_exec': {
      const command = typeof params.command === 'string' ? params.command.trim() : '';
      if (!command) {
        return {
          executed: false,
          status: 'error',
          summary: 'sandbox_exec requires a non-empty "command" string.',
        };
      }
      if (!runnerClient.isConfigured()) {
        return {
          executed: false,
          status: 'requires_local_runner',
          suggestedCommand: command,
          summary: `Local companion runner with Docker sandbox is not connected. Run \`${command}\` inside the authorized sandbox or start companion/nexus-runner.`,
        };
      }
      const cwd = typeof params.cwd === 'string' ? params.cwd : undefined;
      const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined;
      const env =
        params.env && typeof params.env === 'object'
          ? (params.env as Record<string, string>)
          : undefined;

      const res = await runnerClient.sandboxExec(projectId, command, { cwd, timeoutMs, env });
      if (!res.runId) {
        return {
          executed: false,
          status:
            res.status === 'blocked'
              ? 'blocked'
              : res.status === 'requires_local_runner'
                ? 'requires_local_runner'
                : 'error',
          suggestedCommand: command,
          summary: `Sandbox execution rejected: ${res.reason || 'companion runner unavailable.'}`,
        };
      }

      const exitCode = res.exitCode ?? 0;
      const outputText = [res.stdout || '', res.stderr || '']
        .filter(Boolean)
        .join('\n--- stderr ---\n');
      const ev = await evidenceVault.recordEvidence({
        projectId,
        title: `Docker Sandbox: ${command.slice(0, 80)}`,
        type: 'log_output',
        content: `$ ${command}\nExit Code: ${exitCode}\nDuration: ${res.durationMs ?? 0}ms${res.timedOut ? ' (timed out)' : ''}${res.stopped ? ' (stopped)' : ''}\n\n${outputText}`.slice(0, 64_000),
      });

      return {
        executed: true,
        status: exitCode === 0 ? 'ok' : 'error',
        suggestedCommand: command,
        summary: `Sandbox executed \`${command.slice(0, 120)}\` (exit=${exitCode}, ${res.durationMs ?? 0}ms)${res.timedOut ? ' [timed out]' : ''}.`,
        data: {
          runId: res.runId,
          exitCode,
          stdout: (res.stdout || '').slice(0, 32_000),
          stderr: (res.stderr || '').slice(0, 32_000),
          durationMs: res.durationMs,
          truncated: res.truncated,
          timedOut: res.timedOut,
          stopped: res.stopped,
        },
        evidenceIds: [ev.id],
        evidenceHashes: [ev.sha256Hash],
        facts: [
          `Sandbox ran: ${command.slice(0, 80)} (exit=${exitCode}, sha256:${ev.sha256Hash.slice(0, 12)})`,
        ],
      };
    }

    case 'sandbox_read_file': {
      const filePath = typeof params.path === 'string' ? params.path.trim() : '';
      if (!filePath) {
        return {
          executed: false,
          status: 'error',
          summary: 'sandbox_read_file requires a "path" inside /workspace.',
        };
      }
      if (!runnerClient.isConfigured()) {
        return {
          executed: false,
          status: 'requires_local_runner',
          summary: 'Local companion runner with Docker sandbox is not connected.',
        };
      }
      const res = await runnerClient.sandboxReadFile(projectId, filePath);
      if (!res.ok) {
        return {
          executed: false,
          status: 'error',
          summary: `Failed to read sandbox file "${filePath}": ${res.error || 'unknown error'}`,
        };
      }
      return {
        executed: true,
        status: 'ok',
        summary: `Read sandbox file ${res.path || filePath} (${(res.content || '').length} chars${res.truncated ? ', truncated' : ''}).`,
        data: { path: res.path, content: res.content, truncated: res.truncated },
      };
    }

    case 'sandbox_write_file': {
      const filePath = typeof params.path === 'string' ? params.path.trim() : '';
      const content = typeof params.content === 'string' ? params.content : '';
      if (!filePath) {
        return {
          executed: false,
          status: 'error',
          summary: 'sandbox_write_file requires a "path" inside /workspace.',
        };
      }
      if (!runnerClient.isConfigured()) {
        return {
          executed: false,
          status: 'requires_local_runner',
          summary: 'Local companion runner with Docker sandbox is not connected.',
        };
      }
      const res = await runnerClient.sandboxWriteFile(projectId, filePath, content);
      if (!res.ok) {
        return {
          executed: false,
          status: 'error',
          summary: `Failed to write sandbox file "${filePath}": ${res.error || 'unknown error'}`,
        };
      }
      const ev = await evidenceVault.recordEvidence({
        projectId,
        title: `Sandbox file written: ${res.path || filePath}`,
        type: 'source_snippet',
        content: `Path: ${res.path || filePath}\nBytes: ${res.bytes ?? content.length}\n\n${content}`.slice(0, 64_000),
      });
      return {
        executed: true,
        status: 'ok',
        summary: `Wrote ${res.bytes ?? content.length} bytes to sandbox ${res.path || filePath}.`,
        data: { path: res.path, bytes: res.bytes },
        evidenceIds: [ev.id],
        evidenceHashes: [ev.sha256Hash],
        facts: [`Sandbox file: ${res.path || filePath} (${res.bytes ?? content.length} bytes)`],
      };
    }

    case 'sandbox_list_files': {
      const dir =
        typeof params.path === 'string' && params.path.trim() ? params.path.trim() : '/workspace';
      if (!runnerClient.isConfigured()) {
        return {
          executed: false,
          status: 'requires_local_runner',
          summary: 'Local companion runner with Docker sandbox is not connected.',
        };
      }
      const res = await runnerClient.sandboxListFiles(projectId, dir);
      if (!res.ok) {
        return {
          executed: false,
          status: 'error',
          summary: `Failed to list sandbox directory "${dir}": ${res.error || 'unknown error'}`,
        };
      }
      return {
        executed: true,
        status: 'ok',
        summary: `Listed sandbox directory ${res.path || dir}.`,
        data: { path: res.path, listing: (res.listing || '').slice(0, 16_000) },
      };
    }
  }
}
