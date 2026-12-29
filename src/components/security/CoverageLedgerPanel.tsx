import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleSlash,
  ClipboardList,
  HelpCircle,
  Plus,
  Trash2,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import {
  loadCoverageRecords,
  removeCoverageRecord,
  saveCoverageRecords,
  syncCoverageWithEngagement,
  transitionCoverageOutcome,
  type CoverageOutcome,
  type SurfaceCoverageRecord,
} from '../../services/security/coverageLedgerStore';
import type { ReconAsset, ScopeItem, VulnerabilityFinding } from '../../types';
import styles from './SecurityDashboard.module.css';

interface CoverageLedgerPanelProps {
  projectId: string;
  scope: ScopeItem[];
  assets: ReconAsset[];
  findings: VulnerabilityFinding[];
}

const OUTCOME_META: Record<
  CoverageOutcome,
  { label: string; color: string; bg: string; border: string; Icon: typeof Circle }
> = {
  reported: {
    label: 'reported',
    color: '#fb923c',
    bg: 'rgba(249, 115, 22, 0.14)',
    border: 'rgba(249, 115, 22, 0.35)',
    Icon: AlertTriangle,
  },
  needs_follow_up: {
    label: 'needs follow-up',
    color: '#facc15',
    bg: 'rgba(234, 179, 8, 0.12)',
    border: 'rgba(234, 179, 8, 0.3)',
    Icon: HelpCircle,
  },
  no_issue_found: {
    label: 'no issue found',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(16, 185, 129, 0.32)',
    Icon: CheckCircle2,
  },
  ruled_out: {
    label: 'ruled out',
    color: '#6ee7b7',
    bg: 'rgba(16, 185, 129, 0.08)',
    border: 'rgba(16, 185, 129, 0.25)',
    Icon: CheckCircle2,
  },
  not_applicable: {
    label: 'not applicable',
    color: '#94a3b8',
    bg: 'rgba(148, 163, 184, 0.12)',
    border: 'rgba(148, 163, 184, 0.28)',
    Icon: CircleSlash,
  },
  unrecorded: {
    label: 'unrecorded',
    color: '#64748b',
    bg: 'rgba(100, 116, 139, 0.08)',
    border: 'rgba(100, 116, 139, 0.22)',
    Icon: Circle,
  },
};

const OUTCOME_OPTIONS: Array<{ value: CoverageOutcome; label: string }> = [
  { value: 'reported', label: 'Reported' },
  { value: 'needs_follow_up', label: 'Needs Follow-Up' },
  { value: 'no_issue_found', label: 'No Issue Found' },
  { value: 'ruled_out', label: 'Ruled Out' },
  { value: 'not_applicable', label: 'Not Applicable' },
  { value: 'unrecorded', label: 'Unrecorded' },
];

export default function CoverageLedgerPanel({
  projectId,
  scope,
  assets,
  findings,
}: CoverageLedgerPanelProps) {
  const [records, setRecords] = useState<SurfaceCoverageRecord[]>(() =>
    loadCoverageRecords(projectId)
  );
  const [filter, setFilter] = useState<'all' | CoverageOutcome>('all');
  const [newSurface, setNewSurface] = useState('');
  const [newRiskArea, setNewRiskArea] = useState('');

  useEffect(() => {
    const base = loadCoverageRecords(projectId);
    const synced = syncCoverageWithEngagement(base, scope, assets, findings);
    saveCoverageRecords(synced, projectId);
    const timer = setTimeout(() => setRecords(synced), 0);
    return () => clearTimeout(timer);
  }, [projectId, scope, assets, findings]);

  const counts = useMemo(() => {
    const map: Record<CoverageOutcome, number> = {
      reported: 0,
      needs_follow_up: 0,
      no_issue_found: 0,
      ruled_out: 0,
      not_applicable: 0,
      unrecorded: 0,
    };
    for (const r of records) {
      map[r.outcome] = (map[r.outcome] || 0) + 1;
    }
    return map;
  }, [records]);

  const visible = useMemo(
    () => (filter === 'all' ? records : records.filter((r) => r.outcome === filter)),
    [records, filter]
  );

  const handleTransition = (id: string, nextOutcome: CoverageOutcome) => {
    const updated = transitionCoverageOutcome(records, id, nextOutcome, { recordedBy: 'you' });
    setRecords(updated);
    saveCoverageRecords(updated, projectId);
  };

  const handleRemove = (id: string) => {
    const updated = removeCoverageRecord(records, id);
    setRecords(updated);
    saveCoverageRecords(updated, projectId);
  };

  const handleAddSurface = () => {
    const surface = newSurface.trim();
    if (!surface) return;
    const riskArea = newRiskArea.trim() || 'Manual Review';
    const next: SurfaceCoverageRecord[] = [
      {
        id: `cov-manual-${Date.now()}`,
        surface,
        riskArea,
        outcome: 'needs_follow_up',
        recordedBy: 'you',
        previousOutcomes: [],
        updatedAt: Date.now(),
      },
      ...records,
    ];
    setRecords(next);
    saveCoverageRecords(next, projectId);
    setNewSurface('');
    setNewRiskArea('');
  };

  return (
    <div className={styles.card} data-testid="coverage-ledger-panel">
      <div className={styles.cardHeader}>
        <h3 className={styles.cardTitle}>
          <ClipboardList size={16} color="#38bdf8" /> Coverage Ledger (Negative Space)
        </h3>
        <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
          {records.length - counts.unrecorded}/{records.length} recorded
        </span>
      </div>

      {/* Filter Pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.32rem' }}>
        <button
          type="button"
          onClick={() => setFilter('all')}
          style={{
            fontSize: '0.68rem',
            padding: '2px 7px',
            borderRadius: '999px',
            cursor: 'pointer',
            border: filter === 'all' ? '1px solid rgba(56,189,248,0.5)' : '1px solid rgba(148,163,184,0.2)',
            background: filter === 'all' ? 'rgba(56,189,248,0.14)' : 'transparent',
            color: filter === 'all' ? '#7dd3fc' : '#94a3b8',
          }}
        >
          All ({records.length})
        </button>
        {(Object.keys(OUTCOME_META) as CoverageOutcome[]).map((outcome) => {
          const meta = OUTCOME_META[outcome];
          return (
            <button
              key={outcome}
              type="button"
              onClick={() => setFilter(outcome)}
              style={{
                fontSize: '0.68rem',
                padding: '2px 7px',
                borderRadius: '999px',
                cursor: 'pointer',
                border: filter === outcome ? `1px solid ${meta.border}` : '1px solid rgba(148,163,184,0.18)',
                background: filter === outcome ? meta.bg : 'transparent',
                color: filter === outcome ? meta.color : '#94a3b8',
              }}
            >
              {meta.label} ({counts[outcome]})
            </button>
          );
        })}
      </div>

      {/* Quick Add */}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        <input
          type="text"
          value={newSurface}
          onChange={(e) => setNewSurface(e.target.value)}
          placeholder="Surface / endpoint (e.g. POST /api/refund)"
          style={{
            flex: '2 1 180px',
            padding: '0.3rem 0.5rem',
            borderRadius: '6px',
            background: 'rgba(2, 6, 23, 0.55)',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            color: '#f8fafc',
            fontSize: '0.73rem',
          }}
        />
        <input
          type="text"
          value={newRiskArea}
          onChange={(e) => setNewRiskArea(e.target.value)}
          placeholder="Risk area (e.g. Race Condition / IDOR)"
          onKeyDown={(e) => e.key === 'Enter' && handleAddSurface()}
          style={{
            flex: '1 1 140px',
            padding: '0.3rem 0.5rem',
            borderRadius: '6px',
            background: 'rgba(2, 6, 23, 0.55)',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            color: '#f8fafc',
            fontSize: '0.73rem',
          }}
        />
        <button
          type="button"
          onClick={handleAddSurface}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.28rem',
            padding: '0.3rem 0.65rem',
            borderRadius: '6px',
            background: 'rgba(56, 189, 248, 0.14)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: '#7dd3fc',
            fontSize: '0.73rem',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Plus size={12} /> Track Surface
        </button>
      </div>

      {/* Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '260px', overflowY: 'auto' }}>
        {visible.length === 0 ? (
          <div style={{ fontSize: '0.76rem', color: '#64748b', padding: '0.75rem', textAlign: 'center' }}>
            No surfaces recorded for this filter yet.
          </div>
        ) : (
          visible.map((rec) => {
            const meta = OUTCOME_META[rec.outcome];
            const Icon = meta.Icon;
            return (
              <div
                key={rec.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.6rem',
                  padding: '0.42rem 0.55rem',
                  borderRadius: '7px',
                  background: 'rgba(2, 6, 23, 0.4)',
                  border: `1px solid ${meta.border}`,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.48rem', minWidth: 0, flex: '1 1 220px' }}>
                  <Icon size={14} color={meta.color} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.76rem', color: '#e2e8f0', wordBreak: 'break-all' }}>
                      {rec.surface}{' '}
                      <span style={{ color: '#64748b', fontSize: '0.7rem' }}>· {rec.riskArea}</span>
                    </div>
                    <div style={{ fontSize: '0.68rem', color: meta.color }}>
                      {meta.label}
                      {rec.previousOutcomes.length > 0 && (
                        <span style={{ color: '#64748b' }}>
                          {' '}
                          (was {rec.previousOutcomes.map((o) => OUTCOME_META[o].label).join(' → ')})
                        </span>
                      )}
                      <span style={{ color: '#64748b' }}> · {rec.recordedBy}</span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <CustomSelect<CoverageOutcome>
                    value={rec.outcome}
                    onChange={(val) => handleTransition(rec.id, val)}
                    options={OUTCOME_OPTIONS}
                    ariaLabel={`Coverage outcome for ${rec.surface}`}
                    style={{ minWidth: '155px' }}
                  />
                  <button
                    type="button"
                    onClick={() => handleRemove(rec.id)}
                    aria-label={`Remove coverage entry for ${rec.surface}`}
                    title="Remove entry"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '30px',
                      height: '30px',
                      borderRadius: '6px',
                      border: '1px solid rgba(148, 163, 184, 0.18)',
                      background: 'transparent',
                      color: '#64748b',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
