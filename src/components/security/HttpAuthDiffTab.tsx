import { useState } from 'react';
import { Bug, Play, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { getActiveProjectId } from '../../core/storage/projectStorage';
import type { ExecutionRequest, HttpMethod } from '../../core/policy/ExecutionPolicyGuard';
import { replayService } from '../../services/ReplayService';
import {
  applyAccountToHeaders,
  applyMandatoryHeaders,
  hasAccountCredentials,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useToast } from '../../lib/toast';
import {
  evaluateAuthDiffSlot,
  type AuthDiffSlotResult,
} from '../../lib/security/httpTestingEngines';
import type { ParsedHttpRequest } from '../../lib/security/httpHelpers';
import styles from './HttpStudio.module.css';

interface HttpAuthDiffTabProps {
  parsed: ParsedHttpRequest;
  huntingProfile: HuntingProfile;
  mutateApproved: boolean;
}

const VERDICT_META: Record<
  AuthDiffSlotResult['verdict'],
  { label: string; color: string; bg: string; border: string }
> = {
  baseline: {
    label: 'BASELINE',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.35)',
  },
  potential_bola: {
    label: 'POTENTIAL BOLA / IDOR',
    color: '#f87171',
    bg: 'rgba(239, 68, 68, 0.16)',
    border: 'rgba(239, 68, 68, 0.45)',
  },
  missing_auth: {
    label: 'MISSING AUTH',
    color: '#fb923c',
    bg: 'rgba(249, 115, 22, 0.16)',
    border: 'rgba(249, 115, 22, 0.45)',
  },
  blocked_properly: {
    label: 'DENIED (OK)',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(16, 185, 129, 0.35)',
  },
  different_response: {
    label: 'DIFFERENT',
    color: '#94a3b8',
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.3)',
  },
  policy_blocked: {
    label: 'POLICY BLOCKED',
    color: '#fbbf24',
    bg: 'rgba(245, 158, 11, 0.15)',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  error: {
    label: 'ERROR',
    color: '#fca5a5',
    bg: 'rgba(239, 68, 68, 0.1)',
    border: 'rgba(239, 68, 68, 0.25)',
  },
};

export default function HttpAuthDiffTab({
  parsed,
  huntingProfile,
  mutateApproved,
}: HttpAuthDiffTabProps) {
  const { toast } = useToast();
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<AuthDiffSlotResult[]>([]);
  const [selectedRole, setSelectedRole] = useState<AuthDiffSlotResult['roleKey'] | null>(null);

  const hasA = hasAccountCredentials(huntingProfile.accountA);
  const hasB = hasAccountCredentials(huntingProfile.accountB);
  const hasAdmin = hasAccountCredentials(huntingProfile.adminAccount);

  const runAuthDiff = async () => {
    setRunning(true);
    setResults([]);
    try {
      const baseHeadersObj: Record<string, string> = {};
      parsed.headers.forEach((h) => {
        if (h.key.toLowerCase() !== 'host') baseHeadersObj[h.key] = h.value;
      });
      const { headers: headersWithProgram } = applyMandatoryHeaders(baseHeadersObj, huntingProfile);
      const method = parsed.method as HttpMethod;
      const body = ['GET', 'HEAD'].includes(method) ? undefined : parsed.body || undefined;
      const projectId = getActiveProjectId();

      const dispatchSlot = async (
        roleKey: AuthDiffSlotResult['roleKey'],
        label: string,
        opts: { account?: typeof huntingProfile.accountA; stripAuth?: boolean }
      ) => {
        const reqHeaders = applyAccountToHeaders(headersWithProgram, opts);
        const req: ExecutionRequest = {
          id: `authdiff-${roleKey}-${Date.now()}`,
          url: parsed.fullUrl,
          method,
          headers: reqHeaders,
          body,
          isMutatingApproved: mutateApproved,
          initiator: 'HttpStudio.AuthDiff',
        };
        const res = await replayService.dispatchAuthorizedRequest(req, projectId, 8000);
        return {
          roleKey,
          label,
          allowed: res.validation.allowed,
          status: res.status || 0,
          statusText: res.statusText || (res.validation.allowed ? 'Error' : `Blocked: ${res.validation.rejectionCode}`),
          sizeBytes: (res.body || '').length,
          timeMs: res.timingMs || 0,
          body: res.body || '',
          responseHash: res.responseHash,
          error: res.error || (!res.validation.allowed ? res.validation.reason : undefined),
        };
      };

      // 1. Account A baseline (uses Account A profile creds if set, else keeps request headers)
      const rawA = await dispatchSlot(
        'accountA',
        hasA ? huntingProfile.accountA.label : 'Account A (Current Request)',
        hasA ? { account: huntingProfile.accountA } : {}
      );
      const slotA: AuthDiffSlotResult = {
        ...rawA,
        verdict: !rawA.allowed ? 'policy_blocked' : rawA.status === 0 ? 'error' : 'baseline',
        reason: !rawA.allowed
          ? rawA.error || 'Blocked by Policy Guard'
          : rawA.status === 0
          ? rawA.error || 'Network/CORS failure'
          : `Baseline HTTP ${rawA.status} (${rawA.sizeBytes} B)`,
      };

      const collected: AuthDiffSlotResult[] = [slotA];
      setResults([...collected]);

      if (!slotA.allowed) {
        return;
      }

      // 2. Account B comparison (if configured)
      if (hasB) {
        const rawB = await dispatchSlot('accountB', huntingProfile.accountB.label, {
          account: huntingProfile.accountB,
        });
        collected.push(evaluateAuthDiffSlot(slotA, rawB));
        setResults([...collected]);
      }

      // 3. Admin comparison (optional)
      if (hasAdmin) {
        const rawAdmin = await dispatchSlot('admin', huntingProfile.adminAccount.label, {
          account: huntingProfile.adminAccount,
        });
        collected.push(evaluateAuthDiffSlot(slotA, rawAdmin));
        setResults([...collected]);
      }

      // 4. Unauthenticated replay (strips Authorization, Cookie, X-Auth-Token, X-API-Key)
      const rawUnauth = await dispatchSlot('unauth', 'Unauthenticated', { stripAuth: true });
      collected.push(evaluateAuthDiffSlot(slotA, rawUnauth));
      setResults([...collected]);

      setSelectedRole(collected.find((r) => r.verdict === 'potential_bola' || r.verdict === 'missing_auth')?.roleKey || 'accountA');
    } finally {
      setRunning(false);
    }
  };

  const handleFileCandidate = () => {
    const flagged = results.filter((r) => r.verdict === 'potential_bola' || r.verdict === 'missing_auth');
    const summaryRows = results.map(
      (r) =>
        `- ${r.label}: HTTP ${r.status} | ${r.sizeBytes} B | ${r.timeMs} ms | ${r.verdict.toUpperCase()} (${r.reason})`
    );
    const titlePrefix = flagged.some((r) => r.verdict === 'missing_auth')
      ? 'Missing Authentication'
      : 'Potential BOLA/IDOR';
    workbenchBridge.addFinding({
      title: `${titlePrefix} Candidate: ${parsed.method} ${parsed.path.split('?')[0] || '/'}`,
      severity: flagged.some((r) => r.verdict === 'missing_auth') ? 'high' : 'high',
      cweId: flagged.some((r) => r.verdict === 'missing_auth') ? 'CWE-306' : 'CWE-639',
      owaspCategory: 'A01:2021-Broken Access Control',
      targetEndpoint: parsed.fullUrl,
      description: [
        `Autorize-style differential replay flagged potential access control exposure (candidate signal — confirm sensitive data belongs to Account A before reporting).`,
        summaryRows.join('\n'),
      ].join('\n\n'),
      remediation:
        'Enforce server-side object ownership and authentication checks on every request before returning or mutating protected resources.',
      pocSteps: [
        `Endpoint: ${parsed.method} ${parsed.fullUrl}`,
        ...summaryRows,
      ],
      evidenceHashes: results.map((r) => r.responseHash).filter((h): h is string => Boolean(h)),
      verificationStatus: 'candidate',
      sourceTool: 'HTTP Studio Auth Diff',
      status: 'triaged',
    });
    toast('success', 'Filed Auth Diff comparison as a Candidate Finding in Report Studio.');
  };

  const selected = results.find((r) => r.roleKey === selectedRole) || results[0];
  const hasFlagged = results.some((r) => r.verdict === 'potential_bola' || r.verdict === 'missing_auth');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', fontSize: '0.76rem' }}>
      {/* Config & Action Strip */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
          flexWrap: 'wrap',
          padding: '0.5rem 0.65rem',
          borderRadius: '7px',
          background: 'rgba(15, 23, 42, 0.55)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
        }}
      >
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <Users size={13} color="#38bdf8" />
          <span style={{ color: hasA ? '#34d399' : '#94a3b8', fontSize: '0.71rem' }}>
            A: {hasA ? 'Profile' : 'Current Req'}
          </span>
          <span style={{ color: hasB ? '#fbbf24' : '#64748b', fontSize: '0.71rem' }}>
            · B: {hasB ? 'Configured' : 'Not set'}
          </span>
          {hasAdmin && (
            <span style={{ color: '#c4b5fd', fontSize: '0.71rem' }}>· Admin: Configured</span>
          )}
          <span style={{ color: '#7dd3fc', fontSize: '0.71rem' }}>· Unauth: Auto</span>
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          {!hasB && (
            <button
              type="button"
              className={styles.btn}
              onClick={() => workbenchBridge.switchTab('scope')}
              title="Configure Account A/B tokens in Scope Manager → Hunting Profile"
            >
              Configure Accounts
            </button>
          )}
          <button
            type="button"
            className={`${styles.btn} ${styles.btnSend}`}
            disabled={running}
            onClick={() => void runAuthDiff()}
          >
            <Play size={12} fill="currentColor" /> {running ? 'Comparing...' : 'Run Auth Diff'}
          </button>
        </div>
      </div>

      {results.length === 0 ? (
        <div
          style={{
            padding: '1.1rem',
            borderRadius: '8px',
            border: '1px dashed rgba(148, 163, 184, 0.22)',
            color: '#94a3b8',
            lineHeight: 1.5,
          }}
        >
          Replays the current request strictly through <strong>ExecutionPolicyGuard</strong> as{' '}
          <strong>Account A</strong>, <strong>Account B</strong> (if configured in Scope Manager → Hunting Profile),{' '}
          and <strong>Unauthenticated</strong> (stripping Authorization/Cookie headers), then highlights similarity
          and JSON key overlap to spot candidate BOLA/IDOR and missing auth bugs.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {results.map((r) => {
              const meta = VERDICT_META[r.verdict];
              const isSelected = selected?.roleKey === r.roleKey;
              return (
                <button
                  key={r.roleKey}
                  type="button"
                  onClick={() => setSelectedRole(r.roleKey)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '0.5rem 0.65rem',
                    borderRadius: '7px',
                    cursor: 'pointer',
                    background: isSelected ? 'rgba(30, 41, 59, 0.78)' : 'rgba(15, 23, 42, 0.5)',
                    border: `1px solid ${isSelected ? meta.border : 'rgba(148, 163, 184, 0.16)'}`,
                    color: '#e2e8f0',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.28rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      {r.verdict === 'potential_bola' || r.verdict === 'missing_auth' ? (
                        <ShieldAlert size={13} color={meta.color} />
                      ) : (
                        <ShieldCheck size={13} color={meta.color} />
                      )}
                      {r.label}
                    </span>
                    <span
                      style={{
                        fontSize: '0.64rem',
                        fontWeight: 700,
                        padding: '2px 6px',
                        borderRadius: '4px',
                        color: meta.color,
                        background: meta.bg,
                        border: `1px solid ${meta.border}`,
                      }}
                    >
                      {meta.label}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.71rem', color: '#94a3b8', display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                    <span>HTTP {r.status || 'ERR'}</span>
                    <span>{r.sizeBytes} B</span>
                    <span>{r.timeMs} ms</span>
                    {r.similarityToA !== undefined && (
                      <span>{Math.round(r.similarityToA * 100)}% match vs A</span>
                    )}
                    {r.jsonKeysOverlap !== undefined && r.jsonKeysTotalA && (
                      <span>
                        Keys: {r.jsonKeysOverlap}/{r.jsonKeysTotalA}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '0.7rem', color: '#cbd5e1' }}>{r.reason}</div>
                </button>
              );
            })}
          </div>

          {hasFlagged && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className={styles.btn}
                style={{
                  borderColor: 'rgba(239, 68, 68, 0.45)',
                  background: 'rgba(239, 68, 68, 0.14)',
                  color: '#fca5a5',
                }}
                onClick={handleFileCandidate}
              >
                <Bug size={12} /> File Candidate Finding
              </button>
            </div>
          )}

          {selected && (
            <pre
              className={styles.codeBox}
              style={{ maxHeight: '220px', overflow: 'auto', margin: 0, fontSize: '0.71rem' }}
            >
              {selected.body || selected.error || '(Empty response body)'}
            </pre>
          )}
        </>
      )}
    </div>
  );
}
