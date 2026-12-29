import { projectLocalStorage } from '../../core/storage/projectStorage';
import type { ReconAsset } from '../../types';

export interface ReconSnapshotAsset {
  url: string;
  host: string;
  statusCode?: number;
  technologies: string[];
}

export interface ReconSnapshot {
  savedAt: number;
  assets: ReconSnapshotAsset[];
}

export interface ReconAssetDiff {
  baselineSavedAt: number;
  newUrls: string[];
  statusFlipped: Array<{ url: string; from?: number; to?: number }>;
  newTechByUrl: Array<{ url: string; addedTech: string[] }>;
}

export interface HighValueParamFinding {
  param: string;
  value: string;
  url: string;
  bugClass: string;
  severity: 'high' | 'medium';
}

export const RECON_SNAPSHOT_STORAGE_KEY = 'nexus_recon_snapshots_v1';

function normalizeUrlKey(url: string): string {
  return (url || '').trim().toLowerCase().replace(/\/$/, '');
}

export function loadReconSnapshot(): ReconSnapshot | null {
  try {
    const raw = projectLocalStorage.getItem(RECON_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const snap = parsed as ReconSnapshot;
    return Array.isArray(snap.assets) ? snap : null;
  } catch {
    return null;
  }
}

export function saveReconSnapshot(assets: ReconAsset[]): ReconSnapshot {
  const snapshot: ReconSnapshot = {
    savedAt: Date.now(),
    assets: assets.map((a) => ({
      url: a.url,
      host: a.host,
      statusCode: a.statusCode,
      technologies: [...(a.technologies || [])],
    })),
  };
  try {
    projectLocalStorage.setItem(RECON_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch (err) {
    console.error('Failed to save recon snapshot:', err);
  }
  return snapshot;
}

export function diffReconAssets(
  snapshot: ReconSnapshot | null,
  currentAssets: ReconAsset[]
): ReconAssetDiff | null {
  if (!snapshot || snapshot.assets.length === 0) return null;
  const prevByUrl = new Map<string, ReconSnapshotAsset>();
  for (const a of snapshot.assets) {
    prevByUrl.set(normalizeUrlKey(a.url), a);
  }

  const newUrls: string[] = [];
  const statusFlipped: ReconAssetDiff['statusFlipped'] = [];
  const newTechByUrl: ReconAssetDiff['newTechByUrl'] = [];

  for (const curr of currentAssets) {
    const key = normalizeUrlKey(curr.url);
    const prev = prevByUrl.get(key);
    if (!prev) {
      newUrls.push(curr.url);
      continue;
    }
    if (prev.statusCode !== curr.statusCode && curr.statusCode !== undefined) {
      statusFlipped.push({ url: curr.url, from: prev.statusCode, to: curr.statusCode });
    }
    const prevTech = new Set((prev.technologies || []).map((t) => t.toLowerCase()));
    const addedTech = (curr.technologies || []).filter((t) => !prevTech.has(t.toLowerCase()));
    if (addedTech.length > 0) {
      newTechByUrl.push({ url: curr.url, addedTech });
    }
  }

  return {
    baselineSavedAt: snapshot.savedAt,
    newUrls,
    statusFlipped,
    newTechByUrl,
  };
}

const PARAM_RULES: Array<{ pattern: RegExp; bugClass: string; severity: 'high' | 'medium' }> = [
  { pattern: /^(url|uri|webhook|callback|fetch|proxy|img|image|src|endpoint|dest|host|domain)$/i, bugClass: 'SSRF / Open Redirect', severity: 'high' },
  { pattern: /^(redirect|redirect_url|redirect_uri|next|return|return_url|goto|continue|target)$/i, bugClass: 'Open Redirect / OAuth', severity: 'high' },
  { pattern: /^(file|path|filepath|filename|page|doc|document|download|include|dir|folder)$/i, bugClass: 'LFI / Path Traversal', severity: 'high' },
  { pattern: /^(template|render|tpl|view|layout|expr|expression|eval)$/i, bugClass: 'SSTI / Code Injection', severity: 'high' },
  { pattern: /^(cmd|exec|command|shell|run|ping|query_exec)$/i, bugClass: 'Command Injection / RCE', severity: 'high' },
  { pattern: /^(id|user_id|userid|account_id|order_id|org_id|tenant_id|uuid|uid|profile_id|doc_id|invoice_id)$/i, bugClass: 'IDOR / BOLA', severity: 'high' },
  { pattern: /^(role|admin|is_admin|isadmin|perm|permission|scope|privilege|plan|tier|debug)$/i, bugClass: 'Mass Assignment / PrivEsc', severity: 'high' },
  { pattern: /^(q|query|search|filter|sort|order|order_by|where|keyword|lang)$/i, bugClass: 'SQLi / XSS', severity: 'medium' },
  { pattern: /^(token|code|otp|reset|key|api_key|email|username)$/i, bugClass: 'Auth / ATO', severity: 'medium' },
];

export function extractHighValueParams(urls: string[]): HighValueParamFinding[] {
  const results: HighValueParamFinding[] = [];
  const seen = new Set<string>();

  for (const rawUrl of urls) {
    if (!rawUrl || !rawUrl.includes('?')) continue;
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://target.example${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`);
    } catch {
      continue;
    }

    parsed.searchParams.forEach((value, param) => {
      const rule = PARAM_RULES.find((r) => r.pattern.test(param));
      if (!rule) return;
      const dedup = `${rawUrl.toLowerCase()}::${param.toLowerCase()}`;
      if (seen.has(dedup)) return;
      seen.add(dedup);
      results.push({
        param,
        value,
        url: rawUrl,
        bugClass: rule.bugClass,
        severity: rule.severity,
      });
    });
  }

  return results.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}
