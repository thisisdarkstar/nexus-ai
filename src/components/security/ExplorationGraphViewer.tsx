import { useEffect, useState } from 'react';
import { GitBranch, Target, CheckCircle2, AlertTriangle, HelpCircle, Sparkles } from 'lucide-react';
import { getActiveProjectId } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { CoverageLedger } from '../../domain/graph/CoverageLedger';
import { ExplorationGraph } from '../../domain/graph/ExplorationGraph';
import type { ExplorationNodeType, MissionRunState, TargetCoverageStatus } from '../../core/agents/types';

const NODE_TYPE_COLORS: Record<ExplorationNodeType, string> = {
  goal: '#a855f7',
  intent: '#3b82f6',
  action: '#06b6d4',
  fact: '#10b981',
  finding: '#ef4444',
  hint: '#f59e0b',
  verification: '#34d399',
};

const COVERAGE_COLORS: Record<TargetCoverageStatus, string> = {
  untested: '#64748b',
  queued: '#38bdf8',
  attempted: '#f59e0b',
  verified: '#10b981',
  blocked: '#ef4444',
};

interface ExplorationGraphViewerProps {
  mission?: MissionRunState | null;
}

export default function ExplorationGraphViewer({ mission: propMission }: ExplorationGraphViewerProps) {
  const [missions, setMissions] = useState<MissionRunState[]>([]);
  const [selectedMissionId, setSelectedMissionId] = useState<string>('');
  const [coverageFilter, setCoverageFilter] = useState<string>('ALL');

  useEffect(() => {
    if (propMission) return;
    const pid = getActiveProjectId();
    storageManager
      .getMissions(pid)
      .then((list) => {
        setMissions(list);
        if (list[0]) setSelectedMissionId(list[0].id);
      })
      .catch(() => {});
  }, [propMission]);

  const activeMission =
    propMission || missions.find((m) => m.id === selectedMissionId) || missions[0] || null;

  if (!activeMission) {
    return (
      <div
        style={{
          padding: '2rem',
          textAlign: 'center',
          color: '#94a3b8',
          background: 'rgba(15, 23, 42, 0.45)',
          borderRadius: '10px',
          border: '1px dashed rgba(255,255,255,0.1)',
          fontSize: '0.82rem',
        }}
      >
        <GitBranch size={24} style={{ opacity: 0.6, marginBottom: '0.5rem' }} />
        <div>
          No autonomous mission exploration graphs recorded yet for this engagement. Launch a mission in{' '}
          <strong>Workflows -&gt; Autonomous Mission Control</strong>.
        </div>
      </div>
    );
  }

  const exGraph = new ExplorationGraph(activeMission.id);
  exGraph.fromJSON(activeMission.explorationGraph);
  const ledger = new CoverageLedger(activeMission.projectId);
  ledger.fromJSON(activeMission.coverageLedger);

  const stats = ledger.getCoverageStats();
  const counts = exGraph.getSummaryCounts();
  const nodes = exGraph.getAllNodes();
  const anchors = exGraph.getAllAnchors();
  const coverageEntries = ledger
    .getAllEntries()
    .filter((e) => coverageFilter === 'ALL' || e.status === coverageFilter);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {/* Mission Selector when loaded standalone */}
      {!propMission && missions.length > 1 && (
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {missions.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setSelectedMissionId(m.id)}
              style={{
                padding: '0.3rem 0.65rem',
                borderRadius: '6px',
                fontSize: '0.74rem',
                border:
                  m.id === activeMission.id
                    ? '1px solid rgba(56, 189, 248, 0.5)'
                    : '1px solid rgba(255,255,255,0.1)',
                background:
                  m.id === activeMission.id ? 'rgba(56, 189, 248, 0.14)' : 'rgba(15, 23, 42, 0.5)',
                color: '#e2e8f0',
                cursor: 'pointer',
              }}
            >
              {m.goal.objective.slice(0, 42)} ({m.status})
            </button>
          ))}
        </div>
      )}

      {/* Coverage Frontier Summary */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '0.6rem',
        }}
      >
        <div
          style={{
            padding: '0.65rem',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>IN-SCOPE COVERAGE</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#10b981' }}>
            {stats.coveragePercent}% ({stats.attempted + stats.verified}/{stats.totalInScope})
          </div>
        </div>
        <div
          style={{
            padding: '0.65rem',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>EXPLORATION LINEAGE</div>
          <div style={{ fontSize: '0.82rem', color: '#e2e8f0', marginTop: '0.2rem' }}>
            {nodes.length} nodes · {exGraph.getAllEdges().length} edges · {anchors.length} asset anchors
          </div>
        </div>
        <div
          style={{
            padding: '0.65rem',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>DISCOVERY COUNTS</div>
          <div style={{ fontSize: '0.76rem', color: '#cbd5e1', marginTop: '0.2rem' }}>
            Actions: {counts.action} · Facts: {counts.fact} · Verified: {counts.verification} · Hints: {counts.hint}
          </div>
        </div>
      </div>

      {/* Lineage Nodes View */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)',
          gap: '0.75rem',
        }}
      >
        <div
          style={{
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.5)',
            border: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
            maxHeight: '360px',
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#e2e8f0' }}>
            Mission Reasoning & Execution Lineage
          </div>
          {nodes.map((node) => (
            <div
              key={node.id}
              style={{
                padding: '0.45rem 0.6rem',
                borderRadius: '6px',
                background: 'rgba(2, 6, 23, 0.55)',
                borderLeft: `3px solid ${NODE_TYPE_COLORS[node.type]}`,
                display: 'flex',
                flexDirection: 'column',
                gap: '0.2rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                <span
                  style={{
                    fontSize: '0.65rem',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    color: NODE_TYPE_COLORS[node.type],
                  }}
                >
                  {node.type}
                  {node.origin ? ` (${node.origin})` : ''}
                </span>
                {node.status && (
                  <span style={{ fontSize: '0.65rem', color: '#94a3b8' }}>[{node.status}]</span>
                )}
              </div>
              <div style={{ fontSize: '0.76rem', color: '#f1f5f9', lineHeight: 1.35 }}>
                {node.type === 'hint' && <Sparkles size={11} style={{ marginRight: '4px', color: '#f59e0b' }} />}
                {node.label}
              </div>
              {node.assetIds && node.assetIds.length > 0 && (
                <div style={{ fontSize: '0.66rem', color: '#38bdf8' }}>
                  Anchored: {node.assetIds.join(', ')}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Coverage Ledger Panel */}
        <div
          style={{
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.5)',
            border: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
            maxHeight: '360px',
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#e2e8f0' }}>
              <Target size={12} style={{ marginRight: '4px' }} />
              Coverage Ledger ({coverageEntries.length})
            </span>
            <select
              value={coverageFilter}
              onChange={(e) => setCoverageFilter(e.target.value)}
              style={{
                background: '#0f172a',
                color: '#cbd5e1',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '5px',
                fontSize: '0.7rem',
                padding: '2px 6px',
              }}
            >
              <option value="ALL">All Statuses</option>
              <option value="untested">Untested</option>
              <option value="queued">Queued</option>
              <option value="attempted">Attempted</option>
              <option value="verified">Verified</option>
              <option value="blocked">Blocked</option>
            </select>
          </div>
          {coverageEntries.length === 0 ? (
            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
              No matching assets in coverage ledger.
            </div>
          ) : (
            coverageEntries.map((entry) => (
              <div
                key={entry.assetId}
                style={{
                  padding: '0.4rem 0.55rem',
                  borderRadius: '6px',
                  background: 'rgba(2, 6, 23, 0.45)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.4rem',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: '0.74rem',
                      color: '#e2e8f0',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={entry.assetId}
                  >
                    {entry.targetLabel}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#64748b' }}>
                    {entry.assetType} · {entry.inScope ? 'in-scope' : 'excluded'} · {entry.attemptsCount} attempt(s)
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '0.66rem',
                    fontWeight: 700,
                    color: COVERAGE_COLORS[entry.status],
                    textTransform: 'uppercase',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    flexShrink: 0,
                  }}
                >
                  {entry.status === 'verified' ? (
                    <CheckCircle2 size={11} />
                  ) : entry.status === 'blocked' ? (
                    <AlertTriangle size={11} />
                  ) : (
                    <HelpCircle size={11} />
                  )}
                  {entry.status}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
