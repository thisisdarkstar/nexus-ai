import { useMemo, useState } from 'react';
import { ClipboardList, Check, X, Sparkles } from 'lucide-react';
import {
  parseSmartScopeText,
  type SmartScopeMode,
} from '../../lib/security/smartScopeParser';
import type { ScopeItem } from '../../types';
import styles from './ScopeManager.module.css';

interface BulkScopePastePanelProps {
  initialText?: string;
  hasStarterSampleOnly: boolean;
  onImport: (items: ScopeItem[], options: { replaceStarterSample: boolean }) => void;
  onClose: () => void;
}

const MODE_LABELS: Array<{ id: SmartScopeMode; label: string }> = [
  { id: 'auto', label: 'Auto-Detect (In / Out Sections)' },
  { id: 'in', label: 'Force All In-Scope' },
  { id: 'out', label: 'Force All Out-of-Scope' },
];

const SAMPLE_PLACEHOLDER = `Paste raw program scope from Bugcrowd, HackerOne, Intigriti, or plain URLs/IPs/CIDRs...

Example:
In scope
website
[*.example.com](https://example.com)https://example.com
Amazon S3
Ruby

Out of scope
status.example.com
192.168.1.0/24`;

export default function BulkScopePastePanel({
  initialText = '',
  hasStarterSampleOnly,
  onImport,
  onClose,
}: BulkScopePastePanelProps) {
  const [rawText, setRawText] = useState(initialText);
  const [mode, setMode] = useState<SmartScopeMode>('auto');
  const [replaceStarterSample, setReplaceStarterSample] = useState(hasStarterSampleOnly);
  const [scopeOverrides, setScopeOverrides] = useState<Record<string, boolean>>({});
  const [omittedTargets, setOmittedTargets] = useState<Record<string, boolean>>({});

  const parsed = useMemo(() => parseSmartScopeText(rawText, { mode }), [rawText, mode]);

  const previewItems = useMemo(() => {
    return parsed.items
      .filter((item) => !omittedTargets[item.target.toLowerCase()])
      .map((item) => {
        const key = item.target.toLowerCase();
        const overridden = scopeOverrides[key];
        return overridden !== undefined ? { ...item, inScope: overridden } : item;
      });
  }, [parsed.items, omittedTargets, scopeOverrides]);

  const inCount = previewItems.filter((i) => i.inScope).length;
  const outCount = previewItems.length - inCount;

  const toggleItemScope = (target: string, current: boolean) => {
    const key = target.toLowerCase();
    setScopeOverrides((prev) => ({ ...prev, [key]: !current }));
  };

  const omitItem = (target: string) => {
    const key = target.toLowerCase();
    setOmittedTargets((prev) => ({ ...prev, [key]: true }));
  };

  const handleConfirmImport = () => {
    if (previewItems.length === 0) return;
    onImport(previewItems, { replaceStarterSample });
  };

  return (
    <div
      style={{
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(56, 189, 248, 0.3)',
        borderRadius: '10px',
        padding: '0.85rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.65rem',
      }}
      data-testid="bulk-scope-paste-panel"
    >
      {/* Panel Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <ClipboardList size={15} color="#38bdf8" />
          <span style={{ fontWeight: 600, fontSize: '0.85rem', color: '#f8fafc' }}>
            Smart Bulk Scope Paste
          </span>
          <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
            Extracts targets, In/Out sections &amp; tech stack tags from messy program copies
          </span>
        </div>

        <button
          type="button"
          className={styles.btn}
          onClick={onClose}
          aria-label="Close bulk scope paste"
        >
          <X size={13} /> Close
        </button>
      </div>

      {/* Paste Area */}
      <textarea
        value={rawText}
        onChange={(e) => {
          setRawText(e.target.value);
          setScopeOverrides({});
          setOmittedTargets({});
        }}
        placeholder={SAMPLE_PLACEHOLDER}
        rows={7}
        aria-label="Raw scope text input"
        style={{
          width: '100%',
          boxSizing: 'border-box',
          background: '#090d16',
          border: '1px solid rgba(148, 163, 184, 0.22)',
          borderRadius: '8px',
          padding: '0.65rem 0.75rem',
          color: '#e2e8f0',
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: '0.76rem',
          lineHeight: 1.5,
          resize: 'vertical',
          outline: 'none',
        }}
      />

      {/* Controls Row */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
          {MODE_LABELS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={styles.btn}
              onClick={() => {
                setMode(opt.id);
                setScopeOverrides({});
              }}
              style={
                mode === opt.id
                  ? {
                      borderColor: 'rgba(56, 189, 248, 0.5)',
                      background: 'rgba(56, 189, 248, 0.14)',
                      color: '#38bdf8',
                    }
                  : undefined
              }
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          {hasStarterSampleOnly && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.74rem', color: '#cbd5e1', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={replaceStarterSample}
                onChange={(e) => setReplaceStarterSample(e.target.checked)}
              />
              Replace sample <code>*.targetapp.com</code>
            </label>
          )}
          <span style={{ fontSize: '0.75rem', color: '#10b981', fontWeight: 600 }}>
            {inCount} In-Scope
          </span>
          <span style={{ fontSize: '0.75rem', color: '#ef4444', fontWeight: 600 }}>
            {outCount} Out-of-Scope
          </span>
        </div>
      </div>

      {/* Extracted Live Preview */}
      {previewItems.length > 0 && (
        <div
          style={{
            maxHeight: '220px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.35rem',
            padding: '0.4rem',
            borderRadius: '8px',
            background: 'rgba(2, 6, 23, 0.5)',
            border: '1px solid rgba(148, 163, 184, 0.14)',
          }}
        >
          {previewItems.map((item) => (
            <div
              key={item.target}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                padding: '0.35rem 0.5rem',
                borderRadius: '6px',
                background: 'rgba(15, 23, 42, 0.65)',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', minWidth: 0 }}>
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: '0.78rem', fontWeight: 600, color: '#38bdf8' }}>
                  {item.target}
                </span>
                <span className={styles.tag}>{item.type}</span>
                {item.techStack?.map((tech) => (
                  <span
                    key={tech}
                    className={styles.tag}
                    style={{ borderColor: 'rgba(16, 185, 129, 0.3)', color: '#a7f3d0' }}
                  >
                    {tech}
                  </span>
                ))}
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                <button
                  type="button"
                  onClick={() => toggleItemScope(item.target, item.inScope)}
                  className={item.inScope ? styles.inScopeBadge : styles.outScopeBadge}
                  style={{ cursor: 'pointer', border: 'none' }}
                  title="Click to flip In-Scope / Out-of-Scope before import"
                >
                  {item.inScope ? 'IN-SCOPE' : 'OUT-OF-SCOPE'}
                </button>
                <button
                  type="button"
                  onClick={() => omitItem(item.target)}
                  aria-label={`Remove ${item.target} from preview`}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '2px',
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Footer Action */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <span style={{ fontSize: '0.72rem', color: '#94a3b8', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
          <Sparkles size={12} color="#38bdf8" /> Click any IN/OUT pill in the preview to adjust before importing.
        </span>

        <div style={{ display: 'flex', gap: '0.45rem' }}>
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              setRawText('');
              setScopeOverrides({});
              setOmittedTargets({});
            }}
          >
            Clear
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={previewItems.length === 0}
            onClick={handleConfirmImport}
          >
            <Check size={13} /> Import {previewItems.length} Target{previewItems.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}
