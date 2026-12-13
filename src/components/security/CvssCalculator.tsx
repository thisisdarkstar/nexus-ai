import type { CVSSMetrics } from '../../types';
import styles from './ReportStudio.module.css';

interface CvssCalculatorProps {
  metrics: CVSSMetrics;
  onMetricChange: (metric: keyof CVSSMetrics, val: string) => void;
  onApply: () => void;
}

const CVSS_METRIC_ROWS: Array<{
  key: 'av' | 'ac' | 'pr' | 'ui' | 's' | 'c' | 'i' | 'a';
  label: string;
  options: Array<{ code: string; title: string }>;
}> = [
  {
    key: 'av',
    label: 'Attack Vector (AV)',
    options: [
      { code: 'N', title: 'Network' },
      { code: 'A', title: 'Adjacent' },
      { code: 'L', title: 'Local' },
      { code: 'P', title: 'Physical' },
    ],
  },
  {
    key: 'ac',
    label: 'Attack Complexity (AC)',
    options: [
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'pr',
    label: 'Privileges Required (PR)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'ui',
    label: 'User Interaction (UI)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'R', title: 'Required' },
    ],
  },
  {
    key: 's',
    label: 'Scope (S)',
    options: [
      { code: 'U', title: 'Unchanged' },
      { code: 'C', title: 'Changed' },
    ],
  },
  {
    key: 'c',
    label: 'Confidentiality (C)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'i',
    label: 'Integrity (I)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'a',
    label: 'Availability (A)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
];

const CVSS_V40_METRIC_ROWS: Array<{
  key: 'av' | 'ac' | 'at' | 'pr' | 'ui4' | 'vc' | 'vi' | 'va' | 'sc' | 'si' | 'sa';
  label: string;
  options: Array<{ code: string; title: string }>;
}> = [
  {
    key: 'av',
    label: 'Attack Vector (AV)',
    options: [
      { code: 'N', title: 'Network' },
      { code: 'A', title: 'Adjacent' },
      { code: 'L', title: 'Local' },
      { code: 'P', title: 'Physical' },
    ],
  },
  {
    key: 'ac',
    label: 'Attack Complexity (AC)',
    options: [
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'at',
    label: 'Attack Requirements (AT)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'P', title: 'Present' },
    ],
  },
  {
    key: 'pr',
    label: 'Privileges Required (PR)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'ui4',
    label: 'User Interaction (UI)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'P', title: 'Passive' },
      { code: 'A', title: 'Active' },
    ],
  },
  {
    key: 'vc',
    label: 'Vuln Confidentiality (VC)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'vi',
    label: 'Vuln Integrity (VI)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'va',
    label: 'Vuln Availability (VA)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'sc',
    label: 'Subseq Confidentiality (SC)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'si',
    label: 'Subseq Integrity (SI)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
  {
    key: 'sa',
    label: 'Subseq Availability (SA)',
    options: [
      { code: 'N', title: 'None' },
      { code: 'L', title: 'Low' },
      { code: 'H', title: 'High' },
    ],
  },
];

/**
 * Interactive CVSS v3.1 / v4.0 vector builder accordion for VAPT findings.
 */
export default function CvssCalculator({
  metrics,
  onMetricChange,
  onApply,
}: CvssCalculatorProps) {
  const isV4 = metrics.version === '4.0';
  const rows = isV4 ? CVSS_V40_METRIC_ROWS : CVSS_METRIC_ROWS;

  const getMetricValue = (key: string): string => {
    if (!isV4) return String(metrics[key as keyof CVSSMetrics] || '');
    if (key === 'at') return metrics.at || 'N';
    if (key === 'ui4') return metrics.ui4 || (metrics.ui === 'R' ? 'A' : 'N');
    if (key === 'vc') return metrics.vc ?? metrics.c;
    if (key === 'vi') return metrics.vi ?? metrics.i;
    if (key === 'va') return metrics.va ?? metrics.a;
    if (key === 'sc') return metrics.sc ?? (metrics.s === 'C' ? metrics.c : 'N');
    if (key === 'si') return metrics.si ?? (metrics.s === 'C' ? metrics.i : 'N');
    if (key === 'sa') return metrics.sa ?? (metrics.s === 'C' ? metrics.a : 'N');
    return String(metrics[key as keyof CVSSMetrics] || '');
  };

  return (
    <div className={styles.cvssBox}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <div className={styles.cvssBtnGroup}>
            <button
              type="button"
              className={`${styles.cvssBtn} ${!isV4 ? styles.cvssBtnActive : ''}`}
              onClick={() => onMetricChange('version', '3.1')}
            >
              v3.1
            </button>
            <button
              type="button"
              className={`${styles.cvssBtn} ${isV4 ? styles.cvssBtnActive : ''}`}
              onClick={() => onMetricChange('version', '4.0')}
            >
              v4.0
            </button>
          </div>
          <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#f8fafc' }}>
            CVSS v{metrics.version} Score: {metrics.score} ({metrics.severity.toUpperCase()})
          </span>
          <code style={{ fontSize: '0.7rem', color: '#38bdf8' }}>{metrics.vectorString}</code>
        </div>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          onClick={onApply}
        >
          Apply Score
        </button>
      </div>

      {rows.map((row) => {
        const currentVal = getMetricValue(row.key);
        return (
          <div key={row.key} className={styles.cvssRow}>
            <span>{row.label}</span>
            <div className={styles.cvssBtnGroup}>
              {row.options.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  className={`${styles.cvssBtn} ${
                    currentVal === opt.code ? styles.cvssBtnActive : ''
                  }`}
                  title={`${row.label}: ${opt.title}`}
                  onClick={() => onMetricChange(row.key as keyof CVSSMetrics, opt.code)}
                >
                  {opt.code}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
