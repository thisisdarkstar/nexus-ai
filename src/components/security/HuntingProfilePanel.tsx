import { useState } from 'react';
import {
  Eye,
  EyeOff,
  Plus,
  Shield,
  Trash2,
  Users,
  Radio,
  X,
  Check,
} from 'lucide-react';
import {
  COMMON_EXCLUSIONS,
  saveHuntingProfile,
  type HuntingAccountSlot,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import styles from './ScopeManager.module.css';

interface HuntingProfilePanelProps {
  profile: HuntingProfile;
  onChange: (next: HuntingProfile) => void;
  onClose: () => void;
}

export default function HuntingProfilePanel({
  profile,
  onChange,
  onClose,
}: HuntingProfilePanelProps) {
  const [newExclusion, setNewExclusion] = useState('');
  const [newHeaderName, setNewHeaderName] = useState('');
  const [newHeaderValue, setNewHeaderValue] = useState('');
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [savedPulse, setSavedPulse] = useState(false);

  const commit = (next: HuntingProfile) => {
    const saved = saveHuntingProfile(next);
    onChange(saved);
    setSavedPulse(true);
    setTimeout(() => setSavedPulse(false), 1200);
  };

  const toggleExclusion = (label: string) => {
    const exists = profile.excludedVulnClasses.includes(label);
    const excludedVulnClasses = exists
      ? profile.excludedVulnClasses.filter((e) => e !== label)
      : [...profile.excludedVulnClasses, label];
    commit({ ...profile, excludedVulnClasses });
  };

  const addCustomExclusion = () => {
    const trimmed = newExclusion.trim();
    if (!trimmed || profile.excludedVulnClasses.includes(trimmed)) return;
    commit({
      ...profile,
      excludedVulnClasses: [...profile.excludedVulnClasses, trimmed],
    });
    setNewExclusion('');
  };

  const addMandatoryHeader = () => {
    const name = newHeaderName.trim();
    const value = newHeaderValue.trim();
    if (!name || !value) return;
    commit({
      ...profile,
      mandatoryHeaders: [
        ...profile.mandatoryHeaders.filter((h) => h.name.toLowerCase() !== name.toLowerCase()),
        { name, value, enabled: true },
      ],
    });
    setNewHeaderName('');
    setNewHeaderValue('');
  };

  const updateSlot = (
    slotKey: 'accountA' | 'accountB' | 'adminAccount',
    patch: Partial<HuntingAccountSlot>
  ) => {
    commit({
      ...profile,
      [slotKey]: { ...profile[slotKey], ...patch },
    });
  };

  const inputStyle = {
    width: '100%',
    boxSizing: 'border-box' as const,
    padding: '0.34rem 0.52rem',
    borderRadius: '6px',
    background: 'rgba(2, 6, 23, 0.65)',
    border: '1px solid rgba(148, 163, 184, 0.22)',
    color: '#f8fafc',
    fontSize: '0.75rem',
    outline: 'none',
  };

  const sectionStyle = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '0.45rem',
    padding: '0.6rem 0.7rem',
    borderRadius: '8px',
    background: 'rgba(15, 23, 42, 0.5)',
    border: '1px solid rgba(148, 163, 184, 0.16)',
  };

  return (
    <div
      data-testid="hunting-profile-panel"
      style={{
        background: 'rgba(9, 13, 22, 0.9)',
        border: '1px solid rgba(16, 185, 129, 0.35)',
        borderRadius: '10px',
        padding: '0.85rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.7rem',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <Shield size={15} color="#10b981" />
          <span style={{ fontWeight: 700, fontSize: '0.86rem', color: '#f8fafc' }}>
            Engagement Hunting Profile
          </span>
          <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
            Shared across HTTP Studio Auth Diff, Fuzz Matrix, Payloads &amp; Reports
          </span>
          {savedPulse && (
            <span style={{ fontSize: '0.68rem', color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}>
              <Check size={11} /> Saved
            </span>
          )}
        </div>
        <button
          type="button"
          className={styles.btn}
          onClick={onClose}
          title="Collapse Hunting Profile"
          style={{ padding: '0.25rem 0.5rem' }}
        >
          <X size={13} /> Close
        </button>
      </div>

      {/* Program Rules & OOB */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.5rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.22rem', fontSize: '0.7rem', color: '#94a3b8' }}>
          Program Name
          <input
            type="text"
            value={profile.programName}
            onChange={(e) => commit({ ...profile, programName: e.target.value })}
            placeholder="e.g. Acme Corp Bug Bounty"
            style={inputStyle}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.22rem', fontSize: '0.7rem', color: '#94a3b8' }}>
          Researcher Handle
          <input
            type="text"
            value={profile.programHandle}
            onChange={(e) => commit({ ...profile, programHandle: e.target.value })}
            placeholder="e.g. darkstar"
            style={inputStyle}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.22rem', fontSize: '0.7rem', color: '#94a3b8' }}>
          Reward Chart
          <input
            type="text"
            value={profile.rewardChart}
            onChange={(e) => commit({ ...profile, rewardChart: e.target.value })}
            placeholder="P1 $5k-$7.5k · P2 $1k-$2.5k"
            style={inputStyle}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.22rem', fontSize: '0.7rem', color: '#94a3b8' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
            <Radio size={11} color="#38bdf8" /> OOB / Collaborator Domain
          </span>
          <input
            type="text"
            value={profile.oobDomain}
            onChange={(e) => commit({ ...profile, oobDomain: e.target.value })}
            placeholder="abc123.oast.pro"
            style={{ ...inputStyle, fontFamily: 'monospace' }}
          />
        </label>
      </div>

      {/* Mandatory Headers */}
      <div style={sectionStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#e2e8f0' }}>
            Mandatory Program Headers
          </span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.71rem', color: '#cbd5e1', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={profile.autoInjectHeaders}
              onChange={(e) => commit({ ...profile, autoInjectHeaders: e.target.checked })}
            />
            Auto-inject in HTTP Studio &amp; Replays
          </label>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            value={newHeaderName}
            onChange={(e) => setNewHeaderName(e.target.value)}
            placeholder="Header (e.g. X-Bug-Bounty)"
            style={{ ...inputStyle, flex: '1 1 160px' }}
          />
          <input
            type="text"
            value={newHeaderValue}
            onChange={(e) => setNewHeaderValue(e.target.value)}
            placeholder="Value (e.g. researcher-handle)"
            onKeyDown={(e) => e.key === 'Enter' && addMandatoryHeader()}
            style={{ ...inputStyle, flex: '1 1 200px' }}
          />
          <button type="button" className={styles.btn} onClick={addMandatoryHeader}>
            <Plus size={12} /> Add Header
          </button>
        </div>

        {profile.mandatoryHeaders.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.28rem' }}>
            {profile.mandatoryHeaders.map((h) => (
              <div
                key={h.name}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  padding: '0.25rem 0.45rem',
                  borderRadius: '5px',
                  background: 'rgba(2, 6, 23, 0.55)',
                  border: '1px solid rgba(148, 163, 184, 0.16)',
                  fontSize: '0.73rem',
                }}
              >
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', minWidth: 0 }}>
                  <input
                    type="checkbox"
                    checked={h.enabled}
                    onChange={(e) =>
                      commit({
                        ...profile,
                        mandatoryHeaders: profile.mandatoryHeaders.map((x) =>
                          x.name === h.name ? { ...x, enabled: e.target.checked } : x
                        ),
                      })
                    }
                  />
                  <code style={{ color: '#7dd3fc' }}>{h.name}:</code>
                  <span style={{ color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {h.value}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() =>
                    commit({
                      ...profile,
                      mandatoryHeaders: profile.mandatoryHeaders.filter((x) => x.name !== h.name),
                    })
                  }
                  style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer' }}
                  title={`Remove header ${h.name}`}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dual-Account Auth Vault */}
      <div style={sectionStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#e2e8f0', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <Users size={13} color="#38bdf8" /> Test Accounts (for Autorize-style Auth Diff)
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.7rem', color: '#cbd5e1', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={profile.keepAuthSessionOnly}
                onChange={(e) => commit({ ...profile, keepAuthSessionOnly: e.target.checked })}
              />
              Session-only tokens
            </label>
            <button
              type="button"
              className={styles.btn}
              style={{ padding: '0.18rem 0.45rem', fontSize: '0.69rem' }}
              onClick={() => setRevealSecrets((prev) => !prev)}
            >
              {revealSecrets ? <EyeOff size={11} /> : <Eye size={11} />}
              {revealSecrets ? 'Mask' : 'Reveal'}
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '0.5rem' }}>
          {(
            [
              ['accountA', 'Account A (Primary / Victim)', '#10b981'],
              ['accountB', 'Account B (Secondary / Attacker)', '#f59e0b'],
              ['adminAccount', 'Admin Account (Optional)', '#a78bfa'],
            ] as const
          ).map(([key, title, color]) => (
            <div
              key={key}
              style={{
                padding: '0.48rem',
                borderRadius: '6px',
                background: 'rgba(2, 6, 23, 0.5)',
                border: `1px solid ${color}44`,
                display: 'flex',
                flexDirection: 'column',
                gap: '0.32rem',
              }}
            >
              <span style={{ fontSize: '0.7rem', fontWeight: 700, color }}>{title}</span>
              <input
                type={revealSecrets ? 'text' : 'password'}
                aria-label={`${title} Authorization`}
                value={profile[key].authorization}
                onChange={(e) => updateSlot(key, { authorization: e.target.value })}
                placeholder="Bearer JWT or Authorization header"
                style={{ ...inputStyle, fontFamily: 'monospace', fontSize: '0.71rem' }}
                autoComplete="off"
              />
              <input
                type={revealSecrets ? 'text' : 'password'}
                aria-label={`${title} Cookie`}
                value={profile[key].cookie}
                onChange={(e) => updateSlot(key, { cookie: e.target.value })}
                placeholder="Cookie header (e.g. session=...)"
                style={{ ...inputStyle, fontFamily: 'monospace', fontSize: '0.71rem' }}
                autoComplete="off"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Excluded Vulnerability Classes */}
      <div style={sectionStyle}>
        <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#e2e8f0' }}>
          Excluded / Out-of-Scope Vulnerability Classes
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
          {COMMON_EXCLUSIONS.map((label) => {
            const active = profile.excludedVulnClasses.includes(label);
            return (
              <button
                key={label}
                type="button"
                onClick={() => toggleExclusion(label)}
                style={{
                  fontSize: '0.68rem',
                  padding: '0.18rem 0.5rem',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  border: active
                    ? '1px solid rgba(239, 68, 68, 0.55)'
                    : '1px solid rgba(148, 163, 184, 0.22)',
                  background: active ? 'rgba(239, 68, 68, 0.16)' : 'rgba(15, 23, 42, 0.45)',
                  color: active ? '#fca5a5' : '#94a3b8',
                }}
              >
                {active ? `✕ ${label}` : `+ ${label}`}
              </button>
            );
          })}
          {profile.excludedVulnClasses
            .filter((x) => !COMMON_EXCLUSIONS.includes(x))
            .map((custom) => (
              <button
                key={custom}
                type="button"
                onClick={() => toggleExclusion(custom)}
                style={{
                  fontSize: '0.68rem',
                  padding: '0.18rem 0.5rem',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  border: '1px solid rgba(239, 68, 68, 0.55)',
                  background: 'rgba(239, 68, 68, 0.16)',
                  color: '#fca5a5',
                }}
              >
                ✕ {custom}
              </button>
            ))}
        </div>
        <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.15rem' }}>
          <input
            type="text"
            value={newExclusion}
            onChange={(e) => setNewExclusion(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addCustomExclusion()}
            placeholder="Add custom exclusion (e.g. GraphQL introspection)..."
            style={{ ...inputStyle, flex: 1 }}
          />
          <button type="button" className={styles.btn} onClick={addCustomExclusion}>
            <Plus size={12} /> Add
          </button>
        </div>
      </div>
    </div>
  );
}
