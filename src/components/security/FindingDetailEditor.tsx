import { useState } from 'react';
import { Calculator, Trash2, GitBranch } from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import CvssCalculator from './CvssCalculator';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { evidenceVault } from '../../domain/evidence/EvidenceVault';
import { resolveVerificationStatus, VERIFICATION_STATUS_OPTIONS } from '../../lib/security/verificationStatus';
import type { CVSSMetrics, VerificationStatus, VulnerabilityFinding, VulnerabilitySeverity } from '../../types';
import styles from './ReportStudio.module.css';

interface FindingDetailEditorProps {
  finding: VulnerabilityFinding;
  severityOptions: Array<{ value: VulnerabilitySeverity; label: string }>;
  isCvssOpen: boolean;
  onToggleCvss: () => void;
  activeCvss: CVSSMetrics;
  onCvssMetricChange: (metric: keyof CVSSMetrics, val: string) => void;
  onApplyCvss: () => void;
  onUpdateFinding: (findingId: string, updates: Partial<VulnerabilityFinding>) => void;
  onDeleteFinding: (findingId: string, findingTitle: string) => void;
}

/**
 * Structured vulnerability finding detail form extracted from ReportStudio:
 * CVSS v3.1/v4.0 calculator accordion, epistemic VerificationStatus guard,
 * remediation patch diff editor, and SHA-256 evidence attachment.
 */
export default function FindingDetailEditor({
  finding,
  severityOptions,
  isCvssOpen,
  onToggleCvss,
  activeCvss,
  onCvssMetricChange,
  onApplyCvss,
  onUpdateFinding,
  onDeleteFinding,
}: FindingDetailEditorProps) {
  const [evidenceSnippetInput, setEvidenceSnippetInput] = useState<string | null>(null);

  return (
    <div className={styles.findingDetailForm}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.4rem',
        }}
      >
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <span className={`${styles.severityBadge} ${styles[finding.severity]}`}>{finding.severity}</span>
          <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{finding.id}</span>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <button
            className={styles.btn}
            onClick={() => {
              workbenchBridge.addNodeToMindmap({
                text: finding.title,
                tag: finding.severity.toUpperCase(),
                notes: [finding.targetEndpoint ? `Target: ${finding.targetEndpoint}` : '', finding.description]
                  .filter(Boolean)
                  .join('\n\n'),
                accent:
                  finding.severity === 'critical' || finding.severity === 'high'
                    ? 'rose'
                    : finding.severity === 'medium'
                    ? 'amber'
                    : 'sky',
              });
              workbenchBridge.openNoteMap({ mode: 'mindmap' });
            }}
            title="Send this finding to Notes & Attack Mindmap"
          >
            <GitBranch size={13} /> + Mindmap
          </button>
          <button
            className={styles.btn}
            onClick={onToggleCvss}
            title="Calculate CVSS v3.1 / v4.0 score"
          >
            <Calculator size={13} /> CVSS ({finding.cvss?.score || 'N/A'})
          </button>
          <button
            className={styles.btn}
            style={{ color: '#ef4444' }}
            onClick={() => onDeleteFinding(finding.id, finding.title)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {isCvssOpen && (
        <CvssCalculator
          metrics={activeCvss}
          onMetricChange={onCvssMetricChange}
          onApply={onApplyCvss}
        />
      )}

      <div className={styles.formGroup}>
        <label className={styles.label}>Finding Title</label>
        <input
          className={styles.input}
          value={finding.title}
          placeholder="e.g. Broken Object-Level Authorization (BOLA/IDOR) in Transaction Details API"
          onChange={(e) => onUpdateFinding(finding.id, { title: e.target.value })}
        />
      </div>

      <div className={styles.metaRow}>
        <div className={styles.formGroup} style={{ flex: '1 1 130px' }}>
          <label className={styles.label}>Severity Level</label>
          <CustomSelect<VulnerabilitySeverity>
            value={finding.severity}
            onChange={(val) => onUpdateFinding(finding.id, { severity: val })}
            options={severityOptions}
          />
        </div>
        <div className={styles.formGroup} style={{ flex: '1 1 175px' }}>
          <label className={styles.label}>Verification Status</label>
          <CustomSelect<VerificationStatus>
            value={resolveVerificationStatus(finding)}
            onChange={(val) => onUpdateFinding(finding.id, { verificationStatus: val })}
            options={VERIFICATION_STATUS_OPTIONS}
          />
        </div>
        <div className={styles.formGroup} style={{ flex: '1 1 110px' }}>
          <label className={styles.label}>CWE Identifier</label>
          <input
            className={styles.input}
            value={finding.cweId || ''}
            placeholder="e.g. CWE-639"
            onChange={(e) => onUpdateFinding(finding.id, { cweId: e.target.value })}
          />
        </div>
        <div className={styles.formGroup} style={{ flex: '2 1 200px' }}>
          <label className={styles.label}>Target Endpoint / Asset</label>
          <input
            className={styles.input}
            value={finding.targetEndpoint || ''}
            placeholder="e.g. GET /api/v2/transactions/{id}"
            onChange={(e) => onUpdateFinding(finding.id, { targetEndpoint: e.target.value })}
          />
        </div>
      </div>

      {resolveVerificationStatus(finding) === 'verified' &&
        (!finding.evidenceHashes || finding.evidenceHashes.length === 0) && (
          <div
            style={{
              fontSize: '0.73rem',
              color: '#fbbf24',
              background: 'rgba(245, 158, 11, 0.1)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              borderRadius: '6px',
              padding: '0.4rem 0.65rem',
            }}
          >
            Epistemic check: this finding is marked <strong>Verified</strong> with 0 cryptographic evidence hashes attached. Attach evidence below for audit traceability.
          </div>
        )}

      <div className={styles.formGroup}>
        <label className={styles.label}>Vulnerability Description &amp; Impact</label>
        <textarea
          className={styles.textarea}
          value={finding.description}
          onChange={(e) => onUpdateFinding(finding.id, { description: e.target.value })}
        />
      </div>

      <div className={styles.formGroup}>
        <label className={styles.label}>Remediation Guidance</label>
        <textarea
          className={styles.textarea}
          value={finding.remediation}
          onChange={(e) => onUpdateFinding(finding.id, { remediation: e.target.value })}
        />
      </div>

      <div className={styles.formGroup}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
          <label className={styles.label} style={{ margin: 0 }}>
            Remediation Patch Diff (Suggested Fix)
          </label>
          {!finding.patchDiff && (
            <button
              type="button"
              className={styles.btn}
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.72rem' }}
              onClick={() =>
                onUpdateFinding(finding.id, {
                  patchDiff: {
                    original: '// Vulnerable code example',
                    patched: '// Secure remediated code example',
                  },
                })
              }
            >
              + Add Code Diff
            </button>
          )}
        </div>

        {finding.patchDiff && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
            <div>
              <span style={{ fontSize: '0.72rem', color: '#ef4444', fontWeight: 600 }}>Original (Insecure)</span>
              <textarea
                className={styles.textarea}
                style={{ height: '90px', fontFamily: 'monospace', fontSize: '0.78rem' }}
                value={finding.patchDiff.original}
                onChange={(e) =>
                  onUpdateFinding(finding.id, {
                    patchDiff: { ...finding.patchDiff!, original: e.target.value },
                  })
                }
              />
            </div>
            <div>
              <span style={{ fontSize: '0.72rem', color: '#10b981', fontWeight: 600 }}>Patched (Remediated)</span>
              <textarea
                className={styles.textarea}
                style={{ height: '90px', fontFamily: 'monospace', fontSize: '0.78rem' }}
                value={finding.patchDiff.patched}
                onChange={(e) =>
                  onUpdateFinding(finding.id, {
                    patchDiff: { ...finding.patchDiff!, patched: e.target.value },
                  })
                }
              />
            </div>
          </div>
        )}
      </div>

      <div className={styles.formGroup}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
          <label className={styles.label} style={{ margin: 0 }}>
            Cryptographic Evidence Hashes (SHA-256)
          </label>
          <button
            type="button"
            className={styles.btn}
            style={{ padding: '0.2rem 0.5rem', fontSize: '0.72rem' }}
            onClick={() => setEvidenceSnippetInput((prev) => (prev === null ? '' : null))}
          >
            + Hash &amp; Attach Evidence
          </button>
        </div>
        {evidenceSnippetInput !== null && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.4rem',
              marginBottom: '0.5rem',
              padding: '0.5rem',
              borderRadius: '6px',
              background: 'rgba(15, 23, 42, 0.5)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
            }}
          >
            <textarea
              className={styles.textarea}
              rows={3}
              placeholder="Paste raw HTTP trace, scanner log, or PoC snippet to compute SHA-256..."
              value={evidenceSnippetInput}
              onChange={(e) => setEvidenceSnippetInput(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem' }}>
              <button type="button" className={styles.btn} onClick={() => setEvidenceSnippetInput(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={!evidenceSnippetInput.trim()}
                onClick={async () => {
                  const snippet = evidenceSnippetInput;
                  if (!snippet.trim()) return;
                  const hash = await evidenceVault.computeSha256(snippet);
                  const existing = finding.evidenceHashes || [];
                  if (!existing.includes(hash)) {
                    onUpdateFinding(finding.id, { evidenceHashes: [...existing, hash] });
                  }
                  setEvidenceSnippetInput(null);
                }}
              >
                Compute SHA-256 &amp; Attach
              </button>
            </div>
          </div>
        )}
        {finding.evidenceHashes && finding.evidenceHashes.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {finding.evidenceHashes.map((h, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: 'rgba(255,255,255,0.03)',
                  padding: '0.3rem 0.6rem',
                  borderRadius: '4px',
                  fontSize: '0.76rem',
                  fontFamily: 'monospace',
                }}
              >
                <span style={{ color: '#10b981' }}>{h}</span>
                <button
                  type="button"
                  style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 0 }}
                  onClick={() => {
                    onUpdateFinding(finding.id, {
                      evidenceHashes: finding.evidenceHashes?.filter((_, idx) => idx !== i),
                    });
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted, #94a3b8)' }}>
            No cryptographic evidence hashes attached yet.
          </div>
        )}
      </div>
    </div>
  );
}
