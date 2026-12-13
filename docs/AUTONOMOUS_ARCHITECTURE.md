# Nexus AI - Proposed Autonomous Architecture & Risk Analysis

**Design Philosophy:** Combine ARTEX's closed-loop autonomous multi-agent execution, dual-graph lineage, fail-closed safety gates, and evidence-backed verification with Nexus AI's local-first browser workbench (17 interactive engineering tools + NoteMap + local AI privacy). **Zero simulated tool execution.**

---

## 1. Hybrid Dual-Mode Architecture Overview

Because a browser SPA cannot spawn OS binaries (`nmap`, `nuclei`, `subfinder`, `amass`, `semgrep`, `gitleaks`, headless Playwright), run an inline MITM CA proxy, or bypass browser CORS/restricted-header limits natively, Nexus AI separates **Execution Capability** cleanly across two operating modes sharing one domain core:

- **Mode A - Browser Local-First Core (Default, Zero Backend Required):**
  - Runs 100% locally in the browser (`React 19 + IndexedDB + Web Workers + Pyodide + Chrome Nano / Ollama / LM Studio`).
  - Executes real **browser-native** agent capabilities: offline artifact parsing (Nmap, Nuclei, SARIF, Httpx, Amass, Subfinder, Gitleaks, Burp XML, OpenAPI YAML/JSON, HAR 1.2), OpenAPI contract security analysis, heuristic multi-language SAST, Pyodide Python utility scripts, cryptographic/JWT checks, scoped CORS-accessible HTTP probing via `ReplayService`, Asset/Exploration graph correlation, RAG/trace memory retrieval, and Chrome MV3 extension traffic ingestion.
- **Mode B - Optional Local Companion Runner (`nexus-runner` + MCP Gateway):**
  - Modular local daemon (`127.0.0.1`-bound Node/TS companion, optionally running isolated Docker tool containers or constrained local binaries), authenticated via ephemeral local bearer token + strict origin check.
  - Exposes real CLI scanners (`nmap`, `nuclei`, `httpx`, `subfinder`, `amass`, `semgrep`, `gitleaks`), Playwright browser automation (`playwright-cli` / CDP session controller with human Take-over/Hand-back lock), and an unconstrained local **Recording HTTP Proxy / Repeater** (capturing exact raw HTTP requests, redirects, cookies, and auth headers without browser CORS restrictions).
  - **Honest Degradation Rule:** If a worker attempts an OS scanner task when `nexus-runner` is offline/unconfigured, the tool adapter reports `unavailable` with an actionable prompt/command - **never** fake/mocked output.

```mermaid
flowchart TB
  UI["Nexus UI (17 Workbench Modules + NoteMap + Autonomous Mission Control + Copilot)"]
  CTX["SecurityContextBuilder & Model Profile Router"]
  ENG["Autonomous Agent Runtime (Planner -> Frontier Queue -> Concurrent Workers -> Retester -> Dreamer)"]

  subgraph DOMAIN["Canonical Engagement Core & Safety Governance"]
    REPO["Canonical Engagement Store (IndexedDB v2+: Scope, Assets, Exploration, Findings, Evidence, HTTP Traffic, Tasks, Memory)"]
    GOV["ExecutionGovernance (Fail-Closed Scope, SSRF IPv4/IPv6 Gate, Argv Gate, Human Approval Queue, Budgets, Noise Governor)"]
    TOOLS["Unified Workbench & Tool Registry (17 Module Services + ScannerAdapterRegistry + MCP Client)"]
  end

  subgraph EXEC["Execution Backends (No Simulated Execution)"]
    BRW["Browser Runtime: ReplayService (CORS/fetch), Pyodide Worker, Ingestion Worker, Client SAST/JWT/OpenAPI"]
    EXT["Chrome MV3 Capture Extension (Authenticated Browser Traffic -> HAR/Traffic Store)"]
    RUN["Optional Local Companion: nexus-runner + Recording Proxy + MCP Server/Clients (Nmap, Nuclei, httpx, Subfinder, Amass, Semgrep, Gitleaks, Playwright)"]
  end

  UI <--> REPO
  UI --> CTX --> ENG
  ENG <--> DOMAIN
  GOV --> BRW & RUN
  TOOLS --> BRW & RUN
  EXT --> REPO
```

---

## 2. Core Architectural Subsystems

### A. Autonomous Multi-Agent Orchestration Engine (`src/core/agents/`)
- **Goal & Constraint Manager**: Translates an engagement objective (e.g., *"Map subdomains, audit OpenAPI specs, verify auth bypass on in-scope endpoints"*) into typed `AssessmentGoal` records and immutable `OperationConstraint` rules stored in IndexedDB.
- **Central Planner (`PlannerAgent`)**: Event-driven wake loop triggered on Exploration Graph or Asset Graph commits (debounced). Queries current Coverage Frontier, existing verified facts, and budget remaining; avoids redundant loops ("quiet mode" when open-goal fingerprint hasn't changed); emits prioritized `AgentIntent` tasks bound to explicit `assetIds` and target scope. Supports live operator `steering` cues between worker steps.
- **Worker Scheduler & Concurrency Pool (`AgentScheduler`)**: Maintains an IndexedDB-backed persistent FIFO/priority intent queue (`pending` -> `claimed` -> `awaiting_approval` -> `running` -> `completed` | `failed` | `cancelled`). Enforces configurable max concurrent workers (default 2), per-intent `AbortController` timeouts/cancellation, exponential backoff retries on transient provider/network errors, and pause/resume survival across page reloads.
- **Specialized Worker Roles**:
  - `recon_worker`: Subdomain/asset ingestion, OSINT correlation, JS secret scanning, optional runner invocation (`subfinder`, `amass`, `httpx`, `nmap`).
  - `web_api_worker`: OpenAPI security audits, HttpStudio header/CORS/auth probes, Playwright browser flow inspection, optional `nuclei`.
  - `code_secret_worker`: SAST audit + Semgrep/Gitleaks ingestion/execution + Pyodide script verification.
  - `retester_worker`: Dedicated verification specialist (cannot create new findings; verifies `candidate`/`heuristic` items with negative controls).
  - `reporter_worker`: Compiles structured VAPT deliverables, executive summaries, remediation verification plans cleanly anchored to `evidenceIds`.
- **Nonce-Tagged Untrusted Boundary**: Tool outputs, HTTP response bodies, scanned JS files, and banner strings passed to agents are framed in per-run random nonce wrappers (`<untrusted_data nonce="...">...</untrusted_data>`) with explicit system guidance treating inner contents strictly as untrusted data.

### B. Dual-Graph Engine: Asset Graph + Exploration Graph
- **Asset Graph (`src/domain/graph/AssetGraph.ts`)**: Shared per-engagement target model (`root_domain -> subdomain -> ip_address -> port_service -> endpoint -> source_file -> finding`) with public-suffix apex normalization, idle-pausing Canvas simulation, DSL filtering (`type:endpoint status:200 untested:true`), and Finding anchors.
- **Exploration Graph (`src/domain/graph/ExplorationGraph.ts`)**: Per-mission/run lineage DAG capturing `goal -> intent -> action -> fact -> finding -> verification` linked via `spawns`, `executes`, `yields`, `derived_from`, `proves`, and `negated_by` edges. Every node anchors to concrete `assetIds` and `evidenceIds`, driving an automated **Coverage Ledger** (`untested`, `attempted`, `verified`, `blocked`) per target/endpoint.

### C. Real Security Tool Adapter & Companion Architecture (`src/adapters/`, `runner/`)
- **`ToolAdapter` Contract**: Standardizes `id`, `name`, `category`, `executionMode` (`'browser' | 'companion_cli' | 'companion_browser' | 'mcp'`), `requiresApproval`, `detectAvailability()`, `buildCommand(params, noiseProfile)`, `execute(input, ctx)`, `parseOutput(raw)` producing typed `{ assets, findings, facts, rawArtifact, exitCode }`.
- **Supported Integrations**:
  - *Parser + Runner Adapters:* Nmap, Nuclei, httpx, Subfinder, Amass, Semgrep, Gitleaks, Burp XML, OpenAPI/Swagger (YAML/JSON via `js-yaml` + full `OpenApiParser`), Playwright/CDP, Python Pyodide/Host.
  - *17 Existing Workbench Modules as Agent Tools:* Structured programmatic entrypoints (e.g., `tools.jwtAudit`, `tools.sastScan`, `tools.httpReplay`, `tools.cvssScore`, `tools.checklistUpdate`, `tools.notemapRecord`, `tools.remediationDiff`) so agents and humans share exact logic and outputs.
  - *MCP Bidirectional Layer:* Client support connecting external MCP servers (via HTTP/SSE or `nexus-runner` stdio proxy) + an authenticated MCP Server mode exposing read/summary/task tools without bypassing human approval gates.

### D. Evidence, Epistemic Trust & Verification Engine (`src/domain/evidence/`)
- **Epistemic Status Taxonomy (`VerificationStatus`)**:
  - `ai_hypothesis` - Model reasoning / Dreamer inference / correlated hypothesis (never presented as confirmed).
  - `heuristic` - Pattern match from SAST regex, OpenAPI static checks, or JS extractor.
  - `candidate` - Scanner output (`nuclei`, `semgrep`, `gitleaks`) pending independent verification.
  - `verified` - Supported by immutable bound HTTP exchange / command output + SHA-256 hash + reproduction steps + negative control check.
  - `remediated` / `false_positive` / `inconclusive`.
- **Immutable Evidence Store**: Snapshots capture full HTTP request/response (decoded headers/body + gzip awareness), SHA-256 content digest, provenance (`toolId`, `agentId`, `intentId`, `timestamp`), and binding role (`baseline`, `proof`, `verification`, `supporting`), tracked by an `evidenceVersion` optimistic counter so reports never silently drift from verified evidence.
- **Retester Agent Protocol**: Mirrors ARTEX's five-axis challenge (reachability, preconditions, reproducibility, scope, impact) plus mandatory `negative_control` comparison (benign baseline vs trigger payload) yielding `reproduced` | `fixed` | `inconclusive`.

### E. Browser & HTTP Intelligence (`src/services/traffic/`, `extension/`)
- **Canonical Traffic Exchange Store + HAR 1.2 Pipeline**: Stores HTTP exchanges in IndexedDB (`httpHistory`), supports full HAR 1.2 import/export, diff comparison (`computeResponseDiff`), repeatable template editing in `HttpStudio`, and one-click binding to findings as `baseline`/`proof`.
- **Nexus Capture Browser Extension (Chrome/Edge MV3)**: Lightweight unpacked extension using `chrome.debugger` / `webRequest` + `storage` allowing an operator to log into MFA/CAPTCHA-protected target apps cleanly, stream non-binary HTTP traffic (capped/filtered by authorized scope) into Nexus AI via local companion bridge or download/paste HAR batch, with explicit Start/Stop toggle.
- **Playwright Automation (via `nexus-runner`)**: Ref-based snapshot/click/fill automation with optional human Take-over pause for logins/2FA and strict session isolation + domain allowlists; never injects stealth anti-bot flags.
- **Credential Protection**: Captured `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, and `Proxy-Authorization` tokens can be masked/redacted on UI preview, excluded from LLM prompts unless explicitly authorized, encrypted at rest if workspace passphrase lock is enabled, and stripped by default in sanitized `.nexus` bundle exports.

### F. Deterministic Safety Governance (`src/core/policy/`)
- **Fail-Closed Scope & Network Gate**: Requires positive `inScope: true` rule match + zero exclusion matches; normalizes dotted/octal/hex/decimal IPv4 and IPv6/mapped addresses; blocks loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, `fe80::/10`), CGNAT (`100.64/10`), ULA (`fc00::/7`), `.local`/`.internal`/`.localhost`, unless explicit `allowLocalhostFixtures` lab mode is active with visible warning banner. In `nexus-runner`, DNS resolution pinning prevents DNS-rebinding TOCTOU.
- **Command `argv` Grammar Gate (Companion Runner)**: Parses commands strictly as structured `argv` tokens (no `sh -c` concatenation); allow rules validate simple commands with no pipes, command substitution, redirections, or `env`/`sudo`/`xargs` wrappers; deny rules inspect nested subcommands/pipelines too.
- **Human Approval Gates + Controlled Turbo Mode**: Pre-execution queue for mutating HTTP methods (`POST`/`PUT`/`DELETE`/`PATCH`), active exploitation scanners, unapproved out-of-policy tools, or external MCP calls. Optional operator **Turbo** toggle auto-approves low/medium read probes while still halting unconditionally for deny matches, out-of-scope targets, or persistent config mutations.
- **Budgets & Noise Governor**: Synchronous permit reservation (`acquireExecutionPermit`) before dispatch enforcing per-task & per-intent token/turn limits, wrap-up reserve (`15%` remaining triggers summary instead of new worker spawns), per-host rate limits with jitter + exponential `429`/`503` backoff (`quiet` / `balanced` / `aggressive` profiles). Immutable audit logs capture actor (`human`, `policy_rule`, `turbo`, `system`).

### G. Local-First Multi-Provider AI & Agent Memory (`src/lib/providers/`)
- **Model Profiles & Role Binding**: Distinct profiles for `planner`, `worker`, `retester`, `code_analysis`, `report_generation`, `copilot`, plus worker rotation (`A -> B -> A`) across local/configured endpoints.
- **Locality-Aware Privacy Failover**: Tracks every endpoint's `locality: 'local' | 'private_lan' | 'remote_cloud'`. Failover never crosses from `local` to `remote_cloud` unless `allowRemoteFailover` is explicitly opted in.
- **Token Usage, Compaction & Dreamer Consolidation**: Unified tokenizer + persistent per-task/per-agent token usage ledger; thresholded context compaction when approaching model `contextWindow`; background **Dreamer** pass (bounded per-engagement quota, redacts stored credentials fail-closed before LLM inference) promoting raw worker execution traces into structured `origin: 'dreamer'` unverified candidates in Exploration Graph.

---

## 3. Dependency & Security Risk Analysis

| Area | Risk / Attack Vector | Severity | Mitigation Strategy |
|---|---|---|---|
| **Same-Origin XSS / HTML Report** | Malicious `javascript:`/`data:` URI in finding references or unsandboxed `<iframe srcDoc>` + same-origin `window.document.write` steals `sessionStorage` keys and IndexedDB (`SEC-01`, `SEC-02`) | **Critical** | Enforce strict `sanitizeHttpUrl` allowlist (`http:`/`https:` only) across reports, Recon links, Traffic views, and DOMPurify hooks; isolate HTML previews with `sandbox=""` (no `allow-same-origin`/`allow-scripts`); replace `document.write()` with sandboxed Blob print/download. |
| **SSRF / Internal LAN Pivot** | Fail-open empty scope, missing RFC1918/IPv6/octal checks, DNS rebinding, HTTP 30x redirects from in-scope host to `169.254.169.254` or `127.0.0.1` (`SEC-03`, `SEC-04`) | **Critical** | Fail-closed scope evaluation; canonical IP normalization blocking private/metadata/loopback ranges; refuse or re-validate redirect hops; pin resolved IP in optional `nexus-runner` HTTP client. |
| **Prompt Injection via Target/Tool Output** | Crafted HTTP response body, HTML comment, OpenAPI description, or code comment tricks Planner/Worker into violating scope, silencing findings, or leaking secrets | **High** | Nonce-tagged `<untrusted_data nonce="...">` boundaries around tool outputs; enforce **all** scope/target/tool/command policies programmatically in `ExecutionGovernance`, never in LLM system prompts; prohibit automated agents from editing scope rules or policy configs. |
| **Companion Runner RCE / Escalation** | If `nexus-runner` parses untrusted targets into shell strings or exposes unauthenticated localhost API, malicious websites/CSWSH or agent inputs could execute arbitrary host commands | **Critical (Phase 4+)** | Bind strictly to `127.0.0.1` with random startup Bearer token + strict `Origin`/`Host` CSWSH rejection; execute child tools exclusively via `execFile(bin, argv)` (never shell interpolation); enforce Docker/container isolation profile option + immutable `argv` prefix policy. |
| **Credential & Session Exposure** | HAR imports, recorded proxy exchanges, `.nexus` exports, and logs retain live `Cookie` / `Authorization` headers; LLM context / Dreamer could transmit secrets to external models | **High** | Strip/mask auth headers before LLM context injection & Dreamer consolidation (`fail-closed` redaction); isolate provider API keys in `sessionStorage`/runner secret store (never logged); add default credential scrubbing on `.nexus` bundle & report exports. |
| **Pyodide CPU Hang & Origin Access** | `while True: pass` locks worker thread permanently; Pyodide CDN dependency lacks SRI and runs within origin (`SEC-05`) | **High** | Implement `worker.terminate()` hard timeouts + Cancel button; pin CDN release + SRI / local self-host option; surface clear warning that Web Workers share origin network boundary. |
| **IndexedDB Quota & Data Corruption** | Multi-tab concurrent writes or giant HTTP capture bodies blow browser storage quotas or corrupt partial writes | **Medium** | Enforce binary body stripping + max body capture size (e.g., 256 KiB inline, matching ARTEX), atomic `tx.oncomplete` IDB transactions, retention/prune policy for raw non-evidence traffic, preserving immutable evidence snapshots separately. |
| **Supply Chain (`npm audit`)** | Existing 9 advisories (`cross-spawn` critical dev, `dompurify` / `vite` / `zod` high); adding Playwright/CLI deps expands footprint | **High** | Upgrade `dompurify` & dev packages first; keep browser core zero-extra-runtime-bloat (use `js-yaml` already installed; evaluate optional workspace/monorepo split for `nexus-runner` so Playwright & Docker deps stay cleanly outside the browser bundle). |
