import { useState } from 'react';
import { Plus, Trash2, ArrowLeftRight } from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import type { RewriteAction, RewritePhase, RewriteRule } from '../../services/traffic/rewriteRules';
import styles from './HttpStudio.module.css';

interface RewriteRulesPanelProps {
  rules: RewriteRule[];
  onChange: (next: RewriteRule[]) => void;
}

export default function RewriteRulesPanel({ rules, onChange }: RewriteRulesPanelProps) {
  const [name, setName] = useState('');
  const [phase, setPhase] = useState<RewritePhase>('request');
  const [host, setHost] = useState('');
  const [actionType, setActionType] = useState<RewriteAction['type']>('set_header');
  const [actionKey, setActionKey] = useState('');
  const [actionMatch, setActionMatch] = useState('');
  const [actionValue, setActionValue] = useState('');

  const handleAddRule = () => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const rule: RewriteRule = {
      id: `rw-${Date.now()}`,
      name: cleanName,
      // Matches ARTEX safety rule: newly created rewrite rules start disabled until toggled on.
      enabled: false,
      phase,
      priority: (rules.length + 1) * 10,
      matchers: host.trim() ? { host: host.trim() } : {},
      actions: [
        {
          type: actionType,
          key: actionKey.trim() || undefined,
          match: actionMatch.trim() || undefined,
          value: actionValue,
        },
      ],
    };
    onChange([...rules, rule]);
    setName('');
    setHost('');
    setActionKey('');
    setActionMatch('');
    setActionValue('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.75rem' }}>
      <div
        style={{
          padding: '0.55rem 0.65rem',
          borderRadius: '7px',
          background: 'rgba(15, 23, 42, 0.55)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.4rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 700, color: '#e2e8f0' }}>
          <ArrowLeftRight size={13} color="#38bdf8" /> Match &amp; Replace Rewrite Rules
          <span style={{ fontWeight: 400, color: '#64748b', fontSize: '0.68rem' }}>
            New rules start disabled; fail-open on regex errors
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.35rem' }}>
          <input
            type="text"
            placeholder="Rule name (e.g. Swap CSRF)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{
              padding: '0.3rem 0.45rem',
              borderRadius: '5px',
              background: 'rgba(2, 6, 23, 0.7)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              color: '#f8fafc',
              fontSize: '0.72rem',
            }}
          />
          <CustomSelect<RewritePhase>
            value={phase}
            onChange={setPhase}
            options={[
              { value: 'request', label: 'Request phase' },
              { value: 'response', label: 'Response phase' },
            ]}
          />
          <input
            type="text"
            placeholder="Host (optional, e.g. *.acme.com)"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            style={{
              padding: '0.3rem 0.45rem',
              borderRadius: '5px',
              background: 'rgba(2, 6, 23, 0.7)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              color: '#f8fafc',
              fontSize: '0.72rem',
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <CustomSelect<RewriteAction['type']>
            value={actionType}
            onChange={setActionType}
            options={[
              { value: 'set_header', label: 'Set Header' },
              { value: 'remove_header', label: 'Remove Header' },
              { value: 'replace_body', label: 'Replace Body (Regex)' },
              { value: 'replace_url', label: 'Replace URL (Regex)' },
            ]}
            style={{ minWidth: '150px' }}
          />
          {(actionType === 'set_header' || actionType === 'remove_header') && (
            <input
              type="text"
              placeholder="Header name"
              value={actionKey}
              onChange={(e) => setActionKey(e.target.value)}
              style={{
                flex: '1 1 120px',
                padding: '0.3rem 0.45rem',
                borderRadius: '5px',
                background: 'rgba(2, 6, 23, 0.7)',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                color: '#f8fafc',
                fontSize: '0.72rem',
              }}
            />
          )}
          {(actionType === 'replace_body' || actionType === 'replace_url') && (
            <input
              type="text"
              placeholder="Match regex"
              value={actionMatch}
              onChange={(e) => setActionMatch(e.target.value)}
              style={{
                flex: '1 1 120px',
                padding: '0.3rem 0.45rem',
                borderRadius: '5px',
                background: 'rgba(2, 6, 23, 0.7)',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                color: '#f8fafc',
                fontSize: '0.72rem',
              }}
            />
          )}
          {actionType !== 'remove_header' && (
            <input
              type="text"
              placeholder="Replacement value"
              value={actionValue}
              onChange={(e) => setActionValue(e.target.value)}
              style={{
                flex: '1 1 140px',
                padding: '0.3rem 0.45rem',
                borderRadius: '5px',
                background: 'rgba(2, 6, 23, 0.7)',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                color: '#f8fafc',
                fontSize: '0.72rem',
              }}
            />
          )}
          <button type="button" className={styles.btn} onClick={handleAddRule}>
            <Plus size={12} /> Add Rule
          </button>
        </div>
      </div>

      {rules.length === 0 ? (
        <div style={{ padding: '0.9rem', color: '#64748b', textAlign: 'center', fontSize: '0.74rem' }}>
          No rewrite rules defined yet. Add rules above to mutate headers, URLs, or bodies during Replay.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          {rules.map((r) => (
            <div
              key={r.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                padding: '0.42rem 0.6rem',
                borderRadius: '6px',
                background: 'rgba(2, 6, 23, 0.45)',
                border: r.enabled
                  ? '1px solid rgba(16, 185, 129, 0.35)'
                  : '1px solid rgba(148, 163, 184, 0.16)',
              }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer', minWidth: 0 }}>
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) =>
                    onChange(rules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)))
                  }
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: '#f8fafc', fontWeight: 600 }}>
                    {r.name}{' '}
                    <span style={{ color: '#38bdf8', fontSize: '0.65rem', textTransform: 'uppercase' }}>
                      [{r.phase}]
                    </span>
                  </div>
                  <div style={{ fontSize: '0.69rem', color: '#94a3b8' }}>
                    {r.matchers.host ? `Host: ${r.matchers.host} · ` : ''}
                    {r.actions
                      .map((a) => `${a.type}${a.key ? `(${a.key})` : a.match ? `(${a.match})` : ''}→${a.value ?? ''}`)
                      .join(', ')}
                  </div>
                </div>
              </label>

              <button
                type="button"
                onClick={() => onChange(rules.filter((x) => x.id !== r.id))}
                style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer' }}
                title={`Delete rule ${r.name}`}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
