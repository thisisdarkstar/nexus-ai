# Nexus AI - Architecture & Engineering Audit (Phase 1)

**Repository:** `https://github.com/thisisdarkstar/nexus-ai`  
**Audit Baseline Commit / Workspace:** Clean working tree on `main` (`npm run typecheck`, `npm run test`, `npm run build` pass; `npm run lint` ignores all `.ts`/`.tsx` files)  
**Scope:** Complete codebase audit across React UI shell, state management, persistence (`IndexedDB` & `localStorage`), AI provider layer, chat engine, RAG vault, Pyodide sandbox, Web Worker ingestion, EventBus, Domain logic, and all 17 workbench modules + NoteMap Studio.

---

## 1. Executive Architectural Summary

Nexus AI is built on **React 19 + TypeScript + Vite 8**, engineered with strong intent as a local-first cybersecurity workbench. Several foundational pieces are thoughtfully designed-such as `ExecutionPolicyGuard`, `ScopeEvaluator`, `EvidenceVault`, `AssetGraph`, `OpenApiParser`, sequential FIFO chat queueing in `useChatEngine`, BM25 RAG retrieval in `vaultStore`, custom SVG branding (`NexusLogo`), and project-namespaced `localStorage` (`projectLocalStorage`).

However, deep code inspection reveals **three systemic architectural fractures** that prevent the platform from operating as an integrated workbench today:

1. **Fragmented Multi-Store Persistence ("Split-Brain State")**: Three uncoordinated client stores coexist (`nexus_ai_react_db` v4 in `src/lib/db.ts`, `nexus_security_workbench_db` v1 in `src/core/storage/StorageManager.ts`, and `projectLocalStorage` keys in `localStorage`). Modules read/write different stores for the same concepts (findings, scope, recon assets, checklists), causing silent data divergence and lost updates.
2. **Broken Event & Cross-Module Bridges**: `src/core/bus/events.ts` defines duplicate parallel event topics (`finding:added` vs `workbench:add-finding`, `scope:added` vs `workbench:add-scope`, `recon:assets-added` vs `workbench:add-recon-assets`). Multiple modules publish events with zero storage writes and zero active subscribers when target modules are unmounted-resulting in user-visible "Success" toasts while findings disappear.
3. **Zero TypeScript Linting & Monolithic UI Coupling**: `eslint.config.js` restricts linting solely to `**/*.{js,jsx}`, leaving all 100+ `.ts`/`.tsx` files unlinted (with `63` explicit `any` occurrences observed in `src/`). Meanwhile, 23 source files exceed 450 lines, concentrating UI, business logic, parsing, and persistence side effects inside monolithic components (`CopilotDrawer.tsx` 1,136 lines, `MindmapCanvas.tsx` 1,083 lines, `ReconHub.tsx` 951 lines, `HttpStudio.tsx` 828 lines, `ReportStudio.tsx` 764 lines).

---

## 2. High-Level Dependency Map

```mermaid
flowchart TD
  App["App.tsx (Shell, Projects, Modals, Keybindings)"]
  WH["WorkbenchHeader"]
  SC["SecurityCanvas (key=currentProjectId, Keep-Alive Map)"]
  CD["CopilotDrawer (NOT keyed by projectId)"]
  NM["NoteMapStudio (Floating FAB / Drawer)"]
  SM["SettingsModal & CommandPalette"]

  App --> WH
  App --> SC
  App --> CD
  App --> NM
  App --> SM

  CD --> UCE["useChatEngine (FIFO Queue, Branches, RAG, Context)"]
  UCE --> PM["ProviderManager -> OpenAIProvider / ChromeAIProvider"]
  UCE --> VS["vaultStore (BM25 RAG -> projectLocalStorage)"]
  UCE --> DB1["db.ts (IDB: nexus_ai_react_db v4)"]

  SC --> MODS["17 Security Modules"]
  MODS -->|"Dashboard, Graph, Workflow, Ingestion"| SMGR["StorageManager (IDB: nexus_security_workbench_db v1)"]
  MODS -->|"Report, Scope, Checklist, CodeAuditor, Bridge"| PLS["projectLocalStorage (localStorage)"]
  MODS -->|"Finding/Scope/Switch Events"| EB["EventBus (Parallel Legacy + Modern Events)"]

  ING["IngestionService -> ingestion.worker.ts"] --> AP["artifactParsers.ts"]
  ING --> SMGR
  ADPT["src/adapters/ (NucleiAdapter, SemgrepAdapter)"] -.->|"DEAD CODE (tests only)"| MODS

  RPL["ReplayService"] --> EPG["ExecutionPolicyGuard"]
  RPL --> SE["ScopeEvaluator"]
  RPL --> SMGR

  SBX["SandboxTerminal -> usePyodide"] --> PW["pyodideWorker.ts (CDN v0.27.2)"]
```

### Data Flow Traces

1. **AI Chat Flow**: `CopilotDrawer` -> `useChatEngine.handleSend()` -> reads `projectLocalStorage` keys + `aiContextRegistry` static prompt + `vaultStore.retrieveRelevantChunks()` + conversation window trim -> `ProviderManager` -> `OpenAIProvider` / `ChromeAIProvider` -> stream chunk parsing (`thinkingParser`) -> `db.saveChat()` -> `MessageItem` (`renderMarkdown` via `marked` + `DOMPurify` + `highlight.js`).
2. **Finding Lifecycle (Broken)**:
   - Path A (`ReportStudio`, `workbenchBridge.addFinding`): writes `projectLocalStorage['nexus_security_report']` -> publishes `'workbench:add-finding'`. **Never writes to `StorageManager` (`findings` IDB store).**
   - Path B (`ApiStudio`, `AssetGraphViewer`, `KnowledgeBase`): calls `eventBus.publish('finding:added', ...)` -> **writes to NEITHER `projectLocalStorage` NOR `StorageManager`!**
   - Path C (`SecurityDashboard`, `IngestionService`, `ArtifactIngestModal` drop): writes/reads `StorageManager` IDB `'findings'` store -> **invisible to `ReportStudio`**.
   - Path D (`RemediationHub`): reads `nexus_security_report` on mount (falling back to `DEFAULT_FINDINGS`) -> mutates React local state only -> **changes lost on reload/project switch**.
3. **Artifact Ingestion Flow (Duplicated & Conflicting)**:
   - Drop/select file in `ArtifactIngestModal` immediately runs `ingestionService.ingestFile(text, fileName)` **without `projectId`**, writing directly into `StorageManager` under `'default'` engagement before the user confirms!
   - Clicking **Confirm Import** then writes a *second copy* via `workbenchBridge` into `projectLocalStorage` under the active project.

---

## 3. Codebase Structural Metrics

- **Phase 6 Modularization & Type-Safety Update:**
  - `oxlint -c .oxlintrc.json src` and `eslint .` achieve **`0` errors and `0` warnings** across the source tree (all legacy `any` escapes and `react/set-state-in-effect` / `exhaustive-deps` warnings resolved).
  - Extracted cohesive UI subcomponents from top monolithic modules: [CopilotFocusSidebar.tsx](file:///d:/Projects/nexus-ai/src/components/copilot/CopilotFocusSidebar.tsx), [CopilotInputDock.tsx](file:///d:/Projects/nexus-ai/src/components/copilot/CopilotInputDock.tsx), [HttpRightPane.tsx](file:///d:/Projects/nexus-ai/src/components/security/HttpRightPane.tsx), [FindingDetailEditor.tsx](file:///d:/Projects/nexus-ai/src/components/security/FindingDetailEditor.tsx), [HtmlReportPreview.tsx](file:///d:/Projects/nexus-ai/src/components/security/HtmlReportPreview.tsx), [ExecutionPolicySection.tsx](file:///d:/Projects/nexus-ai/src/components/settings/ExecutionPolicySection.tsx), and [CompanionRunnerSection.tsx](file:///d:/Projects/nexus-ai/src/components/settings/CompanionRunnerSection.tsx).

- **Phase 1 Audit Baseline (Historical Record):**
  - Source Files: 100+ TS/TSX modules + 33 files in `src/test/` (32 test files, 112 tests passing at audit baseline).
- **Oversized Files (>= 450 lines, 23 files)**:
  - `src/components/copilot/CopilotDrawer.tsx` - 1,136 lines
  - `src/components/notemap/MindmapCanvas.tsx` - 1,083 lines
  - `src/components/security/ReconHub.tsx` - 951 lines
  - `src/lib/security/reportGenerator.ts` - 882 lines
  - `src/lib/security/artifactParsers.ts` - 867 lines
  - `src/components/security/HttpStudio.tsx` - 828 lines
  - `src/components/SettingsModal.tsx` - 817 lines
  - `src/components/security/ReportStudio.tsx` - 764 lines
  - `src/App.tsx` - 743 lines
  - `src/hooks/useChatEngine.ts` - 743 lines
  - `src/components/security/ApiStudio.tsx` - 699 lines
  - `src/components/security/AssetGraphViewer.tsx` - 699 lines
  - `src/components/security/ChecklistTracker.tsx` - 634 lines
  - `src/components/chat/MessageItem.tsx` - 619 lines
  - `src/components/notemap/NoteMapStudio.tsx` - 574 lines
  - `src/domain/workflow/PipelineRunner.ts` - 533 lines
  - `src/components/security/SecurityCanvas.tsx` - 531 lines
  - `src/components/security/RemediationHub.tsx` - 515 lines
  - `src/lib/notemap/layout.ts` - 508 lines
  - `src/components/security/DecoderHub.tsx` - 479 lines
  - `src/components/security/SecurityDashboard.tsx` - 469 lines
  - `src/components/security/PayloadCrafter.tsx` - 462 lines
  - `src/components/copilot/ModelArena.tsx` - 450 lines
- **Type Safety Debt**: `63` `any` usages across `src/`; `tsconfig.json` disables `noUnusedLocals` & `noUnusedParameters`; `eslint.config.js` skips all TS/TSX files.

---

## 4. Detailed Architecture & Bug Findings

### ARCH-01 - Split-Brain Persistence Across Two IndexedDB Databases and `projectLocalStorage`
- **File & Component:** `src/lib/db.ts`, `src/core/storage/StorageManager.ts`, `src/lib/security/workbenchBridge.ts`, `src/lib/security/engagementBundle.ts`
- **Status:** **Remediated in Phase 2 (Verified)** (`StorageManager` IDB v2 + `${projectId}::` scoping + `tx.oncomplete` + `workbenchBridge` write-through + `StorageMigration` v3)
- **Priority:** Critical
- **What is wrong:** Application state is split across:
  1. `nexus_ai_react_db` v4 (`db.ts`) for `chats`, `projects`, `settings`.
  2. `nexus_security_workbench_db` v1 (`StorageManager.ts`) for `assets`, `findings`, `scope`, `evidence`, `checklists`.
  3. `projectLocalStorage` (`localStorage` prefixed with `nexus_p:<id>:`) for `nexus_security_report`, `nexus_security_scope`, `nexus_security_checklist`, `nexus_security_recon_assets`, `nexus_security_notemap_v1`, `nexus_rag_vault_docs_v1`, etc.
  Furthermore, `StorageManager.ts` defines a `checklists` object store in its schema but lacks `getChecklists()` / `saveChecklists()` methods, `db.ts` resolves `saveChat` on `req.onsuccess` instead of `tx.oncomplete` (risking premature resolution before disk flush), and `StorageManager.clearAssets()` performs a cursor/list read-then-delete race rather than atomic scoped deletion or indexed cursor delete.
- **Why it matters:** Findings created in Reports never show up on Dashboard; assets ingested via `IngestionService` aren't visible to `ReportStudio` or `ScopeManager`; exports in `engagementBundle.ts` export `evidence` from IDB but omit `evidence` during `importEngagementBundle()`, while ignoring IDB-only findings/scope.
- **How to reproduce:**
  1. Open `ReportStudio` and add a new finding (`localStorage`).
  2. Switch to `SecurityDashboard` (reads `StorageManager` IDB `findings`).
  3. The finding does not appear in Dashboard counts or severity breakdown.
- **Recommended solution:** Consolidate engagement entities (findings, reports, scope, checklists, evidence, recon assets, notemap) behind a single repository/facade backed by IndexedDB (`StorageManager` / unified schema) with reactive subscriptions, atomic `tx.oncomplete` transactions, complete idempotent migration from `projectLocalStorage`, and full bundle export/import parity (including `evidence`).

---

### ARCH-02 - Silent Finding Loss from Parallel EventBus Channels Without Persistence
- **File & Component:** `src/core/bus/events.ts`, `src/lib/security/workbenchBridge.ts`, `src/components/security/ApiStudio.tsx` (lines 291–306), `src/components/security/AssetGraphViewer.tsx` (lines 673–685), `src/components/security/KnowledgeBase.tsx` (lines 113–132)
- **Status:** **Remediated in Phase 2 (Verified)** (`workbenchBridge.addFinding()`/`updateFinding()` + canonical sync across Dashboard, ReportStudio, RemediationHub, ApiStudio, AssetGraphViewer, KnowledgeBase, ChecklistTracker)
- **Priority:** Critical
- **What is wrong:** `events.ts` defines overlapping events (`finding:added` vs `workbench:add-finding`, `scope:added` vs `workbench:add-scope`, `recon:assets-added` vs `workbench:add-recon-assets`, `open-security` vs `workbench:switch-tab`). `ApiStudio`, `AssetGraphViewer`, and `KnowledgeBase` call `eventBus.publish('finding:added', ...)` directly without calling `workbenchBridge.addFinding()` or `storageManager.saveFinding()`. No persistent store or `ReportStudio` (`workbench:add-finding`) subscribes to `finding:added`. Likewise, `workbenchBridge.updateChecklistItem()` publishes `workbench:update-checklist` without persisting, silently dropping updates when `ChecklistTracker` hasn't been mounted yet.
- **Why it matters:** Users click "File Finding" in API Studio, Asset Graph, or Knowledge Base, see a confirmation toast, and permanently lose the finding.
- **How to reproduce:**
  1. Open `ApiStudio`, select any endpoint finding, and click **File Finding**.
  2. Navigate to `ReportStudio` and `SecurityDashboard`.
  3. Neither module contains the filed finding.
- **Recommended solution:** Eliminate duplicate EventBus channels; make domain services own mutations (write to canonical repository first, then broadcast a single normalized domain change event such as `domain:finding-upserted`), and remove direct UI-to-bus ad-hoc mutations.

---

### ARCH-03 - ArtifactIngestModal Pre-Writes to `'default'` Project Before Confirmation and Duplicates Data
- **File & Component:** `src/components/security/ArtifactIngestModal.tsx` (lines 34–93), `src/services/IngestionService.ts`
- **Status:** **Remediated in Phase 2 (Verified)** (`parseFile()` memory-only preview + confirmation write strictly to `getActiveProjectId()` via `workbenchBridge`)
- **Priority:** High
- **What is wrong:** On file selection (before the user reviews summary or clicks Import), `ArtifactIngestModal` invokes `ingestionService.ingestFile(text, file.name)` without passing `projectId`, committing parsed findings/assets/scope into `'default'` IndexedDB even if the user clicks **Cancel**. When the user clicks **Confirm Import**, `handleConfirmImport` writes a duplicate set of records via `workbenchBridge` into `projectLocalStorage` for the currently active project. Additionally, `isProcessing` and `progressMessage` state variables are updated in the component but never rendered in JSX.
- **Why it matters:** Contaminates the `'default'` engagement whenever a user previews an artifact in another engagement; causes double-write divergence between IDB and `localStorage`.
- **How to reproduce:**
  1. Switch to Project B, open `ArtifactIngestModal`, select a Burp/Nmap/Nuclei file, then click **Cancel**.
  2. Switch to `'default'` engagement and inspect IDB `nexus_security_workbench_db` - parsed artifacts were already written to `'default'`.
- **Recommended solution:** Separate pure worker parsing (`parseOnly` without DB writes) for modal preview from transactional commit into the active `projectId` upon user confirmation; wire loading/progress UI feedback using the existing `isProcessing` / `progressMessage` states.

---

### ARCH-04 - Cross-Module Routing & Action Button Props Mismatches
- **File & Component:** `src/App.tsx` (line 728), `src/components/security/SecurityCanvas.tsx` (line 187), `src/components/chat/MessageItem.tsx` (lines 155–190), `src/components/CommandPalette.tsx`
- **Status:** **Remediated in Phases 2–3 (Verified)** (`SecurityCanvas` `initialCode` forwarding to `SandboxTerminal` & `ReportStudio`, `MessageItem` `"Decode"` `{ input }`, `QuickAiHud` `initialResponse`, and `CommandPalette` `'open-arena'` wired)
- **Priority:** High
- **What is wrong:**
  1. `SecurityCanvas.tsx:187` renders `<SandboxTerminal initialCode={sandboxCode} ... />` where `sandboxCode` is local state populated only by `DecoderHub`, ignoring `SecurityCanvas`'s own `initialCode` prop (`securityInitialCode` set by `MessageItem` / `ActionCard` "Sandbox" action).
  2. `MessageItem.tsx` "Decode" button dispatches `open-security` with `{ tab: 'decoders', code }`, whereas `App.tsx` / `SecurityCanvas.tsx` read `input` (`initialDecoderInput`), dropping the code.
  3. `MessageItem.tsx` "Report" button dispatches `{ tab: 'reports', code }`, which `ReportStudio` does not consume.
  4. `App.tsx:728` `onOpenFullCopilotWithPrompt={(prompt) => ...}` ignores its 2nd parameter (`initialResponse`) passed by `QuickAiHud`.
  5. `CommandPalette.tsx` "Dual-Model Comparison Arena" triggers `open-quick-hud` rather than switching `CopilotDrawer` to its Arena mode/tab.
- **Why it matters:** Action buttons embedded across Copilot code blocks and the Command Palette silently fail to transfer code/responses to target workbench modules.
- **How to reproduce:** Generate a Python block in Copilot chat and click its `🐍 Sandbox` or `🔄 Decode` button - the target tool opens empty (unless CodeAuditor was targeted).
- **Recommended solution:** Unify navigation payloads behind a single typed helper (`openWorkbenchModule({ tab, payload, targetProjectId })`) and pass initial payloads cleanly to `DecoderHub`, `SandboxTerminal`, `ReportStudio`, and `CopilotDrawer`.

---

### ARCH-05 - Project Switching Leaks State in `App.tsx` and `CopilotDrawer`
- **File & Component:** `src/App.tsx` (lines 96, 240–274, 527–537), `src/hooks/useChatEngine.ts` (lines 265–365, 696–705)
- **Status:** **Remediated in Phase 2 (Verified)** (`useChatEngine` project-switch stream abort/flush + lossless `headSnapshot` branching + cross-model retry metadata + atomic `db.updateChatTitle()`; `App.tsx` `selectProject` & `useEffect`)
- **Priority:** High
- **What is wrong:**
  1. `App.tsx:96` calls `setActiveProjectId(currentProjectId)` synchronously *inside render*, which breaks React purity / Concurrent Mode invariants if other hooks read `getActiveProjectId()` before commit or on aborted renders.
  2. `SecurityCanvas` (line 527) carries `key={currentProjectId}` (forcing clean remount per project), whereas `CopilotDrawer` (line 537) does NOT carry `key={currentProjectId}` and `useChatEngine` does not abort active streams when `currentProjectId` changes, allowing an in-flight AI response started in Project A to stream into Project B's view/state.
  3. `App.tsx:269` (`refreshScopeCount`) subscribes to `scope:added` but NOT `workbench:add-scope`, and merges IDB + `localStorage` inaccurately.
  4. `useChatEngine` cross-model retry persists `settings.provider`/`settings.openaiModel` rather than `retryProvider`/`retryModel`; `handleSwitchBranch` overwrites the active assistant message content without first saving the previous head into `branches` (losing the latest generation when switching back); `handleSend` closes over a stale `currentChatId` on brand-new chats during queued flushes.
- **Why it matters:** Causes data cross-contamination between client engagements, stale scope badges in the workbench header, and lost conversation branches.
- **How to reproduce:** Start a slow stream in Copilot under Project A, immediately switch to Project B in Header/Settings, observe stream updates continuing across engagement boundary.
- **Recommended solution:** Move project synchronization into `useEffect` (plus explicit project context passed into services rather than ambient global singleton alone), abort active AI requests cleanly on engagement change, key/reset project-scoped Copilot state cleanly, and fix `handleSwitchBranch` & retry metadata persistence in `useChatEngine`.

---

### ARCH-06 - `engagementBundle.ts` Incomplete Export/Import Parity and Side Effects
- **File & Component:** `src/lib/security/engagementBundle.ts` (lines 70–234)
- **Status:** **Remediated in Phase 2 (Verified)** (`restoreEvidence()`, `vaultStore` reload, `switchToTab=false`, merged IDB + localStorage export/import, `'engagement:imported'`)
- **Priority:** High
- **What is wrong:**
  1. Export reads `evidence` from IndexedDB (`storageManager.getEvidence`), but `importEngagementBundle()` (lines 136–234) **never restores `evidence`**!
  2. Export reads `report`, `scopeItems`, `checklistItems` only from `projectLocalStorage`, missing records ingested only into `StorageManager` IDB (`IngestionService`).
  3. Import invokes `workbenchBridge.loadHttp(bundle.httpRequest)` (line 191), which triggers a UI tab-switch side effect to `http_studio` during file import.
  4. Import restores `vaultDocs` into storage but does not call `vaultStore.reloadForProject()`, leaving stale in-memory RAG chunks active until manual reload.
  5. Note `apiKeyStore` is separate (`sessionStorage`), which is good, though `httpRequest` / `report` / `codeAuditor` blobs should warn users about sensitive tokens/cookies inside HTTP raw requests before export.
- **Why it matters:** Exporting an engagement to back up evidence hashes/artifacts or transfer work between machines silently drops cryptographic evidence records and leaves RAG memory stale.
- **How to reproduce:** Attach evidence in `EvidenceVault` (`StorageManager`), export `.nexus` JSON, import into a fresh browser/project - `evidence` table in IDB remains empty.
- **Recommended solution:** Read/write all engagement domains via the canonical persistence layer during export/import, include `evidence` + schema version checksum + validation (`zod` or typed validator), strip side-effect tab switches on import, and reload `vaultStore` + emit a single `engagement:imported` refresh event.

---

### ARCH-07 - AI Provider Layer Gaps (`OpenAIProvider`, `ChromeAIProvider`, Model Profiles, Ollama Assumption)
- **File & Component:** `src/lib/providers/OpenAIProvider.ts` (lines 14–15, 166–179, 291), `src/lib/providers/ChromeAIProvider.ts` (lines 31–78), `src/lib/providers/ProviderManager.ts`, `src/components/copilot/CopilotDrawer.tsx` (lines 258–260)
- **Status:** **Remediated in Phase 2 (Verified)** (composite `endpointId::modelId` map, `classifyEndpointLocality()`, privacy-gated `streamWithProfileFailover()`, smart `fetchOllamaModelDetails()`, `ChromeAIProvider.destroySession()` + token budget, unified `estimateTokens`)
- **Priority:** High
- **What is wrong:**
  1. `OpenAIProvider.modelEndpointMap` keys solely by `model.id`. When multiple OpenAI-compatible endpoints expose the same model name (e.g., `llama3.2` on both local Ollama and LM Studio, or fallback endpoint vs primary), routing collides silently.
  2. `OpenAIProvider.ts:291` error reporting interpolates `this.model` instead of `effectiveModel`, misreporting failed fallback or per-request overrides.
  3. `ChromeAIProvider.ts:31-78` recreates `this.session` on every `streamPrompt` without calling `.destroy()` on the prior session (risking Chrome built-in AI session/VRAM leaks) and loops unconditionally over all `messages` with zero context-window budgeting.
  4. `CopilotDrawer.tsx:258-260` unconditionally fetches `${rootUrl}/api/tags` on `settings.openaiBaseUrl` without timeout or provider detection, spamming 404/CORS requests against LM Studio, vLLM, or OpenRouter.
  5. No model profile abstraction exists (e.g., General, Security Research, Code Analysis, Vulnerability Analysis, Report Generation, Fast Response) and no opt-in/privacy-preserving fallback orchestrator exists across providers.
  6. Two inconsistent token estimators exist (`src/lib/tokens.ts` vs `src/lib/rag/documentChunker.ts`).
- **Why it matters:** Multi-endpoint setups suffer silent model collisions, resource leaks in Chrome Nano, unnecessary network failures in telemetry, and inability to tune models per cybersecurity task without sacrificing local-first privacy guarantees.
- **How to reproduce:** Configure two endpoints in `SettingsModal` both listing `qwen2.5:7b`, or configure LM Studio (`:1234/v1`) and watch DevTools Network tab for `/api/tags` failures.
- **Recommended solution:** Refactor `ProviderManager` with compound `(endpointId, modelId)` addressing, capability metadata (streaming, context size, local vs remote privacy boundary), health/timeout/abort controllers, cleanup lifecycle hooks, unified token estimation, and configurable **Model Profiles** mapped per task/module without silent cloud fallback.

---

### ARCH-08 - Dead Scanner Adapter Architecture (`src/adapters`)
- **File & Component:** `src/adapters/ScannerAdapter.ts`, `src/adapters/nuclei/NucleiAdapter.ts`, `src/adapters/semgrep/SemgrepAdapter.ts`, `src/adapters/gitleaks/GitleaksAdapter.ts`, `src/adapters/har/HarAdapter.ts`, `src/core/workers/ingestion.worker.ts`, `src/lib/security/artifactParsers.ts`
- **Status:** **Remediated in Phase 5 (Verified)** (`ScannerAdapterRegistry` unified across `ingestion.worker.ts` and `parseSecurityArtifactAsync`, added `GitleaksAdapter` and `HarAdapter`, delegated OpenAPI YAML/JSON parsing to `OpenApiParser`, removed divergent `DOMParser` branches, and fixed CDATA/capture-group extraction in `parseBurpXmlRegex` and `parseNmapXmlRegex`)
- **Priority:** Medium
- **What is wrong:** `src/adapters/` implements a clean `ScannerAdapter` interface and `scannerAdapterRegistry` (`NucleiAdapter`, `SemgrepAdapter`), yet zero application files import `src/adapters`-only `src/test/scannerAdapters.test.ts` does. Meanwhile, `ingestion.worker.ts` delegates exclusively to monolithic `artifactParsers.ts` (867 lines), which duplicates Nuclei/SARIF parsing AND relies on browser-only `DOMParser` for Burp/Nmap XML (unavailable inside Web Workers, forcing divergent regex fallback paths!).
- **Why it matters:** Creates competing parser implementations, breaks DOMParser XML parsing in Web Workers, and wastes maintainable adapter abstractions.
- **How to reproduce:** Search `src/` for `scannerAdapterRegistry` - only `src/adapters/` and `src/test/scannerAdapters.test.ts` match.
- **Recommended solution:** Consolidate scanner/artifact ingestion onto `ScannerAdapterRegistry` using worker-safe XML/JSON/YAML parsers (`js-yaml` for OpenAPI YAML, lightweight worker-safe XML parser for Burp/Nmap), retiring duplicated parser logic in `artifactParsers.ts`.

---

### ARCH-09 - ESLint Blind Spot Over All TypeScript & React Source Files
- **File & Component:** `eslint.config.js` (line 10), `tsconfig.json` (lines 11–12), `package.json`
- **Status:** **Remediated in Phase 2 (Verified)** (`oxlint@^1.97.0` with `.oxlintrc.json` integrated into `npm run lint` across all 156 TS/TSX files)
- **Priority:** High
- **What is wrong:** `eslint.config.js` targets `files: ['**/*.{js,jsx}']`. Running ESLint against `src/**/*.{ts,tsx}` exits with code 1 stating all matching files are ignored. `npm run lint` therefore passes trivially without checking a single TypeScript or React hook file, hiding `63` `any` usages, missing `useEffect` cleanup/dependencies, and unused code (`handleResetCurrent` in `DetectionStudio.tsx`, unread props, etc.).
- **Why it matters:** Regressions in React hooks rules (`rules-of-hooks`, `exhaustive-deps`), `any` escape hatches, and dead code slip through CI unflagged.
- **How to reproduce:** Run `npx eslint "src/**/*.{ts,tsx}"` in `d:\Projects\nexus-ai`.
- **Recommended solution:** Enable `@typescript-eslint` / `typescript-eslint` flat config over `src/**/*.{ts,tsx}` (with `react-hooks` & `react-refresh`), tighten `noUnusedLocals`/`noUnusedParameters` incrementally, and clean up `any` usages cleanly.

---

### ARCH-10 - Asset Graph Render Loop Burns Continuous CPU/GPU and Truncates Subdomains
- **File & Component:** `src/components/security/AssetGraphViewer.tsx`, `src/domain/graph/AssetGraph.ts`
- **Status:** **Remediated in Phase 4 (Verified)** (`extractApexDomain` ccTLD/IP normalization, `port_service`/`ip_address`/`finding`/`source_file` entities, `rAF` pause when settled + visibility pause, `ResizeObserver` guard, explicit demo load, plus paired `ExplorationGraphViewer`)
- **Priority:** Medium
- **What is wrong:**
  1. `AssetGraphViewer` runs a continuous `requestAnimationFrame` physics/draw loop indefinitely even after node velocities/alpha cool to zero, mutating node coordinates continuously on main thread.
  2. `AssetGraph.buildFromFlatAssets()` splits apex domains naively via `.slice(-2)` (collapsing multi-label TLDs like `api.bank.co.uk` into `co.uk`) and ignores `finding`, `ip_address`, `port_service`, and `source_file` nodes even though `src/domain/graph/types.ts` defines them.
- **Why it matters:** Causes continuous laptop fan spin/battery drain whenever Asset Graph tab stays mounted in `SecurityCanvas` Keep-Alive, misgroups regional domains, and fails to visualize asset-to-vulnerability attack paths.
- **How to reproduce:** Open Asset Graph tab (`SecurityCanvas` keeps it mounted afterward); inspect Performance profiler / CPU usage continuously ticking `requestAnimationFrame`.
- **Recommended solution:** Pause `rAF` once simulation kinetic energy drops below epsilon (and when tab is hidden via `isActive`), restart on drag/zoom/data updates, add proper public-suffix apex extraction, and render finding/IP/port edges cleanly.

---

### ARCH-11 - Context-Aware Copilot Only Injects RAG Chunks + Static Tab Hints
- **File & Component:** `src/hooks/useChatEngine.ts`, `src/lib/security/aiContextRegistry.ts`, `src/components/security/SecurityCanvas.tsx` (lines 172–174)
- **Status:** **Remediated in Phase 3 (Verified)** (`SecurityContextBuilder` + redacted `securityFocusStore` + `useChatEngine` `buildGroundedSystemPrompt` + `CopilotDrawer` telemetry & 1-click security workflows)
- **Priority:** High
- **What is wrong:** Contrary to `README.md` framing of deep live context injection across all workbench tools, pressing **Ask AI** in the Security Workbench header only sends a static generic prompt from `aiContextRegistry.ts` (`getAskAiContext(activeTab)`). Neither `useChatEngine` nor `CopilotDrawer` injects structured live engagement telemetry (active scope rules, top severity findings, active HTTP request/response summary, OWASP completion metrics, or current active tool selection) unless an individual module button constructs an ad-hoc plain-text prompt string.
- **Why it matters:** Users must manually paste target scope, findings, HTTP traces, and checklist progress into chat for virtually every query, risking hallucinated generic advice and duplicated context plumbing.
- **How to reproduce:** Inspect `src/lib/security/aiContextRegistry.ts` and click "Ask AI" in `WorkbenchHeader` while an active HTTP request or critical finding is open - none of the actual engagement records are included in the system/context payload.
- **Recommended solution:** Introduce a centralized, token-budgeted `SecurityContextBuilder` that assembles structured engagement metadata (scope boundaries, top open findings, active module snapshot, checklist summary, prioritized RAG excerpts) with explicit labeling distinguishing verified engagement facts from AI hypotheses.
