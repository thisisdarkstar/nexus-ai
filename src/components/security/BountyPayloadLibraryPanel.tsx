import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Send,
  ShieldAlert,
  Sparkles,
  Database,
  Search,
  CheckCircle2,
  X,
  StickyNote,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import { eventBus } from '../../core/bus/EventBus';
import { projectLocalStorage } from '../../core/storage/projectStorage';
import { useToast } from '../../lib/toast';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import {
  applyPayloadTransform,
  applyWorkspacePlaceholders,
  bountyDataService,
  deriveHostFromTarget,
  extractTopPayloads,
  findUnresolvedPlaceholders,
  getSuggestedSeverityForPayloadCategory,
  type BountyWorkspaceVariables,
  type PayloadBundleDataset,
  type PayloadFileMeta,
  type PayloadManifestDataset,
  type PayloadTransformMode,
} from '../../services/bounty/BountyDataService';
import {
  buildPayloadNoteKey,
  loadPayloadNotes,
  upsertPayloadNote,
  type PayloadNotesMap,
} from '../../services/bounty/payloadNotesStore';
import type { ScopeItem, VulnerabilitySeverity } from '../../types';
import styles from './PayloadCrafter.module.css';

interface BountyPayloadLibraryPanelProps {
  onSendToAI: (prompt: string) => void;
  requestedCategory?: string;
}

const PHASE_FILTERS = [
  { value: 'all', label: 'All Phases' },
  { value: 'recon', label: '🔎 Recon' },
  { value: 'auth', label: '🔐 Auth & Access' },
  { value: 'injection', label: '💉 Injection' },
  { value: 'client', label: '🌐 Client-Side' },
  { value: 'logic', label: '🧩 Server / Logic' },
];

const TRANSFORM_OPTIONS: Array<{ value: PayloadTransformMode; label: string }> = [
  { value: 'raw', label: 'Raw' },
  { value: 'url', label: 'URL Encode' },
  { value: 'double-url', label: 'Double URL' },
  { value: 'base64', label: 'Base64' },
  { value: 'html', label: 'HTML Entities' },
  { value: 'hex', label: '\\xHex' },
  { value: 'json', label: 'JSON Escape' },
  { value: 'unicode', label: '\\uUnicode' },
];

function seedVarsFromScope(): BountyWorkspaceVariables {
  const existing = workbenchBridge.getBountyWorkspaceVars();
  if (existing.target || existing.host || existing.collab || existing.token || existing.cookie) {
    return existing;
  }
  try {
    const raw = projectLocalStorage.getItem('nexus_security_scope');
    if (raw) {
      const items = JSON.parse(raw) as ScopeItem[];
      const first = items.find((s) => s.inScope) || items[0];
      if (first?.target) {
        const host = deriveHostFromTarget(first.target);
        const target = /^https?:\/\//i.test(first.target) ? first.target : `https://${host}`;
        return { target, host };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

export default function BountyPayloadLibraryPanel({
  onSendToAI,
  requestedCategory,
}: BountyPayloadLibraryPanelProps) {
  const { toast } = useToast();
  const [manifest, setManifest] = useState<PayloadManifestDataset | null>(null);
  const [bundle, setBundle] = useState<PayloadBundleDataset | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [phaseFilter, setPhaseFilter] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>(requestedCategory || 'xss');
  const [viewMode, setViewMode] = useState<'top' | 'all'>('top');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [transform, setTransform] = useState<PayloadTransformMode>('raw');
  const [replaceExampleDomains, setReplaceExampleDomains] = useState(true);
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [payloadNotes, setPayloadNotes] = useState<PayloadNotesMap>(() => loadPayloadNotes());
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [vars, setVars] = useState<BountyWorkspaceVariables>(() => seedVarsFromScope());
  const deferredVars = useDeferredValue(vars);

  useEffect(() => {
    let active = true;
    Promise.all([bountyDataService.loadPayloadManifest(), bountyDataService.loadPayloadBundle()])
      .then(([m, b]) => {
        if (!active) return;
        setManifest(m);
        setBundle(b);
        setLoadError(null);
        setSelectedCategory((prev) => {
          if (m.files.length === 0) return prev;
          return m.files.some((f) => f.category === prev) ? prev : m.files[0].category;
        });
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load Bounty payload datasets.');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const u1 = eventBus.subscribe('bounty:workspace-vars', ({ vars: incoming }) => {
      setVars((prev) => ({ ...prev, ...incoming }));
    });
    const u2 = eventBus.subscribe('scope:changed', ({ items }) => {
      const first = items.find((s) => s.inScope) || items[0];
      if (!first?.target) return;
      const host = deriveHostFromTarget(first.target);
      const target = /^https?:\/\//i.test(first.target) ? first.target : `https://${host}`;
      setVars((prev) => (prev.target ? prev : { ...prev, target, host }));
    });
    const u3 = eventBus.subscribe('project:switched', () => {
      setPayloadNotes(loadPayloadNotes());
      setVars(seedVarsFromScope());
      setEditingNoteKey(null);
    });
    const u4 = eventBus.subscribe('engagement:imported', () => {
      setPayloadNotes(loadPayloadNotes());
      setVars(seedVarsFromScope());
    });
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, []);

  const updateVar = (field: keyof BountyWorkspaceVariables, value: string) => {
    setVars((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'target' && !prev.host) {
        next.host = deriveHostFromTarget(value);
      }
      workbenchBridge.setBountyWorkspaceVars(next);
      return next;
    });
  };

  const filteredCategories = useMemo(() => {
    if (!manifest) return [];
    return manifest.files.filter((f) => phaseFilter === 'all' || f.phase === phaseFilter);
  }, [manifest, phaseFilter]);

  const activeFileMeta: PayloadFileMeta | undefined = useMemo(() => {
    if (!manifest) return undefined;
    return (
      filteredCategories.find((f) => f.category === selectedCategory) ||
      filteredCategories[0] ||
      manifest.files[0]
    );
  }, [manifest, filteredCategories, selectedCategory]);

  const activePayloads = useMemo(() => {
    if (!activeFileMeta || !bundle) return { items: [] as string[], totalInCategory: 0 };
    const rawList = bundle.payloads[activeFileMeta.category] || [];
    const { topPayloads, allPayloads } = extractTopPayloads(activeFileMeta, rawList);
    const pool = viewMode === 'top' ? topPayloads : allPayloads;
    const q = deferredSearchQuery.trim().toLowerCase();
    const matched = q ? pool.filter((p) => p.toLowerCase().includes(q)) : pool;
    return {
      items: matched.slice(0, visibleLimit),
      totalInCategory: matched.length,
    };
  }, [activeFileMeta, bundle, viewMode, deferredSearchQuery, visibleLimit]);

  const renderTransformed = (rawPayload: string) => {
    const resolved = applyWorkspacePlaceholders(rawPayload, deferredVars, {
      replaceExampleDomains,
    });
    const encoded = applyPayloadTransform(resolved, transform);
    return {
      resolved,
      encoded,
      unresolved: findUnresolvedPlaceholders(resolved),
    };
  };

  const handleCopyPayload = (idx: number, rawPayload: string) => {
    const { encoded, unresolved } = renderTransformed(rawPayload);
    void navigator.clipboard.writeText(encoded);
    const key = `${activeFileMeta?.category}:${idx}`;
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1400);
    if (unresolved.length > 0) {
      toast('warning', `Copied payload — unset placeholders remain: ${unresolved.join(', ')}`);
    }
  };

  const handleSendToHttpStudio = (rawPayload: string) => {
    const { encoded } = renderTransformed(rawPayload);
    const host = (vars.host || '').trim() || deriveHostFromTarget(vars.target || '') || 'target.example';
    let path = '/';
    if (vars.target) {
      try {
        const u = new URL(/^https?:\/\//i.test(vars.target) ? vars.target : `https://${vars.target}`);
        path = `${u.pathname || '/'}${u.search || ''}`;
      } catch {
        // fallback root path
      }
    }

    let rawHttp: string;
    if (/^(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\s+/i.test(encoded)) {
      rawHttp = encoded;
    } else if (/^[a-zA-Z0-9-]+:\s/.test(encoded)) {
      rawHttp = [
        `GET ${path} HTTP/1.1`,
        `Host: ${host}`,
        encoded.replace(/[\r\n]+/g, ' '),
        ...(vars.token ? [`Authorization: Bearer ${vars.token}`] : []),
        ...(vars.cookie ? [`Cookie: ${vars.cookie}`] : []),
        '',
        '',
      ].join('\r\n');
    } else if (encoded.startsWith('/')) {
      rawHttp = [
        `GET ${encoded} HTTP/1.1`,
        `Host: ${host}`,
        ...(vars.token ? [`Authorization: Bearer ${vars.token}`] : []),
        ...(vars.cookie ? [`Cookie: ${vars.cookie}`] : []),
        '',
        '',
      ].join('\r\n');
    } else {
      const separator = path.includes('?') ? '&' : '?';
      rawHttp = [
        `GET ${path}${separator}payload=${encodeURIComponent(encoded)} HTTP/1.1`,
        `Host: ${host}`,
        'User-Agent: NexusAI-Workbench/1.0',
        ...(vars.token ? [`Authorization: Bearer ${vars.token}`] : []),
        ...(vars.cookie ? [`Cookie: ${vars.cookie}`] : []),
        '',
        '',
      ].join('\r\n');
    }

    workbenchBridge.loadHttp(rawHttp, true);
    toast('success', 'Loaded payload into HTTP Studio Repeater.');
  };

  const handleInjectIntoActiveHttp = (rawPayload: string) => {
    const { encoded } = renderTransformed(rawPayload);
    eventBus.publish('workbench:inject-http-payload', { payload: encoded });
    workbenchBridge.switchTab('http_studio');
    toast('success', 'Injected payload into active HTTP Studio request (§marker§ or 1st query param).');
  };

  const handleMarkWorkedFinding = (_idx: number, rawPayload: string) => {
    if (!activeFileMeta) return;
    const { resolved } = renderTransformed(rawPayload);
    const noteKey = buildPayloadNoteKey(activeFileMeta.category, rawPayload);
    const savedNote = (payloadNotes[noteKey]?.note || '').trim();
    const workspaceLabel = vars.host || deriveHostFromTarget(vars.target || '') || 'In-Scope Target';

    setPayloadNotes((prev) =>
      upsertPayloadNote(
        activeFileMeta.category,
        rawPayload,
        { worked: true, workspace: workspaceLabel },
        prev
      )
    );

    const suggestedSev = getSuggestedSeverityForPayloadCategory(
      activeFileMeta.category
    ).toLowerCase() as VulnerabilitySeverity;

    workbenchBridge.addFinding({
      title: `${activeFileMeta.name} candidate on ${workspaceLabel}`,
      severity: suggestedSev,
      cweId: activeFileMeta.cwe[0],
      owaspCategory: activeFileMeta.category,
      targetEndpoint: vars.target || (vars.host ? `https://${vars.host}` : undefined),
      description: [
        `Candidate payload flagged from BountyChecklist library (${activeFileMeta.name}). Attach HTTP response evidence in Report Studio to promote to Verified.`,
        `Effective payload:\n\`${resolved}\``,
        savedNote ? `Hunter notes:\n${savedNote}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      remediation: `Enforce strict contextual validation, output encoding, and server-side access controls for ${activeFileMeta.name} (${activeFileMeta.cwe.join(', ') || 'applicable CWE'}).`,
      pocSteps: [
        `Category: ${activeFileMeta.name} (${activeFileMeta.cwe.join(', ') || 'Web'})`,
        `Target: ${vars.target || workspaceLabel}`,
        `Payload: ${resolved}`,
        ...(savedNote ? [`Notes: ${savedNote}`] : []),
      ],
      status: 'triaged',
      verificationStatus: 'candidate',
      sourceTool: 'bountychecklist-library',
    });

    toast('success', `Filed ${activeFileMeta.name} as a Candidate Finding — attach evidence in Report Studio to verify.`);
  };

  const handleUpdatePayloadNote = (rawPayload: string, note: string) => {
    if (!activeFileMeta) return;
    const workspaceLabel = vars.host || deriveHostFromTarget(vars.target || '') || 'In-Scope Target';
    setPayloadNotes((prev) =>
      upsertPayloadNote(
        activeFileMeta.category,
        rawPayload,
        { note, workspace: workspaceLabel },
        prev
      )
    );
  };

  if (loadError) {
    return (
      <div style={{ padding: '1rem', borderRadius: '8px', border: '1px solid rgba(248,113,113,0.35)', color: '#fca5a5', fontSize: '0.82rem' }}>
        Failed to load Bounty Payloads dataset: {loadError}
      </div>
    );
  }

  if (!manifest || !bundle) {
    return (
      <div style={{ padding: '1.25rem', color: '#94a3b8', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Database size={16} /> Loading 33,589 curated bug bounty payloads...
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      {/* Workspace Variable Substitution Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '0.45rem',
          padding: '0.65rem 0.75rem',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.55)',
          border: '1px solid rgba(56, 189, 248, 0.22)',
        }}
      >
        <input
          className={styles.input}
          value={vars.target || ''}
          onChange={(e) => updateVar('target', e.target.value)}
          placeholder="{{TARGET}} https://app.target.com"
          aria-label="Workspace TARGET"
        />
        <input
          className={styles.input}
          value={vars.host || ''}
          onChange={(e) => updateVar('host', e.target.value)}
          placeholder="{{HOST}} app.target.com"
          aria-label="Workspace HOST"
        />
        <input
          className={styles.input}
          value={vars.collab || ''}
          onChange={(e) => updateVar('collab', e.target.value)}
          placeholder="{{COLLAB}} xyz.oast.pro"
          aria-label="Workspace COLLAB"
        />
        <input
          className={styles.input}
          type="password"
          value={vars.token || ''}
          onChange={(e) => updateVar('token', e.target.value)}
          placeholder="{{TOKEN}} Bearer JWT"
          aria-label="Workspace TOKEN"
        />
        <input
          className={styles.input}
          type="password"
          value={vars.cookie || ''}
          onChange={(e) => updateVar('cookie', e.target.value)}
          placeholder="{{COOKIE}} session=..."
          aria-label="Workspace COOKIE"
        />
      </div>

      {/* Category, Phase, Search, Top20/All & Encoding Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '0.5rem',
        }}
      >
        <CustomSelect
          value={phaseFilter}
          onChange={(val) => {
            setPhaseFilter(val);
            setVisibleLimit(120);
          }}
          options={PHASE_FILTERS}
          style={{ minWidth: '145px' }}
        />

        <CustomSelect
          value={activeFileMeta?.category || ''}
          onChange={(val) => {
            setSelectedCategory(val);
            setVisibleLimit(120);
          }}
          options={filteredCategories.map((f) => ({
            value: f.category,
            label: `${f.name} (${f.count.toLocaleString()})`,
          }))}
          style={{ minWidth: '250px' }}
        />

        <CustomSelect
          value={transform}
          onChange={(val) => setTransform(val as PayloadTransformMode)}
          options={TRANSFORM_OPTIONS}
          style={{ minWidth: '135px' }}
        />

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
          <button
            type="button"
            className={`${styles.subTab} ${viewMode === 'top' ? styles.active : ''}`}
            onClick={() => {
              setViewMode('top');
              setVisibleLimit(120);
            }}
          >
            Top 20 ({Math.min(20, activeFileMeta?.top?.length || 20)})
          </button>
          <button
            type="button"
            className={`${styles.subTab} ${viewMode === 'all' ? styles.active : ''}`}
            onClick={() => {
              setViewMode('all');
              setVisibleLimit(120);
            }}
          >
            Full List ({activeFileMeta?.count.toLocaleString() || 0})
          </button>
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
            fontSize: '0.73rem',
            color: '#94a3b8',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={replaceExampleDomains}
            onChange={(e) => setReplaceExampleDomains(e.target.checked)}
          />
          Substitute target.com / attacker.com
        </label>

        <div style={{ position: 'relative', flex: '1 1 200px', minWidth: '180px' }}>
          <Search
            size={13}
            style={{
              position: 'absolute',
              left: '9px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: '#64748b',
            }}
          />
          <input
            className={styles.input}
            style={{ width: '100%', paddingLeft: '28px', paddingRight: searchQuery ? '26px' : undefined }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter payloads in category..."
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              style={{
                position: 'absolute',
                right: '6px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'none',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Category Metadata & CWE Ribbon */}
      {activeFileMeta && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.5rem',
            padding: '0.5rem 0.75rem',
            borderRadius: '6px',
            background: 'rgba(2, 6, 23, 0.45)',
            border: '1px solid rgba(148, 163, 184, 0.14)',
            fontSize: '0.75rem',
            color: '#cbd5e1',
          }}
        >
          <div>
            <strong>{activeFileMeta.name}</strong> — {activeFileMeta.description}
          </div>
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {activeFileMeta.cwe.map((cwe) => (
              <span
                key={cwe}
                style={{
                  fontSize: '0.67rem',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  color: '#38bdf8',
                }}
              >
                {cwe}
              </span>
            ))}
            <button
              type="button"
              className={styles.btn}
              onClick={() =>
                onSendToAI(
                  `Provide safe authorized verification guidance for ${activeFileMeta.name} (${activeFileMeta.cwe.join(', ')}) targeting ${vars.target || vars.host || 'in-scope endpoint'}. Include expected safe detection signals and false-positive checks.`
                )
              }
            >
              <Sparkles size={12} /> AI Test Strategy
            </button>
          </div>
        </div>
      )}

      {/* Payloads Grid */}
      <div className={styles.grid}>
        {activePayloads.items.map((rawPayload, idx) => {
          const { encoded, unresolved } = renderTransformed(rawPayload);
          const key = `${activeFileMeta?.category}:${idx}`;
          const noteKey = activeFileMeta ? buildPayloadNoteKey(activeFileMeta.category, rawPayload) : key;
          const storedMeta = payloadNotes[noteKey];
          const isWorked = Boolean(storedMeta?.worked);
          const noteValue = storedMeta?.note || '';
          const isEditingNote = editingNoteKey === noteKey;

          return (
            <div key={key} className={styles.payloadCard}>
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>
                  <ShieldAlert size={13} color="#38bdf8" />#{idx + 1} · {activeFileMeta?.kind || 'payload'}
                </span>
                <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => handleSendToHttpStudio(rawPayload)}
                    title="Send resolved payload as a new HTTP Studio request"
                  >
                    <Send size={11} /> HTTP Studio
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => handleInjectIntoActiveHttp(rawPayload)}
                    title="Inject payload into your active HTTP Studio request (§marker§ or 1st query param)"
                  >
                    Inject
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => setEditingNoteKey(isEditingNote ? null : noteKey)}
                    title="Add persistent note for this payload"
                    style={
                      noteValue.trim()
                        ? { borderColor: 'rgba(251, 191, 36, 0.5)', color: '#fbbf24' }
                        : undefined
                    }
                  >
                    <StickyNote size={11} /> {noteValue.trim() ? 'Note*' : 'Note'}
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => handleMarkWorkedFinding(idx, rawPayload)}
                    title="Record payload as Candidate Finding (attach HTTP evidence in Report Studio to promote to Verified)"
                    style={
                      isWorked
                        ? { borderColor: 'rgba(16, 185, 129, 0.5)', color: '#10b981' }
                        : undefined
                    }
                  >
                    <CheckCircle2 size={11} /> {isWorked ? 'Filed' : 'Worked'}
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => handleCopyPayload(idx, rawPayload)}
                  >
                    {copiedKey === key ? (
                      <>
                        <Check size={11} color="#10b981" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={11} /> Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className={styles.codeBox}>{encoded}</div>

              {(isEditingNote || noteValue.trim()) && (
                <div style={{ marginTop: '0.4rem' }}>
                  {isEditingNote ? (
                    <textarea
                      value={noteValue}
                      onChange={(e) => handleUpdatePayloadNote(rawPayload, e.target.value)}
                      placeholder="Notes (reflection context, WAF bypass, response diff)..."
                      aria-label={`Payload note for #${idx + 1}`}
                      rows={2}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        borderRadius: '6px',
                        padding: '0.35rem 0.5rem',
                        background: 'rgba(2, 6, 23, 0.65)',
                        border: '1px solid rgba(251, 191, 36, 0.35)',
                        color: '#e2e8f0',
                        fontSize: '0.73rem',
                        resize: 'vertical',
                        outline: 'none',
                      }}
                    />
                  ) : (
                    <div
                      onClick={() => setEditingNoteKey(noteKey)}
                      style={{
                        fontSize: '0.72rem',
                        color: '#fcd34d',
                        background: 'rgba(251, 191, 36, 0.08)',
                        border: '1px solid rgba(251, 191, 36, 0.2)',
                        borderRadius: '5px',
                        padding: '0.28rem 0.5rem',
                        cursor: 'pointer',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {noteValue}
                    </div>
                  )}
                </div>
              )}

              {unresolved.length > 0 && (
                <div style={{ marginTop: '0.35rem', fontSize: '0.69rem', color: '#fbbf24' }}>
                  Unresolved workspace vars: {unresolved.join(', ')}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {activePayloads.totalInCategory > visibleLimit && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.25rem' }}>
          <button
            type="button"
            className={styles.btn}
            onClick={() => setVisibleLimit((prev) => prev + 150)}
          >
            Load More ({activePayloads.items.length} of {activePayloads.totalInCategory.toLocaleString()} shown)
          </button>
        </div>
      )}
    </div>
  );
}
