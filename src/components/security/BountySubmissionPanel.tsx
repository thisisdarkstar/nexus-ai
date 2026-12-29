import { useMemo } from 'react';
import {
  AlertTriangle,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import {
  mapFindingToBugcrowdVrt,
  PLATFORM_TEMPLATE_OPTIONS,
  type BountyPlatformTemplate,
} from '../../lib/security/reportTemplates';
import type { ReportLintIssue } from '../../lib/security/reportLinter';
import type { VulnerabilityFinding } from '../../types';
import styles from './ReportStudio.module.css';

interface BountySubmissionPanelProps {
  template: BountyPlatformTemplate;
  onTemplateChange: (next: BountyPlatformTemplate) => void;
  findings: VulnerabilityFinding[];
  selectedFinding?: VulnerabilityFinding;
  chainMode: boolean;
  onToggleChainMode: () => void;
  chainedIds: string[];
  onToggleChainedId: (id: string) => void;
  lintIssues: ReportLintIssue[];
  scrubEnabled: boolean;
  onToggleScrub: () => void;
}

export default function BountySubmissionPanel({
  template,
  onTemplateChange,
  findings,
  selectedFinding,
  chainMode,
  onToggleChainMode,
  chainedIds,
  onToggleChainedId,
  lintIssues,
  scrubEnabled,
  onToggleScrub,
}: BountySubmissionPanelProps) {
  const errorCount = lintIssues.filter((i) => i.level === 'error').length;
  const warnCount = lintIssues.filter((i) => i.level === 'warning').length;

  const vrtLabel = useMemo(() => {
    if (template !== 'bugcrowd' || !selectedFinding || chainMode) return null;
    return mapFindingToBugcrowdVrt(selectedFinding);
  }, [template, selectedFinding, chainMode]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
        padding: '0.6rem 0.75rem',
        borderRadius: '8px',
        background: 'rgba(15, 23, 42, 0.58)',
        border: '1px solid rgba(148, 163, 184, 0.2)',
        marginBottom: '0.5rem',
        fontSize: '0.74rem',
      }}
    >
      {/* Top Controls Row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, color: '#cbd5e1' }}>Platform Template:</span>
          <CustomSelect<BountyPlatformTemplate>
            value={template}
            onChange={onTemplateChange}
            options={PLATFORM_TEMPLATE_OPTIONS}
            ariaLabel="Bug bounty platform template"
            style={{ minWidth: '215px' }}
          />
          {vrtLabel && (
            <span
              style={{
                fontSize: '0.68rem',
                padding: '2px 7px',
                borderRadius: '4px',
                background: 'rgba(249, 115, 22, 0.14)',
                border: '1px solid rgba(249, 115, 22, 0.35)',
                color: '#fdba74',
              }}
            >
              VRT: {vrtLabel}
            </span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={styles.btn}
            onClick={onToggleChainMode}
            style={
              chainMode
                ? {
                    borderColor: 'rgba(167, 139, 250, 0.5)',
                    background: 'rgba(167, 139, 250, 0.16)',
                    color: '#ddd6fe',
                  }
                : undefined
            }
          >
            <Link2 size={12} /> {chainMode ? `Chain Mode (${chainedIds.length})` : 'Chain Findings'}
          </button>

          <button
            type="button"
            className={styles.btn}
            onClick={onToggleScrub}
            style={
              scrubEnabled
                ? {
                    borderColor: 'rgba(16, 185, 129, 0.5)',
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#6ee7b7',
                  }
                : errorCount > 0
                ? {
                    borderColor: 'rgba(239, 68, 68, 0.55)',
                    background: 'rgba(239, 68, 68, 0.14)',
                    color: '#fca5a5',
                  }
                : undefined
            }
            title="Redact JWTs, Bearer tokens, Cookies, AWS/GitHub keys, and private keys from export preview"
          >
            <Sparkles size={12} /> {scrubEnabled ? 'Secrets Scrubbed' : 'Scrub Secrets'}
          </button>
        </div>
      </div>

      {/* Chain Selector Chips */}
      {chainMode && findings.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
          <span style={{ color: '#94a3b8', fontSize: '0.7rem' }}>Select 2+ findings to chain:</span>
          {findings.map((f) => {
            const active = chainedIds.includes(f.id);
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => onToggleChainedId(f.id)}
                style={{
                  fontSize: '0.68rem',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  border: active
                    ? '1px solid rgba(167, 139, 250, 0.6)'
                    : '1px solid rgba(148, 163, 184, 0.22)',
                  background: active ? 'rgba(167, 139, 250, 0.2)' : 'rgba(2, 6, 23, 0.45)',
                  color: active ? '#ede9fe' : '#94a3b8',
                }}
              >
                {active ? '✓ ' : '+ '}
                {f.id}: {f.title.slice(0, 32)}
              </button>
            );
          })}
        </div>
      )}

      {/* Pre-Submission Linter Banner */}
      {selectedFinding && !chainMode && (
        <div
          data-testid="report-linter-banner"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.28rem',
            padding: '0.42rem 0.6rem',
            borderRadius: '6px',
            background:
              errorCount > 0
                ? 'rgba(239, 68, 68, 0.1)'
                : warnCount > 0
                ? 'rgba(245, 158, 11, 0.08)'
                : 'rgba(16, 185, 129, 0.09)',
            border:
              errorCount > 0
                ? '1px solid rgba(239, 68, 68, 0.35)'
                : warnCount > 0
                ? '1px solid rgba(245, 158, 11, 0.28)'
                : '1px solid rgba(16, 185, 129, 0.3)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600 }}>
            {errorCount > 0 ? (
              <ShieldAlert size={13} color="#f87171" />
            ) : warnCount > 0 ? (
              <AlertTriangle size={13} color="#fbbf24" />
            ) : (
              <ShieldCheck size={13} color="#34d399" />
            )}
            <span
              style={{
                color: errorCount > 0 ? '#fca5a5' : warnCount > 0 ? '#fcd34d' : '#6ee7b7',
              }}
            >
              Pre-Submission Check:{' '}
              {lintIssues.length === 0
                ? 'Ready to submit (no leaks, exclusions, or gaps detected)'
                : `${errorCount} error(s), ${warnCount} warning(s)`}
            </span>
          </div>
          {lintIssues.map((issue) => (
            <div
              key={issue.id}
              style={{
                fontSize: '0.7rem',
                color: issue.level === 'error' ? '#fecaca' : '#fde68a',
                paddingLeft: '1.1rem',
              }}
            >
              • [{issue.code}] {issue.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
