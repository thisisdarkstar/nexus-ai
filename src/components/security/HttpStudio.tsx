import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import type { StorageHttpExchange } from '../../core/storage/schema';
import { eventBus } from '../../core/bus/EventBus';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { redactSensitiveContextText, securityFocusStore } from '../../lib/security/securityFocusStore';
import { exportExchangesToHar, parseHarToExchanges } from '../../services/traffic/HarService';
import { useState, useMemo, useEffect, useDeferredValue } from 'react';
import { useDebouncedProjectStorage } from '../../hooks/useDebouncedSync';
import {
  Play,
  Sparkles,
  Check,
  RefreshCw,
  Bug,
  FileCode,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import HttpRightPane from './HttpRightPane';
import { replayService } from '../../services/ReplayService';
import { runnerClient } from '../../services/companion/RunnerClient';
import {
  applyMandatoryHeaders,
  loadHuntingProfile,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import {
  applyRequestRewriteRules,
  applyResponseRewriteRules,
  loadRewriteRules,
  saveRewriteRules,
  type RewriteRule,
} from '../../services/traffic/rewriteRules';
import { injectPayloadIntoRawHttp } from '../../lib/security/httpTestingEngines';
import type { HttpMethod, ExecutionRequest } from '../../core/policy/ExecutionPolicyGuard';
import {
  analyzeHttpSecurity,
  computeResponseDiff,
  generateHttpCodeSnippets,
  parseRawHttpRequest,
  updateRawHttpHeader,
  updateRawHttpQueryParam,
  type HttpResponseState,
} from '../../lib/security/httpHelpers';
import styles from './HttpStudio.module.css';

const HTTP_PRESET_OPTIONS = [
  { value: 'auth_login', label: 'Preset: JSON Login API (POST)' },
  { value: 'idor_transaction', label: 'Preset: IDOR / BOLA Endpoint (GET)' },
  { value: 'ssrf_webhook', label: 'Preset: SSRF Cloud Webhook (POST)' },
  { value: 'graphql_query', label: 'Preset: GraphQL Information Leak (POST)' },
];

interface HttpStudioProps {
  onSendToAI: (prompt: string) => void;
}

const PRESET_REQUESTS = {
  auth_login: `POST /api/v1/auth/login HTTP/1.1
Host: api.target-system.com
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64)
Content-Type: application/json
Accept: application/json
Origin: https://app.target-system.com
Referer: https://app.target-system.com/login
X-Forwarded-For: 127.0.0.1
Cookie: session_id=sess_83921049281; auth_token=jwt_eyJh...

{
  "username": "admin@target-system.com",
  "password": "Password123!",
  "rememberMe": true,
  "redirect_url": "https://app.target-system.com/dashboard"
}`,

  idor_transaction: `GET /api/v2/transactions/98231?account_id=ACC-4091&format=json&include_receipts=true HTTP/1.1
Host: bank.acme-financial.com
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
Accept: application/json
X-Client-Version: 2.4.0
Cookie: user_lang=en-US`,

  ssrf_webhook: `POST /api/webhooks/test HTTP/1.1
Host: cloud.enterprise-app.io
Content-Type: application/x-www-form-urlencoded
Authorization: ApiKey key_live_9482941094

url=http://169.254.169.254/latest/meta-data/iam/security-credentials/&event_type=user.created&retry_count=3`,

  graphql_query: `POST /graphql HTTP/1.1
Host: api.shop-platform.net
Content-Type: application/json
Authorization: Bearer eyJhbGciOi...

{
  "query": "query GetUserProfile($id: ID!) { user(id: $id) { id email role creditCards { number cvv } } }",
  "variables": {
    "id": "10029"
  }
}`,
};

const HTTP_REQUEST_STORAGE_KEY = 'nexus_security_http_request';

export default function HttpStudio({ onSendToAI }: HttpStudioProps) {
  const [rawText, setRawText] = useState<string>(() => {
    try {
      const saved = projectLocalStorage.getItem(HTTP_REQUEST_STORAGE_KEY);
      if (saved !== null) return saved;
    } catch (e) {
      console.error('Failed to load http request from localStorage:', e);
    }
    return '';
  });

  const [leftTab, setLeftTab] = useState<'raw' | 'headers' | 'params' | 'body' | 'cookies'>('raw');
  const [rightTab, setRightTab] = useState<'response' | 'auth_diff' | 'history' | 'code' | 'security' | 'fuzz' | 'rules'>('response');
  const [responseView, setResponseView] = useState<'body' | 'headers' | 'diff'>('body');
  const [historyEntries, setHistoryEntries] = useState<StorageHttpExchange[]>([]);
  const [huntingProfile, setHuntingProfile] = useState<HuntingProfile>(() => loadHuntingProfile());
  const [rewriteRules, setRewriteRules] = useState<RewriteRule[]>(() => loadRewriteRules());

  useDebouncedProjectStorage(HTTP_REQUEST_STORAGE_KEY, rawText, 250);

  useEffect(() => {
    const loadHistory = async () => {
      try {
        const list = await storageManager.getHttpHistory(getActiveProjectId());
        setHistoryEntries(list);
      } catch {
        // ignore IDB read failure
      }
    };
    void loadHistory();
    void runnerClient.ensureAutoConfigured();
    const unsubImport = eventBus.subscribe('engagement:imported', () => void loadHistory());
    const unsubHttp = eventBus.subscribe('workbench:load-http', ({ rawHttp }) => {
      if (rawHttp) {
        setRawText(rawHttp);
        setLeftTab('raw');
      }
    });
    const unsubInject = eventBus.subscribe('workbench:inject-http-payload', ({ payload }) => {
      setRawText((prev) => injectPayloadIntoRawHttp(prev, payload, 'raw').rawHttp);
      setLeftTab('raw');
    });
    const unsubProfile = eventBus.subscribe('bounty:hunting-profile', ({ profile, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) {
        setHuntingProfile(profile);
      }
    });
    const unsubSwitch = eventBus.subscribe('project:switched', () => {
      setHuntingProfile(loadHuntingProfile());
      setRewriteRules(loadRewriteRules());
      void loadHistory();
    });
    return () => {
      unsubImport();
      unsubHttp();
      unsubInject();
      unsubProfile();
      unsubSwitch();
    };
  }, []);
  const [codeLang, setCodeLang] = useState<'curl' | 'python' | 'javascript' | 'go' | 'powershell'>('curl');
  const [copied, setCopied] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [activePreset, setActivePreset] = useState<string>('');
  const [mutateApproved, setMutateApproved] = useState<boolean>(false);
  const [policyStatus, setPolicyStatus] = useState<{
    allowed: boolean;
    code?: string;
    reason?: string;
    responseHash?: string;
    viaCompanionRunner?: boolean;
    relayAuthError?: boolean;
  } | null>(null);
  const [baselineResponse, setBaselineResponse] = useState<HttpResponseState | null>(null);

  const hasRequest = rawText.trim().length > 0;
  // Parse Raw HTTP Request
  const parsed = useMemo(() => parseRawHttpRequest(rawText), [rawText]);
  const targetHost = useMemo(() => {
    if (!hasRequest) return '';
    try {
      return new URL(parsed.fullUrl).hostname;
    } catch {
      return parsed.host.split(':')[0] || '';
    }
  }, [hasRequest, parsed.fullUrl, parsed.host]);

  // Real HTTP Response captured from ReplayService (null until an authorized request is executed)
  const [response, setResponse] = useState<HttpResponseState | null>(null);
  const [findingFiled, setFindingFiled] = useState(false);

  const handleSendRequest = async () => {
    setIsSending(true);
    try {
      const rawHeadersObj: Record<string, string> = {};
      parsed.headers.forEach((h) => {
        if (h.key.toLowerCase() !== 'host') rawHeadersObj[h.key] = h.value;
      });
      const { headers: headersObj } = applyMandatoryHeaders(rawHeadersObj, huntingProfile);

      const method = parsed.method as HttpMethod;
      const rewrittenReq = applyRequestRewriteRules(
        {
          url: parsed.fullUrl,
          method,
          headers: headersObj,
          body: ['GET', 'HEAD'].includes(method) ? undefined : parsed.body || undefined,
        },
        rewriteRules
      );
      const executionReq: ExecutionRequest = {
        id: `http-req-${Date.now()}`,
        url: rewrittenReq.url,
        method,
        headers: rewrittenReq.headers,
        body: rewrittenReq.body,
        isMutatingApproved: mutateApproved,
        initiator: 'HttpStudio',
      };

      const dispatchRes = await replayService.dispatchAuthorizedRequest(
        executionReq,
        getActiveProjectId(),
        8000
      );

      if (!dispatchRes.validation.allowed) {
        setPolicyStatus({
          allowed: false,
          code: dispatchRes.validation.rejectionCode,
          reason: dispatchRes.validation.reason,
        });

        setResponse({
          status: 0,
          statusText: `Policy Guard: ${dispatchRes.validation.rejectionCode || 'REJECTED'}`,
          timeMs: dispatchRes.timingMs || 0,
          sizeBytes: 0,
          headers: {
            'x-guard-action': 'BLOCKED',
            'x-rejection-code': dispatchRes.validation.rejectionCode || 'UNKNOWN',
          },
          body: JSON.stringify(
            {
              error: 'Request Blocked by Defensive Execution Policy Guard',
              rejectionCode: dispatchRes.validation.rejectionCode,
              reason: dispatchRes.validation.reason,
              target: parsed.fullUrl,
              method: parsed.method,
              guidance:
                dispatchRes.validation.rejectionCode === 'MUTATION_UNAPPROVED'
                  ? 'Mutating HTTP method detected (POST/PUT/DELETE). Check "Authorize Mutating" in the top bar to explicitly confirm authorization.'
                  : dispatchRes.validation.rejectionCode === 'OUT_OF_SCOPE'
                  ? 'Target is outside the current authorized engagement scope. Click "Authorize <host> in Scope" above or add it in the Scope Manager tab.'
                  : dispatchRes.validation.rejectionCode === 'BLOCKED_HOST'
                  ? 'Target is a loopback, RFC1918 internal IP, or cloud metadata endpoint (169.254.169.254). Direct dispatch is blocked for safety.'
                  : dispatchRes.validation.rejectionCode === 'RATE_LIMITED'
                  ? 'Domain request rate limit exceeded (5 req/sec). Throttled to prevent unintended load.'
                  : dispatchRes.validation.rejectionCode === 'BUDGET_EXCEEDED'
                  ? 'Session request budget reached. Reset session in configuration to resume.'
                  : 'Check scope boundaries and authorization rules.',
            },
            null,
            2
          ),
        });
      } else {
        // Request passed defensive policy guard
        const isRelayAuthError =
          !dispatchRes.success &&
          !dispatchRes.viaCompanionRunner &&
          Boolean(dispatchRes.error && /bearer token|401/i.test(dispatchRes.error));

        setBaselineResponse(response);
        setPolicyStatus({
          allowed: true,
          responseHash: dispatchRes.responseHash,
          viaCompanionRunner: dispatchRes.viaCompanionRunner,
          relayAuthError: isRelayAuthError,
        });

        if (dispatchRes.success) {
          const rewrittenResp = applyResponseRewriteRules(
            {
              status: dispatchRes.status || 200,
              headers: dispatchRes.headers || {},
              body: dispatchRes.body || '',
            },
            rewrittenReq,
            rewriteRules
          );
          const allApplied = [...rewrittenReq.appliedRules, ...rewrittenResp.appliedRules];
          const finalHeaders: Record<string, string> = { ...rewrittenResp.headers };
          if (allApplied.length > 0) {
            finalHeaders['x-nexus-rewritten-by'] = allApplied.join(', ');
          }
          setResponse({
            status: rewrittenResp.status,
            statusText: dispatchRes.statusText || 'OK',
            timeMs: dispatchRes.timingMs || 0,
            sizeBytes: rewrittenResp.body.length,
            headers: finalHeaders,
            body: rewrittenResp.body,
          });

          const pid = getActiveProjectId();
          const newExchange: StorageHttpExchange = {
            id: `http-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            projectId: pid,
            method: parsed.method,
            url: parsed.fullUrl,
            requestRaw: rawText,
            status: dispatchRes.status || 200,
            responseHeaders: dispatchRes.headers || {},
            responseBody: (dispatchRes.body || '').slice(0, 262144),
            responseHash: dispatchRes.responseHash,
            timingMs: dispatchRes.timingMs,
            timestamp: Date.now(),
          };
          setHistoryEntries((prev) => [newExchange, ...prev].slice(0, 100));
          void storageManager.saveHttpExchanges([newExchange]).catch(() => {});
        } else if (dispatchRes.viaCompanionRunner) {
          setResponse({
            status: 0,
            statusText: 'Companion Relay Error',
            timeMs: dispatchRes.timingMs || 0,
            sizeBytes: 0,
            headers: {
              'x-companion-runner': 'active',
            },
            body: JSON.stringify(
              {
                error: 'Companion Runner failed to reach upstream target.',
                target: parsed.fullUrl,
                method: parsed.method,
                reason: dispatchRes.error || 'Upstream connection error.',
              },
              null,
              2
            ),
          });
        } else if (isRelayAuthError) {
          setResponse({
            status: 0,
            statusText: 'Companion Auth Rejected (HTTP 401)',
            timeMs: dispatchRes.timingMs || 0,
            sizeBytes: 0,
            headers: {
              'x-companion-runner': 'auth-rejected',
            },
            body: JSON.stringify(
              {
                error: 'Companion Runner rejected Bearer token.',
                target: parsed.fullUrl,
                method: parsed.method,
                reason: dispatchRes.error,
                solution: 'Paste the current startup Bearer Token from nexus-runner in the bar above and click Connect & Retry Replay.',
              },
              null,
              2
            ),
          });
        } else {
          setResponse({
            status: 0,
            statusText: 'CORS Blocked / Network Failure',
            timeMs: dispatchRes.timingMs || 0,
            sizeBytes: 0,
            headers: {
              'x-security-warning': 'CORS restriction enforced by browser environment',
            },
            body: JSON.stringify(
              {
                error: 'Direct request blocked by browser CORS policy.',
                target: parsed.fullUrl,
                method: parsed.method,
                reason: dispatchRes.error || 'Standard web browsers restrict unauthorized cross-origin HTTP tampering.',
                solutions: [
                  'Run Nexus AI via npm run dev (auto-connects Companion Runner) or run "node companion/nexus-runner/server.mjs" manually and connect above.',
                  'Click "Code Exporters" tab -> Copy as cURL or Python script for raw terminal execution.',
                  'Use the Python Sandbox tab to run custom request scripts via WebAssembly.',
                ],
              },
              null,
              2
            ),
          });
        }
      }
    } finally {
      setIsSending(false);
      setRightTab('response');
    }
  };

  const handleAuthorizeTargetHost = async (host: string) => {
    const cleanHost = host.trim();
    if (!cleanHost) return;
    const isIp = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(cleanHost) || cleanHost.includes(':');
    await workbenchBridge.addScopeItems(
      [
        {
          id: '',
          target: cleanHost,
          type: isIp ? 'ip_range' : 'domain',
          inScope: true,
          status: 'in_progress',
          notes: 'Authorized manually from HTTP Studio Repeater',
        },
      ],
      getActiveProjectId()
    );
    await handleSendRequest();
  };

  const handleConnectCompanionRelay = async (baseUrl: string, token: string) => {
    runnerClient.setConfig({ baseUrl, token });
    await handleSendRequest();
  };

  const deferredParsed = useDeferredValue(parsed);

  // Code Exporters — only generate all 5 language snippets when Code tab is active
  const codeSnippets = useMemo(
    () =>
      rightTab === 'code'
        ? generateHttpCodeSnippets(deferredParsed)
        : { curl: '', python: '', javascript: '', go: '', powershell: '' },
    [rightTab, deferredParsed]
  );

  // Security Analysis Checks (deferred so large request edits stay responsive)
  const securityAnalysis = useMemo(
    () => (hasRequest ? analyzeHttpSecurity(deferredParsed) : []),
    [hasRequest, deferredParsed]
  );

  const handleFileFinding = () => {
    const warnings = securityAnalysis.filter((a) => a.type !== 'pass');
    const summaryWarnings = warnings.map((w) => `- [${w.type.toUpperCase()}] ${w.title}: ${w.desc}`).join('\n');
    const severity = warnings.some((w) => w.type === 'fail')
      ? 'high'
      : warnings.length > 0
      ? 'medium'
      : 'info';

    const pocSteps = [
      `Target Request: ${parsed.method} ${parsed.fullUrl}`,
      response
        ? `Observed Response: HTTP ${response.status} ${response.statusText} (${response.sizeBytes} bytes, ${response.timeMs} ms)`
        : 'Response not yet replayed; filed from static HTTP request inspection.',
    ];

    workbenchBridge.addFinding({
      id: `HTTP-${Date.now()}`,
      title: `HTTP Security Observation: ${parsed.method} ${parsed.path.split('?')[0] || '/'}`,
      severity,
      cweId: warnings.some((w) => w.title.toLowerCase().includes('ssrf')) ? 'CWE-918' : 'CWE-200',
      owaspCategory: 'A01:2021-Broken Access Control',
      targetEndpoint: parsed.fullUrl,
      description: `Request analyzed in HTTP Studio (${parsed.method} ${parsed.fullUrl}).\n\nAutomated Pre-Checks:\n${
        summaryWarnings || 'Manual review triggered by tester.'
      }`,
      remediation:
        'Validate object-level authorization, enforce strict schema validation on query/body parameters, and verify response security headers (CSP, HSTS, X-Content-Type-Options).',
      pocSteps,
      evidenceHashes: policyStatus?.responseHash ? [policyStatus.responseHash] : undefined,
      verificationStatus: policyStatus?.responseHash ? 'verified' : 'candidate',
      sourceTool: 'HTTP Studio',
      status: 'open',
    });
    setFindingFiled(true);
    setTimeout(() => setFindingFiled(false), 2500);
  };

  useEffect(() => {
    if (!hasRequest) return;
    const redactedReq = redactSensitiveContextText(rawText).slice(0, 650);
    const respLine = response
      ? `\nLatest Response: HTTP ${response.status} ${response.statusText} (${response.sizeBytes} B, ${response.timeMs} ms)${
          policyStatus?.responseHash ? ` | SHA-256:${policyStatus.responseHash.slice(0, 12)}` : ''
        }`
      : '\nLatest Response: Not yet executed';
    const warnLine = securityAnalysis
      .filter((s) => s.type !== 'pass')
      .map((s) => `[${s.type.toUpperCase()}] ${s.title}`)
      .slice(0, 4)
      .join('; ');
    securityFocusStore.setFocus({
      tab: 'http_studio',
      itemId: parsed.fullUrl,
      itemLabel: `${parsed.method} ${parsed.path.split('?')[0] || '/'}`,
      summary: `Request:\n${redactedReq}${respLine}${warnLine ? `\nHeuristic Checks: ${warnLine}` : ''}`,
    });
  }, [hasRequest, rawText, parsed, response, policyStatus, securityAnalysis]);

  const diffLines = useMemo(
    () => computeResponseDiff(baselineResponse?.body, response?.body ?? ''),
    [baselineResponse, response?.body]
  );

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleFormatJson = () => {
    try {
      const formatted = JSON.stringify(JSON.parse(parsed.body), null, 2);
      const lines = rawText.replace(/\r\n/g, '\n').split('\n');
      let bodyIndex = -1;
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '') {
          bodyIndex = i + 1;
          break;
        }
      }
      if (bodyIndex !== -1) {
        const headerPart = lines.slice(0, bodyIndex).join('\n');
        setRawText(`${headerPart}\n${formatted}`);
      }
    } catch {
      // invalid json
    }
  };

  const handleAuditRequest = () => {
    const prompt = `Perform an in-depth Penetration Testing & API Security Audit on this raw HTTP request:

\`\`\`http
${rawText}
\`\`\`

Target: ${parsed.fullUrl}
Method: ${parsed.method}

Please assess:
1. **Authentication & Authorization**: Is there any BOLA/IDOR or Privilege Escalation vector in the parameters/paths?
2. **Input Validation & Injections**: Check for SQLi, SSRF, Command Injection, and NoSQLi vulnerability potential.
3. **Transport & Header Security**: Identify missing defense headers or dangerous header spoofing.
4. **Actionable Verification Steps**: Provide 3 high-yield test payloads to verify these vectors.`;
    onSendToAI(prompt);
  };

  return (
    <div className={styles.httpContainer}>
      {/* Top URL / Method / Send Bar */}
      <div className={styles.urlBar}>
        <span
          className={`${styles.methodSelect} ${
            styles[`method${parsed.method}`] || styles.methodGET
          }`}
        >
          {parsed.method}
        </span>

        <input
          className={styles.urlInput}
          value={hasRequest ? parsed.fullUrl : ''}
          placeholder="No target URL loaded"
          readOnly
          title="Target Endpoint URL"
        />

        <CustomSelect
          value={activePreset}
          onChange={(val) => {
            setActivePreset(val);
            if (PRESET_REQUESTS[val as keyof typeof PRESET_REQUESTS]) {
              setRawText(PRESET_REQUESTS[val as keyof typeof PRESET_REQUESTS]);
            }
          }}
          options={HTTP_PRESET_OPTIONS}
          placeholder="Load preset request..."
          style={{ minWidth: '210px' }}
        />

        <button
          type="button"
          className={styles.btn}
          onClick={() => {
            setActivePreset('auth_login');
            setRawText(PRESET_REQUESTS.auth_login);
          }}
          title="Load sample HTTP request"
        >
          <RefreshCw size={12} /> Sample Data
        </button>

        {hasRequest && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(parsed.method) && (
          <label className={styles.mutateCheckbox} title="Explicit Authorization Checkpoint for state-modifying HTTP methods">
            <input
              type="checkbox"
              checked={mutateApproved}
              onChange={(e) => setMutateApproved(e.target.checked)}
            />
            Authorize Mutating
          </label>
        )}

        <button
          className={`${styles.btn} ${styles.btnSend}`}
          onClick={handleSendRequest}
          disabled={isSending || !hasRequest}
          title="Dispatch request through strict defensive scope, budget, rate-limiting, and redirect guard"
        >
          <Play size={13} fill="currentColor" /> {isSending ? 'Replaying...' : 'Safe Policy Replay'}
        </button>

        <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleAuditRequest} disabled={!hasRequest}>
          <Sparkles size={13} /> AI Security Audit
        </button>

        <button
          className={styles.btn}
          onClick={handleFileFinding}
          disabled={!hasRequest}
          title="File this request/response as a tracked finding in Report Studio & Dashboard"
        >
          {findingFiled ? <Check size={13} color="#10b981" /> : <Bug size={13} />}
          {findingFiled ? 'Filed to Report' : 'File Finding'}
        </button>
      </div>

      {/* Main Dual-Pane Layout */}
      <div className={styles.editorGrid}>
        {/* Left: Request Composer */}
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <div className={styles.subTabs}>
              <button
                className={`${styles.subTabBtn} ${leftTab === 'raw' ? styles.active : ''}`}
                onClick={() => setLeftTab('raw')}
              >
                Raw HTTP
              </button>
              <button
                className={`${styles.subTabBtn} ${leftTab === 'headers' ? styles.active : ''}`}
                onClick={() => setLeftTab('headers')}
              >
                Headers ({parsed.headers.length})
              </button>
              <button
                className={`${styles.subTabBtn} ${leftTab === 'params' ? styles.active : ''}`}
                onClick={() => setLeftTab('params')}
              >
                Params ({parsed.queryParams.length})
              </button>
              <button
                className={`${styles.subTabBtn} ${leftTab === 'body' ? styles.active : ''}`}
                onClick={() => setLeftTab('body')}
              >
                Body
              </button>
              <button
                className={`${styles.subTabBtn} ${leftTab === 'cookies' ? styles.active : ''}`}
                onClick={() => setLeftTab('cookies')}
              >
                Cookies ({parsed.cookies.length})
              </button>
            </div>

            <div style={{ display: 'flex', gap: '0.3rem' }}>
              {leftTab === 'body' && (
                <button className={styles.btn} onClick={handleFormatJson} title="Beautify JSON Body">
                  <FileCode size={12} /> Format
                </button>
              )}
              <button
                className={styles.btn}
                onClick={() => {
                  setRawText('');
                  setActivePreset('');
                  setResponse(null);
                  setPolicyStatus(null);
                }}
                title="Clear Request"
              >
                <RefreshCw size={12} /> Clear
              </button>
            </div>
          </div>

          <div className={styles.paneBody}>
            {leftTab === 'raw' && (
              <textarea
                className={styles.rawEditor}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste raw HTTP request (Burp / ZAP / cURL)..."
                spellCheck={false}
              />
            )}

            {leftTab === 'headers' && (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: '40%' }}>Header Name</th>
                      <th>Header Value (Live Sync)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.headers.map((h, i) => (
                      <tr key={i}>
                        <td>
                          <input
                            aria-label={`Header name ${i + 1}`}
                            value={h.key}
                            onChange={(e) => setRawText(updateRawHttpHeader(rawText, i, e.target.value, h.value))}
                            style={{
                              width: '100%',
                              background: 'transparent',
                              border: '1px solid rgba(255,255,255,0.08)',
                              borderRadius: '4px',
                              padding: '2px 6px',
                              color: '#38bdf8',
                              fontWeight: 600,
                              fontSize: '0.76rem',
                            }}
                          />
                        </td>
                        <td>
                          <input
                            aria-label={`Header value ${h.key}`}
                            value={h.value}
                            onChange={(e) => setRawText(updateRawHttpHeader(rawText, i, h.key, e.target.value))}
                            style={{
                              width: '100%',
                              background: 'transparent',
                              border: '1px solid rgba(255,255,255,0.08)',
                              borderRadius: '4px',
                              padding: '2px 6px',
                              color: '#e2e8f0',
                              fontSize: '0.76rem',
                            }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {leftTab === 'params' && (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: '40%' }}>Parameter Name</th>
                      <th>Value (Live Sync)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.queryParams.length === 0 ? (
                      <tr>
                        <td colSpan={2} style={{ color: '#64748b', textAlign: 'center', padding: '1rem' }}>
                          No query parameters detected in URL path
                        </td>
                      </tr>
                    ) : (
                      parsed.queryParams.map((p, i) => (
                        <tr key={i}>
                          <td>
                            <input
                              aria-label={`Param name ${i + 1}`}
                              value={p.key}
                              onChange={(e) =>
                                setRawText(updateRawHttpQueryParam(rawText, i, e.target.value, p.value))
                              }
                              style={{
                                width: '100%',
                                background: 'transparent',
                                border: '1px solid rgba(255,255,255,0.08)',
                                borderRadius: '4px',
                                padding: '2px 6px',
                                color: '#10b981',
                                fontWeight: 600,
                                fontSize: '0.76rem',
                              }}
                            />
                          </td>
                          <td>
                            <input
                              aria-label={`Param value ${p.key}`}
                              value={p.value}
                              onChange={(e) =>
                                setRawText(updateRawHttpQueryParam(rawText, i, p.key, e.target.value))
                              }
                              style={{
                                width: '100%',
                                background: 'transparent',
                                border: '1px solid rgba(255,255,255,0.08)',
                                borderRadius: '4px',
                                padding: '2px 6px',
                                color: '#e2e8f0',
                                fontSize: '0.76rem',
                              }}
                            />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {leftTab === 'body' && (
              <textarea
                className={styles.rawEditor}
                value={parsed.body}
                onChange={(e) => {
                  const newBody = e.target.value;
                  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
                  let bodyIndex = -1;
                  for (let i = 1; i < lines.length; i++) {
                    if (lines[i].trim() === '') {
                      bodyIndex = i + 1;
                      break;
                    }
                  }
                  if (bodyIndex !== -1) {
                    const headerPart = lines.slice(0, bodyIndex).join('\n');
                    setRawText(`${headerPart}\n${newBody}`);
                  }
                }}
                placeholder="Request body (JSON / Form data / Raw)..."
                spellCheck={false}
              />
            )}

            {leftTab === 'cookies' && (
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: '40%' }}>Cookie Name</th>
                      <th>Cookie Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.cookies.length === 0 ? (
                      <tr>
                        <td colSpan={2} style={{ color: '#64748b', textAlign: 'center', padding: '1rem' }}>
                          No cookies detected in request
                        </td>
                      </tr>
                    ) : (
                      parsed.cookies.map((c, i) => (
                        <tr key={i}>
                          <td style={{ fontWeight: 600, color: '#fbbf24' }}>{c.key}</td>
                          <td>{c.value}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <HttpRightPane
          rightTab={rightTab}
          setRightTab={setRightTab}
          parsed={parsed}
          huntingProfile={huntingProfile}
          rewriteRules={rewriteRules}
          onChangeRewriteRules={(next) => {
            setRewriteRules(next);
            saveRewriteRules(next);
          }}
          mutateApproved={mutateApproved}
          onSetRawText={setRawText}
          onInspectFuzzResult={(row) => {
            setRawText(row.requestRaw);
            setBaselineResponse(response);
            setResponse({
              status: row.status,
              statusText: row.statusText,
              timeMs: row.timeMs,
              sizeBytes: row.sizeBytes,
              headers: row.headers,
              body: row.body || row.error || '',
            });
            setPolicyStatus({
              allowed: row.allowed,
              responseHash: row.responseHash,
            });
            setRightTab('response');
          }}
          historyEntries={historyEntries}
          onImportHarText={async (content) => {
            try {
              const pid = getActiveProjectId();
              const imported = parseHarToExchanges(content, pid, { maskCredentials: true });
              if (imported.exchanges.length > 0) {
                await storageManager.saveHttpExchanges(imported.exchanges);
                setHistoryEntries((prev) => [...imported.exchanges, ...prev]);
                setRawText(imported.exchanges[0].requestRaw);
              }
              return { importedCount: imported.exchanges.length };
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Invalid HAR 1.2 JSON';
              console.error('HAR import error:', err);
              return { importedCount: 0, error: `HAR import failed: ${message}` };
            }
          }}
          onExportHar={() => {
            const harContent = exportExchangesToHar(historyEntries, { redactSecrets: true });
            const blob = new Blob([harContent], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `nexus_traffic_${Date.now()}.har`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }}
          onSelectHistoryEntry={(entry) => {
            setRawText(entry.requestRaw);
            if (entry.responseBody !== undefined || entry.status) {
              setBaselineResponse(response);
              setResponse({
                status: entry.status || 0,
                statusText: entry.status ? 'Recorded' : 'Imported',
                timeMs: entry.timingMs || 0,
                sizeBytes: (entry.responseBody || '').length,
                headers: entry.responseHeaders || {},
                body: entry.responseBody || '',
              });
              setRightTab('response');
            }
          }}
          response={response}
          baselineResponse={baselineResponse}
          responseView={responseView}
          setResponseView={setResponseView}
          policyStatus={policyStatus}
          targetHost={targetHost}
          isSending={isSending}
          defaultRunnerUrl={runnerClient.getConfig().baseUrl}
          onAuthorizeTargetHost={handleAuthorizeTargetHost}
          onConnectCompanionRelay={handleConnectCompanionRelay}
          diffLines={diffLines}
          codeLang={codeLang}
          setCodeLang={setCodeLang}
          codeSnippets={codeSnippets}
          securityAnalysis={securityAnalysis}
          copied={copied}
          onCopy={handleCopy}
          rawText={rawText}
        />
      </div>
    </div>
  );
}
