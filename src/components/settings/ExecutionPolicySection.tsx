import { ShieldCheck, RotateCw } from 'lucide-react';
import type { ExecutionAuditLog, ExecutionPolicyConfig } from '../../core/policy/ExecutionPolicyGuard';
import styles from '../SettingsModal.module.css';

interface ExecutionPolicySectionProps {
  policy: ExecutionPolicyConfig;
  auditLogs: ExecutionAuditLog[];
  onUpdatePolicy: (patch: Partial<ExecutionPolicyConfig>) => void;
  onApplyPolicy: () => void;
  onResetBudget: () => void;
  onClearAudit: () => void;
}

/**
 * Execution policy controls (rate limit, budget, mutating approval, localhost fixture lock)
 * and live session audit viewer extracted from SettingsModal.
 */
export default function ExecutionPolicySection({
  policy,
  auditLogs,
  onUpdatePolicy,
  onApplyPolicy,
  onResetBudget,
  onClearAudit,
}: ExecutionPolicySectionProps) {
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>
          <ShieldCheck size={14} /> Execution Policy &amp; Audit
        </h3>
        <span className={styles.voiceCount}>
          {auditLogs.length} event{auditLogs.length !== 1 ? 's' : ''} this session
        </span>
      </div>

      <div className={styles.policyGrid}>
        <div className={styles.fieldGroup}>
          <label className={styles.apiLabel}>Requests / second / domain</label>
          <input
            type="number"
            min={1}
            max={60}
            value={policy.maxRequestsPerSecondPerDomain}
            onChange={(e) =>
              onUpdatePolicy({
                maxRequestsPerSecondPerDomain: Math.max(1, parseInt(e.target.value, 10) || 1),
              })
            }
            className={styles.apiInput}
          />
        </div>
        <div className={styles.fieldGroup}>
          <label className={styles.apiLabel}>Session request budget</label>
          <input
            type="number"
            min={1}
            max={100000}
            value={policy.maxSessionRequestBudget}
            onChange={(e) =>
              onUpdatePolicy({
                maxSessionRequestBudget: Math.max(1, parseInt(e.target.value, 10) || 1),
              })
            }
            className={styles.apiInput}
          />
        </div>
        <label className={styles.policyToggleRow}>
          <input
            type="checkbox"
            checked={policy.allowLocalhostFixtures}
            onChange={(e) => onUpdatePolicy({ allowLocalhostFixtures: e.target.checked })}
          />
          <span>Allow localhost fixtures (local testing only)</span>
        </label>
        <label className={styles.policyToggleRow}>
          <input
            type="checkbox"
            checked={policy.enforceApprovalForMutating}
            onChange={(e) => onUpdatePolicy({ enforceApprovalForMutating: e.target.checked })}
          />
          <span>Require explicit approval for mutating HTTP methods</span>
        </label>
      </div>

      <p className={styles.policyHelp}>
        These limits apply to Workflow Studio replay and HTTP Studio dispatch. Audit events are kept in memory
        for this browser session only and are never included in backups.
      </p>

      <div className={styles.policyActions}>
        <button type="button" onClick={onApplyPolicy} className={styles.dataBtn}>
          <ShieldCheck size={14} /> Apply now
        </button>
        <button type="button" onClick={onResetBudget} className={styles.dataBtn}>
          <RotateCw size={14} /> Reset budget
        </button>
        <button type="button" onClick={onClearAudit} className={styles.wipeBtn}>
          Clear audit log
        </button>
      </div>

      <div className={styles.auditTable}>
        {auditLogs.length === 0 ? (
          <div className={styles.auditEmpty}>No execution policy decisions recorded yet.</div>
        ) : (
          auditLogs.slice(0, 50).map((log) => (
            <div key={log.id} className={styles.auditRow}>
              <span className={styles.auditTime}>{new Date(log.timestamp).toLocaleTimeString()}</span>
              <span className={styles.auditMethod}>{log.method}</span>
              <span className={styles.auditUrl} title={log.url}>{log.url}</span>
              <span className={`${styles.auditBadge} ${log.allowed ? '' : styles.auditBadgeBlocked}`}>
                {log.allowed ? 'ALLOWED' : log.rejectionCode || 'BLOCKED'}
              </span>
              <span className={styles.auditReason} title={log.reason}>{log.initiator}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
