import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { eventBus } from '../../core/bus/EventBus';
import { useState, useEffect, useRef } from 'react';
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
} from 'lucide-react';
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
  const [scopeItems, setScopeItems] = useState<ScopeItem[]>(() => {
    try {
      const saved = projectLocalStorage.getItem(SCOPE_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed to load scope from localStorage:', e);
    }
    return DEFAULT_SCOPE_ITEMS;
  });

  const [newTarget, setNewTarget] = useState('');
  const [newType, setNewType] = useState<ScopeItem['type']>('domain');
  const [isInScope, setIsInScope] = useState(true);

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
    return () => {
      active = false;
      unsubImport();
    };
  }, []);

  useEffect(() => {
    try {
      projectLocalStorage.setItem(SCOPE_STORAGE_KEY, JSON.stringify(scopeItems));
    } catch (e) {
      console.error('Failed to save scope to localStorage:', e);
    }
    if (isScopeHydratedRef.current) {
      workbenchBridge.syncScopeToIndexedDB(scopeItems);
    }
  }, [scopeItems]);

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

  const handleResetDefaults = () => {
    setModalConfig({
      isOpen: true,
      title: 'Reset Scope Matrix',
      message: 'Reset scope list back to sample starter target (*.targetapp.com)?',
      confirmLabel: 'Reset Scope',
      variant: 'warning',
      onConfirm: () => {
        setScopeItems(DEFAULT_SCOPE_ITEMS);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const inScopeCount = scopeItems.filter((s) => s.inScope).length;
  const outScopeCount = scopeItems.filter((s) => !s.inScope).length;

  return (
    <div className={styles.scopeContainer}>
      {/* Header */}
      <div className={styles.topBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Target size={16} color="var(--accent-color)" />
          <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Target Scope & Asset Matrix</span>
          <span style={{ fontSize: '0.75rem', color: '#10b981' }}>({inScopeCount} In-Scope)</span>
          <span style={{ fontSize: '0.75rem', color: '#ef4444' }}>({outScopeCount} Out-of-Scope)</span>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
          <button
            className={styles.btn}
            onClick={handleResetDefaults}
            title="Reset Scope to Default"
          >
            <RotateCcw size={12} /> Reset
          </button>
          {onSendToAI && (
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => {
                const inScopeList = scopeItems
                  .filter((s) => s.inScope)
                  .map((s) => {
                    const typeLabel = SCOPE_TYPE_META[s.type]?.label || s.type;
                    const stackSuffix = s.techStack?.length ? ` · ${s.techStack.join(', ')}` : '';
                    return `- ${s.target} [${typeLabel}${stackSuffix}]${s.notes ? ` : ${s.notes}` : ''}`;
                  })
                  .join('\n');
                onSendToAI(
                  `Here is the active engagement target scope:\n\n${inScopeList}\n\nGenerate a prioritized Pentesting & Bug Bounty Attack Plan for these assets.`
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

      {/* Target Asset Cards Grid */}
      {scopeItems.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
          No target assets in scope. Add a domain, IP range, or API endpoint above to begin mapping your engagement.
        </div>
      ) : (
        <div className={styles.scopeGrid}>
          {scopeItems.map((item) => {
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
