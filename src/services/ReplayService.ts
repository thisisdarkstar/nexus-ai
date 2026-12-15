import { executionPolicyGuard, type ExecutionRequest, type ExecutionValidationResult } from '../core/policy/ExecutionPolicyGuard';
import { evidenceVault } from '../domain/evidence/EvidenceVault';
import { storageManager } from '../core/storage/StorageManager';
import { runnerClient } from './companion/RunnerClient';
import type { ScopeItem } from '../types';

export interface ReplayDispatchResponse {
  success: boolean;
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: string;
  timingMs?: number;
  responseHash?: string;
  viaCompanionRunner?: boolean;
  error?: string;
  validation: ExecutionValidationResult;
}

export class ReplayService {
  private static instance: ReplayService;

  private constructor() {}

  public static getInstance(): ReplayService {
    if (!ReplayService.instance) {
      ReplayService.instance = new ReplayService();
    }
    return ReplayService.instance;
  }

  /**
   * Re-validates 3xx redirect locations against engagement scope and finalizes SHA-256 + audit logging.
   */
  private async finalizeAuthorizedResponse(params: {
    status: number;
    statusText: string;
    resHeaders: Record<string, string>;
    bodyText: string;
    timingMs: number;
    request: ExecutionRequest;
    scopeRules: ScopeItem[];
    validation: ExecutionValidationResult;
    viaCompanionRunner: boolean;
  }): Promise<ReplayDispatchResponse> {
    const { status, statusText, resHeaders, bodyText, timingMs, request, scopeRules, validation, viaCompanionRunner } =
      params;

    const locationHeader = Object.entries(resHeaders).find(([k]) => k.toLowerCase() === 'location')?.[1];
    if (status >= 300 && status < 400 && locationHeader) {
      let redirectTarget = locationHeader;
      if (!redirectTarget.includes('://')) {
        redirectTarget = new URL(redirectTarget, request.url).toString();
      }

      const redirectValidation = executionPolicyGuard.validateRequest(
        {
          ...request,
          url: redirectTarget,
          method: 'GET',
        },
        scopeRules
      );

      if (!redirectValidation.allowed) {
        executionPolicyGuard.finalizeReservedExecution(request, {
          allowed: false,
          reason: `Redirect target '${redirectTarget}' violates scope or policy. Blocked.`,
          rejectionCode: redirectValidation.rejectionCode,
        });
        return {
          success: false,
          status,
          statusText,
          headers: resHeaders,
          error: `Redirect blocked by Policy Guard: Target '${redirectTarget}' is out of scope.`,
          validation: redirectValidation,
          timingMs,
          viaCompanionRunner,
        };
      }
    }

    const responseHash = await evidenceVault.computeSha256(bodyText);

    executionPolicyGuard.finalizeReservedExecution(request, validation, {
      timingMs,
      responseStatus: status,
      responseSize: bodyText.length,
    });

    return {
      success: true,
      status,
      statusText,
      headers: resHeaders,
      body: bodyText,
      timingMs,
      responseHash,
      viaCompanionRunner,
      validation,
    };
  }

  /**
   * Safely dispatches an HTTP request through the strict Execution Policy Guard,
   * enforcing scope boundaries, rate limits, request budgets, and redirect safety.
   * Uses the local authenticated Companion Runner (`/api/http-replay`) when configured
   * to bypass browser CORS restrictions while keeping scope/SSRF enforcement fail-closed.
   */
  public async dispatchAuthorizedRequest(
    request: ExecutionRequest,
    projectId: string = 'default',
    timeoutMs: number = 8000
  ): Promise<ReplayDispatchResponse> {
    // 1. Fetch current scope rules from active project (fail-closed on storage error)
    let scopeRules: ScopeItem[] = [];
    try {
      scopeRules = await storageManager.getScope(projectId);
    } catch (err) {
      const failureValidation: ExecutionValidationResult = {
        allowed: false,
        reason: `Failed to read authorized engagement scope (${err instanceof Error ? err.message : 'storage error'}). Execution halted by fail-closed policy.`,
        rejectionCode: 'OUT_OF_SCOPE',
      };
      executionPolicyGuard.finalizeReservedExecution(request, failureValidation);
      return {
        success: false,
        error: `Policy Guard Rejection [OUT_OF_SCOPE]: ${failureValidation.reason}`,
        validation: failureValidation,
      };
    }

    // 2. Atomically validate AND reserve rate-limit/budget slot before async dispatch
    const validation = executionPolicyGuard.reserveExecutionSlot(request, scopeRules);
    if (!validation.allowed) {
      return {
        success: false,
        error: `Policy Guard Rejection [${validation.rejectionCode}]: ${validation.reason}`,
        validation,
      };
    }

    // 3. Auto-connect local Vite dev companion if available, then route via desktop HTTP relay
    await runnerClient.ensureAutoConfigured();
    let companionOfflineNote = '';
    if (runnerClient.isConfigured()) {
      const dispatchViaRelay = () =>
        runnerClient.dispatchHttpReplay({
          url: request.url,
          method: request.method,
          headers: request.headers,
          body: ['POST', 'PUT', 'PATCH'].includes(request.method) ? request.body : undefined,
          timeoutMs,
          allowLocalhostFixtures: executionPolicyGuard.getConfig().allowLocalhostFixtures,
        });

      const relayStart = performance.now();
      let relay = await dispatchViaRelay();

      // If Vite dev restarted in the background and rotated ephemeral port/token, re-pair once cleanly
      if (
        (relay.status === 'requires_local_runner' ||
          (relay.status === 'blocked' && relay.httpStatus === 401)) &&
        (await runnerClient.ensureAutoConfigured({ refreshIfOffline: true }))
      ) {
        relay = await dispatchViaRelay();
      }

      const timingMs = relay.timingMs ?? Math.round(performance.now() - relayStart);

      if (relay.status === 'ok') {
        return this.finalizeAuthorizedResponse({
          status: relay.httpStatus ?? 200,
          statusText: relay.statusText || 'OK',
          resHeaders: relay.headers || {},
          bodyText: relay.body ?? '',
          timingMs,
          request,
          scopeRules,
          validation,
          viaCompanionRunner: true,
        });
      }

      if (relay.status === 'blocked') {
        const isAuthRejection = relay.httpStatus === 401;
        if (isAuthRejection) {
          executionPolicyGuard.finalizeReservedExecution(request, validation, {
            timingMs,
            responseStatus: 0,
          });
          return {
            success: false,
            error: relay.error || 'Companion runner rejected Bearer token (HTTP 401).',
            validation,
            timingMs,
            viaCompanionRunner: false,
          };
        }

        const ssrfValidation: ExecutionValidationResult = {
          allowed: false,
          rejectionCode: 'BLOCKED_HOST',
          reason: relay.error || 'Target rejected by companion SSRF guard.',
        };
        executionPolicyGuard.finalizeReservedExecution(request, ssrfValidation);
        return {
          success: false,
          error: `Policy Guard Rejection [BLOCKED_HOST]: ${ssrfValidation.reason}`,
          validation: ssrfValidation,
          timingMs,
        };
      }

      if (relay.status === 'error') {
        executionPolicyGuard.finalizeReservedExecution(request, validation, {
          timingMs,
          responseStatus: 0,
        });
        return {
          success: false,
          error: relay.error || 'Companion upstream relay error.',
          validation,
          timingMs,
          viaCompanionRunner: true,
        };
      }

      // requires_local_runner (offline/unreachable) -> fall back to browser fetch and keep diagnostic note
      companionOfflineNote = relay.error ? `${relay.error} ` : '';
    }

    // 4. Fallback: Dispatch controlled browser fetch with timeout & manual redirect check
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startTime = performance.now();

    try {
      const fetchHeaders: HeadersInit = { ...request.headers };
      const fetchOptions: RequestInit = {
        method: request.method,
        headers: fetchHeaders,
        signal: controller.signal,
        redirect: 'manual', // Enforces redirect destination inspection
      };

      if (['POST', 'PUT', 'PATCH'].includes(request.method) && request.body) {
        fetchOptions.body = request.body;
      }

      const response = await fetch(request.url, fetchOptions);
      clearTimeout(timer);
      const timingMs = Math.round(performance.now() - startTime);

      const resHeaders: Record<string, string> = {};
      response.headers.forEach((val, key) => {
        resHeaders[key] = val;
      });

      const bodyText = await response.text();
      return await this.finalizeAuthorizedResponse({
        status: response.status,
        statusText: response.statusText,
        resHeaders,
        bodyText,
        timingMs,
        request,
        scopeRules,
        validation,
        viaCompanionRunner: false,
      });
    } catch (err: unknown) {
      clearTimeout(timer);
      const timingMs = Math.round(performance.now() - startTime);
      const errObj = err instanceof Error ? err : new Error(String(err));
      const baseMsg = errObj.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : errObj.message || 'Network dispatch error';
      const errorMsg = companionOfflineNote ? `${companionOfflineNote}Direct browser fallback failed: ${baseMsg}` : baseMsg;

      executionPolicyGuard.finalizeReservedExecution(request, validation, {
        timingMs,
        responseStatus: 0,
      });

      return {
        success: false,
        error: errorMsg,
        validation,
        timingMs,
        viaCompanionRunner: false,
      };
    }
  }
}

export const replayService = ReplayService.getInstance();

