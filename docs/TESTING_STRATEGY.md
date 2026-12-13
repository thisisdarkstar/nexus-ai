# Nexus AI - Testing Strategy & Quality Assurance Audit (Phase 1)

---

## 1. Current Baseline Evaluation

Verified by running `npm run typecheck; npm run lint; npm run test; npm run build`:
- **TypeScript (`tsc --noEmit` / `tsgo`)**: Exits `0` (passes cleanly with `strict: true`, though `noUnusedLocals: false` and `noUnusedParameters: false` hide dead code, and `63` `any` usages bypass type safety).
- **ESLint (`eslint .`)**: Exits `0` **only because `eslint.config.js` ignores all TypeScript files** (`files: ['**/*.{js,jsx}']`). Running `npx eslint "src/**/*.{ts,tsx}"` fails with exit code `1` (all matched files ignored).
- **Vitest (`vitest run`)**: `32` test files, `112` tests total - all 112 pass in `28.47s` under `jsdom` + `fake-indexeddb/auto`.
- **Vite Build (`vite build`)**: Exits `0` in `2.98s` (produces chunked JS + worker bundles cleanly).

---

## 2. Inventory & Coverage Audit of Existing Tests (`src/test/`)

### Well-Tested Areas (Unit / Pure Logic)
- `executionPolicy.test.ts` (10 tests): Loopback, cloud metadata (`169.254.169.254`), decimal IP (`2130706433`), disallowed schemes, rate limiting, session budget, mutation approval, audit subscription. *(Gap: did NOT test RFC1918, octal IPv4, IPv6 mapped `::ffff:127.0.0.1`, empty-scope fail-open, or async concurrent TOCTOU races!)*
- `ragEngine.test.ts` (9 tests): Chunker overlap, BM25 retrieval ranking, project/global scoping.
- `thinkingParser.test.ts` (7 tests) & `thinkingBlock.test.tsx` (2 tests): Reasoning tag extraction and UI expansion.
- `openApiParser.test.ts` (5 tests) & `modelArena.test.tsx` (5 tests).
- `assetGraph.test.ts` (4 tests), `contextWindow.test.ts` (4 tests), `cvss.test.ts` (4 tests), `pipelineRunner.test.ts` (4 tests), `projectStorage.test.ts` (4 tests), `customSelect.test.tsx` (4 tests).
- `apiKeyStore.test.ts` (3 tests), `correlation.test.ts` (3 tests), `eventBus.test.ts` (3 tests), `evidenceVault.test.ts` (3 tests), `ingestion.test.ts` (3 tests), `knowledgeBase.test.ts` (3 tests), `notemap.test.ts` (3 tests), `prioritization.test.ts` (3 tests -> wait: 2 tests in `prioritization.test.ts`), `regressionGenerator.test.ts` (3 tests), `scannerAdapters.test.ts` (3 tests), `scopeEvaluator.test.ts` (3 tests).
- `engagementBundle.test.ts` (3 tests): Note-mocks `db` and `storageManager` with `vi.spyOn`, which hides missing `evidence` restore in IDB on `importEngagementBundle()`!
- `persistenceIsolation.test.tsx` (3 tests), `tabPersistence.test.tsx` (2 tests), `phase3Workflow.test.tsx` (2 tests), `fetchWithTimeout.test.ts` (2 tests), `reportGenerator.test.ts` (2 tests), `workbenchBridge.test.ts` (2 tests), `noteMapStudio.test.tsx` (1 test), `skeletonBubble.test.tsx` (1 test).

*(Exact baseline run count verified from vitest output: 32 test files, 112 tests.)*

### Critical Uncovered & Mock-Masked Blind Spots
1. **Zero Tests for AI Provider & Chat Orchestration**:
   - `useChatEngine.ts` (743 lines): Zero unit tests! Notice `tabPersistence.test.tsx` mocks away `useChatEngine` entirely! Consequence: branch-overwrite loss (`handleSwitchBranch`), retry model mismatch, streaming across project switches, and timeout recovery are completely untested.
   - `OpenAIProvider.ts`, `ChromeAIProvider.ts`, `ProviderManager.ts`: Zero tests for SSE stream parsing, `/models` discovery failures, duplicate model names across endpoints, abort cancellation, or Chrome session cleanup.
2. **Zero Real IndexedDB (`db.ts` / `StorageManager.ts` / `StorageMigration.ts`) Lifecycle Tests**:
   - Despite `fake-indexeddb/auto` being installed in `src/test/setup.ts`, almost all tests spy/mock `db` or `storageManager` instead of testing real IndexedDB transactions, schema upgrades (`onupgradeneeded`), `clearAssets()` concurrency, quota errors, or project deletion cleanup (`ProjectCleanup.ts`).
3. **Zero Security Regression Tests for AppSec Sinks**:
   - No test verifies `javascript:` URIs in `reportGenerator.ts` references (`SEC-01`) or `ReconHub` asset URLs (`SEC-02`), `<iframe sandbox>` presence in `ReportStudio`, `DOMPurify` link attributes, RFC1918/octal/IPv6-mapped SSRF blocks (`SEC-03`), fail-closed empty scope (`SEC-04`), or Pyodide hard-termination (`SEC-05`).
4. **No Cross-Module End-to-End Flow Tests**:
   - Zero tests verify: `ApiStudio` / `AssetGraphViewer` / `KnowledgeBase` "File Finding" -> `ReportStudio` & `SecurityDashboard`.
   - Zero tests verify: `RemediationHub` verify fix -> original finding updated in Dashboard/Report.
   - Zero tests verify: `MessageItem` "Sandbox" / "Decode" action buttons actually populate target tool inputs.
   - Zero tests verify: `ArtifactIngestModal` file selection + Cancel does NOT pollute `'default'` project.
5. **10+ UI Modules & Core Helpers Completely Untested**:
   - No tests for `SecurityDashboard`, `ReportStudio`, `ScopeManager`, `ChecklistTracker`, `HttpStudio`, `PayloadCrafter`, `DecoderHub` / `transformers.ts`, `ReconHub` / `jsExtractor.ts`, `NucleiStudio`, `DetectionStudio`, `RemediationHub`, `sastScanner.ts`, `ReplayService.ts`, `markdown.ts`, `sanitize.ts`, `SettingsModal.tsx`, `App.tsx`.

---

## 3. Target Testing Architecture (Phases 2–6)

### Layer 1: Static Gates (CI Must-Pass)
- ESLint flat config covering `src/**/*.{ts,tsx}` with `typescript-eslint`, `react-hooks`, and `no-explicit-any` warnings/errors.
- `tsc --noEmit` with strict checks enabled incrementally for unused locals/params.

### Layer 2: Domain & Security Unit Tests (Vitest, fast `<5s`)
- **`security/executionPolicy.test.ts`**: Expand with RFC1918, CGNAT, IPv6 ULA/mapped, octal IPv4, `.internal`/`.local`, empty-scope fail-closed, concurrent async `Promise.all` TOCTOU burst test.
- **`security/scopeEvaluator.test.ts`**: Empty rules fail-closed, exclusion-only fail-closed, CIDR matching, wildcard host matching, port/path specificity.
- **`security/sanitization.test.ts` (New)**: `reportGenerator` XSS/link-scheme stripping, Markdown `DOMPurify` hooks (`rel="noopener noreferrer"`), Nuclei `js-yaml` special character safety, recon target command-injection rejection.
- **`security/cvss.test.ts`**: CVSS v3.1 edge vectors + full CVSS v4.0 test vectors matching FIRST examples.
- **`security/sastAndDecoders.test.ts` (New)**: `sastScanner` false-positive avoidance (comments), multi-lang rules, non-destructive patch templates; `transformers` (`defang`/`refang`, Base64 UTF-8, JWT claim/alg audits).

### Layer 3: Persistence, Provider & Context Integration Tests (`fake-indexeddb` + mocked `fetch` / Worker)
- **`storage/indexedDbIntegration.test.ts` (New)**: Unmocked `db.ts` + `StorageManager` schema creation, atomic `saveChat`, `StorageMigration` v1->v2 backward-compatible upgrade, `ProjectCleanup` complete deletion across stores, `engagementBundle` full export/import **without mocks** verifying `evidence` restoration & RAG reload.
- **`ai/providerOrchestration.test.ts` (New)**: Multi-endpoint duplicate model routing, SSE streaming, abort controller timeout, offline/fallback respecting privacy boundaries (local -> local allowed, local -> cloud blocked without explicit consent), Chrome AI session disposal, Model Profile routing.
- **`ai/chatEngine.test.tsx` (New)**: `useChatEngine` FIFO queue, `handleSwitchBranch` preserving previous head before switching, cross-model retry metadata accuracy, aborting stream on `currentProjectId` change, `SecurityContextBuilder` token-budgeted injection & AI-vs-verified tags.
- **`sandbox/pyodideLifecycle.test.ts` (New)**: Worker execution, timeout triggering hard `worker.terminate()` + respawn, cancel button.

### Layer 4: Cross-Module & User Workflow Tests (`@testing-library/react`)
- **`workflows/crossModuleLifecycle.test.tsx` (New)**: End-to-end state flow inside real provider/store context:
  1. `ArtifactIngestModal` preview + cancel leaves `'default'` project untouched -> confirm writes to active project IDB & updates Scope/Assets/Graph.
  2. `ApiStudio` / `AssetGraphViewer` / `KnowledgeBase` "File Finding" persists and renders immediately in `ReportStudio` AND `SecurityDashboard`.
  3. `RemediationHub` marks finding `verified` -> persists and reflects in `SecurityDashboard` & `ReportStudio` & checklist item.
  4. `MessageItem` `🐍 Sandbox` / `🔄 Decode` populates target tools (`SecurityCanvas` routing).
  5. `WorkflowStudio` cancels mid-run and isolates HTTP replay behind scope guard.

---

## 4. Release Quality Gate Criteria

Every phase in `IMPROVEMENT_ROADMAP.md` cannot be marked complete until:
1. `npm run typecheck` exits `0`.
2. `npm run lint` (`eslint . && oxlint -c .oxlintrc.json src`) exits `0`.
3. `npm run test` executes cleanly with zero skipped assertions or relaxed mocks covering the changed subsystem.
4. `npm run build` completes with clean chunking and zero bundler warnings on workers/imports.
5. `npm audit --omit=dev` has `0` high/critical runtime vulnerabilities.

---

## 5. Implemented Test Suites (Phases 2–6 Evolution)

In addition to the Phase 1 baseline tests (`src/test/`), the following integration and regression suites enforce every remediation and autonomous workflow end-to-end:
- **AppSec & Hardening:** [urlSanitizerAndReports.test.ts](file:///d:/Projects/nexus-ai/src/test/urlSanitizerAndReports.test.ts), [executionPolicy.test.ts](file:///d:/Projects/nexus-ai/src/test/executionPolicy.test.ts), [scopeEvaluator.test.ts](file:///d:/Projects/nexus-ai/src/test/scopeEvaluator.test.ts), [pyodideLifecycle.test.ts](file:///d:/Projects/nexus-ai/src/test/pyodideLifecycle.test.ts), [phase6SecurityAndUi.test.tsx](file:///d:/Projects/nexus-ai/src/test/phase6SecurityAndUi.test.tsx) (bundle credential redaction, Markdown pipe escaping, companion runner URL validation, `FindingDetailEditor` evidence SHA-256 verification).
- **Canonical Persistence & Adapters:** [canonicalPersistence.test.tsx](file:///d:/Projects/nexus-ai/src/test/canonicalPersistence.test.tsx), [persistenceIsolation.test.tsx](file:///d:/Projects/nexus-ai/src/test/persistenceIsolation.test.tsx), [engagementBundle.test.ts](file:///d:/Projects/nexus-ai/src/test/engagementBundle.test.ts), [phase5Integrations.test.tsx](file:///d:/Projects/nexus-ai/src/test/phase5Integrations.test.tsx) (Gitleaks, HAR 1.2, OpenAPI YAML >50 paths, worker XML, CVSS 4.0, WebCrypto JWT HMAC, companion runner).
- **AI Providers, Context & Autonomous Core:** [providerOrchestration.test.ts](file:///d:/Projects/nexus-ai/src/test/providerOrchestration.test.ts), [contextWindow.test.ts](file:///d:/Projects/nexus-ai/src/test/contextWindow.test.ts), [chatEngine.test.tsx](file:///d:/Projects/nexus-ai/src/test/chatEngine.test.tsx), [contextAndEpistemics.test.tsx](file:///d:/Projects/nexus-ai/src/test/contextAndEpistemics.test.tsx), [autonomousEngine.test.tsx](file:///d:/Projects/nexus-ai/src/test/autonomousEngine.test.tsx), [phase3Workflow.test.tsx](file:///d:/Projects/nexus-ai/src/test/phase3Workflow.test.tsx).
