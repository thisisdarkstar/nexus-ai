import { storageManager } from './StorageManager';
import { getActiveProjectId } from './projectStorage';
import type {
  ReconAsset,
  ScopeItem,
  SecurityChecklistItem,
  VAPTReport,
  VulnerabilityFinding,
} from '../../types';

const MIGRATION_FLAG_KEY = 'nexus_security_migrated_v3_canon';

function readProjectScopedRaw(projectId: string, baseKey: string): string | null {
  try {
    const key = projectId === 'default' ? baseKey : `nexus:${projectId}:${baseKey}`;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function collectKnownProjectIds(defaultTargetId: string): string[] {
  const ids = new Set<string>([defaultTargetId, getActiveProjectId(), 'default']);
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('nexus:')) {
        const rest = key.slice('nexus:'.length);
        const colonIdx = rest.indexOf(':');
        if (colonIdx > 0) {
          ids.add(rest.slice(0, colonIdx));
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return Array.from(ids);
}

/**
 * Transparent Idempotent Migration:
 * Consolidates legacy and project-scoped localStorage security state into
 * canonical IndexedDB stores (`StorageManager`) without dropping existing data.
 */
export async function runStorageMigration(
  targetProjectId: string = 'default'
): Promise<{ migrated: boolean; counts: Record<string, number> }> {
  try {
    const isMigrated = window.localStorage.getItem(MIGRATION_FLAG_KEY);
    if (isMigrated === 'true') {
      return { migrated: false, counts: {} };
    }

    const counts: Record<string, number> = {
      assets: 0,
      findings: 0,
      scope: 0,
      checklists: 0,
      reports: 0,
    };

    const projectIds = collectKnownProjectIds(targetProjectId);

    for (const pid of projectIds) {
      // 1. Migrate Recon Assets
      const rawAssets = readProjectScopedRaw(pid, 'nexus_security_recon_assets');
      if (rawAssets) {
        try {
          const assets: ReconAsset[] = JSON.parse(rawAssets);
          if (Array.isArray(assets) && assets.length > 0) {
            await storageManager.saveAssets(
              assets.map((a) => ({
                ...a,
                id: a.id || `migrated-asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                projectId: pid,
                createdAt: a.createdAt || Date.now(),
              }))
            );
            counts.assets += assets.length;
          }
        } catch (err) {
          console.error(`Failed to migrate recon assets for ${pid}:`, err);
        }
      }

      // 2. Migrate Scope Items
      const rawScope = readProjectScopedRaw(pid, 'nexus_security_scope');
      if (rawScope) {
        try {
          const scope: ScopeItem[] = JSON.parse(rawScope);
          if (Array.isArray(scope) && scope.length > 0) {
            await storageManager.saveScope(scope, pid);
            counts.scope += scope.length;
          }
        } catch (err) {
          console.error(`Failed to migrate scope items for ${pid}:`, err);
        }
      }

      // 3. Migrate Checklists
      const rawChecklist = readProjectScopedRaw(pid, 'nexus_security_checklist');
      if (rawChecklist) {
        try {
          const parsed = JSON.parse(rawChecklist);
          if (Array.isArray(parsed) && parsed.length > 0) {
            await storageManager.saveChecklists(parsed as SecurityChecklistItem[], pid);
            counts.checklists += parsed.length;
          }
        } catch (err) {
          console.error(`Failed to migrate checklists for ${pid}:`, err);
        }
      }

      // 4. Migrate Report Metadata & Findings
      const rawReport = readProjectScopedRaw(pid, 'nexus_security_report');
      if (rawReport) {
        try {
          const report = JSON.parse(rawReport) as Partial<VAPTReport>;
          if (report && report.title) {
            await storageManager.saveReportMeta({
              projectId: pid,
              id: report.id || `rep-${pid}`,
              title: report.title,
              clientName: report.clientName || 'Confidential Client',
              targetScope: report.targetScope || '',
              assessmentType: report.assessmentType || 'web',
              leadTester: report.leadTester || 'Senior Penetration Tester',
              startDate: report.startDate || '',
              endDate: report.endDate || '',
              executiveSummary: report.executiveSummary || '',
              methodology: report.methodology || '',
              status: report.status || 'draft',
              createdAt: report.createdAt || Date.now(),
              updatedAt: report.updatedAt || Date.now(),
            });
            counts.reports += 1;
          }
          if (report && Array.isArray(report.findings)) {
            for (const finding of report.findings as VulnerabilityFinding[]) {
              await storageManager.saveFinding({
                id: `${pid}::${finding.id || `migrated-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`}`,
                projectId: pid,
                title: finding.title || 'Untitled Finding',
                severity: finding.severity || 'medium',
                cweId: finding.cweId,
                owaspCategory: finding.owaspCategory,
                targetEndpoint: finding.targetEndpoint,
                file: finding.file,
                lineStart: finding.lineStart,
                lineEnd: finding.lineEnd,
                description: finding.description || '',
                remediation: finding.remediation || '',
                pocSteps: finding.pocSteps,
                references: finding.references,
                evidenceHashes: finding.evidenceHashes,
                patchDiff: finding.patchDiff,
                verificationStatus: finding.verificationStatus,
                sourceTool: finding.sourceTool,
                status: finding.status || 'open',
                cvss: finding.cvss,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              });
              counts.findings += 1;
            }
          }
        } catch (err) {
          console.error(`Failed to migrate report findings for ${pid}:`, err);
        }
      }
    }

    window.localStorage.setItem(MIGRATION_FLAG_KEY, 'true');
    return { migrated: true, counts };
  } catch (e) {
    console.error('Storage migration failed:', e);
    return { migrated: false, counts: {} };
  }
}
