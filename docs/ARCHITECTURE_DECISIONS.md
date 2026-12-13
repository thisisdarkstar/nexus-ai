# Nexus AI - Architecture Decision Records (ADRs)

---

## ADR-001: Single Canonical Engagement Repository Over Split IndexedDB / `localStorage` Stores

- **Status:** Proposed (Phase 2 Core Refactor)
- **Context:** Currently Nexus AI maintains two IndexedDB databases (`nexus_ai_react_db` in `src/lib/db.ts`, `nexus_security_workbench_db` in `src/core/storage/StorageManager.ts`) PLUS project-scoped `localStorage` keys (`nexus_security_report`, `nexus_security_scope`, `nexus_security_checklist`, `nexus_security_recon_assets`, `nexus_security_notemap_v1`, `nexus_rag_vault_docs_v1`). Different modules read/write different stores for identical domain entities (findings, scope, assets, checklists), causing silent divergence, stale dashboards, and dropped evidence on import.
- **Decision:** Establish an unified, strongly typed **Engagement Repository Service** backed by IndexedDB (`nexus_security_workbench_db` v2+ + chat store compatibility via idempotent migration), exposing atomic multi-store/tx persistence (`tx.oncomplete` awaited) and reactive subscription hooks (`useEngagementStore` / repository listeners) per `projectId`.
  - Keep `nexus_ai_react_db` chats/projects intact via backward-compatible versioned migrations.
  - Perform idempotent one-time per-project migration moving `localStorage` findings/report metadata, scope, checklists, recon assets, and notemaps into IndexedDB (retaining fallback read hydration during transition so existing browser data is never lost).
  - Reserve `localStorage` strictly for lightweight fast-boot UI preferences (theme, active tab, sidebar collapse) and `sessionStorage` exclusively for ephemeral API keys (`apiKeyStore`).
- **Consequences:**
  - Single source of truth for Dashboard, Report Studio, Scope Manager, Checklist, Recon Hub, Asset Graph, Workflows, Remediation Hub, and `.nexus` bundle export/import.
  - Eliminates 5 MB `localStorage` quota failure risks when engagements grow to hundreds of HTTP traces, endpoints, and notes.
  - Enables optional client-side AES-GCM encryption at rest (keyed by passphrase via PBKDF2/WebCrypto without storing raw passphrases) at a single storage boundary in Phase 4/5.

---

## ADR-002: Modular AI Provider Orchestration, Profiles, and Privacy-Preserving Fallback

- **Status:** Proposed (Phase 2)
- **Context:** `OpenAIProvider` merges multiple configured endpoints into a flat `modelEndpointMap` keyed solely by `model.id`, causing collisions; `ChromeAIProvider` leaks sessions and skips context window accounting; `CopilotDrawer` probes Ollama `/api/tags` on all OpenAI endpoints; and there is no task-specific profile routing.
- **Decision:**
  1. Address models using explicit `(providerType, endpointId, modelId)` descriptors (`ResolvedModelTarget`), storing endpoint locality classification (`local` loopback/LAN vs `remote` SaaS/cloud).
  2. Define configurable **Model Profiles** (`general`, `security_research`, `code_analysis`, `vuln_analysis`, `report_generation`, `fast_response`) specifying preferred model target, system instruction overlay, temperature/maxTokens defaults, and allowable fallback list.
  3. **Strict Privacy Fallback Rule:** Never automatically fail over from a `local` provider/endpoint (Ollama, LM Studio, Chrome Nano) to a `remote` external API without explicit user opt-in (`allowRemoteFallback: false` by default). Automatic fallback is allowed only across equivalent/higher privacy tiers (e.g., primary Ollama -> secondary LM Studio or Chrome Nano if opted in) with a clear UI indicator explaining which endpoint answered.
  4. Replace unconditional `/api/tags` polling with provider-aware health checks supporting AbortController timeouts and model capability flags (`supportsStreaming`, `contextWindow`).

---

## ADR-003: Token-Budgeted Security Context Builder & AI-vs-Verified Epistemic Boundary

- **Status:** Proposed (Phase 3)
- **Context:** Global `Ask AI` injects only static text (`aiContextRegistry.ts`) plus RAG vault chunks, while module-specific prompts manually concatenate arbitrary text. Worse, AI-generated or heuristic findings share identical schema/badges with verified pentest findings.
- **Decision:**
  1. Introduce `SecurityContextBuilder` that compiles a prioritized, token-budgeted context envelope (using one canonical tokenizer utility) containing:
     - **Verified Engagement Envelope:** Active engagement name, authorization scope rules (explicit inclusions/exclusions), severity summary counts.
     - **Active Focus Artifact:** Currently selected finding / HTTP request+response / OpenAPI endpoint / SAST snippet / failed OWASP check, truncated deterministically to budget.
     - **Prioritized RAG Retrieval:** Top-k `vaultStore` chunks bounded strictly within remaining context window after reserving response headroom.
  2. Enforce an explicit **`verificationStatus`** enum on `VulnerabilityFinding`:
     - `'verified'` (manually confirmed / cryptographic evidence / confirmed HTTP PoC)
     - `'manual_review'` (tester draft / pending validation)
     - `'heuristic'` (SAST regex / automated OpenAPI lint / asset flag)
     - `'ai_hypothesis'` (AI-generated correlation or triage suggestion)
  3. Prohibit AI helpers or automated heuristics from tagging findings as `'verified'` or fabricating reproducible evidence/traces.

---

## ADR-004: Fail-Closed Execution PolicyGuard & Honest Browser Sandbox Boundaries

- **Status:** Proposed (Phase 2)
- **Context:** `ExecutionPolicyGuard` currently checks scope only if `scopeRules.length > 0`, skips RFC1918/IPv6-ULA/octal IPv4 ranges, and validates limits non-atomically before async `fetch`; `ScopeEvaluator` defaults to `inScope: true` when empty or exclusion-only; `usePyodide` leaves runaway loops spinning in background workers without `terminate()`.
- **Decision:**
  1. **Fail-Closed Policy:** `ScopeEvaluator.isTargetInScope` returns `inScope: false` unless at least one positive inclusion rule matches and no exclusion rule matches. `ReplayService` / `PipelineRunner` reject execution if scope lookup fails or engagement scope is empty.
  2. **Exhaustive Client SSRF Guard:** Normalize dotted/hex/octal/integer IPv4 and IPv6/mapped-IPv4 targets before network dispatch, blocking loopback, link-local, metadata, RFC1918, CGNAT, ULA, and `.local`/`.internal` suffixes unless an explicit session fixture flag is toggled by the operator with visual badge.
  3. **Atomic Execution Permits:** Replace validate-then-record with `acquireExecutionPermit()` synchronously incrementing per-domain rate counters and session budget prior to `fetch()`.
  4. **Explicit Browser Sandbox Contract:** Terminate/respawn Pyodide Web Workers cleanly on timeout or cancel (`worker.terminate()`), and label Web Worker Python execution clearly as a UI/thread isolate rather than an OS security container.

---

## ADR-005: Unifying Domain Events, Ingestion Adapters, and Module Navigation

- **Status:** Proposed (Phase 2–3)
- **Context:** `events.ts` maintains competing event pairs (`finding:added` vs `workbench:add-finding`), `src/adapters` is orphaned dead code alongside `artifactParsers.ts` (which breaks `DOMParser` in Web Workers), and `SecurityCanvas` / `App.tsx` drop navigation payloads between Chat action cards and target modules.
- **Decision:**
  1. Deprecate and remove untyped legacy string events; expose typed domain mutation methods via services (`EngagementService.upsertFinding`, `ScopeService.addRules`) that persist *first* and broadcast canonical state events *second*.
  2. Consolidate ingestion into `ScannerAdapterRegistry` running worker-safe parsers (`js-yaml`, regex/streaming XML parser safe without `DOMParser`, full `OpenApiParser`), previewing in memory until user confirmation commits to the explicit active `projectId`.
  3. Standardize cross-module navigation via a single `WorkbenchNavigationService` / typed payload contract (`tab`, `projectId`, `payload`) honored by all 17 modules.

---

## ADR-006: Dual-Graph Separation (Shared Asset Graph + Per-Run Exploration Graph)

- **Status:** Proposed (Phase 3–4 Autonomous Evolution)
- **Context:** Nexus AI currently has only a partial `AssetGraph` (which omits findings, IPs, ports, and coverage status) and zero exploration lineage graph tracking *what intents/actions were executed, by which agent, with what result, and why*.
- **Decision:** Maintain two orthogonal graphs inside IndexedDB linked through explicit `ExplorationAnchor` join records (`nodeId <-> assetId`):
  1. **Asset Graph (Per-Engagement Target Surface)**: Canonical entities (`root_domain -> subdomain -> ip_address -> port_service -> endpoint -> source_file -> finding`) normalized by domain suffix and updated deterministically by ingestion and worker write-backs.
  2. **Exploration Graph (Per-Mission Execution Lineage)**: Immutable/append-mostly DAG nodes (`goal`, `intent`, `action`, `fact`, `finding`, `hint`, `verification`) joined by typed edges (`spawns`, `executes`, `yields`, `derived_from`, `proves`, `negated_by`).
  3. **Coverage Ledger**: Computed over in-scope `AssetGraph` targets intersected with `ExplorationAnchor` states (`untested`, `queued`, `attempted`, `verified`, `blocked`) so the Planner never loops redundantly and operators see live testing progress.
- **Consequences:** Enables auditable agent reasoning, resumable multi-step attack chains, accurate "remaining coverage" dashboards, and clear visual separation between target infrastructure and agent exploration history.

---

## ADR-007: Hybrid Browser Core + Optional Local Companion Runner (Zero Simulated Execution)

- **Status:** Proposed (Phase 4)
- **Context:** Browser SPAs cannot natively execute OS binaries (`nmap`, `nuclei`, `httpx`, `amass`, `subfinder`, `semgrep`, `gitleaks`, headless Playwright), run an inline MITM CA proxy, or bypass browser CORS / forbidden HTTP header rules (`Cookie`, `Host`, `Origin`).
- **Decision:** Adopt a modular **Dual-Mode Execution Architecture**:
  1. **Browser Core Mode (Always Active)**: Runs all browser-real capabilities cleanly (`ReplayService` via `fetch`, Pyodide Python Web Worker, worker-safe scanner output parsers, HAR/Burp/SARIF/OpenAPI/Gitleaks file adapters, client SAST/JWT audits, BM25 RAG & agent memory).
  2. **Optional Local Companion (`nexus-runner`, Phase 4+)**: A localhost `127.0.0.1` Node/MCP companion process authenticated via rotating Bearer token and origin checks, executing external binaries strictly via `execFile(bin, argv)` (with optional Docker container wrapper) and exposing a local recording HTTP proxy + Playwright CDP session controller.
  3. **Zero Simulation Guarantee**: When `nexus-runner` is unavailable, CLI tool adapters return `{ available: false, status: 'requires_local_runner', suggestedCommand }` and guide the operator to import output artifacts-never fabricating stdout or scan results.
- **Consequences:** Preserves Nexus AI's zero-install local-first identity while providing an honest, extensible bridge to real offensive security tooling and authenticated browser testing.

---

## ADR-008: Deterministic PreToolUse Governance, Nonce Output Boundaries & Noise Pacing

- **Status:** Proposed (Phase 2 & Phase 4)
- **Context:** Autonomous agents process untrusted HTTP responses, JS files, OpenAPI schemas, and tool outputs that may embed prompt-injection payloads attempting scope escape, destructive actions, or false verdict forgery.
- **Decision:** Enforce programmatic execution governance across four layers:
  1. **Nonce-Tagged Untrusted Framing**: Wrap every tool result, scraped page, and HTTP body inserted into agent prompts inside randomized single-run delimiters (`<untrusted_data nonce="...">...</untrusted_data>`).
  2. **Deterministic Policy & `argv` Gate**: Require all HTTP/CLI actions to pass `ExecutionPolicyGuard` (`ScopeEvaluator` fail-closed + SSRF IPv4/IPv6 CIDR normalization + host/redirect checks + `argv` prefix parser refusing shell operators on allow rules).
  3. **Budget & Noise Governor**: Enforce per-mission and per-intent token/turn budgets (reserving a wrap-up tranche before exhaustion) plus per-host token-bucket pacing (`quiet | balanced | aggressive`) with automatic `429`/`503` backoff.
  4. **Approval Gates & Guarded Turbo Mode**: Queue mutating HTTP/CLI/MCP calls for operator confirmation; allow optional "Turbo" mode ONLY for non-denied in-scope read/active-check rules, never overriding deny rules or persistent configuration edits.
- **Consequences:** Ensures autonomous workers remain bounded by mathematical rules and operator policy regardless of model hallucination or hostile target payloads.

---

## ADR-009: Epistemic Finding Lifecycle, Bound Evidence Snapshots & Retester Protocol

- **Status:** Proposed (Phase 2–3 & Phase 4)
- **Context:** Currently all findings in Nexus share identical representation whether guessed by an AI prompt, matched by a 1-line SAST regex, or manually verified in HTTP Studio, and `evidence` hashes aren't structurally bound with baseline comparisons or retest logs.
- **Decision:**
  1. Require every finding to carry `verificationStatus`: `'ai_hypothesis' | 'heuristic' | 'candidate' | 'verified' | 'remediated' | 'false_positive' | 'inconclusive'`.
  2. Bind findings to immutable **Evidence Snapshots** stored in IndexedDB (`EvidenceVault` v2) with content SHA-256 digests, timestamps, tool provenance, and role (`baseline`, `proof`, `verification`, `supporting`).
  3. Introduce a dedicated **`RetesterAgent`** workflow requiring a paired negative control (benign request showing baseline vs exploit delta) and a 5-axis check before transitioning status between `candidate`/`remediated` -> `verified`/`fixed`/`inconclusive`.
- **Consequences:** Eliminates report pollution from unverified AI guesses while creating cryptographic traceability from PDF/HTML VAPT deliverables back to raw captured evidence.

---

## ADR-010: Browser Intelligence via Chrome MV3 Capture Extension & Redacted HAR Pipeline

- **Status:** Proposed (Phase 4–5)
- **Context:** Modern target apps enforce CAPTCHAs, MFA, WebAuthn, and complex OAuth flows that automated HTTP clients cannot log into unattended (and bypassing CAPTCHAs/anti-bot checks is strictly out of policy).
- **Decision:** Pair a **HAR 1.2 Import/Export + Repeater Diff Engine** inside `HttpStudio` with a lightweight, unpacked **Chrome/Edge MV3 Capture Extension** (`extension/`) using scoped `chrome.debugger` / network capture only when explicitly activated by the human tester during manual authentication, plus optional Playwright CDP hand-off (`Take over` / `Hand back`) inside `nexus-runner`.
  - Binary bodies are excluded; text/JSON/HTML payloads are bounded (256 KiB cap).
  - Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`) are masked in UI displays, redacted prior to external LLM prompts unless permitted, and scrubbed by default during shareable bundle export.
- **Consequences:** Solves authenticated pentesting and session capture cleanly within security & policy boundaries without compromising credentials.
