# Nexus AI - 17 Workbench Modules + Companion Modules Audit

This document preserves the Phase 1 baseline module audit and tracks current production status after Phases 2–6 architectural, security, canonical-persistence, autonomous-engine, and modularization upgrades.

## 0. Current Post-Evolution Module Status (Phases 2–6 Verified)

All 17 workbench tabs plus `NoteMapStudio` and `CopilotDrawer` now share canonical IndexedDB v3 persistence ([StorageManager.ts](file:///d:/Projects/nexus-ai/src/core/storage/StorageManager.ts), [db.ts](file:///d:/Projects/nexus-ai/src/lib/db.ts)), typed `workbenchBridge` / `EventBus` synchronization, epistemic `VerificationStatus` provenance, fail-closed `ScopeEvaluator` + `ExecutionPolicyGuard`, token-budgeted `SecurityContextBuilder` copilot grounding, and extracted UI subcomponents with zero `tsc`/`eslint`/`oxlint` errors or warnings:

- **Integrated Cross-Module Data Flow:** `ArtifactIngestModal` (worker-safe `parseSecurityArtifactAsync` preview -> confirmed IDB write) -> `ScopeManager` -> `HttpStudio` (`HttpRightPane`, IDB `httpHistory`, HAR 1.2) -> `RemediationHub` <-> `ReportStudio` (`FindingDetailEditor`, `HtmlReportPreview`, `CvssCalculator` v3.1/v4.0) <-> `SecurityDashboard` <-> `ChecklistTracker` <-> `AssetGraphViewer` + `ExplorationGraphViewer`.
- **Hardened Utilities & Runners:** `NucleiStudio` (`nucleiBuilder.ts` AST YAML), `DecoderHub` (WebCrypto HMAC verification + `jku`/`x5u`/`kid`/`nbf` checks), `ReconHub` (`sanitizeCliDomain`, safe URL allowlisting), `SandboxTerminal` (`worker.terminate()` kill + respawn), `WorkflowStudio` (`PlannerAgent`, `AgentScheduler`, `RetesterAgent`, `DreamerService`, `AgentGovernance`), and `SettingsModal` (`ExecutionPolicySection`, `CompanionRunnerSection` loopback bridge & `.nexus` secret redaction).

---

## 1. Phase 1 Master Module Inventory Matrix (Historical Audit Baseline)

| # | Module (`SecurityTab`) | File | LOC | Primary Persistence | Cross-Module Health | Key Verified Issues | Overall Rating |
|---|---|---|---|---|---|---|---|
| 1 | Engagement Dashboard (`dashboard`) | `SecurityDashboard.tsx` | 469 | `StorageManager` (IDB) | **Broken** (misses `ReportStudio` & `ScopeManager` in `localStorage`) | IDB-only view misses localStorage findings/scope; no live updates from `ReportStudio` | Partial / Divergent |
| 2 | VAPT Report Studio (`reports`) | `ReportStudio.tsx` | 764 | `projectLocalStorage` | **Broken** (misses `finding:added` & IDB `findings`) | No CVSS v4.0 calc; native `prompt()`; `/\\s+/g` export typo; unsandboxed HTML preview XSS (`SEC-01`) | Needs Harden + Sync |
| 3 | Scope Manager (`scope`) | `ScopeManager.tsx` | 280 | `projectLocalStorage` | **Broken** (doesn't update IDB or `App.tsx` header count live) | Fail-open `ScopeEvaluator` (`SEC-04`); no CIDR/IPv6 validation UI; zero IDB sync | Needs Sync + Policy Fix |
| 4 | OWASP Checklist (`checklists`) | `ChecklistTracker.tsx` | 634 | `projectLocalStorage` | **Broken** (`workbenchBridge.updateChecklistItem` drops when unmounted) | Limited items (4 default / 8 WSTG / 7 API); evidence uneditable; suite load wipes custom work; no export | Basic / Siloed |
| 5 | HTTP Studio (`http_studio`) | `HttpStudio.tsx` | 828 | Partial (`projectLocalStorage` request only) | **Partial** (`ReplayService` uses IDB scope; doesn't convert findings directly to canonical store cleanly) | Shows fake pre-populated `200 OK` admin response on initial render; no history/collections; missing response header audit UI | Misleading + Incomplete |
| 6 | API Studio (`api_studio`) | `ApiStudio.tsx` | 699 | `projectLocalStorage` | **BROKEN** ("File Finding" publishes dead `finding:added`) | Filed findings never save (`ARCH-02`); OpenAPI YAML upload fails `JSON.parse` in `artifactParsers`; truncates at 50 paths | Finding Loss Bug |
| 7 | Payload Crafter (`payloads`) | `PayloadCrafter.tsx` | 462 | `projectLocalStorage` (`lhost`, `lport`) | **Siloed** (Ask AI prompt only) | Confuses LHOST with Target Host in AI prompt; deprecated `unescape()`; no scope check / syntax highlighting | Utility Only |
| 8 | Decoder & JWT Hub (`decoders`) | `DecoderHub.tsx` | 479 | `projectLocalStorage` | **Broken** (`MessageItem` "Decode" drops code prop) | No crypto signature verification; misses `nbf`/`jku`/`x5u`/`kid` checks; `defang()` docstring mismatches code (`hxxp://`) | Good Parser, Missing Crypto |
| 9 | Recon & OSINT Hub (`recon`) | `ReconHub.tsx` | 951 | Both (reads `StorageManager`, edits local state/`workbenchBridge` inconsistently) | **Broken** (edits don't write back to IDB `StorageManager`) | `asset.url` click-XSS (`SEC-02`); JS secret extractor/OSINT work cleanly; YAML specs fail in `artifactParsers`; `DOMParser` missing in worker | Strong Tools, Split State |
| 10 | Asset Graph (`graph`) | `AssetGraphViewer.tsx` | 699 | `StorageManager` (IDB) | **BROKEN** ("File Finding" publishes dead `finding:added`) | Continuous infinite `rAF` CPU/GPU burn (`ARCH-10`); `.slice(-2)` breaks `.co.uk`; omits `finding`/`ip`/`port` nodes; shows fake `acme.corp` fallback | Perf Bug + Dead Action |
| 11 | Workflows (`workflow`) | `WorkflowStudio.tsx` | 416 | `StorageManager` (reads scope/assets) | **Broken** (`report_draft` findings never saved to Report/IDB!) | Can't pause/cancel running steps; `api_contract_audit` discards output; `report_draft` crashes `new URL()` on bare hosts | Incomplete Execution |
| 12 | Nuclei Studio (`nuclei`) | `NucleiStudio.tsx` | 318 | Partial (`loadNuclei` event) | **Siloed** | Raw template-literal YAML injection (`SEC-07`); no `js-yaml` validation; no extractors builder; `NucleiAdapter` unwired (`ARCH-08`) | Fragile Generator |
| 13 | Python Sandbox (`sandbox`) | `SandboxTerminal.tsx` | 243 | `projectLocalStorage` (code buffer) | **Broken** (`SecurityCanvas:187` drops AI "Sandbox" `initialCode` prop!) | Tight loops freeze worker forever (`SEC-05`); no Kill/Terminate button; loads unpinned CDN Pyodide without SRI | Functional w/ Safety Gap |
| 14 | SAST Code Auditor (`auditor`) | `CodeAuditor.tsx` | 409 | `projectLocalStorage` | **Partial** (exports findings via `workbenchBridge` only) | Only 9 regex rules (misses Go/Java/C/PHP/Solidity offered in dropdown); comments trigger hits; SQLi patch hardcodes `"SELECT * FROM target..."` | Heuristic Toy Scanner |
| 15 | Threat Studio (`threat_studio`) | `DetectionStudio.tsx` | 268 | `projectLocalStorage` | **Siloed** | Plain textareas with zero Sigma YAML/YARA syntax validation; dead `handleResetCurrent` fn; no rule export/import or MITRE picker | Minimal Stub |
| 16 | Remediation Hub (`remediation`) | `RemediationHub.tsx` | 515 | Read `nexus_security_report` only; **DOES NOT SAVE UPDATES** | **Broken** (falls back to `DEFAULT_FINDINGS`, doesn't update canonical findings) | Status changes (`open` -> `remediated` -> `verified`) vanish on tab reload/switch; `synthesizeDiff` ignores `finding.patchDiff` | Broken Persistence |
| 17 | Knowledge Base (`knowledge_base`) | `KnowledgeBase.tsx` | 393 | `projectLocalStorage` (filter/search) | **BROKEN** ("File Finding" publishes dead `finding:added`) | Only 10 hardcoded entries in `KnowledgeBaseData.ts`; filing template loses finding silently (`ARCH-02`) | Limited Catalog + Dead Action |
| + | **NoteMap Studio** (Floating Drawer) | `NoteMapStudio.tsx` + `MindmapCanvas.tsx` | 574 + 1,083 | `projectLocalStorage` (`nexus_security_notemap_v1`) | **Working** (`workbenchBridge` <-> Mindmap nodes) | `engagementBundle` works, though not stored in IDB; `MindmapCanvas.tsx` 1,083 lines needs modularization | Healthy Standalone |
| + | **Copilot Drawer** (Sidebar / HUD) | `CopilotDrawer.tsx` | 1,136 | `db.ts` IDB (`nexus_ai_react_db`) + `vaultStore` (`localStorage`) | **Partial** (no structured engagement state injection; unkeyed across project switches) | No `key={currentProjectId}`; `/api/tags` Ollama probe fails on LM Studio/OpenRouter; retry/branch bugs in `useChatEngine` (`ARCH-05`/`07`) | Needs Orchestration Refactor |

---

## 2. Detailed Module Audit Breakdown

### Module 1 - Engagement Dashboard (`SecurityDashboard.tsx`)
- **What exists:** Severity distribution KPI cards, SLA urgency cues, prioritized remediation queue via `PrioritizationEngine` + `CorrelationService`.
- **What is wrong:** Reads findings, scope, assets, and evidence exclusively from IndexedDB (`StorageManager`). Any manually created findings in `ReportStudio`, scope rules added in `ScopeManager`, or findings sent via `workbenchBridge.addFinding()` live in `projectLocalStorage` and **never appear here**.
- **Recommended fix (Priority: Critical | Verified):** Subscribe to canonical unified stores (`StorageManager` / reactive repository) so Dashboard updates live on every finding/scope/evidence mutation.

### Module 2 - VAPT Report Studio (`ReportStudio.tsx`, `CvssCalculator.tsx`, `ReportPreviewPane.tsx`, `reportGenerator.ts`)
- **What exists:** Rich dark/light HTML preview, Markdown & Bug Bounty formats, CVSS v3.1 vector builder (`cvss.ts`), SHA-256 evidence attachment via `EvidenceVault`.
- **What is wrong:**
  - `CVSSMetrics` type includes `'4.0'`, `reportGenerator.ts:193` hardcodes `"CVSS v3.1 Base Metric Vector"`, and `cvss.ts` lacks CVSS 4.0 vector parsing/scoring.
  - Preloads `SAMPLE_VAPT_REPORT` ("Acme Financial Systems") for new engagements, mixing mock client data with real engagements if not cleared explicitly.
  - `ReportStudio.tsx:303` filename regex typo `.replace(/\\s+/g, '_')` fails to sanitize spaces on Markdown export.
  - `ReportStudio.tsx:593` uses blocking browser `prompt(...)` dialog.
  - Critical XSS & preview isolation issue (`SEC-01`: unsandboxed `<iframe srcDoc>`, same-origin `document.write`, unvalidated `javascript:` reference links).
- **Recommended fix (Priority: Critical | Verified):** Fix `SEC-01`, replace `prompt()` with modal, fix filename regex, implement real CVSS v4.0 calculator, sync findings with canonical store, and replace automatic Acme seed with an explicit **"Load Sample Demo Report"** empty-state action.

### Module 3 - Scope Manager (`ScopeManager.tsx`, `ScopeEvaluator.ts`)
- **What exists:** Allow/exclude domain, IP, CIDR, and wildcard host rules persisted in `projectLocalStorage`.
- **What is wrong:** Changes do not persist into `StorageManager` IDB (`getScope`) consumed by `ReplayService`, `PipelineRunner`, and `App.tsx` header scope counter (`App.tsx:240` subscribes to `scope:added` instead of `workbench:add-scope`). `ScopeEvaluator` fails open on empty or exclusion-only rules (`SEC-04`). No CIDR/IP input format validation prevents invalid rules like `*.foo.*.com` or malformed CIDRs (`999.999.999.999/99`).
- **Recommended fix (Priority: Critical | Verified):** Canonicalize scope persistence in IDB, fail-closed `ScopeEvaluator`, validate domain/IP/CIDR/URL inputs inline, and surface live authorization badge across workbench & header.

### Module 4 - OWASP Checklist Tracker (`ChecklistTracker.tsx`)
- **What exists:** Toggle statuses (`untested`, `in_progress`, `passed`, `failed`, `na`), filter/search, WSTG & API Security suites.
- **What is wrong:** Coverage is minimal (4 starter items, 8 WSTG items, 7 API items); switching suites silently replaces user's checklist progress; UI renders read-only evidence display with no inline editor or finding/evidence linkage; `workbenchBridge.updateChecklistItem()` fails silently when `ChecklistTracker` is unmounted; no JSON/Markdown/CSV export; `StorageManager` defines a `checklists` object store that is never used.
- **Recommended fix (Priority: Medium | Verified):** Persist checklists in canonical IDB store, add rich evidence & linked-finding pickers, expand WSTG v4.2 & OWASP API Top 10 2023 items cleanly, merge rather than overwrite on suite load, and add export.

### Module 5 - HTTP Studio (`HttpStudio.tsx`, `httpHelpers.ts`, `ReplayService.ts`)
- **What exists:** Raw HTTP request editor, params/headers inspector, code snippet generation (cURL, Python, JS), live `ReplayService` dispatch gated by `ExecutionPolicyGuard`.
- **What is wrong:**
  - Initial component state renders a **hardcoded fake HTTP response (`200 OK` admin panel HTML/JSON)** before any request has ever been sent-misleading testers into thinking a probe succeeded.
  - Params and Headers tabs render read-only/derived views without bidirectional edit sync back into raw request text.
  - Zero request history or saved collections.
  - Response security header audit (`analyzeHttpSecurity` exists in `httpHelpers.ts`!) is poorly surfaced / missing structured finding promotion button directly into VAPT findings + evidence.
- **Recommended fix (Priority: High | Verified):** Remove fake initial `200 OK` response (replace with explicit empty state / optional "Load Example Probe"), wire request history per engagement in IDB, enable bidirectional header/param editing, and add one-click "Convert to Finding + Attach Trace Evidence".

### Module 6 - API Studio (`ApiStudio.tsx`, `OpenApiParser.ts`)
- **What exists:** Endpoint tree, OWASP API heuristic checks (auth, verb tampering, BOLA/IDOR indicators), OpenAPI 3.x / Swagger 2.0 JSON spec ingestion.
- **What is wrong:**
  - Clicking **File Finding** emits `eventBus.publish('finding:added', ...)` with **zero persistence** (`ARCH-02` - silent finding loss).
  - Uploading OpenAPI YAML fails because `artifactParsers.ts:67` only runs `JSON.parse()` despite checking `openapi:`/`swagger:`. Even valid specs are truncated at 50 paths in `artifactParsers` (`OpenApiParser.ts` handles JSON/objects cleanly when invoked directly, whereas `artifactParsers.ts` duplicates/truncates!).
  - Lacks "Send to HTTP Studio" pre-populated request builder for every endpoint and contract/response diffing.
- **Recommended fix (Priority: Critical | Verified):** Fix finding persistence via canonical store, route OpenAPI/Swagger YAML+JSON through `js-yaml` + `OpenApiParser` without silent 50-path truncation, and add one-click "Open in HTTP Studio".

### Module 7 - Payload Crafter (`PayloadCrafter.tsx`)
- **What exists:** Reverse shell, SSRF, SSTI, WAF bypass, and listener commands with Raw / Base64 / URL / Hex encoders and `lhost`/`lport` fields.
- **What is wrong:** AI helper button sends `"Generate payload targeting ${lhost}"` (conflating attacker listener `lhost` with victim target!). Uses deprecated `unescape(encodeURIComponent(...))` (`PayloadCrafter.tsx:77,80`) instead of `TextEncoder`. Missing syntax highlighting, target placeholder validation, authorization/rules-of-engagement warning gate, and copy-paste command-safety notes.
- **Recommended fix (Priority: Low | Verified):** Fix LHOST vs RHOST prompt semantics, migrate Base64 encoder to `TextEncoder` UTF-8 helper, add `highlight.js` highlighting + explicit authorization notice.

### Module 8 - Decoder & JWT Hub (`DecoderHub.tsx`, `transformers.ts`)
- **What exists:** Base64/Base64URL, URL, Hex, HTML entity, Unicode escape, JSON pretty, Hashing (SHA/MD5 via CryptoJS), Shannon entropy, JWT structural inspect + `none`/`HS256` hints, defang/refang, direct `Send to Python Sandbox`.
- **What is wrong:**
  - `MessageItem.tsx` "Decode" action sends `{ tab: 'decoders', code }` while `App.tsx`/`SecurityCanvas.tsx` expect `input` - code never loads into `DecoderHub`.
  - JWT analyzer does structural checks only (no WebCrypto HMAC-SHA256 / RSA signature verification even when user supplies a test secret/JWK), and omits `nbf` (not before), `jku`/`x5u`/`crit` header injection checks, and structured JSON export.
  - `transformers.ts` `defang()` JSDoc states `hxxp[://]` yet implementation outputs `hxxp://`.
- **Recommended fix (Priority: Medium | Verified):** Fix `MessageItem` -> `DecoderHub` routing prop, add WebCrypto HMAC/RS/ES verification input box + `jku`/`x5u`/`nbf` audits + export JSON, and fix `defang` mismatch.

### Module 9 - Recon & OSINT Hub (`ReconHub.tsx`, `ReconJsExtractorTab.tsx`, `ReconOsintTab.tsx`, `reconPresets.ts`, `jsExtractor.ts`)
- **What exists:** Recon command generator (`subfinder`, `httpx`, `nuclei`, etc.), JS secret/endpoint regex extractor (`jsExtractor.ts`), OSINT dork builders (Google/GitHub/Shodan/Buckets), artifact import cards.
- **What is wrong:**
  - `ReconHub.tsx:733` renders untrusted `asset.url` in `<a href>` without protocol check (`SEC-02`).
  - Edits/deletions/notes on assets inside `ReconHub` update local component state or `workbenchBridge` without writing back to `StorageManager` IDB.
  - Command generators are static one-liners without distinguishing "generated command template" from "imported executed output", and shell parameters aren't validated against injection metacharacters (`;`, `` ` ``, `$()`).
- **Recommended fix (Priority: High | Verified):** Fix URL sanitization (`SEC-02`), sync all CRUD updates with canonical IDB asset store + `ScopeManager` / `AssetGraph`, validate domain inputs strictly, and label templates clearly as unexecuted commands.

### Module 10 - Asset Graph (`AssetGraphViewer.tsx`, `AssetGraph.ts`)
- **What exists:** Interactive HTML5 Canvas force-directed graph of assets, subdomains, technologies, and endpoints, plus "File Finding" and pivot actions.
- **What is wrong:**
  - Continuous `requestAnimationFrame` physics loop never pauses when cooled (`ARCH-10`), draining CPU/GPU constantly even when user is viewing another tab.
  - "File Finding" publishes dead `finding:added` event (`ARCH-02`).
  - `AssetGraph.buildFromFlatAssets()` splits apex domains naively (`slice(-2)` breaks `.co.uk` / `.com.au`) and ignores `finding`, `ip_address`, `port_service`, `source_file` nodes defined in `types.ts`.
  - Pre-populates fake `acme.corp` surface whenever engagement assets are empty without labeling it as demo data.
- **Recommended fix (Priority: High | Verified):** Stop rAF loop on settle/unfocus, wire canonical findings + full multi-entity graph edges (`Asset -> IP -> Port -> Tech -> Finding`), replace fake fallback with opt-in demo button, and fix apex parsing.

### Module 11 - Workflows (`WorkflowStudio.tsx`, `PipelineRunner.ts`)
- **What exists:** Sequential multi-step workflow execution engine (`scope_validation`, `passive_recon_prep`, `api_contract_audit`, `http_replay`, `report_draft`) with step logs and dry-run toggle.
- **What is wrong:**
  - Cannot pause, resume, or cancel mid-flight workflow execution (`PipelineRunner` awaits steps synchronously without `AbortSignal` propagation).
  - `api_contract_audit` parses specs then throws away extracted endpoint findings instead of passing them into `http_replay` or `report_draft`.
  - `report_draft` crashes with `TypeError: Invalid URL` when `new URL(item.assetUrl)` receives a host without scheme (e.g., `api.acme.corp`).
  - Generated `draftFindings` sit transiently in workflow run output and are **never persisted** to `StorageManager` or `ReportStudio`.
- **Recommended fix (Priority: High | Verified):** Add `AbortController` pause/cancel + scoped pre-flight enforcement + explicit approval modal for live mutations, fix `new URL()` guard, thread outputs across steps, and save draft findings flagged as `verificationStatus: 'ai_hypothesis'` / `'heuristic'`.

### Module 12 - Nuclei Studio (`NucleiStudio.tsx`)
- **What exists:** Interactive Nuclei v3 HTTP template form (id, name, severity, method, path, matchers) with live YAML preview.
- **What is wrong:** Generates YAML via unsafe template literals (`SEC-07`), omits extractors (`regex`/`json`/`kval`), omits multi-matcher `matchers-condition` (`and`/`or`), has zero `js-yaml` schema validation, and doesn't reuse `NucleiAdapter`.
- **Recommended fix (Priority: Medium | Verified):** Switch generation to `js-yaml` `dump` + validation, add Extractors & Condition controls, and share template schema knowledge with `NucleiAdapter`.

### Module 13 - Python Sandbox (`SandboxTerminal.tsx`, `usePyodide.ts`, `pyodideWorker.ts`)
- **What exists:** Client-side Python 3 execution inside a Web Worker loading Pyodide v0.27.2 from CDN, stdout/stderr capture, exception tracebacks.
- **What is wrong:** Infinite loops lock worker thread permanently (`SEC-05`); no Kill/Terminate control; `SecurityCanvas:187` drops AI "Sandbox" `initialCode` prop (`ARCH-04`); CDN failure displays minimal recovery guidance.
- **Recommended fix (Priority: High | Verified):** Add true `worker.terminate()` kill/respawn timeout + Cancel button, fix `SecurityCanvas` `initialCode` forwarding, and surface clear offline/CDN/sandbox boundary indicators.

### Module 14 - SAST Code Auditor (`CodeAuditor.tsx`, `sastScanner.ts`)
- **What exists:** Language selector (Python, JS/TS, Go, Java, C/C++, PHP, Solidity, Generic), heuristic scanner, generated quick-fix patch preview, "Add to VAPT Report" button.
- **What is wrong:** Only 9 line-by-line regex rules exist in `sastScanner.ts`-mostly targeting JS/Python while 6 listed languages have zero dedicated rules; comments trigger false positives; SQLi auto-patch overwrites the entire SQL query with `"SELECT * FROM target WHERE id = ?"`; findings lack explicit "Heuristic Detection (Needs Manual Review)" badge separating regex hits from confirmed vulnerabilities.
- **Recommended fix (Priority: Medium | Verified):** Expand language-aware rules, ignore comments/test-mock patterns cleanly, mark all detections explicitly as `heuristic` until triaged, replace destructive hardcoded SQLi replacement with parameterized template guidance, and unify persistence.

### Module 15 - Threat Studio (`DetectionStudio.tsx`)
- **What exists:** Sigma rule editor textarea, YARA rule textarea, STRIDE threat matrix notes, MITRE ATT&CK tactic tagging.
- **What is wrong:** Zero Sigma YAML or YARA structural validation; `handleResetCurrent` function defined at line 138 is unused dead code; no rule import/export; no detection coverage analysis across engagement findings.
- **Recommended fix (Priority: Medium | Verified):** Parse/validate Sigma rules via `js-yaml` + required Sigma field schema checks, remove dead `handleResetCurrent` code, add Sigma/YARA `.yml`/`.yar` import/export, and cross-link threat rules to findings.

### Module 16 - Remediation Hub (`RemediationHub.tsx`, `RegressionTestGenerator.ts`)
- **What exists:** Remediation planner, secure-code diff viewer, Pytest/Jest regression test generation (`RegressionTestGenerator`), status lifecycle tracker (`open`, `triaged`, `remediated`, `verified`).
- **What is wrong:** Reads `nexus_security_report` once on mount (or falls back to `DEFAULT_FINDINGS`) and keeps status changes strictly in React `useState`-never writing updates back to `nexus_security_report` or `StorageManager`! `synthesizeDiff()` ignores `finding.patchDiff` from SAST/Report.
- **Recommended fix (Priority: Critical | Verified):** Subscribe live to canonical engagement findings, persist every status/remediation verification update directly back to canonical storage (updating Dashboard, Report, and Checklist status synchronously), and prefer real attached `patchDiff` before synthetic templates.

### Module 17 - Knowledge Base (`KnowledgeBase.tsx`, `KnowledgeBaseData.ts`)
- **What exists:** Searchable CWE / OWASP cards with attack explanation, vulnerable vs secure code samples, and "File Template Finding" action.
- **What is wrong:** Contains only 10 hardcoded entries; "File Finding" triggers dead `finding:added` event (`ARCH-02` - findings never saved); not embedded/linked contextually from SAST/API/Checklist modules.
- **Recommended fix (Priority: Medium | Verified):** Fix "File Finding" persistence, expand authoritative CWE/OWASP reference entries, and add contextual quick-lookup drawer/links inside `CodeAuditor`, `ApiStudio`, `ChecklistTracker`, and `RemediationHub`.
