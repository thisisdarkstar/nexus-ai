import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useDebouncedProjectStorage, useDebouncedSync } from '../../hooks/useDebouncedSync';
import { eventBus } from '../../core/bus/EventBus';
import { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import {
  Target,
  Plus,
  Trash2,
  Globe,
  Server,
  Webhook,
  Smartphone,
  Cloud,
  Sparkles,
  RotateCcw,
  ClipboardList,
  Search,
  Shield,
} from 'lucide-react';
import { useToast } from '../../lib/toast';
import BulkScopePastePanel from './BulkScopePastePanel';
import HuntingProfilePanel from './HuntingProfilePanel';
import {
  loadHuntingProfile,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import ConfirmModal from '../ConfirmModal';
import CustomSelect from '../common/CustomSelect';
import type { ScopeItem } from '../../types';
import styles from './ScopeManager.module.css';

const SCOPE_TYPE_META: Record<
  ScopeItem['type'],
  { label: string; color: string; bg: string; border: string }
> = {
  domain: {
    label: 'Domain / Subdomain',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.1)',
    border: 'rgba(56, 189, 248, 0.25)',
  },
  ip_range: {
    label: 'IP / CIDR Range',
    color: '#a78bfa',
    bg: 'rgba(167, 139, 250, 0.1)',
    border: 'rgba(167, 139, 250, 0.25)',
  },
  api: {
    label: 'API Endpoint',
    color: '#34d399',
    bg: 'rgba(52, 211, 153, 0.1)',
    border: 'rgba(52, 211, 153, 0.25)',
  },
  mobile_app: {
    label: 'Mobile App / Binary',
    color: '#fbbf24',
    bg: 'rgba(251, 191, 36, 0.1)',
    border: 'rgba(251, 191, 36, 0.25)',
  },
  cloud_resource: {
    label: 'Cloud Resource / ARN',
    color: '#f472b6',
    bg: 'rgba(244, 114, 182, 0.1)',
    border: 'rgba(244, 114, 182, 0.25)',
  },
};

const SCOPE_TYPE_OPTIONS: Array<{ value: ScopeItem['type']; label: string }> = (
  Object.keys(SCOPE_TYPE_META) as ScopeItem['type'][]
).map((key) => ({
  value: key,
  label: SCOPE_TYPE_META[key].label,
}));

function ScopeTypeIcon({ type }: { type: ScopeItem['type'] }) {
  const color = SCOPE_TYPE_META[type]?.color || 'var(--accent-color)';
  switch (type) {
    case 'ip_range':
      return <Server size={14} color={color} />;
    case 'api':
      return <Webhook size={14} color={color} />;
    case 'mobile_app':
      return <Smartphone size={14} color={color} />;
    case 'cloud_resource':
      return <Cloud size={14} color={color} />;
    case 'domain':
    default:
      return <Globe size={14} color={color} />;
  }
}

const DEFAULT_SCOPE_ITEMS: ScopeItem[] = [
  {
    id: 'scope-1',
    target: '*.targetapp.com',
    type: 'domain',
    inScope: true,
    techStack: ['Web', 'API'],
    notes: 'Primary engagement domain and subdomains.',
    status: 'untested',
  },
];

const SCOPE_STORAGE_KEY = 'nexus_security_scope';

interface ScopeManagerProps {
  onSendToAI?: (prompt: string) => void;
}

export default function ScopeManager({ onSendToAI }: ScopeManagerProps) {
  const { toast } = useToast();
  const [scopeItems, setScopeItems] = useState<ScopeItem[]>(() => {
    try {
      const saved = projectLocalStorage.getItem(SCOPE_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed to load scope from localStorage:', e);
    }
    return [];
  });

  const [newTarget, setNewTarget] = useState('');
  const [newType, setNewType] = useState<ScopeItem['type']>('domain');
  const [isInScope, setIsInScope] = useState(true);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkPrefill, setBulkPrefill] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const [huntingProfile, setHuntingProfile] = useState<HuntingProfile>(() => loadHuntingProfile());
  const [scopeFilter, setScopeFilter] = useState<'all' | 'in' | 'out'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(90);

  const [modalConfig, setModalConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    variant?: 'danger' | 'primary' | 'warning' | 'info';
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  const isScopeHydratedRef = useRef(false);

  useEffect(() => {
    let active = true;
    const hydrateScope = async () => {
      try {
        const stored = await storageManager.getScope(getActiveProjectId());
        if (!active) return;
        if (stored && stored.length > 0) {
          setScopeItems((prev) => {
            const existingRaw = projectLocalStorage.getItem(SCOPE_STORAGE_KEY);
            const base = existingRaw ? prev : [];
            const merged = [...base];
            for (const item of stored) {
              if (!merged.some((m) => m.target.toLowerCase() === item.target.toLowerCase())) {
                merged.push(item);
              }
            }
            return merged;
          });
        }
      } catch {
        // ignore IDB read failure
      } finally {
        isScopeHydratedRef.current = true;
      }
    };
    void hydrateScope();

    const unsubImport = eventBus.subscribe('engagement:imported', ({ projectId }) => {
      if (projectId === getActiveProjectId()) void hydrateScope();
    });
    const unsubProfile = eventBus.subscribe('bounty:hunting-profile', ({ profile, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) {
        setHuntingProfile(profile);
      }
    });
    const unsubSwitch = eventBus.subscribe('project:switched', () => {
      setHuntingProfile(loadHuntingProfile());
    });
    return () => {
      active = false;
      unsubProfile();
      unsubSwitch();
      unsubImport();
    };
  }, []);

  useDebouncedProjectStorage(SCOPE_STORAGE_KEY, scopeItems, 250);

  useDebouncedSync(scopeItems, isScopeHydratedRef, (latest) => {
    workbenchBridge.syncScopeToIndexedDB(latest);
  }, 250);

  useEffect(() => {
    return eventBus.subscribe('workbench:add-scope', (items) => {
      setScopeItems((prev) => {
        const updated = [...prev];
        items.forEach((item) => {
          const idx = updated.findIndex((s) => s.target.toLowerCase() === item.target.toLowerCase());
          if (idx >= 0) {
            updated[idx] = { ...updated[idx], ...item };
          } else {
            updated.push(item);
          }
        });
        return updated;
      });
    });
  }, []);

  const handleAdd = () => {
    if (!newTarget.trim()) return;
    const newItem: ScopeItem = {
      id: `scope-${Date.now()}`,
      target: newTarget.trim(),
      type: newType,
      inScope: isInScope,
      techStack: [],
      notes: '',
      status: 'untested',
    };
    setScopeItems((prev) => [newItem, ...prev]);
    setNewTarget('');
  };

  const handleDelete = (id: string, targetName: string) => {
    setModalConfig({
      isOpen: true,
      title: 'Remove Target from Scope',
      message: `Are you sure you want to remove "${targetName}" from this engagement scope?`,
      confirmLabel: 'Remove Target',
      variant: 'danger',
      onConfirm: () => {
        setScopeItems((prev) => prev.filter((s) => s.id !== id));
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleToggleScope = (id: string) => {
    setScopeItems((prev) =>
      prev.map((s) => (s.id === id ? { ...s, inScope: !s.inScope } : s))
    );
  };

  const handleLoadSampleScope = () => {
    if (scopeItems.length === 0) {
      setScopeItems(DEFAULT_SCOPE_ITEMS);
      return;
    }
    setModalConfig({
      isOpen: true,
      title: 'Load Sample Scope',
      message: 'Replace current targets with the sample starter target (*.targetapp.com)?',
      confirmLabel: 'Load Sample Data',
      variant: 'warning',
      onConfirm: () => {
        setScopeItems(DEFAULT_SCOPE_ITEMS);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleClearScope = () => {
    setModalConfig({
      isOpen: true,
      title: 'Clear Scope Matrix',
      message: 'Remove all target entries from this engagement scope?',
      confirmLabel: 'Clear Scope',
      variant: 'danger',
      onConfirm: () => {
        setScopeItems([]);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const hasStarterSampleOnly =
    scopeItems.length === 1 &&
    scopeItems[0].id === 'scope-1' &&
    scopeItems[0].target === '*.targetapp.com';

  const handleBulkImport = (
    incomingItems: ScopeItem[],
    options: { replaceStarterSample: boolean }
  ) => {
    const base =
      options.replaceStarterSample && hasStarterSampleOnly ? [] : [...scopeItems];
    const map = new Map<string, ScopeItem>();
    base.forEach((item) => map.set(item.target.toLowerCase(), item));

    let added = 0;
    let updated = 0;
    incomingItems.forEach((item) => {
      const key = item.target.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        const mergedStack = Array.from(
          new Set([...(prev.techStack || []), ...(item.techStack || [])])
        );
        map.set(key, {
          ...prev,
          inScope: item.inScope,
          type: item.type,
          techStack: mergedStack,
        });
        updated += 1;
      } else {
        map.set(key, item);
        added += 1;
      }
    });

    setScopeItems(Array.from(map.values()));
    setBulkOpen(false);
    setBulkPrefill('');
    toast(
      'success',
      `Bulk imported scope: ${added} added${updated ? `, ${updated} updated` : ''}.`
    );
  };

  const { inScopeCount, outScopeCount } = useMemo(() => {
    let inCount = 0;
    for (const s of scopeItems) {
      if (s.inScope) inCount += 1;
    }
    return { inScopeCount: inCount, outScopeCount: scopeItems.length - inCount };
  }, [scopeItems]);

  const visibleScopeItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return scopeItems.filter((s) => {
      if (scopeFilter === 'in' && !s.inScope) return false;
      if (scopeFilter === 'out' && s.inScope) return false;
      if (!q) return true;
      return (
        s.target.toLowerCase().includes(q) ||
        s.type.toLowerCase().includes(q) ||
        Boolean(s.techStack?.some((t) => t.toLowerCase().includes(q)))
      );
    });
  }, [scopeItems, scopeFilter, deferredSearch]);

  const renderedScopeItems = useMemo(
    () => visibleScopeItems.slice(0, visibleLimit),
    [visibleScopeItems, visibleLimit]
  );

  return (
    <div className={styles.scopeContainer}>
      {/* Header */}
      <div className={styles.topBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Target size={16} color="var(--accent-color)" />
          <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Target Scope &amp; Asset Matrix</span>
          <button
            type="button"
            onClick={() => setScopeFilter('all')}
            style={{
              background: scopeFilter === 'all' ? 'rgba(148, 163, 184, 0.16)' : 'transparent',
              border: 'none',
              borderRadius: '4px',
              padding: '2px 6px',
              fontSize: '0.73rem',
              color: '#cbd5e1',
              cursor: 'pointer',
            }}
          >
            All ({scopeItems.length})
          </button>
          <button
            type="button"
            onClick={() => setScopeFilter('in')}
            style={{
              background: scopeFilter === 'in' ? 'rgba(16, 185, 129, 0.18)' : 'transparent',
              border: 'none',
              borderRadius: '4px',
              padding: '2px 6px',
              fontSize: '0.75rem',
              color: '#10b981',
              cursor: 'pointer',
            }}
          >
            ({inScopeCount} In-Scope)
          </button>
          <button
            type="button"
            onClick={() => setScopeFilter('out')}
            style={{
              background: scopeFilter === 'out' ? 'rgba(239, 68, 68, 0.18)' : 'transparent',
              border: 'none',
              borderRadius: '4px',
              padding: '2px 6px',
              fontSize: '0.75rem',
              color: '#ef4444',
              cursor: 'pointer',
            }}
          >
            ({outScopeCount} Out-of-Scope)
          </button>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search
              size={12}
              style={{
                position: 'absolute',
                left: '8px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#64748b',
              }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleLimit(90);
              }}
              placeholder="Search scope..."
              aria-label="Filter scope targets"
              style={{
                width: '140px',
                padding: '0.3rem 0.5rem 0.3rem 24px',
                borderRadius: '6px',
                background: 'rgba(15, 23, 42, 0.55)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                color: '#e2e8f0',
                fontSize: '0.74rem',
                outline: 'none',
              }}
            />
          </div>
          <button
            type="button"
            className={styles.btn}
            onClick={() => setProfileOpen((prev) => !prev)}
            style={
              profileOpen
                ? {
                    borderColor: 'rgba(16, 185, 129, 0.5)',
                    background: 'rgba(16, 185, 129, 0.14)',
                    color: '#34d399',
                  }
                : undefined
            }
            title="Configure program rules, exclusions, mandatory headers, OOB domain, and Account A/B tokens"
          >
            <Shield size={12} /> Hunting Profile
            {(huntingProfile.accountA.authorization ||
              huntingProfile.accountA.cookie ||
              huntingProfile.accountB.authorization ||
              huntingProfile.accountB.cookie) &&
              ' · Auth'}
          </button>
          <button
            type="button"
            className={styles.btn}
            onClick={() => setBulkOpen((prev) => !prev)}
            style={
              bulkOpen
                ? {
                    borderColor: 'rgba(56, 189, 248, 0.5)',
                    background: 'rgba(56, 189, 248, 0.14)',
                    color: '#38bdf8',
                  }
                : undefined
            }
            title="Paste raw Bugcrowd / HackerOne / Markdown / list scope for bulk extraction"
          >
            <ClipboardList size={12} /> Bulk Paste Scope
          </button>
          <button
            type="button"
            className={styles.btn}
            onClick={handleLoadSampleScope}
            title="Load sample scope target (*.targetapp.com)"
          >
            <RotateCcw size={12} /> Sample Data
          </button>
          {scopeItems.length > 0 && (
            <button
              type="button"
              className={styles.btn}
              onClick={handleClearScope}
              title="Clear all scope entries"
            >
              Clear
            </button>
          )}
          {onSendToAI && (
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => {
                const formatScopeRow = (s: ScopeItem) => {
                  const typeLabel = SCOPE_TYPE_META[s.type]?.label || s.type;
                  const stackSuffix = s.techStack?.length ? ` · ${s.techStack.join(', ')}` : '';
                  return `- ${s.target} [${typeLabel}${stackSuffix}]${s.notes ? ` : ${s.notes}` : ''}`;
                };
                const inScopeList = scopeItems.filter((s) => s.inScope).map(formatScopeRow).join('\n');
                const outOfScopeList = scopeItems
                  .filter((s) => !s.inScope)
                  .map(formatScopeRow)
                  .join('\n');
                const exclusionsSection = outOfScopeList
                  ? `\n\n### Out-of-Scope Exclusions (DO NOT target or include in commands)\n${outOfScopeList}`
                  : '';
                onSendToAI(
                  `Here is the active engagement target scope:\n\n### Authorized In-Scope Targets\n${inScopeList || '- (No in-scope targets listed yet)'}${exclusionsSection}\n\nGenerate an in-depth, practical **Pentesting & Bug Bounty Attack Plan Runbook** tailored specifically to these assets and tech stacks. Do NOT return a vague high-level summary — format it as an executable guide covering every section below:\n\n1. **Asset Prioritization Table (\`P0\` / \`P1\` / \`P2\`)**: Group every target, explain primary attack surfaces, and note why each is prioritized (treat all priorities as unverified testing hypotheses).\n2. **Phase 1 — Recon & Asset Discovery**: Provide exact, copy-pasteable \`bash\` code blocks (compatible with a Linux sandbox terminal) to build \`domains.txt\` using ONLY in-scope root domains (explicitly filtering out excluded hosts), run passive subdomain enumeration (\`subfinder\`, sorting/deduping), and probe live HTTP services (\`httpx -json\`). Include what to look for and the expected deliverable.\n3. **Phase 2+ — Deep-Dive Testing Workflows**: Tailor step-by-step checks to the actual target types/stacks above (authentication/2FA/password-reset/OAuth/session invalidation; two-account Account A vs. Account B IDOR/BOLA validation table; API authorization & mass assignment; redirect/URL-parser & safe SSRF validation using an attacker-controlled callback host; stored/DOM XSS; business logic table; JS bundle/extension/client review; mobile client checks if present; infra/CORS/header/takeover hygiene).\n4. **Safe Validation & Noise Reduction Rules**: Note intentional product behavior vs. real vulnerabilities, avoid probing internal networks/cloud metadata/real customer data, and remind me to verify program rules/rate limits before active testing.\n5. **Recommended Execution Order Table**: Ordered steps with activity and priority (\`P0\`/\`P1\`/\`P2\`).\n6. **Triage Priority Guide & Bug Bounty Report Template**: Suggested severity tiers by demonstrated impact plus a clean copyable finding template.\n7. **Top 3 Starting Points**: Concrete first actions for maximum impact rather than blind scanning.`
                );
              }}
            >
              <Sparkles size={13} /> AI Attack Plan
            </button>
          )}
        </div>
      </div>

      {/* Target Asset Input Strip */}
      <div className={styles.inputStrip}>
        <input
          type="text"
          className={styles.input}
          placeholder="Add Target (e.g. *.domain.com, 192.168.1.0/24, /api/v2/auth)"
          value={newTarget}
          onChange={(e) => setNewTarget(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData?.getData('text') || '';
            if (pasted.includes('\n') || /\]\(https?:\/\//i.test(pasted)) {
              e.preventDefault();
              setBulkPrefill(pasted);
              setBulkOpen(true);
            }
          }}
          onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
        />
        <CustomSelect<ScopeItem['type']>
          value={newType}
          onChange={setNewType}
          options={SCOPE_TYPE_OPTIONS}
          ariaLabel="Target asset type"
          style={{ minWidth: '170px' }}
        />
        <button
          className={styles.btn}
          onClick={() => setIsInScope(!isInScope)}
          title="Toggle whether newly added targets are authorized (In-Scope) or explicitly excluded (Out-of-Scope)"
          style={{
            color: isInScope ? '#10b981' : '#ef4444',
            borderColor: isInScope ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)',
          }}
        >
          {isInScope ? 'In-Scope' : 'Out-of-Scope'}
        </button>
        <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleAdd}>
          <Plus size={13} /> Add Target
        </button>
      </div>

      {profileOpen && (
        <HuntingProfilePanel
          profile={huntingProfile}
          onChange={setHuntingProfile}
          onClose={() => setProfileOpen(false)}
        />
      )}

      {bulkOpen && (
        <BulkScopePastePanel
          key={bulkPrefill ? `prefill-${bulkPrefill.length}` : 'manual-bulk'}
          initialText={bulkPrefill}
          hasStarterSampleOnly={hasStarterSampleOnly}
          onImport={handleBulkImport}
          onClose={() => {
            setBulkOpen(false);
            setBulkPrefill('');
          }}
        />
      )}

      {/* Target Asset Cards Grid */}
      {visibleScopeItems.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-secondary)', fontSize: '0.8rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
          <span>
            {scopeItems.length === 0
              ? 'No scope targets added yet. Add a domain, IP range, API endpoint, use Bulk Paste Scope, or load sample data.'
              : 'No target assets match this scope filter.'}
          </span>
          {scopeItems.length === 0 && (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={handleLoadSampleScope}
            >
              Load Sample Scope Target
            </button>
          )}
        </div>
      ) : (
        <>
          <div className={styles.scopeGrid}>
            {renderedScopeItems.map((item) => {
            const typeMeta = SCOPE_TYPE_META[item.type] || SCOPE_TYPE_META.domain;
            return (
              <div key={item.id} className={styles.scopeCard}>
                <div className={styles.scopeHeader}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <ScopeTypeIcon type={item.type} />
                    <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{item.target}</span>
                  </div>
                  <button
                    onClick={() => handleToggleScope(item.id)}
                    className={item.inScope ? styles.inScopeBadge : styles.outScopeBadge}
                    style={{ cursor: 'pointer', border: 'none' }}
                    title="Click to toggle In-Scope / Out-of-Scope"
                  >
                    {item.inScope ? 'IN-SCOPE' : 'OUT-OF-SCOPE'}
                  </button>
                </div>

                {item.notes && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {item.notes}
                  </span>
                )}

                <div className={styles.tagList}>
                  <span
                    className={styles.tag}
                    style={{
                      color: typeMeta.color,
                      background: typeMeta.bg,
                      borderColor: typeMeta.border,
                      fontWeight: 600,
                    }}
                  >
                    {typeMeta.label}
                  </span>
                  {item.techStack?.map((tech, i) => (
                    <span key={i} className={styles.tag}>
                      {tech}
                    </span>
                  ))}
                </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.25rem' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                  Status: <strong>{item.status.toUpperCase()}</strong>
                </span>
                <button
                  onClick={() => handleDelete(item.id, item.target)}
                  style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer' }}
                  title="Delete target"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            );
          })}
          </div>
          {visibleScopeItems.length > renderedScopeItems.length && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.45rem' }}>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setVisibleLimit((prev) => prev + 100)}
              >
                Show More ({renderedScopeItems.length} of {visibleScopeItems.length} targets)
              </button>
            </div>
          )}
        </>
      )}

      {modalConfig.isOpen && (
        <ConfirmModal
          title={modalConfig.title}
          message={modalConfig.message}
          confirmLabel={modalConfig.confirmLabel}
          variant={modalConfig.variant}
          onConfirm={modalConfig.onConfirm}
          onCancel={() => setModalConfig((prev) => ({ ...prev, isOpen: false }))}
        />
      )}
    </div>
  );
}
