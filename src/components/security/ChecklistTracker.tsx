import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';
import { storageManager } from '../../core/storage/StorageManager';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useDebouncedProjectStorage, useDebouncedSync } from '../../hooks/useDebouncedSync';
import { eventBus } from '../../core/bus/EventBus';
import { securityFocusStore } from '../../lib/security/securityFocusStore';
import { useToast } from '../../lib/toast';
import {
  bountyDataService,
  type BountyWorkspaceVariables,
} from '../../services/bounty/BountyDataService';
import { loadPayloadNotes } from '../../services/bounty/payloadNotesStore';
import { useState, useEffect, useRef, useMemo, useDeferredValue, useCallback } from 'react';
import {
  CheckSquare,
  Filter,
  Sparkles,
  RotateCcw,
  Plus,
  ListPlus,
  Download,
  Search,
  ChevronsUpDown,
} from 'lucide-react';
import ConfirmModal from '../ConfirmModal';
import CustomSelect from '../common/CustomSelect';
import ChecklistItemCard from './ChecklistItemCard';
import {
  buildBountyExportBundle,
  buildFindingDraftFromChecklistItem,
  buildMethodologyChecklistItems,
  buildTechniqueChecklistItems,
  enrichChecklistItems,
  hasLegacyUnenrichedBountyItems,
  matchFindingsForChecklistItem,
} from './checklistHelpers';
import {
  buildTechChecklistRecommendations,
  type TechChecklistRecommendation,
} from '../../lib/security/techPrioritizer';
import type {
  ReconAsset,
  ScopeItem,
  SecurityChecklistItem,
  VAPTReport,
  VulnerabilityFinding,
} from '../../types';
import styles from './ChecklistTracker.module.css';

const EMPTY_FINDINGS: VulnerabilityFinding[] = [];

const SUITE_OPTIONS = [
  { value: 'core4', label: '🎯 Core 4 Essentials' },
  { value: 'wstg_full', label: '🛡️ OWASP WSTG v4.2 (8 Tests)' },
  { value: 'api_top10', label: '⚡ OWASP API Top 10 (7 Tests)' },
  { value: 'bounty_methodology', label: '🧭 Bounty 7-Phase Methodology (44 Steps)' },
  { value: 'bounty_techniques', label: '📚 Bounty 58 Technique Suites (All)' },
];

export const CHECKLIST_SUITES: Record<string, { label: string; items: SecurityChecklistItem[] }> = {
  core4: {
    label: '🎯 Core 4 Essentials',
    items: [
      {
        id: 'wstg-info-01',
        category: 'OWASP WSTG - Reconnaissance',
        categoryId: 'recon',
        code: 'WSTG-INFO-01',
        title: 'Search Engine Discovery & OSINT Reconnaissance',
        description: 'Enumerate sensitive indexed URLs, leaked credentials on GitHub, and cached endpoints.',
        status: 'untested',
      },
      {
        id: 'wstg-authz-02',
        category: 'OWASP WSTG - Authorization',
        categoryId: 'idor-vulnerability',
        code: 'WSTG-AUTHZ-02',
        title: 'Test for Broken Object Level Authorization (BOLA/IDOR)',
        description: 'Verify if changing object IDs (e.g. user_id, order_id) allows unauthorized access to private data.',
        payloadCategory: 'idor',
        status: 'untested',
      },
      {
        id: 'wstg-inpv-05',
        category: 'OWASP WSTG - Input Validation',
        categoryId: 'sql-injection',
        code: 'WSTG-INPV-05',
        title: 'Test for SQL & NoSQL Injection',
        description: 'Evaluate input parameters, headers, and JSON bodies for blind, error-based, and stacked SQLi.',
        payloadCategory: 'sql-injection',
        status: 'untested',
      },
      {
        id: 'wstg-inpv-11',
        category: 'OWASP WSTG - Input Validation',
        categoryId: 'ssrf',
        code: 'WSTG-INPV-11',
        title: 'Test for Server-Side Request Forgery (SSRF)',
        description: 'Evaluate webhook URLs, PDF renderers, and image proxy endpoints for internal IP access.',
        payloadCategory: 'ssrf',
        status: 'untested',
      },
    ],
  },
  wstg_full: {
    label: '🛡️ OWASP WSTG v4.2 (Full Suite)',
    items: [
      {
        id: 'wstg-info-01',
        category: 'OWASP WSTG - Reconnaissance',
        categoryId: 'recon',
        code: 'WSTG-INFO-01',
        title: 'Search Engine Discovery & OSINT Reconnaissance',
        description: 'Enumerate sensitive indexed URLs, leaked credentials on GitHub, and cached endpoints.',
        status: 'untested',
      },
      {
        id: 'wstg-info-02',
        category: 'OWASP WSTG - Reconnaissance',
        categoryId: 'recon',
        code: 'WSTG-INFO-02',
        title: 'Fingerprint Web Server & Backend Tech Stack',
        description: 'Inspect HTTP response headers, error stack traces, and framework cookie signatures.',
        status: 'untested',
      },
      {
        id: 'wstg-authz-02',
        category: 'OWASP WSTG - Authorization',
        categoryId: 'idor-vulnerability',
        code: 'WSTG-AUTHZ-02',
        title: 'Test for Broken Object Level Authorization (BOLA/IDOR)',
        description: 'Verify if changing object IDs (e.g. user_id, order_id) allows unauthorized access to private data.',
        payloadCategory: 'idor',
        status: 'untested',
      },
      {
        id: 'wstg-inpv-05',
        category: 'OWASP WSTG - Input Validation',
        categoryId: 'sql-injection',
        code: 'WSTG-INPV-05',
        title: 'Test for SQL & NoSQL Injection',
        description: 'Evaluate input parameters, headers, and JSON bodies for blind, error-based, and stacked SQLi.',
        payloadCategory: 'sql-injection',
        status: 'untested',
      },
      {
        id: 'wstg-inpv-07',
        category: 'OWASP WSTG - Input Validation',
        categoryId: 'xss',
        code: 'WSTG-INPV-07',
        title: 'Test for Cross-Site Scripting (XSS)',
        description: 'Verify contextual output encoding across reflected parameters, stored data, and DOM sinks.',
        payloadCategory: 'xss',
        status: 'untested',
      },
      {
        id: 'wstg-inpv-11',
        category: 'OWASP WSTG - Input Validation',
        categoryId: 'ssrf',
        code: 'WSTG-INPV-11',
        title: 'Test for Server-Side Request Forgery (SSRF)',
        description: 'Evaluate webhook URLs, PDF renderers, and image proxy endpoints for internal IP access.',
        payloadCategory: 'ssrf',
        status: 'untested',
      },
      {
        id: 'wstg-conf-04',
        category: 'OWASP WSTG - Configuration',
        categoryId: 'sensitive-endpoints',
        code: 'WSTG-CONF-04',
        title: 'Review Old, Backup and Unreferenced Files',
        description: 'Check for .bak, .git, .env, and swagger documentation leaks on public paths.',
        status: 'untested',
      },
      {
        id: 'wstg-cryp-03',
        category: 'OWASP WSTG - Cryptography',
        categoryId: 'tls-ssl',
        code: 'WSTG-CRYP-03',
        title: 'Test for Weak SSL/TLS Ciphers & HSTS',
        description: 'Audit transport layer encryption, obsolete TLS 1.0/1.1 protocols, and missing HSTS.',
        status: 'untested',
      },
    ],
  },
  api_top10: {
    label: '⚡ OWASP API Security Top 10 (2023)',
    items: [
      {
        id: 'api-1-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'idor-vulnerability',
        code: 'API1:2023',
        title: 'Broken Object Level Authorization (BOLA)',
        description: 'Test all REST & GraphQL query endpoints with horizontal authorization matrix.',
        payloadCategory: 'idor',
        status: 'untested',
      },
      {
        id: 'api-2-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'api-authentication',
        code: 'API2:2023',
        title: 'Broken Authentication & Token Expiration',
        description: 'Inspect JWT signature verification, secret strength, and token expiration handling.',
        payloadCategory: 'jwt',
        status: 'untested',
      },
      {
        id: 'api-3-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'mass-assignment',
        code: 'API3:2023',
        title: 'Broken Object Property Level Authorization',
        description: 'Check mass assignment and sensitive property exposure in response bodies.',
        status: 'untested',
      },
      {
        id: 'api-4-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'rate-limiting',
        code: 'API4:2023',
        title: 'Unrestricted Resource Consumption & Rate Limiting',
        description: 'Evaluate API endpoints for brute force, high-cost GraphQL queries, and payload limits.',
        status: 'untested',
      },
      {
        id: 'api-5-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'api-authorization',
        code: 'API5:2023',
        title: 'Broken Function Level Authorization (BFLA)',
        description: 'Verify if administrative API functions can be invoked by regular authenticated users.',
        status: 'untested',
      },
      {
        id: 'api-7-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'cors',
        code: 'API7:2023',
        title: 'Security Misconfiguration (CORS, Debug Endpoints)',
        description: 'Audit CORS headers (Access-Control-Allow-Origin: * with credentials) and exposed swagger.json.',
        status: 'untested',
      },
      {
        id: 'api-8-2023',
        category: 'OWASP API Security Top 10',
        categoryId: 'ssrf',
        code: 'API8:2023',
        title: 'Server Side Request Forgery (SSRF) in API Webhooks',
        description: 'Inspect custom webhook callbacks and remote file fetching endpoints for internal SSRF.',
        payloadCategory: 'ssrf',
        status: 'untested',
      },
    ],
  },
};

const DEFAULT_CHECKLIST = CHECKLIST_SUITES.core4.items;
const CHECKLIST_STORAGE_KEY = 'nexus_security_checklists';

function loadChecklistFromLocalStorage(): SecurityChecklistItem[] {
  try {
    const saved = projectLocalStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as SecurityChecklistItem[];
      }
    }
  } catch (e) {
    console.error('Failed to load checklist from localStorage:', e);
  }
  return DEFAULT_CHECKLIST;
}

interface ChecklistTrackerProps {
  onSendToAI?: (prompt: string) => void;
}

export default function ChecklistTracker({ onSendToAI }: ChecklistTrackerProps) {
  const { toast } = useToast();
  const [items, setItems] = useState<SecurityChecklistItem[]>(() => loadChecklistFromLocalStorage());
  const [workspaceVars, setWorkspaceVars] = useState<BountyWorkspaceVariables>(() =>
    workbenchBridge.getBountyWorkspaceVars()
  );

  const [filter, setFilter] = useState<'all' | 'untested' | 'pass' | 'fail' | 'na'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(80);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newCode, setNewCode] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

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

  const isChecklistHydratedRef = useRef(false);
  const enrichedOnceRef = useRef(false);
  const [linkedFindingsPool, setLinkedFindingsPool] = useState<VulnerabilityFinding[]>([]);
  const [techRecs, setTechRecs] = useState<TechChecklistRecommendation[]>([]);

  useEffect(() => {
    let active = true;
    const loadFindingsAndTech = async () => {
      try {
        const pid = getActiveProjectId();
        const [idbFindings, idbAssets] = await Promise.all([
          storageManager.getFindings(pid) as unknown as Promise<VulnerabilityFinding[]>,
          storageManager.getAssets(pid).catch(() => []),
        ]);
        const rawReport = projectLocalStorage.getItem('nexus_security_report');
        const localFindings: VulnerabilityFinding[] = rawReport
          ? ((JSON.parse(rawReport) as Partial<VAPTReport>).findings || [])
          : [];
        const rawScope = projectLocalStorage.getItem('nexus_security_scope');
        const scopeItems: ScopeItem[] = rawScope ? (JSON.parse(rawScope) as ScopeItem[]) : [];
        const rawLocalAssets = projectLocalStorage.getItem('nexus_security_recon_assets');
        const localAssets: ReconAsset[] = rawLocalAssets
          ? (JSON.parse(rawLocalAssets) as ReconAsset[])
          : [];
        if (!active) return;
        const merged = new Map<string, VulnerabilityFinding>();
        for (const f of idbFindings) merged.set(f.id, f);
        for (const f of localFindings) merged.set(f.id, { ...merged.get(f.id), ...f });
        setLinkedFindingsPool(Array.from(merged.values()));

        const mergedAssets = new Map<string, ReconAsset>();
        for (const a of idbAssets as unknown as ReconAsset[]) mergedAssets.set(a.url.toLowerCase(), a);
        for (const a of localAssets) mergedAssets.set(a.url.toLowerCase(), a);
        setTechRecs(buildTechChecklistRecommendations(scopeItems, Array.from(mergedAssets.values())));
      } catch {
        // ignore read error
      }
    };
    void loadFindingsAndTech();
    const u1 = eventBus.subscribe('finding:added', () => void loadFindingsAndTech());
    const u2 = eventBus.subscribe('finding:updated', () => void loadFindingsAndTech());
    const u3 = eventBus.subscribe('finding:deleted', () => void loadFindingsAndTech());
    const u4 = eventBus.subscribe('engagement:imported', () => void loadFindingsAndTech());
    const u5 = eventBus.subscribe('bounty:workspace-vars', ({ vars }) => {
      setWorkspaceVars((prev) => ({ ...prev, ...vars }));
    });
    const u6 = eventBus.subscribe('scope:changed', () => void loadFindingsAndTech());
    const u7 = eventBus.subscribe('recon:assets-added', () => void loadFindingsAndTech());
    const u8 = eventBus.subscribe('project:switched', () => {
      setItems(loadChecklistFromLocalStorage());
      setWorkspaceVars(workbenchBridge.getBountyWorkspaceVars());
      setCategoryFilter('ALL');
      setExpandedIds(new Set());
      setFocusedId(null);
      enrichedOnceRef.current = false;
      void loadFindingsAndTech();
    });
    return () => {
      active = false;
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
      u7();
      u8();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const hydrateChecklists = async () => {
      try {
        const stored = await storageManager.getChecklists(getActiveProjectId());
        if (!active) return;
        const existingRaw = projectLocalStorage.getItem(CHECKLIST_STORAGE_KEY);
        if (!existingRaw && stored && stored.length > 0) {
          setItems(stored);
        }
      } catch {
        // ignore IDB errors
      } finally {
        isChecklistHydratedRef.current = true;
      }
    };
    void hydrateChecklists();
    const unsubImport = eventBus.subscribe('engagement:imported', ({ projectId }) => {
      if (projectId === getActiveProjectId()) {
        try {
          const nextRaw = projectLocalStorage.getItem(CHECKLIST_STORAGE_KEY);
          if (nextRaw) {
            const parsed = JSON.parse(nextRaw) as SecurityChecklistItem[];
            if (Array.isArray(parsed) && parsed.length > 0) {
              enrichedOnceRef.current = false;
              setItems(parsed);
              return;
            }
          }
        } catch {
          // fallback to IDB
        }
        void hydrateChecklists();
      }
    });
    const unsubChecklist = eventBus.subscribe('checklist:imported', ({ items: nextItems, projectId }) => {
      if (!projectId || projectId === getActiveProjectId()) {
        enrichedOnceRef.current = false;
        setItems(nextItems);
      }
    });
    return () => {
      active = false;
      unsubImport();
      unsubChecklist();
    };
  }, []);

  // Non-destructively hydrate rich context/PoC/commands for legacy persisted `bc-*` items
  useEffect(() => {
    if (enrichedOnceRef.current) return;
    const { needsMethodology, needsTechniques } = hasLegacyUnenrichedBountyItems(items);
    if (!needsMethodology && !needsTechniques) return;
    enrichedOnceRef.current = true;
    let active = true;

    void Promise.all([
      needsMethodology ? bountyDataService.loadMethodology().catch(() => null) : Promise.resolve(null),
      needsTechniques ? bountyDataService.loadVulnerabilities().catch(() => null) : Promise.resolve(null),
    ]).then(([methodology, vulnerabilities]) => {
      if (!active || (!methodology && !vulnerabilities)) return;
      setItems((prev) => {
        const res = enrichChecklistItems(prev, methodology, vulnerabilities);
        return res.enrichedCount > 0 ? res.items : prev;
      });
    });

    return () => {
      active = false;
    };
  }, [items]);

  useDebouncedProjectStorage(CHECKLIST_STORAGE_KEY, items, 250);

  useDebouncedSync(
    items,
    isChecklistHydratedRef,
    (latest) => {
      workbenchBridge.syncChecklistsToIndexedDB(latest);
    },
    250
  );

  useEffect(() => {
    return eventBus.subscribe('workbench:update-checklist', ({ testId, status, evidence }) => {
      setItems((prev) =>
        prev.map((it) => {
          const matches =
            it.id.toLowerCase() === testId.toLowerCase() || it.code.toLowerCase() === testId.toLowerCase();
          if (!matches) return it;
          return { ...it, status, evidence: evidence || it.evidence };
        })
      );
    });
  }, []);

  const handleStatusChange = useCallback((id: string, newStatus: SecurityChecklistItem['status']) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, status: newStatus } : it)));
  }, []);

  const handleNoteChange = useCallback((id: string, notes: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, notes } : it)));
  }, []);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleLoadSuite = (suiteKey: string, initialCategoryId?: string) => {
    if (suiteKey === 'bounty_methodology') {
      void bountyDataService
        .loadMethodology()
        .then((dataset) => {
          const built = buildMethodologyChecklistItems(dataset);
          setModalConfig({
            isOpen: true,
            title: 'Load 7-Phase Bug Bounty Methodology',
            message: `Load all ${built.length} steps across ${dataset.phases.length} testing phases (with CLI commands and cross-linked categories)?`,
            confirmLabel: `Load ${built.length} Steps`,
            variant: 'primary',
            onConfirm: () => {
              setItems(built);
              setCategoryFilter('ALL');
              setExpandedIds(new Set());
              setVisibleLimit(80);
              setModalConfig((prev) => ({ ...prev, isOpen: false }));
            },
          });
        })
        .catch((err) => console.error('Failed to load Bounty methodology suite:', err));
      return;
    }

    if (suiteKey === 'bounty_techniques') {
      void bountyDataService
        .loadVulnerabilities()
        .then((dataset) => {
          const built = buildTechniqueChecklistItems(dataset);
          setModalConfig({
            isOpen: true,
            title: 'Load BountyChecklist 58 Technique Suites',
            message: `Load ${built.length} vulnerability checks across ${dataset.categories.length} categories with full explanations, PoC requests, and references?`,
            confirmLabel: `Load ${built.length} Checks`,
            variant: 'primary',
            onConfirm: () => {
              setItems(built);
              setCategoryFilter(initialCategoryId || 'ALL');
              setFilter('all');
              setExpandedIds(new Set());
              setVisibleLimit(80);
              setModalConfig((prev) => ({ ...prev, isOpen: false }));
            },
          });
        })
        .catch((err) => console.error('Failed to load Bounty technique suites:', err));
      return;
    }

    const suite = CHECKLIST_SUITES[suiteKey];
    if (!suite) return;
    setModalConfig({
      isOpen: true,
      title: 'Load Methodology Suite',
      message: `Load "${suite.label}" checklist? This will update your active items to this testing standard.`,
      confirmLabel: 'Load Suite',
      variant: 'primary',
      onConfirm: () => {
        setItems(suite.items);
        setCategoryFilter('ALL');
        setExpandedIds(new Set());
        setVisibleLimit(80);
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleJumpCategory = useCallback((categoryId: string) => {
    const hasLocally = items.some((it) => it.categoryId === categoryId);
    if (hasLocally) {
      setCategoryFilter(categoryId);
      setFilter('all');
      setVisibleLimit(80);
      return;
    }
    handleLoadSuite('bounty_techniques', categoryId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  const handleFileFinding = useCallback((item: SecurityChecklistItem) => {
    const draft = buildFindingDraftFromChecklistItem(item, workspaceVars);
    workbenchBridge.addFinding(draft);
    toast('success', `Filed [${item.code}] as a Candidate Finding — attach HTTP evidence in Report Studio to verify.`);
  }, [workspaceVars, toast]);

  const handleAskAIForItem = useCallback((item: SecurityChecklistItem) => {
    if (!onSendToAI) return;
    const detailSnippet = (item.details || [])
      .filter((b) => b.type === 'text' || b.type === 'list')
      .map((b) => (b.type === 'text' || b.type === 'list' ? b.text : ''))
      .slice(0, 3)
      .join('\n');
    const cmdSnippet = (item.commands || []).filter((c) => !c.startsWith('#')).slice(0, 2).join('\n');
    const prompt = [
      `I am testing checklist item [${item.code}] (${item.category}): ${item.title}`,
      item.description ? `Summary: ${item.description}` : '',
      detailSnippet ? `Context:\n${detailSnippet}` : '',
      cmdSnippet ? `Commands:\n${cmdSnippet}` : '',
      item.notes?.trim() ? `My notes:\n${item.notes.trim()}` : '',
      workspaceVars.host || workspaceVars.target
        ? `Target: ${workspaceVars.target || workspaceVars.host}`
        : '',
      'Give me concrete, safe verification steps, high-signal bypass ideas, and how to rule out false positives.',
    ]
      .filter(Boolean)
      .join('\n\n');
    onSendToAI(prompt);
  }, [onSendToAI, workspaceVars]);

  const handleExportBountyWorkspace = () => {
    const vars = workbenchBridge.getBountyWorkspaceVars();
    const payloadNotes = loadPayloadNotes();
    const bundle = buildBountyExportBundle(items, vars, payloadNotes);

    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bountychecklist-workspace.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('success', 'Exported bountychecklist-workspace.json with checklist progress, notes, and payload notes.');
  };

  const handleResetChecklist = () => {
    setModalConfig({
      isOpen: true,
      title: 'Reset Checklist Progress',
      message: 'Are you sure you want to reset all checklist items back to Untested status (0% progress)?',
      confirmLabel: 'Reset All',
      variant: 'warning',
      onConfirm: () => {
        setItems((prev) => prev.map((item) => ({ ...item, status: 'untested' })));
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const item: SecurityChecklistItem = {
      id: `custom-${Date.now()}`,
      category: 'Custom Verification',
      categoryId: 'custom',
      code: newCode.trim() || `TEST-${items.length + 1}`,
      title: newTitle.trim(),
      description: 'Custom security test item defined for this engagement.',
      status: 'untested',
    };
    setItems((prev) => [item, ...prev]);
    setNewTitle('');
    setNewCode('');
    setShowAddForm(false);
  };

  const handleDeleteItem = useCallback((id: string, code: string) => {
    setModalConfig({
      isOpen: true,
      title: 'Delete Checklist Item',
      message: `Are you sure you want to remove item [${code}] from this engagement?`,
      confirmLabel: 'Delete Item',
      variant: 'danger',
      onConfirm: () => {
        setItems((prev) => prev.filter((it) => it.id !== id));
        setExpandedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setModalConfig((prev) => ({ ...prev, isOpen: false }));
      },
    });
  }, []);

  const handleFocusItem = useCallback((id: string) => setFocusedId(id), []);
  const handleSendHttp = useCallback((rawHttp: string) => {
    workbenchBridge.loadHttp(rawHttp, true);
    toast('success', 'Loaded PoC HTTP request into HTTP Studio Repeater.');
  }, [toast]);
  const handleOpenPayloads = useCallback((category: string) => {
    workbenchBridge.openPayloadCategory(category);
  }, []);
  const handleOpenFindingsReport = useCallback(() => {
    workbenchBridge.switchTab('reports');
  }, []);

  const { total, testedCount, untestedCount, passCount, failCount, naCount, progressPercent } =
    useMemo(() => {
      let tested = 0;
      let untested = 0;
      let pass = 0;
      let fail = 0;
      let na = 0;
      for (const item of items) {
        if (item.status !== 'untested') tested += 1;
        if (item.status === 'untested') untested += 1;
        else if (item.status === 'pass') pass += 1;
        else if (item.status === 'fail') fail += 1;
        else if (item.status === 'na') na += 1;
      }
      return {
        total: items.length,
        testedCount: tested,
        untestedCount: untested,
        passCount: pass,
        failCount: fail,
        naCount: na,
        progressPercent: items.length > 0 ? Math.round((tested / items.length) * 100) : 0,
      };
    }, [items]);

  const categoryOptions = useMemo(() => {
    const counts = new Map<string, { label: string; total: number; done: number }>();
    for (const item of items) {
      const key = item.categoryId || item.category;
      const existing = counts.get(key) || { label: item.category, total: 0, done: 0 };
      existing.total += 1;
      if (item.status !== 'untested') existing.done += 1;
      counts.set(key, existing);
    }
    return [
      { value: 'ALL', label: `All Categories (${counts.size})` },
      ...Array.from(counts.entries()).map(([value, meta]) => ({
        value,
        label: `${meta.label} (${meta.done}/${meta.total})`,
      })),
    ];
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return items.filter((i) => {
      if (filter !== 'all' && i.status !== filter) return false;
      if (categoryFilter !== 'ALL') {
        const key = i.categoryId || i.category;
        if (key !== categoryFilter) return false;
      }
      if (!q) return true;
      const detailText = (i.details || [])
        .map((b) => {
          if (b.type === 'text' || b.type === 'list') return b.text;
          if (b.type === 'code') return b.code;
          return '';
        })
        .join(' ')
        .toLowerCase();
      return (
        i.title.toLowerCase().includes(q) ||
        i.code.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        (i.section || '').toLowerCase().includes(q) ||
        (i.notes || '').toLowerCase().includes(q) ||
        detailText.includes(q)
      );
    });
  }, [items, filter, categoryFilter, deferredSearch]);

  const renderedItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit]
  );

  const allRenderedExpanded =
    renderedItems.length > 0 && renderedItems.every((it) => expandedIds.has(it.id));

  const handleToggleExpandAll = () => {
    if (allRenderedExpanded) {
      setExpandedIds(new Set());
    } else {
      setExpandedIds(new Set(renderedItems.map((it) => it.id)));
    }
  };

  const matchedFindingsByItemId = useMemo(() => {
    const map = new Map<string, VulnerabilityFinding[]>();
    if (linkedFindingsPool.length === 0) return map;
    for (const item of renderedItems) {
      const matched = matchFindingsForChecklistItem(item, linkedFindingsPool);
      if (matched.length > 0) map.set(item.id, matched);
    }
    return map;
  }, [renderedItems, linkedFindingsPool]);

  // Keyboard triage shortcuts (ignored inside editable fields or open confirmation modals)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalConfig.isOpen || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (renderedItems.length === 0) return;
      const key = e.key.toLowerCase();
      if (!['j', 'k', 'p', 'f', 'n', 'e'].includes(key)) return;

      const currentIdx = renderedItems.findIndex((it) => it.id === focusedId);
      if (key === 'j') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : Math.min(renderedItems.length - 1, currentIdx + 1);
        setFocusedId(renderedItems[nextIdx].id);
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        const prevIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
        setFocusedId(renderedItems[prevIdx].id);
        return;
      }
      const activeItem = currentIdx >= 0 ? renderedItems[currentIdx] : renderedItems[0];
      if (!activeItem) return;
      if (key === 'p') {
        e.preventDefault();
        handleStatusChange(activeItem.id, activeItem.status === 'pass' ? 'untested' : 'pass');
      } else if (key === 'f') {
        e.preventDefault();
        handleStatusChange(activeItem.id, activeItem.status === 'fail' ? 'untested' : 'fail');
      } else if (key === 'n') {
        e.preventDefault();
        handleStatusChange(activeItem.id, activeItem.status === 'na' ? 'untested' : 'na');
      } else if (key === 'e') {
        e.preventDefault();
        toggleExpand(activeItem.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [renderedItems, focusedId, modalConfig.isOpen, handleStatusChange, toggleExpand]);

  useEffect(() => {
    const nextPending = items.find((i) => i.status === 'fail' || i.status === 'untested');
    securityFocusStore.setFocus({
      tab: 'checklists',
      itemId: nextPending?.code,
      itemLabel: `OWASP Checklist (${testedCount}/${total})`,
      summary: `Progress: ${progressPercent}% (${testedCount}/${total} tested, ${failCount} failed, ${naCount} N/A)\nNext Priority Check: ${
        nextPending ? `[${nextPending.status.toUpperCase()}] ${nextPending.code} - ${nextPending.title}` : 'All checks complete'
      }`,
    });
  }, [items, testedCount, total, progressPercent, failCount, naCount]);

  return (
    <div className={styles.checklistContainer}>
      {/* Header */}
      <div className={styles.topBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <CheckSquare size={16} color="var(--accent-color)" />
          <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
            VAPT Methodology &amp; Checklist Tracker
          </span>
          <span style={{ fontSize: '0.75rem', color: '#10b981' }}>
            {progressPercent}% Complete ({testedCount}/{total})
          </span>
          {failCount > 0 && (
            <span style={{ fontSize: '0.75rem', color: '#ef4444' }}>
              ({failCount} Vulnerabilities Found)
            </span>
          )}
          {naCount > 0 && (
            <span style={{ fontSize: '0.74rem', color: '#94a3b8' }}>({naCount} N/A)</span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <CustomSelect
            value=""
            placeholder="📂 Load Standard Suite..."
            onChange={(val) => {
              if (val) handleLoadSuite(val);
            }}
            options={SUITE_OPTIONS}
            style={{ minWidth: '190px' }}
          />

          <button
            type="button"
            className={styles.btn}
            onClick={() => setShowAddForm(!showAddForm)}
            title="Add Custom Checklist Test"
          >
            <Plus size={12} /> Add Item
          </button>

          <button
            type="button"
            className={styles.btn}
            onClick={handleToggleExpandAll}
            title="Expand or collapse context drawers on visible cards"
          >
            <ChevronsUpDown size={12} /> {allRenderedExpanded ? 'Collapse All' : 'Expand All'}
          </button>

          <button
            type="button"
            className={styles.btn}
            style={{
              background: 'rgba(16, 185, 129, 0.1)',
              borderColor: 'rgba(16, 185, 129, 0.35)',
              color: '#34d399',
            }}
            onClick={handleExportBountyWorkspace}
            title="Export checklist progress, notes, workspace vars, and payload notes to BountyChecklist JSON"
          >
            <Download size={12} /> Export Bounty JSON
          </button>

          <button
            type="button"
            className={styles.btn}
            onClick={handleResetChecklist}
            title="Reset all test statuses to Untested (0%)"
          >
            <RotateCcw size={12} /> Reset
          </button>

          {onSendToAI && (
            <button
              type="button"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.35rem 0.7rem',
                borderRadius: '6px',
                fontSize: '0.75rem',
                fontWeight: 600,
                background: 'linear-gradient(135deg, #059669, #10b981)',
                border: 'none',
                color: 'white',
                cursor: 'pointer',
              }}
              onClick={() => {
                const fails = items.filter((i) => i.status === 'fail');
                if (fails.length === 0) {
                  onSendToAI(
                    'I am using the VAPT Checklist Tracker. Recommend prioritized test categories for my current web assessment.'
                  );
                } else {
                  const summary = fails.map((f) => `- [FAIL] ${f.code}: ${f.title}`).join('\n');
                  onSendToAI(
                    `We have identified the following failed security controls during testing:\n\n${summary}\n\nDraft a prioritized vulnerability remediation and exploit escalation guide for these issues.`
                  );
                }
              }}
            >
              <Sparkles size={13} /> AI Remediation Plan
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar Strip */}
      <div className={styles.progressStrip}>
        <div className={styles.progressFill} style={{ width: `${progressPercent}%` }} />
      </div>

      {/* Add Custom Item Strip */}
      {showAddForm && (
        <form
          onSubmit={handleAddItem}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem',
            background: 'rgba(0,0,0,0.35)',
            border: '1px solid rgba(16,185,129,0.3)',
            borderRadius: '8px',
            padding: '0.5rem 0.7rem',
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            placeholder="Code (e.g. WSTG-CONF-05)"
            value={newCode}
            onChange={(e) => setNewCode(e.target.value)}
            style={{
              width: '140px',
              background: '#0f172a',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '6px',
              color: '#38bdf8',
              padding: '0.35rem 0.5rem',
              fontSize: '0.76rem',
              fontFamily: 'monospace',
            }}
          />
          <input
            type="text"
            placeholder="Checklist Item Title / Vulnerability Test..."
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            style={{
              flex: 1,
              minWidth: '220px',
              background: '#0f172a',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '6px',
              color: '#f8fafc',
              padding: '0.35rem 0.5rem',
              fontSize: '0.78rem',
            }}
          />
          <button
            type="submit"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              padding: '0.35rem 0.75rem',
              borderRadius: '6px',
              fontSize: '0.75rem',
              fontWeight: 600,
              background: '#10b981',
              color: 'white',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <ListPlus size={12} /> Add
          </button>
        </form>
      )}

      {/* Recommended for Target Tech Stack */}
      {techRecs.length > 0 && (
        <div
          data-testid="tech-prioritizer-strip"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            flexWrap: 'wrap',
            padding: '0.4rem 0.65rem',
            borderRadius: '7px',
            background: 'rgba(56, 189, 248, 0.06)',
            border: '1px solid rgba(56, 189, 248, 0.2)',
            fontSize: '0.7rem',
          }}
        >
          <span style={{ fontWeight: 700, color: '#7dd3fc' }}>Priority for Target Tech:</span>
          {techRecs.slice(0, 8).map((rec) => (
            <button
              key={rec.categoryId}
              type="button"
              className={styles.catChip}
              onClick={() => handleJumpCategory(rec.categoryId)}
              title={`${rec.reason} (Detected: ${rec.matchedTech.join(', ')})`}
            >
              {rec.label}
            </button>
          ))}
        </div>
      )}

      {/* Filter Row */}
      <div className={styles.filterRow}>
        <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <Filter size={13} color="var(--text-secondary)" />
          {(
            [
              ['all', `All (${total})`],
              ['untested', `Untested (${untestedCount})`],
              ['pass', `Passed (${passCount})`],
              ['fail', `Failed (${failCount})`],
              ['na', `N/A (${naCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`${styles.filterBtn} ${filter === key ? styles.activeFilter : ''}`}
              onClick={() => {
                setFilter(key);
                setVisibleLimit(80);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className={styles.filterControls}>
          {categoryOptions.length > 2 && (
            <CustomSelect
              value={categoryFilter}
              onChange={(val) => {
                setCategoryFilter(val || 'ALL');
                setVisibleLimit(80);
              }}
              options={categoryOptions}
              className={styles.categorySelect}
            />
          )}

          <div className={styles.searchWrap}>
            <Search size={13} className={styles.searchIcon} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleLimit(80);
              }}
              placeholder="Search checks, PoCs, notes..."
              aria-label="Filter checklist items"
              className={styles.searchInput}
            />
          </div>
        </div>
      </div>

      {/* Keyboard Triage Legend */}
      <div className={styles.shortcutHint}>
        <span>Keyboard triage:</span>
        <span>
          <kbd className={styles.kbd}>j</kbd>/<kbd className={styles.kbd}>k</kbd> select
        </span>
        <span>
          <kbd className={styles.kbd}>p</kbd> pass
        </span>
        <span>
          <kbd className={styles.kbd}>f</kbd> fail
        </span>
        <span>
          <kbd className={styles.kbd}>n</kbd> N/A
        </span>
        <span>
          <kbd className={styles.kbd}>e</kbd> expand context
        </span>
      </div>

      {/* Checklist Cards Grid */}
      <div className={styles.checkGrid}>
        {filteredItems.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
            No checklist items match the current filter.
          </div>
        ) : (
          renderedItems.map((item) => (
            <ChecklistItemCard
              key={item.id}
              item={item}
              isExpanded={expandedIds.has(item.id)}
              isFocused={focusedId === item.id}
              matchedFindings={matchedFindingsByItemId.get(item.id) || EMPTY_FINDINGS}
              workspaceVars={workspaceVars}
              onToggleExpand={toggleExpand}
              onFocus={handleFocusItem}
              onStatusChange={handleStatusChange}
              onNoteChange={handleNoteChange}
              onDelete={handleDeleteItem}
              onSendHttp={handleSendHttp}
              onOpenPayloads={handleOpenPayloads}
              onJumpCategory={handleJumpCategory}
              onFileFinding={handleFileFinding}
              onAskAI={onSendToAI ? handleAskAIForItem : undefined}
              onOpenFindingsReport={handleOpenFindingsReport}
            />
          ))
        )}
        {filteredItems.length > renderedItems.length && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '0.65rem 0' }}>
            <button
              type="button"
              className={styles.filterBtn}
              onClick={() => setVisibleLimit((prev) => prev + 100)}
            >
              Show More ({renderedItems.length} of {filteredItems.length} shown)
            </button>
          </div>
        )}
      </div>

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
