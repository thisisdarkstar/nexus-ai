import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { eventBus } from '../../core/bus/EventBus';
import { useDebouncedProjectStorage } from '../../hooks/useDebouncedSync';
import React, { Suspense, lazy, useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  Globe,
  Copy,
  Check,
  Sparkles,
  Terminal,
  FileCode,
  Shield,
  ShieldAlert,
  Radar,
  Zap,
  Play,
  Trash2,
  FolderUp,
  RefreshCw,
  Target,
  Key,
  BookOpen,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { sanitizeHttpUrl } from '../../lib/security/urlSanitizer';
import { ingestionService } from '../../services/IngestionService';
import { useReconPipelineRunner } from '../../lib/sandbox/SandboxExecutionContext';
import type { ReconPipelineArtifact } from '../../lib/sandbox/useReconPipelineRunner';
import { selectPipelineLog } from '../../lib/sandbox/pipelineLogStore';
import { ScopeEvaluator } from '../../domain/assessment/ScopeEvaluator';
import { executionPolicyGuard } from '../../core/policy/ExecutionPolicyGuard';
import { correlationService } from '../../domain/intelligence/CorrelationService';
import { RECON_SCAN_MODES, type ReconScanModeId } from '../../lib/security/reconScanModes';
import {
  extractFromJavaScript,
  SAMPLE_JS_BUNDLE,
  type ExtractedSecret,
} from '../../lib/security/jsExtractor';
import {
  diffReconAssets,
  loadReconSnapshot,
  saveReconSnapshot,
  type ReconSnapshot,
} from '../../lib/security/reconDiffAndParams';
import type { ReconAsset, ScopeItem } from '../../types';
import styles from './ReconHub.module.css';

interface ReconHubProps {
  onSendToAI: (prompt: string) => void;
}

type ReconTab = 'surface_explorer' | 'js_secrets' | 'pipelines' | 'google_dorks' | 'github_secrets' | 'cloud_s3';

const RECON_TARGET_STORAGE_KEY = 'nexus_security_recon_target';
const RECON_ASSETS_STORAGE_KEY = 'nexus_security_recon_assets';
const SCOPE_STORAGE_KEY = 'nexus_security_scope';

function readStoredScopeItems(): ScopeItem[] {
  try {
    const saved = projectLocalStorage.getItem(SCOPE_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeScopeItems(existing: ScopeItem[], incoming: ScopeItem[]): ScopeItem[] {
  const merged = new Map<string, ScopeItem>();
  existing.forEach((item) => merged.set(item.target.toLowerCase(), item));
  incoming.forEach((item) => {
    const key = item.target.toLowerCase();
    merged.set(key, { ...merged.get(key), ...item });
  });
  return Array.from(merged.values());
}

import {
  SAMPLE_BOUNTY_ASSETS,
  buildReconPipelines,
  buildGoogleDorks,
  buildGithubDorks,
  buildCloudBuckets,
  type ReconPipelineStep,
} from '../../lib/security/reconPresets';

const ReconJsExtractorTab = lazy(() => import('./ReconJsExtractorTab'));
const ReconOsintTab = lazy(() => import('./ReconOsintTab'));

export { SAMPLE_BOUNTY_ASSETS };

export default function ReconHub({ onSendToAI }: ReconHubProps) {
  const [targetDomain, setTargetDomain] = useState(() => {
    return projectLocalStorage.getItem(RECON_TARGET_STORAGE_KEY) || '';
  });

  const [scopeItems, setScopeItems] = useState<ScopeItem[]>(readStoredScopeItems);
  const [reconSnapshot, setReconSnapshot] = useState<ReconSnapshot | null>(() =>
    loadReconSnapshot()
  );

  const [assets, setAssets] = useState<ReconAsset[]>(() => {
    try {
      const saved = projectLocalStorage.getItem(RECON_ASSETS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error(e);
    }
    return [];
  });

  useDebouncedProjectStorage(RECON_TARGET_STORAGE_KEY, targetDomain, 250);
  useDebouncedProjectStorage(RECON_ASSETS_STORAGE_KEY, assets, 250);

  // Keep the recon target picker synchronized with Scope Manager, including
  // targets added by ingestion, engagement imports, and project switches.
  useEffect(() => {
    let active = true;

    const hydrateScope = async () => {
      if (!active) return;
      setScopeItems(readStoredScopeItems());
      try {
        const stored = await storageManager.getScope(getActiveProjectId());
        if (active && stored.length > 0) {
          setScopeItems((prev) => mergeScopeItems(prev, stored));
        }
      } catch {
        // localStorage scope remains usable if IndexedDB is unavailable
      }
    };

    void hydrateScope();

    const unsubChanged = eventBus.subscribe('scope:changed', ({ items, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) setScopeItems(items);
    });
    const unsubProject = eventBus.subscribe('project:switched', () => {
      setReconSnapshot(loadReconSnapshot());
      void hydrateScope();
    });
    const unsubImported = eventBus.subscribe('engagement:imported', ({ projectId }) => {
      if (projectId === getActiveProjectId()) void hydrateScope();
    });

    return () => {
      active = false;
      unsubChanged();
      unsubProject();
      unsubImported();
    };
  }, []);

  // Listen for newly ingested recon assets from ArtifactIngestModal or other sources
  useEffect(() => {
    return eventBus.subscribe('workbench:add-recon-assets', (incoming) => {
      setAssets((prev) => {
        const map = new Map<string, ReconAsset>();
        prev.forEach((a) => map.set(a.url.toLowerCase(), a));
        incoming.forEach((a) => map.set(a.url.toLowerCase(), a));
        return Array.from(map.values());
      });
    });
  }, []);

  const [activeTab, setActiveTab] = useState<ReconTab>('surface_explorer');
  const [activeScanMode, setActiveScanMode] = useState<ReconScanModeId>('full_web');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Surface Explorer Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [riskFilter, setRiskFilter] = useState<string>('all');
  const [techFilter, setTechFilter] = useState<string>('all');
  const [expandedAdvisories, setExpandedAdvisories] = useState<Record<string, boolean>>({});

  const reconDiff = useMemo(
    () => diffReconAssets(reconSnapshot, assets),
    [reconSnapshot, assets]
  );

  const fileInputRef = useRef<HTMLInputElement>(null);

  const cleanDomain = useMemo(() => {
    return (
      targetDomain
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .replace(/^\*\./, '')
        .trim() || 'target.example'
    );
  }, [targetDomain]);

  const targetOptions = useMemo(() => {
    const options = [...scopeItems]
      .sort((a, b) => Number(b.inScope) - Number(a.inScope) || a.target.localeCompare(b.target))
      .map((item) => ({
        value: item.target,
        label: item.target,
        badge: item.inScope ? 'In-scope' : 'Out-of-scope',
        icon: <Target size={12} color={item.inScope ? '#10b981' : '#ef4444'} />,
      }));

    const current = targetDomain.trim();
    if (current && !options.some((option) => option.value.toLowerCase() === current.toLowerCase())) {
      options.unshift({
        value: targetDomain,
        label: targetDomain,
        badge: 'Custom',
        icon: <Globe size={12} color="#38bdf8" />,
      });
    }
    return options;
  }, [scopeItems, targetDomain]);

  const scopeStatus = useMemo(() => {
    if (!targetDomain.trim()) {
      return {
        state: 'none' as const,
        label: 'No target',
        reason: 'Select a target before running pipelines.',
      };
    }
    if (scopeItems.length === 0) {
      return {
        state: 'unscoped' as const,
        label: 'Unscoped',
        reason: 'No scope rules configured. Runs use your manually selected target.',
      };
    }
    const evaluation = ScopeEvaluator.isTargetInScope(targetDomain, scopeItems);
    return evaluation.inScope
      ? { state: 'in' as const, label: 'In scope', reason: evaluation.reason }
      : { state: 'out' as const, label: 'Out of scope', reason: evaluation.reason };
  }, [scopeItems, targetDomain]);

  // Extract all distinct technologies from discovered assets for dropdown
  const allTechnologies = useMemo(() => {
    const set = new Set<string>();
    assets.forEach((a) => {
      (a.technologies || []).forEach((t) => set.add(t));
      if (a.webserver) set.add(a.webserver);
    });
    return Array.from(set).sort();
  }, [assets]);

  // Filtered Assets
  const filteredAssets = useMemo(() => {
    return assets.filter((asset) => {
      // 1. Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesUrl = asset.url.toLowerCase().includes(q);
        const matchesTitle = (asset.title || '').toLowerCase().includes(q);
        const matchesHost = asset.host.toLowerCase().includes(q);
        const matchesTech = (asset.technologies || []).some((t) => t.toLowerCase().includes(q));
        if (!matchesUrl && !matchesTitle && !matchesHost && !matchesTech) return false;
      }

      // 2. Status Code Filter
      if (statusFilter !== 'all') {
        const code = asset.statusCode || 200;
        if (statusFilter === '200' && code !== 200) return false;
        if (statusFilter === '3xx' && (code < 300 || code >= 400)) return false;
        if (statusFilter === '4xx' && (code < 400 || code >= 500)) return false;
        if (statusFilter === '5xx' && code < 500) return false;
      }

      // 3. Risk / Anomaly Filter
      if (riskFilter !== 'all') {
        if (riskFilter === 'high_interest') {
          if (!asset.highInterestFlags || asset.highInterestFlags.length === 0) return false;
        } else if (riskFilter === 'critical') {
          if (asset.riskScore !== 'critical') return false;
        } else if (riskFilter === 'ssrf') {
          if (!asset.highInterestFlags?.some((f) => f.includes('SSRF'))) return false;
        } else if (riskFilter === 'idor') {
          if (!asset.highInterestFlags?.some((f) => f.includes('IDOR'))) return false;
        }
      }

      // 4. Tech Filter
      if (techFilter !== 'all') {
        const hasTech =
          (asset.technologies || []).includes(techFilter) || asset.webserver === techFilter;
        if (!hasTech) return false;
      }

      return true;
    });
  }, [assets, searchQuery, statusFilter, riskFilter, techFilter]);

  // Metrics
  const metrics = useMemo(() => {
    const total = assets.length;
    const criticalHigh = assets.filter((a) => a.riskScore === 'critical' || a.riskScore === 'high').length;
    const anomalies = assets.filter((a) => (a.highInterestFlags || []).length > 0).length;
    const live200 = assets.filter((a) => a.statusCode === 200).length;
    return { total, criticalHigh, anomalies, live200 };
  }, [assets]);

  // 1-Click Action: Replay in HTTP Studio
  const handleReplayInHttp = (asset: ReconAsset) => {
    try {
      const urlObj = new URL(asset.url);
      const rawReq = `GET ${urlObj.pathname || '/'}${urlObj.search || ''} HTTP/1.1\nHost: ${asset.host}\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Bodkin/2.0\nAccept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\nAccept-Language: en-US,en;q=0.5\nConnection: close\n\n`;
      workbenchBridge.loadHttp(rawReq);
    } catch {
      workbenchBridge.loadHttp(`GET / HTTP/1.1\nHost: ${asset.host}\n\n`);
    }
  };

  // 1-Click Action: Add to Scope
  const handleAddToScope = (asset: ReconAsset) => {
    const scopeItem: ScopeItem = {
      id: `scope-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      target: asset.url,
      type: 'domain',
      inScope: true,
      techStack: asset.technologies || [asset.webserver || 'Web'],
      notes: `Recon finding: [${asset.statusCode ?? 'unverified'}] ${asset.title || asset.host}`,
      status: 'untested',
    };
    workbenchBridge.addScopeItems([scopeItem]);
    setNotice(`Added ${asset.host} to scope. Pipelines can now target it.`);
  };

  // 1-Click Action: Add all filtered to scope
  const handleAddAllFilteredToScope = () => {
    if (filteredAssets.length === 0) return;
    const scopeItems: ScopeItem[] = filteredAssets.map((asset, idx) => ({
      id: `scope-bulk-${idx}-${Date.now()}`,
      target: asset.url,
      type: 'domain',
      inScope: true,
      techStack: asset.technologies || ['Web'],
      notes: `Bulk Recon Ingestion: [${asset.statusCode ?? 'unverified'}] ${asset.title || asset.host}`,
      status: 'untested',
    }));
    workbenchBridge.addScopeItems(scopeItems);
    setNotice(
      `Added ${scopeItems.length} asset${scopeItems.length === 1 ? '' : 's'} to scope.`
    );
  };

  // 1-Click Action: Build Nuclei Template
  const handleCreateNuclei = (asset: ReconAsset) => {
    let parsedPath = '{{BaseURL}}/';
    try {
      const u = new URL(asset.url);
      parsedPath = `{{BaseURL}}${u.pathname || '/'}${u.search || ''}`;
    } catch {
      // fallback
    }

    const hostSlug = asset.host.replace(/[^a-z0-9]/gi, '-').toLowerCase();
    const flagsString = (asset.highInterestFlags || []).join(', ');

    let matcherWords = '"root:", "admin", "password", "token"';
    if (flagsString.includes('Spring')) {
      matcherWords = '"spring.application.name", "server.port", "JAVA_HOME"';
    } else if (flagsString.includes('Swagger')) {
      matcherWords = '"swagger", "openapi", "paths"';
    } else if (flagsString.includes('GraphQL')) {
      matcherWords = '"__schema", "queryType", "mutationType"';
    } else if (flagsString.includes('Config')) {
      matcherWords = '"DB_PASSWORD", "AWS_ACCESS_KEY_ID", "SECRET_KEY"';
    } else if (flagsString.includes('SSRF')) {
      matcherWords = '"ami-id", "instance-id", "metadata"';
    }

    workbenchBridge.loadNuclei({
      templateId: `${hostSlug}-check`,
      name: `${asset.title || asset.host} - Vulnerability Verification`,
      path: parsedPath,
      severity: asset.riskScore || 'high',
      tags: ['bounty', 'recon', ...(asset.technologies || []).map((t) => t.toLowerCase().replace(/\s+/g, '-'))].join(','),
      description: `Automated vulnerability verification template for ${asset.url}. Flagged anomalies: ${flagsString || 'Recon finding'}.`,
      matcherWords,
    });
  };

  // 1-Click Action: Ask AI for tailored Attack Vector
  const handleAIAttackPlan = (asset: ReconAsset) => {
    const prompt = `Analyze target asset **${asset.url}** in our active penetration test:
- **Host / IP**: \`${asset.host}\` (Port: ${asset.port || 443})
- **Status Code**: \`${asset.statusCode || 200}\`
- **Page Title**: "${asset.title || 'N/A'}"
- **Tech Stack**: \`${(asset.technologies || []).join(', ') || asset.webserver || 'Web'}\`
- **Flagged Anomalies**: \`${(asset.highInterestFlags || []).join(', ') || 'General Target'}\`
- **Risk Classification**: ${asset.riskScore?.toUpperCase() || 'INFO'}

Please formulate an aggressive bug bounty testing plan for this endpoint:
1. Explain how to test for the flagged anomalies (e.g. bypass tricks, token extraction, or SSRF payloads).
2. Provide exact \`curl\` commands with appropriate headers to verify vulnerability.
3. Suggest 3 specific fuzzing wordlists and payload patterns for this technology.`;
    onSendToAI(prompt);
  };

  // Ingest Recon File (httpx JSON, text, subdomains, endpoints)
  const handleFileProcess = (file: File) => {
    const reader = new FileReader();
    reader.onload = async (e) => {
      const text = e.target?.result as string;
      if (text) {
        try {
          const result = await ingestionService.ingestFile(text, file.name);
          if (result.reconAssets && result.reconAssets.length > 0) {
            setAssets((prev) => {
              const map = new Map<string, ReconAsset>();
              prev.forEach((a) => map.set(a.url.toLowerCase(), a));
              result.reconAssets!.forEach((a) => map.set(a.url.toLowerCase(), a));
              return Array.from(map.values());
            });
            if (result.scopeItems.length > 0) {
              workbenchBridge.addScopeItems(result.scopeItems);
            }
            setNotice(
              `Imported ${result.reconAssets.length} recon asset${
                result.reconAssets.length === 1 ? '' : 's'
              } from ${file.name}.`
            );
          }
        } catch (err) {
          console.error('Ingestion failed in ReconHub:', err);
          setNotice(`Could not import ${file.name}. Check that it is a valid recon export.`);
        }
      }
    };
    reader.readAsText(file);
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  // JS Secret & Endpoint Extractor State
  const [jsInput, setJsInput] = useState<string>('');
  const jsFileInputRef = useRef<HTMLInputElement>(null);
  const [jsFilter, setJsFilter] = useState<'all' | 'secrets' | 'endpoints'>('all');

  const jsResult = useMemo(() => {
    return extractFromJavaScript(jsInput, cleanDomain);
  }, [jsInput, cleanDomain]);

  const handleAddJsEndpointsToAttackSurface = () => {
    const newAssets: ReconAsset[] = jsResult.endpoints.map((ep, idx) => ({
      id: `js-asset-${idx}-${Date.now()}`,
      url: ep.url,
      host: cleanDomain,
      port: 443,
      protocol: 'https',
      statusCode: 200,
      title: `JS Route: ${ep.path}`,
      webserver: 'Discovered in JS Bundle',
      technologies: ['JavaScript Bundle'],
      riskScore: ep.riskScore,
      highInterestFlags: ep.flags,
      source: 'js_extract',
      createdAt: Date.now(),
    }));

    setAssets((prev) => {
      const map = new Map<string, ReconAsset>();
      prev.forEach((a) => map.set(a.url.toLowerCase(), a));
      newAssets.forEach((a) => map.set(a.url.toLowerCase(), a));
      return Array.from(map.values());
    });
    setActiveTab('surface_explorer');
  };

  const handleCreateSecretFinding = (secret: ExtractedSecret) => {
    workbenchBridge.addFinding({
      id: `finding-sec-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      title: `Hardcoded Credential Exposure: ${secret.name}`,
      severity: secret.severity,
      cweId: secret.cwe || 'CWE-798',
      targetEndpoint: `${cleanDomain} (Bundle Line ${secret.line})`,
      description: `${secret.description}\n\n**Discovered Secret Preview**: \`${secret.preview}\`\n**Full Leaked Token**: \`${secret.value}\``,
      remediation:
        'Immediately revoke the leaked token or API key, rotate credentials, and purge secrets from client-side bundles using environment variables or a secrets manager.',
    });
    workbenchBridge.switchTab('reports');
  };

  const handleAISecretPoC = (secret: ExtractedSecret) => {
    const prompt = `During JavaScript bundle analysis of **${cleanDomain}**, I discovered an exposed credential:
- **Secret Type**: \`${secret.name}\` (${secret.type})
- **Severity**: ${secret.severity.toUpperCase()}
- **CWE**: ${secret.cwe}
- **Value**: \`${secret.value}\`
- **Location**: Line ${secret.line}

Please provide:
1. Safe steps to verify if this token is active without causing damage (e.g. AWS \`sts get-caller-identity\`, Stripe \`GET /v1/charges\`, or Slack API auth test).
2. Bug bounty impact statement explaining the risk for HackerOne / Bugcrowd submission.
3. Strict remediation advice for client-side bundle stripping.`;
    onSendToAI(prompt);
  };

  const handleJsFileProcess = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      if (text) {
        setJsInput(text);
      }
    };
    reader.readAsText(file);
  };

  const pipelineRunner = useReconPipelineRunner();
  const handleRunPipeline = (pipeline: ReconPipelineStep) => {
    void pipelineRunner.run(pipeline.id, pipeline.name, pipeline.command, targetDomain, scopeItems);
  };

  const handleViewPipelineLog = (pipelineId: string) => {
    selectPipelineLog(pipelineId);
    workbenchBridge.openTerminal();
  };

  const handleOpenShell = () => {
    workbenchBridge.openTerminal();
  };

  // Push hostnames/URLs from a completed pipeline's output file into the
  // Attack Surface, so recon results flow into the rest of the workbench.
  const handleImportArtifact = (artifact: ReconPipelineArtifact) => {
    const hostLinePattern =
      /^(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:\/\S*)?$/i;
    const lines = artifact.preview
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const imported: ReconAsset[] = [];
    const seen = new Set<string>();
    const now = Date.now();

    for (const line of lines) {
      if (imported.length >= 500) break;
      if (!hostLinePattern.test(line)) continue;
      const isUrl = /^https?:\/\//i.test(line);
      const candidate = isUrl ? line : `https://${line}`;
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const key = parsed.href.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      imported.push({
        id: `pipeline-asset-${now}-${imported.length}`,
        url: parsed.href,
        host: parsed.hostname,
        port: parsed.port
          ? Number(parsed.port)
          : parsed.protocol === 'https:'
            ? 443
            : 80,
        protocol: parsed.protocol === 'https:' ? 'https' : 'http',
        source: isUrl ? 'endpoints' : 'subdomains',
        riskScore: 'info',
        createdAt: now,
      });
    }

    if (imported.length === 0) {
      setNotice(`No hostnames or URLs found in ${artifact.path}.`);
      return;
    }

    setAssets((prev) => {
      const map = new Map<string, ReconAsset>();
      prev.forEach((asset) => map.set(asset.url.toLowerCase(), asset));
      imported.forEach((asset) => map.set(asset.url.toLowerCase(), asset));
      return Array.from(map.values());
    });
    setActiveTab('surface_explorer');
    const fileName = artifact.path.split(/[\\/]/).pop() || artifact.path;
    setNotice(
      `Added ${imported.length} result${imported.length === 1 ? '' : 's'} from ${fileName} to the attack surface.`
    );
  };

  const pipelines = useMemo(() => buildReconPipelines(cleanDomain), [cleanDomain]);
  const googleDorks = useMemo(() => buildGoogleDorks(cleanDomain), [cleanDomain]);
  const githubDorks = useMemo(() => buildGithubDorks(cleanDomain), [cleanDomain]);
  const cloudBuckets = useMemo(() => buildCloudBuckets(cleanDomain), [cleanDomain]);

  return (
    <div className={styles.reconContainer}>
      {/* Target Domain Input Bar */}
      <div className={styles.targetCard}>
        <div className={styles.targetLabelGroup}>
          <Globe size={16} color="var(--accent-color)" />
          <span className={styles.targetLabel}>Target</span>
        </div>
        {scopeItems.length > 0 ? (
          <CustomSelect
            value={targetDomain}
            onChange={setTargetDomain}
            options={targetOptions}
            placeholder="Select a scope target"
            ariaLabel="Active target domain"
            className={styles.targetSelect}
            triggerClassName={styles.targetSelectTrigger}
          />
        ) : (
          <input
            className={styles.targetInput}
            value={targetDomain}
            onChange={(e) => setTargetDomain(e.target.value)}
            placeholder="example.com"
            title="Add targets in Scope Manager to select them here"
          />
        )}
        <span
          className={`${styles.scopeBadge} ${styles[`scope_${scopeStatus.state}`]}`}
          title={scopeStatus.reason}
        >
          {scopeStatus.state === 'in' ? (
            <ShieldCheck size={11} />
          ) : scopeStatus.state === 'out' || scopeStatus.state === 'none' ? (
            <ShieldAlert size={11} />
          ) : (
            <Shield size={11} />
          )}
          {scopeStatus.label}
        </span>
        <button
          className={styles.btn}
          onClick={() => workbenchBridge.switchTab('scope')}
          title="Open Scope Manager to add or edit targets"
        >
          <Target size={12} color="#38bdf8" /> Manage Scope
        </button>
        <button
          className={`${styles.btn} ${styles.btnPrimary}`}
          onClick={() => {
            const prompt = `I am conducting an authorized penetration test on target: **${cleanDomain}**.
Generate an in-depth, executable **OSINT & Reconnaissance Runbook** tailored specifically for this domain. Do NOT give a vague overview — provide concrete copy-pasteable \`bash\` blocks, tables, and expected deliverables:

1. **Passive Subdomain & Asset Discovery**: Exact \`bash\` commands (\`subfinder\`, certificate transparency, sorting/deduping, \`httpx -status-code -title -tech-detect -json\`) saving results into clean workspace files.
2. **Subdomain Takeover & DNS Checks**: Exact DNS/CNAME inspection commands and verification workflow (non-invasive evidence only — never claim abandoned resources without permission).
3. **High-Yield OSINT Dorks Table**: Specific, ready-to-paste queries for GitHub, Shodan, Censys, and Google targeting exposed docs, APIs, staging hosts, and misconfigurations.
4. **JavaScript, API & Hidden Endpoint Strategy**: Practical steps to pull live JS bundles, extract routes/auth flows/feature flags, and map high-value endpoints.
5. **Cloud Asset Discovery**: Safe passive checks and naming permutations for public storage buckets / CDN origins.
6. **Execution Order & Prioritization Table**: Ranked P0/P1/P2 workflow, deliverable format, and scope/rate-limit hygiene reminder.`;
            onSendToAI(prompt);
          }}
        >
          <Sparkles size={13} /> AI Recon Plan
        </button>
      </div>

      {scopeStatus.state === 'out' && (
        <div className={styles.scopeWarning} role="status">
          <ShieldAlert size={13} />
          <span>
            {scopeStatus.reason} Pipeline runs against this target will be blocked until it is
            added to scope.
          </span>
        </div>
      )}

      {notice && (
        <div className={styles.noticeBar} role="status">
          <Check size={13} />
          <span>{notice}</span>
        </div>
      )}

      {/* Scan Mode Presets (Sn1per-inspired noise & workflow profiles) */}
      <div
        data-testid="recon-scan-modes-strip"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.35rem',
          flexWrap: 'wrap',
          padding: '0.35rem 0.6rem',
          borderRadius: '7px',
          background: 'rgba(15, 23, 42, 0.5)',
          border: '1px solid rgba(148, 163, 184, 0.16)',
          fontSize: '0.7rem',
        }}
      >
        <span style={{ fontWeight: 700, color: '#94a3b8', marginRight: '0.2rem' }}>Mode:</span>
        {RECON_SCAN_MODES.map((mode) => {
          const active = activeScanMode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              className={styles.btn}
              style={{
                fontSize: '0.69rem',
                padding: '2px 8px',
                borderColor: active ? 'rgba(16, 185, 129, 0.55)' : undefined,
                background: active ? 'rgba(16, 185, 129, 0.16)' : undefined,
                color: active ? '#6ee7b7' : undefined,
              }}
              onClick={() => {
                setActiveScanMode(mode.id);
                executionPolicyGuard.updateConfig({
                  maxRequestsPerSecondPerDomain: mode.maxRequestsPerSecond,
                  maxSessionRequestBudget: mode.maxSessionBudget,
                });
                setActiveTab(mode.targetTab);
                setNotice(
                  `Mode "${mode.label}" active — ${mode.maxRequestsPerSecond} req/s cap, ${mode.maxSessionBudget} session budget.`
                );
              }}
              title={`${mode.description} (${mode.maxRequestsPerSecond} req/s, budget ${mode.maxSessionBudget})`}
            >
              {mode.label}
            </button>
          );
        })}
      </div>

      {/* Sub Tabs Bar */}
      <div className={styles.topBar}>
        <div className={styles.tabGroup}>
          <button
            className={`${styles.subTab} ${activeTab === 'surface_explorer' ? styles.active : ''}`}
            onClick={() => setActiveTab('surface_explorer')}
          >
            <Radar size={12} /> Live Attack Surface ({assets.length})
          </button>
          <button
            className={`${styles.subTab} ${activeTab === 'js_secrets' ? styles.active : ''}`}
            onClick={() => setActiveTab('js_secrets')}
          >
            <Key size={12} /> JS Secret Extractor {jsResult.secrets.length > 0 && `(${jsResult.secrets.length})`}
          </button>
          <button
            className={`${styles.subTab} ${activeTab === 'pipelines' ? styles.active : ''}`}
            onClick={() => setActiveTab('pipelines')}
          >
            <Terminal size={12} /> CLI Pipelines
          </button>
          <button
            className={`${styles.subTab} ${activeTab === 'google_dorks' ? styles.active : ''}`}
            onClick={() => setActiveTab('google_dorks')}
          >
            <Search size={12} /> Google Dorks
          </button>
          <button
            className={`${styles.subTab} ${activeTab === 'github_secrets' ? styles.active : ''}`}
            onClick={() => setActiveTab('github_secrets')}
          >
            <FileCode size={12} /> GitHub Secrets
          </button>
          <button
            className={`${styles.subTab} ${activeTab === 'cloud_s3' ? styles.active : ''}`}
            onClick={() => setActiveTab('cloud_s3')}
          >
            <Shield size={12} /> Cloud Buckets
          </button>
        </div>

        {activeTab === 'surface_explorer' && (
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
            <input
              type="file"
              ref={fileInputRef}
              style={{ display: 'none' }}
              accept=".json,.jsonl,.txt"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleFileProcess(e.target.files[0]);
                }
              }}
            />
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => fileInputRef.current?.click()}
              title="Ingest Httpx JSON, subdomains.txt, or endpoints.txt"
            >
              <FolderUp size={12} /> Ingest Recon File
            </button>
            <button
              className={styles.btn}
              onClick={() => {
                const snap = saveReconSnapshot(assets);
                setReconSnapshot(snap);
                setNotice(`Saved recon baseline snapshot (${snap.assets.length} asset(s)). Future scans will diff against this baseline.`);
              }}
              disabled={assets.length === 0}
              title="Snapshot current attack surface to detect new assets, status flips, and new tech on future scans"
            >
              <ShieldCheck size={12} /> Snapshot Baseline
            </button>
            <button
              className={styles.btn}
              onClick={() => setAssets(SAMPLE_BOUNTY_ASSETS)}
              title="Reset to sample enterprise bug bounty dataset"
            >
              <RefreshCw size={12} /> Sample Data
            </button>
            {assets.length > 0 && (
              <button
                className={styles.btn}
                onClick={() => setAssets([])}
                title="Clear all recon assets"
                style={{ color: '#ef4444' }}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        )}

        {activeTab === 'js_secrets' && (
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
            <input
              type="file"
              ref={jsFileInputRef}
              style={{ display: 'none' }}
              accept=".js,.txt,.json"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleJsFileProcess(e.target.files[0]);
                }
              }}
            />
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => jsFileInputRef.current?.click()}
              title="Upload any JavaScript bundle (.js) to extract secrets and endpoints"
            >
              <FolderUp size={12} /> Ingest .JS Bundle
            </button>
            <button
              className={styles.btn}
              onClick={() => setJsInput(SAMPLE_JS_BUNDLE)}
              title="Reset to sample React/Webpack minified bundle"
            >
              <RefreshCw size={12} /> Sample Bundle
            </button>
            {jsResult.endpoints.length > 0 && (
              <button
                className={styles.btn}
                onClick={handleAddJsEndpointsToAttackSurface}
                title="Add all discovered routes into the Live Attack Surface"
                style={{ color: '#10b981', borderColor: 'rgba(16,185,129,0.3)' }}
              >
                <Target size={12} /> Export ({jsResult.endpoints.length}) to Surface
              </button>
            )}
          </div>
        )}
      </div>

      {/* Surface Explorer View */}
      {activeTab === 'surface_explorer' && (
        <>
          {reconDiff &&
            (reconDiff.newUrls.length > 0 ||
              reconDiff.statusFlipped.length > 0 ||
              reconDiff.newTechByUrl.length > 0) && (
              <div
                data-testid="recon-diff-banner"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                  padding: '0.45rem 0.7rem',
                  borderRadius: '7px',
                  background: 'rgba(16, 185, 129, 0.09)',
                  border: '1px solid rgba(16, 185, 129, 0.32)',
                  fontSize: '0.73rem',
                  color: '#a7f3d0',
                }}
              >
                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong>Changes since snapshot:</strong>
                  {reconDiff.newUrls.length > 0 && (
                    <span>+{reconDiff.newUrls.length} new asset(s)</span>
                  )}
                  {reconDiff.statusFlipped.length > 0 && (
                    <span>
                      {reconDiff.statusFlipped.length} status flip(s) (e.g.{' '}
                      {reconDiff.statusFlipped[0].from ?? '?'}→{reconDiff.statusFlipped[0].to})
                    </span>
                  )}
                  {reconDiff.newTechByUrl.length > 0 && (
                    <span>{reconDiff.newTechByUrl.length} asset(s) with new tech</span>
                  )}
                </div>
                <button
                  type="button"
                  className={styles.btn}
                  style={{ padding: '2px 7px', fontSize: '0.68rem' }}
                  onClick={() => setReconSnapshot(saveReconSnapshot(assets))}
                >
                  Update Baseline
                </button>
              </div>
            )}
          {/* Key Metric Tiles */}
          <div className={styles.metricsStrip}>
            <div className={styles.metricCard}>
              <div className={styles.metricInfo}>
                <span className={styles.metricLabel}>Total Assets</span>
                <span className={styles.metricValue}>{metrics.total}</span>
              </div>
              <Globe size={18} color="#38bdf8" />
            </div>

            <div className={styles.metricCard}>
              <div className={styles.metricInfo}>
                <span className={styles.metricLabel}>High Interest</span>
                <span className={styles.metricValue} style={{ color: '#ef4444' }}>
                  {metrics.criticalHigh}
                </span>
              </div>
              <ShieldAlert size={18} color="#ef4444" />
            </div>

            <div className={styles.metricCard}>
              <div className={styles.metricInfo}>
                <span className={styles.metricLabel}>Bounty Anomalies</span>
                <span className={styles.metricValue} style={{ color: '#f59e0b' }}>
                  {metrics.anomalies}
                </span>
              </div>
              <Zap size={18} color="#f59e0b" />
            </div>

            <div className={styles.metricCard}>
              <div className={styles.metricInfo}>
                <span className={styles.metricLabel}>Live 200 OK</span>
                <span className={styles.metricValue} style={{ color: '#10b981' }}>
                  {metrics.live200}
                </span>
              </div>
              <Check size={18} color="#10b981" />
            </div>
          </div>

          {/* Filtering & Search Bar */}
          <div className={styles.explorerControls}>
            <div className={styles.filterGroup}>
              <input
                className={styles.searchInput}
                placeholder="Filter by URL, path, title, or server..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />

              {/* Status Code Filter */}
              <CustomSelect
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: 'all', label: 'All Statuses' },
                  { value: '200', label: '200 OK' },
                  { value: '3xx', label: '3xx Redirect' },
                  { value: '4xx', label: '4xx Client / Auth' },
                  { value: '5xx', label: '5xx Server Error' },
                ]}
                style={{ minWidth: '125px' }}
              />

              {/* Risk / Anomaly Filter */}
              <CustomSelect
                value={riskFilter}
                onChange={setRiskFilter}
                options={[
                  { value: 'all', label: 'All Risks' },
                  { value: 'high_interest', label: '🎯 High Interest Only' },
                  { value: 'critical', label: '🔴 Critical Only' },
                  { value: 'ssrf', label: '⚡ SSRF Candidates' },
                  { value: 'idor', label: '🔑 IDOR Candidates' },
                ]}
                style={{ minWidth: '155px' }}
              />

              {/* Tech Filter */}
              <CustomSelect
                value={techFilter}
                onChange={setTechFilter}
                options={[
                  { value: 'all', label: 'All Technologies' },
                  ...allTechnologies.map((t) => ({ value: t, label: t })),
                ]}
                style={{ minWidth: '145px' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
              <button
                className={styles.btn}
                onClick={handleAddAllFilteredToScope}
                disabled={filteredAssets.length === 0}
                title="Send all filtered assets to ScopeManager"
              >
                <Target size={12} color="#38bdf8" /> Add ({filteredAssets.length}) to Scope
              </button>
            </div>
          </div>

          {/* Asset List */}
          {filteredAssets.length === 0 ? (
            <div className={styles.emptyState}>
              <Radar size={32} color="#64748b" />
              <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>No recon assets found</span>
              <span style={{ fontSize: '0.78rem' }}>
                Adjust your filters, ingest a new recon file (httpx, subdomains, endpoints), or reset to sample data.
              </span>
              <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => setAssets(SAMPLE_BOUNTY_ASSETS)}>
                Load Sample Bug Bounty Data
              </button>
            </div>
          ) : (
            <div className={styles.assetList}>
              {filteredAssets.map((asset) => {
                const code = asset.statusCode;
                const statusClass =
                  code === undefined
                    ? styles.statusUnknown
                    : code >= 200 && code < 300
                      ? styles.status2xx
                      : code >= 300 && code < 400
                        ? styles.status3xx
                        : code >= 400 && code < 500
                          ? styles.status4xx
                          : styles.status5xx;

                const riskClass =
                  asset.riskScore === 'critical'
                    ? styles.assetCardCritical
                    : asset.riskScore === 'high'
                      ? styles.assetCardHigh
                      : asset.riskScore === 'medium'
                        ? styles.assetCardMedium
                        : asset.riskScore === 'low'
                          ? styles.assetCardLow
                          : styles.assetCardInfo;

                const riskBadgeClass =
                  asset.riskScore === 'critical'
                    ? styles.riskCritical
                    : asset.riskScore === 'high'
                      ? styles.riskHigh
                      : asset.riskScore === 'medium'
                        ? styles.riskMedium
                        : asset.riskScore === 'low'
                          ? styles.riskLow
                          : styles.riskInfo;

                return (
                  <div key={asset.id} className={`${styles.assetCard} ${riskClass}`}>
                    <div className={styles.assetHeader}>
                      <div className={styles.assetTitleRow}>
                        <span
                          className={`${styles.statusBadge} ${statusClass}`}
                          title={
                            code === undefined
                              ? 'No HTTP status yet (imported from recon output)'
                              : `HTTP ${code}`
                          }
                        >
                          {code ?? '—'}
                        </span>
                        {asset.riskScore && (
                          <span className={`${styles.riskBadge} ${riskBadgeClass}`}>
                            {asset.riskScore}
                          </span>
                        )}
                        <span className={styles.assetTitle} title={asset.title || asset.host}>
                          {asset.title || asset.host}
                        </span>
                      </div>

                      <div className={styles.metaInfo}>
                        {asset.webserver && <span>Server: {asset.webserver}</span>}
                        {asset.contentLength !== undefined && <span>{asset.contentLength} bytes</span>}
                      </div>
                    </div>

                    <div className={styles.assetUrlRow}>
                      {(() => {
                        const safeAssetUrl = sanitizeHttpUrl(asset.url);
                        return safeAssetUrl ? (
                          <a
                            href={safeAssetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.assetUrlLink}
                            title="Open asset in browser"
                          >
                            {asset.url}
                          </a>
                        ) : (
                          <span
                            className={styles.assetUrlLink}
                            title="Non-HTTP(S) or invalid URL blocked from external linking"
                            style={{ cursor: 'default', textDecoration: 'none', opacity: 0.75 }}
                          >
                            {asset.url}
                          </span>
                        );
                      })()}
                      <button
                        className={styles.btn}
                        style={{ padding: '0.15rem 0.4rem', fontSize: '0.68rem' }}
                        onClick={() => handleCopy(asset.id, asset.url)}
                        title="Copy target URL"
                      >
                        {copiedId === asset.id ? <Check size={11} color="#10b981" /> : <Copy size={11} />}
                      </button>
                    </div>

                    {/* Flags / Anomalies */}
                    {asset.highInterestFlags && asset.highInterestFlags.length > 0 && (
                      <div className={styles.flagsRow}>
                        {asset.highInterestFlags.map((flag, idx) => (
                          <span
                            key={idx}
                            className={`${styles.flagBadge} ${
                              flag.includes('IDOR') ? styles.flagBadgeMedium : ''
                            }`}
                          >
                            <Zap size={10} /> {flag}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Technologies */}
                    {asset.technologies && asset.technologies.length > 0 && (
                      <div className={styles.techRow}>
                        {asset.technologies.map((t, idx) => (
                          <span key={idx} className={styles.techPill}>
                            {t}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Security Intelligence Advisory Correlation */}
                    {(() => {
                      const observations = correlationService.correlateAsset(asset);
                      if (observations.length === 0) return null;
                      const isExpanded = !!expandedAdvisories[asset.id];

                      return (
                        <div className={styles.advisoryContainer}>
                          <button
                            className={styles.advisoryTrigger}
                            onClick={() =>
                              setExpandedAdvisories((prev) => ({
                                ...prev,
                                [asset.id]: !prev[asset.id],
                              }))
                            }
                            title="View correlated CWE advisory, defensive checks, and remediation guidance"
                          >
                            <BookOpen size={11} />
                            <span>
                              Advisory: {observations[0].advisory.title} ({observations[0].advisory.cweId})
                            </span>
                            <span
                              className={`${styles.confidenceBadge} ${
                                observations[0].confidence === 'confirmed'
                                  ? styles.confidenceConfirmed
                                  : observations[0].confidence === 'high_confidence'
                                    ? styles.confidenceHigh
                                    : styles.confidenceTentative
                              }`}
                            >
                              {observations[0].confidence}
                            </span>
                            {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          </button>

                          {isExpanded && (
                            <div className={styles.advisoryBox}>
                              <div className={styles.advisoryHeader}>
                                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                  <Shield size={12} color="#10b981" />
                                  <span style={{ fontWeight: 600, color: '#f8fafc' }}>
                                    {observations[0].advisory.owaspCategory}
                                  </span>
                                </div>
                                <button
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                                  onClick={() => {
                                    const obs = observations[0];
                                    workbenchBridge.addFinding({
                                      id: `f-adv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                                      title: `${obs.advisory.title} (${asset.host})`,
                                      severity: obs.advisory.severity,
                                      cweId: obs.advisory.cweId,
                                      owaspCategory: obs.advisory.owaspCategory,
                                      targetEndpoint: asset.url,
                                      description: `${obs.advisory.description}\n\n**Discovered Evidence**: ${obs.evidenceText}\n**Confidence Score**: ${obs.confidence.toUpperCase()}`,
                                      remediation: obs.remediation,
                                    });
                                    workbenchBridge.switchTab('reports');
                                  }}
                                  title="Add correlated advisory as a formal finding in ReportStudio"
                                >
                                  <Shield size={10} /> File in Report
                                </button>
                              </div>

                              <div style={{ color: '#cbd5e1', lineHeight: 1.45 }}>
                                {observations[0].advisory.description}
                              </div>

                              <div>
                                <div className={styles.advisorySectionTitle}>Defensive Verification Procedure</div>
                                <div style={{ color: '#94a3b8', fontStyle: 'italic' }}>
                                  {observations[0].suggestedCheck}
                                </div>
                              </div>

                              <div>
                                <div className={styles.advisorySectionTitle}>Remediation Pattern</div>
                                <div
                                  style={{
                                    fontFamily: 'JetBrains Mono, monospace',
                                    color: '#38bdf8',
                                    background: 'rgba(255,255,255,0.03)',
                                    padding: '0.35rem 0.5rem',
                                    borderRadius: '4px',
                                  }}
                                >
                                  {observations[0].remediation}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Action Toolbar */}
                    <div className={styles.assetActions}>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <button
                          className={`${styles.btn} ${styles.btnPrimary}`}
                          onClick={() => handleReplayInHttp(asset)}
                          title="Send to HTTP Studio for live request crafting & replay"
                        >
                          <Play size={11} fill="currentColor" /> Replay in HTTP Studio
                        </button>
                        <button
                          className={styles.btn}
                          onClick={() => handleAddToScope(asset)}
                          title="Add target asset to Scope Manager"
                        >
                          <Target size={11} color="#38bdf8" /> Add to Scope
                        </button>
                        <button
                          className={styles.btn}
                          onClick={() => handleCreateNuclei(asset)}
                          title="Create or test with Nuclei v3 templates"
                        >
                          <Shield size={11} color="#a78bfa" /> Nuclei Template
                        </button>
                      </div>

                      <button
                        className={styles.btn}
                        style={{ color: '#10b981', borderColor: 'rgba(16,185,129,0.3)' }}
                        onClick={() => handleAIAttackPlan(asset)}
                        title="Ask AI to formulate tailored attack vectors and PoC commands"
                      >
                        <Sparkles size={11} /> AI Attack Plan
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* JS Secret & Endpoint Extractor View */}
      {activeTab === 'js_secrets' && (
        <Suspense fallback={null}>
          <ReconJsExtractorTab
            cleanDomain={cleanDomain}
            jsInput={jsInput}
            setJsInput={setJsInput}
            jsFilter={jsFilter}
            setJsFilter={setJsFilter}
            jsResult={jsResult}
            copiedId={copiedId}
            onCopy={handleCopy}
            onAddEndpointsToSurface={handleAddJsEndpointsToAttackSurface}
            onCreateSecretFinding={handleCreateSecretFinding}
            onAISecretPoC={handleAISecretPoC}
          />
        </Suspense>
      )}

      {/* Grid Content for Other Tabs */}
      {activeTab !== 'surface_explorer' && activeTab !== 'js_secrets' && (
        <Suspense fallback={null}>
          <ReconOsintTab
            activeTab={activeTab}
            pipelines={pipelines}
            googleDorks={googleDorks}
            githubDorks={githubDorks}
            cloudBuckets={cloudBuckets}
            copiedId={copiedId}
            onCopy={handleCopy}
            pipelineRuns={pipelineRunner.runs}
            scopeState={scopeStatus.state}
            onRunPipeline={handleRunPipeline}
            onStopPipeline={pipelineRunner.stop}
            onOpenShell={handleOpenShell}
            onViewPipelineLog={handleViewPipelineLog}
            onImportArtifact={handleImportArtifact}
          />
        </Suspense>
      )}
    </div>
  );
}
