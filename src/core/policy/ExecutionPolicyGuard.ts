import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import type { ExecutionPolicyConfig, ScopeItem } from '../../types';

export type { ExecutionPolicyConfig } from '../../types';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';

export interface ExecutionRequest {
  id: string;
  url: string;
  method: HttpMethod;
  headers?: Record<string, string>;
  body?: string;
  isMutatingApproved?: boolean;
  initiator?: string;
}

export interface ExecutionValidationResult {
  allowed: boolean;
  reason: string;
  rejectionCode?:
    | 'OUT_OF_SCOPE'
    | 'BLOCKED_HOST'
    | 'UNSUPPORTED_SCHEME'
    | 'BUDGET_EXCEEDED'
    | 'RATE_LIMITED'
    | 'MUTATION_UNAPPROVED';
  normalizedUrl?: string;
  permitId?: string;
}

function parseIntPart(raw: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(raw)) {
    const val = parseInt(raw, 16);
    return Number.isFinite(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  if (/^0[0-7]+$/.test(raw)) {
    const val = parseInt(raw, 8);
    return Number.isFinite(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  if (/^\d+$/.test(raw)) {
    const val = Number(raw);
    return Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  return null;
}

/**
 * Parses dotted, shorthand (127.1), decimal (2130706433), octal (0177.0.0.1 / 017700000001),
 * or hex (0x7f000001) IPv4 hostnames into an unsigned 32-bit integer.
 */
function parseFlexibleIpv4(hostname: string): number | null {
  const parts = hostname.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!part) return null;
    const v = parseIntPart(part);
    if (v === null) return null;
    nums.push(v);
  }
  if (nums.length === 1) return nums[0] >>> 0;
  for (let i = 0; i < nums.length - 1; i++) {
    if (nums[i] > 255) return null;
  }
  const last = nums[nums.length - 1];
  if (nums.length === 2) {
    if (last > 0xffffff) return null;
    return ((nums[0] << 24) | last) >>> 0;
  }
  if (nums.length === 3) {
    if (last > 0xffff) return null;
    return ((nums[0] << 24) | (nums[1] << 16) | last) >>> 0;
  }
  if (last > 255) return null;
  return ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | last) >>> 0;
}

function isBlockedIpv4Uint32(n: number): boolean {
  const b1 = (n >>> 24) & 255;
  const b2 = (n >>> 16) & 255;
  const b3 = (n >>> 8) & 255;
  const b4 = n & 255;

  if (b1 === 0) return true; // 0.0.0.0/8
  if (b1 === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (b1 === 100 && b2 >= 64 && b2 <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (b1 === 127) return true; // 127.0.0.0/8 (loopback)
  if (b1 === 168 && b2 === 63 && b3 === 129 && b4 === 16) return true; // Azure Wireserver
  if (b1 === 169 && b2 === 254) return true; // 169.254.0.0/16 (link-local + cloud metadata)
  if (b1 === 172 && b2 >= 16 && b2 <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (b1 === 192 && b2 === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (b1 === 192 && b2 === 0 && b3 === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (b1 === 198 && (b2 === 18 || b2 === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (b1 >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

/**
 * Expands an IPv6 address literal (optionally containing an embedded IPv4 tail) into 8x 16-bit hextets.
 */
function parseIpv6Words(rawHost: string): number[] | null {
  const zoneStripped = rawHost.split('%')[0];
  let hexStr = zoneStripped;

  // Handle embedded trailing IPv4 like ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254
  const lastColon = hexStr.lastIndexOf(':');
  if (lastColon !== -1 && hexStr.slice(lastColon + 1).includes('.')) {
    const v4 = parseFlexibleIpv4(hexStr.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    hexStr = `${hexStr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const sides = hexStr.split('::');
  if (sides.length > 2) return null;

  const parseSide = (s: string): number[] | null => {
    if (!s) return [];
    const parts = s.split(':');
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };

  const left = parseSide(sides[0]);
  if (left === null) return null;

  if (sides.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(sides[1]);
  if (right === null) return null;
  const fillCount = 8 - (left.length + right.length);
  if (fillCount < 1) return null;
  return [...left, ...Array<number>(fillCount).fill(0), ...right];
}

function isBlockedIpv6(rawHost: string): boolean {
  const words = parseIpv6Words(rawHost);
  if (!words) return false;

  const isAllZeroPrefix = (count: number) => words.slice(0, count).every((w) => w === 0);
  // :: (unspecified) or ::1 (loopback)
  if (isAllZeroPrefix(7) && (words[7] === 0 || words[7] === 1)) return true;
  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::0:0/96
  if ((isAllZeroPrefix(5) && words[5] === 0xffff) || isAllZeroPrefix(6)) {
    const embeddedV4 = ((words[6] << 16) | words[7]) >>> 0;
    return isBlockedIpv4Uint32(embeddedV4);
  }
  // NAT64 64:ff9b::/96 or 64:ff9b:1::/48
  if (
    words[0] === 0x0064 &&
    (words[1] === 0xff9b || words[1] === 0x0001) &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    const embeddedV4 = ((words[6] << 16) | words[7]) >>> 0;
    return isBlockedIpv4Uint32(embeddedV4);
  }
  // Link-local fe80::/10
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  // Unique Local Addresses fc00::/7 (covers fd00:ec2::254 AWS/cloud metadata & Tailscale)
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  // Multicast ff00::/8
  if ((words[0] & 0xff00) === 0xff00) return true;

  return false;
}

export interface ExecutionAuditLog {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  allowed: boolean;
  reason: string;
  initiator: string;
  rejectionCode?: string;
  timingMs?: number;
  responseStatus?: number;
  responseSize?: number;
}

export const DEFAULT_POLICY_CONFIG: ExecutionPolicyConfig = {
  maxRequestsPerSecondPerDomain: 5,
  maxSessionRequestBudget: 500,
  allowLocalhostFixtures: false,
  enforceApprovalForMutating: true,
};

export class ExecutionPolicyGuard {
  private static instance: ExecutionPolicyGuard;
  private config: ExecutionPolicyConfig;
  private auditLogs: ExecutionAuditLog[] = [];
  private auditListeners = new Set<() => void>();
  private domainTimestamps: Map<string, number[]> = new Map();
  private totalExecutedRequests: number = 0;

  private constructor(config: Partial<ExecutionPolicyConfig> = {}) {
    this.config = { ...DEFAULT_POLICY_CONFIG, ...config };
  }

  public static getInstance(config?: Partial<ExecutionPolicyConfig>): ExecutionPolicyGuard {
    if (!ExecutionPolicyGuard.instance) {
      ExecutionPolicyGuard.instance = new ExecutionPolicyGuard(config);
    } else if (config) {
      ExecutionPolicyGuard.instance.updateConfig(config);
    }
    return ExecutionPolicyGuard.instance;
  }

  public updateConfig(patch: Partial<ExecutionPolicyConfig>): void {
    const next = { ...this.config, ...patch };
    const rate = Number(next.maxRequestsPerSecondPerDomain);
    const budget = Number(next.maxSessionRequestBudget);
    this.config = {
      maxRequestsPerSecondPerDomain: Number.isFinite(rate)
        ? Math.max(1, Math.floor(rate))
        : DEFAULT_POLICY_CONFIG.maxRequestsPerSecondPerDomain,
      maxSessionRequestBudget: Number.isFinite(budget)
        ? Math.max(1, Math.floor(budget))
        : DEFAULT_POLICY_CONFIG.maxSessionRequestBudget,
      allowLocalhostFixtures: Boolean(next.allowLocalhostFixtures),
      enforceApprovalForMutating: Boolean(next.enforceApprovalForMutating),
    };
  }

  public getConfig(): ExecutionPolicyConfig {
    return { ...this.config };
  }

  public resetSessionBudget(): void {
    this.totalExecutedRequests = 0;
    this.domainTimestamps.clear();
  }

  public getAuditLogs(): ExecutionAuditLog[] {
    return [...this.auditLogs];
  }

  public clearAuditLogs(): void {
    this.auditLogs = [];
    this.notifyAuditListeners();
  }

  /** Subscribe to session audit changes so settings/audit UI can refresh live. */
  public subscribeAudit(listener: () => void): () => void {
    this.auditListeners.add(listener);
    return () => this.auditListeners.delete(listener);
  }

  private notifyAuditListeners(): void {
    this.auditListeners.forEach((listener) => {
      try {
        listener();
      } catch (err) {
        console.error('[ExecutionPolicyGuard] Audit listener failed:', err);
      }
    });
  }

  /**
   * Evaluates if a hostname or IP represents a forbidden private/internal target
   * to protect against client-side SSRF and unconstrained local network probes.
   */
  public isForbiddenInternalHost(hostname: string): boolean {
    const cleanHost = hostname
      .toLowerCase()
      .trim()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');

    if (!cleanHost) return true;

    // 1. Direct Localhost and internal DNS suffixes
    if (
      cleanHost === 'localhost' ||
      cleanHost.endsWith('.localhost') ||
      cleanHost.endsWith('.local') ||
      cleanHost.endsWith('.internal') ||
      cleanHost.endsWith('.localdomain') ||
      cleanHost.endsWith('.arpa')
    ) {
      return true;
    }

    // 2. Cloud metadata FQDNs & IPs (AWS, GCP, Azure, Alibaba)
    if (
      cleanHost === '169.254.169.254' ||
      cleanHost === 'metadata.google.internal' ||
      cleanHost === 'metadata.goog' ||
      cleanHost === '100.100.100.200' ||
      cleanHost === '168.63.129.16'
    ) {
      return true;
    }

    // 3. IPv4 literal variants (dotted, shorthand, decimal, hex, octal)
    const parsedIpv4 = parseFlexibleIpv4(cleanHost);
    if (parsedIpv4 !== null && isBlockedIpv4Uint32(parsedIpv4)) {
      return true;
    }

    // 4. IPv6 loopback, link-local, ULA, NAT64, and IPv4-mapped internals
    if (cleanHost.includes(':') && isBlockedIpv6(cleanHost)) {
      return true;
    }

    // 5. Wildcard DNS loopback / internal resolver services
    if (
      cleanHost === 'localtest.me' ||
      cleanHost.endsWith('.localtest.me') ||
      cleanHost === 'lvh.me' ||
      cleanHost.endsWith('.lvh.me')
    ) {
      return true;
    }

    if (
      cleanHost.endsWith('.nip.io') ||
      cleanHost.endsWith('.sslip.io') ||
      cleanHost.endsWith('.xip.io')
    ) {
      const labels = cleanHost.split('.');
      // Match embedded dotted IPv4 (e.g. 127.0.0.1.nip.io or 10-0-0-1.sslip.io) or 8-char hex (7f000001.nip.io)
      const dottedMatch = cleanHost.match(/(?:^|\.)(\d{1,3}(?:[.-]\d{1,3}){3})\./);
      if (dottedMatch) {
        const candidateIp = dottedMatch[1].replace(/-/g, '.');
        const v4 = parseFlexibleIpv4(candidateIp);
        if (v4 !== null && isBlockedIpv4Uint32(v4)) return true;
      }
      for (const lbl of labels) {
        if (/^[0-9a-f]{8}$/i.test(lbl)) {
          const v4 = parseInt(lbl, 16) >>> 0;
          if (isBlockedIpv4Uint32(v4)) return true;
        }
      }
    }

    return false;
  }

  /**
   * Validates an execution request against engagement scope, safety policies,
   * rate limits, request budgets, and mutating approval status.
   */
  public validateRequest(
    request: ExecutionRequest,
    scopeRules: ScopeItem[] = []
  ): ExecutionValidationResult {
    let urlObj: URL;
    try {
      urlObj = new URL(request.url);
    } catch {
      return this.reject(request, 'Malformed request URL', 'UNSUPPORTED_SCHEME');
    }

    // 1. Scheme Check
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      return this.reject(
        request,
        `Scheme '${urlObj.protocol}' is forbidden. Sanctioned schemes are http: and https: only.`,
        'UNSUPPORTED_SCHEME'
      );
    }

    // 2. Private loopback, RFC1918 & cloud metadata checks
    if (!this.config.allowLocalhostFixtures && this.isForbiddenInternalHost(urlObj.hostname)) {
      return this.reject(
        request,
        `Host '${urlObj.hostname}' is a protected loopback, private RFC1918, or cloud metadata endpoint. Request blocked by defensive policy.`,
        'BLOCKED_HOST'
      );
    }

    // 3. Fail-Closed Scope Boundary Enforcement (never bypass when scopeRules is empty)
    const scopeCheck = ScopeEvaluator.isTargetInScope(request.url, scopeRules);
    if (!scopeCheck.inScope) {
      return this.reject(
        request,
        `Target '${urlObj.hostname}' is out of scope. ${scopeCheck.reason}`,
        'OUT_OF_SCOPE'
      );
    }

    // 4. Session Request Budget Enforcement
    if (this.totalExecutedRequests >= this.config.maxSessionRequestBudget) {
      return this.reject(
        request,
        `Session request budget of ${this.config.maxSessionRequestBudget} requests exceeded. Execution halted to prevent unintended load.`,
        'BUDGET_EXCEEDED'
      );
    }

    // 5. Token-Bucket Rate Limiter per Domain (e.g. 5 req/sec)
    const domain = urlObj.hostname.toLowerCase();
    const now = Date.now();
    const windowStart = now - 1000;
    const timestamps = this.domainTimestamps.get(domain) || [];
    const recentTimestamps = timestamps.filter((t) => t >= windowStart);

    if (recentTimestamps.length >= this.config.maxRequestsPerSecondPerDomain) {
      return this.reject(
        request,
        `Rate limit exceeded for domain '${domain}' (${this.config.maxRequestsPerSecondPerDomain} req/s). Slow down dispatch.`,
        'RATE_LIMITED'
      );
    }

    // 6. Mutating Operation Checkpoint (POST, PUT, DELETE, PATCH)
    const isMutating = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method);
    if (isMutating && this.config.enforceApprovalForMutating && !request.isMutatingApproved) {
      return this.reject(
        request,
        `Mutating operation [${request.method}] requires explicit researcher authorization approval.`,
        'MUTATION_UNAPPROVED'
      );
    }

    // Request is authorized under policy
    return {
      allowed: true,
      reason: 'Request complies with engagement scope, authorization, rate limits, and safety boundaries.',
      normalizedUrl: urlObj.toString(),
    };
  }

  /**
   * Atomically validates AND synchronously reserves rate-limit + budget capacity
   * prior to any asynchronous network dispatch, eliminating concurrent TOCTOU bursts.
   */
  public reserveExecutionSlot(
    request: ExecutionRequest,
    scopeRules: ScopeItem[] = []
  ): ExecutionValidationResult {
    const validation = this.validateRequest(request, scopeRules);
    if (!validation.allowed) {
      return validation;
    }

    this.totalExecutedRequests++;
    try {
      const u = new URL(request.url);
      const domain = u.hostname.toLowerCase();
      const now = Date.now();
      const windowStart = now - 1000;
      const recent = (this.domainTimestamps.get(domain) || []).filter((t) => t >= windowStart);
      recent.push(now);
      this.domainTimestamps.set(domain, recent);
    } catch {
      // ignore invalid URL
    }

    return {
      ...validation,
      permitId: `permit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    };
  }

  /**
   * Records an execution audit log entry for an already-reserved slot without double-counting
   * budget or rate-limit timestamps.
   */
  public finalizeReservedExecution(
    request: ExecutionRequest,
    validation: ExecutionValidationResult,
    result?: { timingMs?: number; responseStatus?: number; responseSize?: number }
  ): ExecutionAuditLog {
    const log = this.buildAuditLog(request, validation, result);
    this.appendAuditLog(log);
    this.notifyAuditListeners();
    return log;
  }

  private buildAuditLog(
    request: ExecutionRequest,
    validation: ExecutionValidationResult,
    result?: { timingMs?: number; responseStatus?: number; responseSize?: number }
  ): ExecutionAuditLog {
    return {
      id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: Date.now(),
      url: request.url,
      method: request.method,
      allowed: validation.allowed,
      reason: validation.reason,
      initiator: request.initiator || 'researcher_ui',
      rejectionCode: validation.rejectionCode,
      timingMs: result?.timingMs,
      responseStatus: result?.responseStatus,
      responseSize: result?.responseSize,
    };
  }

  private appendAuditLog(log: ExecutionAuditLog): void {
    this.auditLogs.unshift(log);
    if (this.auditLogs.length > 1000) {
      this.auditLogs.length = 1000;
    }
  }

  /**
   * Records an approved or rejected execution in the in-memory session audit trail.
   */
  public recordExecution(
    request: ExecutionRequest,
    validation: ExecutionValidationResult,
    result?: { timingMs?: number; responseStatus?: number; responseSize?: number }
  ): ExecutionAuditLog {
    const log = this.buildAuditLog(request, validation, result);
    this.appendAuditLog(log);

    if (validation.allowed && !validation.permitId) {
      this.totalExecutedRequests++;
      try {
        const u = new URL(request.url);
        const domain = u.hostname.toLowerCase();
        const now = Date.now();
        const windowStart = now - 1000;
        const recent = (this.domainTimestamps.get(domain) || []).filter((t) => t >= windowStart);
        recent.push(now);
        this.domainTimestamps.set(domain, recent);
      } catch {
        // ignore
      }
    }

    this.notifyAuditListeners();
    return log;
  }

  private reject(
    request: ExecutionRequest,
    reason: string,
    rejectionCode: ExecutionValidationResult['rejectionCode']
  ): ExecutionValidationResult {
    const result: ExecutionValidationResult = {
      allowed: false,
      reason,
      rejectionCode,
    };
    this.recordExecution(request, result);
    return result;
  }
}

export const executionPolicyGuard = ExecutionPolicyGuard.getInstance();

