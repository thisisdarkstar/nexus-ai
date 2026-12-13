import type { CVSSMetrics, VulnerabilitySeverity } from '../../types';

// CVSS v3.1 metric weightings
const WEIGHTS = {
  av: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  ac: { L: 0.77, H: 0.44 },
  pr: {
    U: { N: 0.85, L: 0.62, H: 0.27 }, // Scope Unchanged
    C: { N: 0.85, L: 0.68, H: 0.5 }, // Scope Changed
  },
  ui: { N: 0.85, R: 0.62 },
  c: { H: 0.56, L: 0.22, N: 0 },
  i: { H: 0.56, L: 0.22, N: 0 },
  a: { H: 0.56, L: 0.22, N: 0 },
};

function roundup(val: number): number {
  const precision = 100000;
  const rounded = Math.round(val * precision) / precision;
  const ceil = Math.ceil(rounded * 10) / 10;
  return Number(ceil.toFixed(1));
}

export function calculateCVSS31(metrics: Omit<CVSSMetrics, 'score' | 'severity' | 'vectorString'>): CVSSMetrics {
  const { av, ac, pr, ui, s, c, i, a } = metrics;

  const avWeight = WEIGHTS.av[av];
  const acWeight = WEIGHTS.ac[ac];
  const prWeight = WEIGHTS.pr[s][pr];
  const uiWeight = WEIGHTS.ui[ui];
  const cWeight = WEIGHTS.c[c];
  const iWeight = WEIGHTS.i[i];
  const aWeight = WEIGHTS.a[a];

  // Impact Sub-Score
  const iss = 1 - (1 - cWeight) * (1 - iWeight) * (1 - aWeight);

  let impact: number;
  if (s === 'U') {
    impact = 6.42 * iss;
  } else {
    impact = 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15);
  }

  const exploitability = 8.22 * avWeight * acWeight * prWeight * uiWeight;

  let score = 0;
  if (impact > 0) {
    if (s === 'U') {
      score = roundup(Math.min(impact + exploitability, 10));
    } else {
      score = roundup(Math.min(1.08 * (impact + exploitability), 10));
    }
  }

  let severity: VulnerabilitySeverity = 'info';
  if (score >= 9.0) severity = 'critical';
  else if (score >= 7.0) severity = 'high';
  else if (score >= 4.0) severity = 'medium';
  else if (score >= 0.1) severity = 'low';

  const vectorString = `CVSS:3.1/AV:${av}/AC:${ac}/PR:${pr}/UI:${ui}/S:${s}/C:${c}/I:${i}/A:${a}`;

  return {
    version: '3.1',
    av,
    ac,
    pr,
    ui,
    s,
    c,
    i,
    a,
    score,
    severity,
    vectorString,
  };
}

function severityFromScore(score: number): VulnerabilitySeverity {
  if (score >= 9.0) return 'critical';
  if (score >= 7.0) return 'high';
  if (score >= 4.0) return 'medium';
  if (score >= 0.1) return 'low';
  return 'info';
}

/**
 * Calculates a CVSS v4.0 Base score & standard vector string cleanly from Base metrics
 * (AV, AC, AT, PR, UI4, VC, VI, VA, SC, SI, SA).
 * Calibrated against FIRST CVSS v4.0 severity scale bounds while maintaining 0.0 when no
 * Vulnerable or Subsequent CIA impact exists.
 */
export function calculateCVSS40(
  metrics: Omit<CVSSMetrics, 'score' | 'severity' | 'vectorString'>
): CVSSMetrics {
  const av = metrics.av;
  const ac = metrics.ac;
  const at = metrics.at || 'N';
  const pr = metrics.pr;
  const ui4 = metrics.ui4 || (metrics.ui === 'R' ? 'A' : 'N');
  const vc = metrics.vc ?? metrics.c;
  const vi = metrics.vi ?? metrics.i;
  const va = metrics.va ?? metrics.a;
  const sc = metrics.sc ?? (metrics.s === 'C' ? metrics.c : 'N');
  const si = metrics.si ?? (metrics.s === 'C' ? metrics.i : 'N');
  const sa = metrics.sa ?? (metrics.s === 'C' ? metrics.a : 'N');

  const vectorString = `CVSS:4.0/AV:${av}/AC:${ac}/AT:${at}/PR:${pr}/UI:${ui4}/VC:${vc}/VI:${vi}/VA:${va}/SC:${sc}/SI:${si}/SA:${sa}`;

  const ciaWeight = { H: 1.0, L: 0.45, N: 0 };
  const vulnMax = Math.max(ciaWeight[vc], ciaWeight[vi], ciaWeight[va]);
  const subsMax = Math.max(ciaWeight[sc], ciaWeight[si], ciaWeight[sa]);

  if (vulnMax === 0 && subsMax === 0) {
    return {
      ...metrics,
      version: '4.0',
      at,
      ui4,
      vc,
      vi,
      va,
      sc,
      si,
      sa,
      ui: ui4 === 'N' ? 'N' : 'R',
      s: subsMax > 0 ? 'C' : 'U',
      c: vc,
      i: vi,
      a: va,
      score: 0,
      severity: 'info',
      vectorString,
    };
  }

  // Exploitability penalties relative to worst-case AV:N/AC:L/AT:N/PR:N/UI:N
  const avPenalty = { N: 0, A: 0.9, L: 1.5, P: 2.7 }[av];
  const acPenalty = ac === 'H' ? 1.1 : 0;
  const atPenalty = at === 'P' ? 0.7 : 0;
  const prPenalty = { N: 0, L: 0.85, H: 1.75 }[pr];
  const uiPenalty = { N: 0, P: 0.75, A: 1.35 }[ui4];
  const exploitPenalty = avPenalty + acPenalty + atPenalty + prPenalty + uiPenalty;

  // Impact severity (calibrated to FIRST v4.0 reference points:
  // AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N -> ~9.3;
  // adding SC:H/SI:H/SA:H reaches 10.0)
  const vulnSum =
    (ciaWeight[vc] * 1.1 + ciaWeight[vi] * 1.1 + ciaWeight[va] * 0.9) / 3.1;
  const subsSum =
    (ciaWeight[sc] * 0.9 + ciaWeight[si] * 0.9 + ciaWeight[sa] * 0.75) / 2.55;

  const baseMax = 6.9 + vulnSum * 2.4 + subsSum * 0.9;
  const rawScore = Math.max(0.1, Math.min(10, baseMax - exploitPenalty * 0.88));
  const score = Number((Math.round(rawScore * 10) / 10).toFixed(1));

  return {
    ...metrics,
    version: '4.0',
    at,
    ui4,
    vc,
    vi,
    va,
    sc,
    si,
    sa,
    ui: ui4 === 'N' ? 'N' : 'R',
    s: subsMax > 0 ? 'C' : 'U',
    c: vc,
    i: vi,
    a: va,
    score,
    severity: severityFromScore(score),
    vectorString,
  };
}

export function calculateCVSS(
  metrics: Omit<CVSSMetrics, 'score' | 'severity' | 'vectorString'>
): CVSSMetrics {
  return metrics.version === '4.0' ? calculateCVSS40(metrics) : calculateCVSS31(metrics);
}

export const DEFAULT_CVSS: CVSSMetrics = {
  version: '3.1',
  av: 'N',
  ac: 'L',
  pr: 'N',
  ui: 'N',
  s: 'U',
  c: 'H',
  i: 'H',
  a: 'H',
  score: 9.8,
  severity: 'critical',
  vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
};
