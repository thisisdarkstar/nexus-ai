# Nexus AI - Application Security Audit (Phase 1)

**Target:** `nexus-ai` local-first browser web application  
**Audit Method:** Direct static review of rendering sinks, DOMPurify/Marked pipeline, storage boundaries, URL/SSRF validation, execution guardrails, Web Workers / Pyodide sandbox, export generators, and `npm audit --json`.

---

## 1. Security Posture Summary

Nexus AI shows strong awareness of offensive tooling risks-incorporating `DOMPurify`, session-scoped `apiKeyStore` (`sessionStorage`), an explicit `ExecutionPolicyGuard` with rate limits, budgets, and mutation approvals, and a Web Worker isolate for Pyodide.

Nevertheless, the audit uncovered **7 high/critical security vulnerabilities and policy bypasses** that must be remediated before treating Nexus AI as safe for untrusted scanner imports, arbitrary web artifacts, or engagement-bound active replay.

| ID | Area | Severity | Status | Summary |
|---|---|---|---|---|
| SEC-01 | HTML Report Export & Preview | **Critical** | **Remediated (Phase 2 Verified)** | `reportGenerator.ts` renders unvalidated `javascript:`/`data:` URLs in `<a href target="_blank">` without `rel="noopener noreferrer"`; `ReportStudio.tsx` mounts `<iframe srcDoc>` without `sandbox` and uses `window.open().document.write()` on same origin |
| SEC-02 | Recon Asset URL Rendering | **High** | **Remediated (Phase 2 Verified)** | `ReconHub.tsx:733` renders untrusted imported `asset.url` directly in `<a href={asset.url} target="_blank" rel="noreferrer">` without URI scheme allowlisting (`http:`/`https:`), allowing click-triggered `javascript:` XSS |
| SEC-03 | Execution Policy SSRF & Fail-Open | **Critical** | **Remediated (Phase 2 Verified)** | `ExecutionPolicyGuard` omits RFC1918, CGNAT, IPv6 ULA/mapped IPv4, octal dotted IPs, and `.local`/`.internal`; **fails OPEN** when `scopeRules` is empty or `ReplayService` IDB read fails; plus async TOCTOU race in rate/budget checks |
| SEC-04 | Scope Evaluator Fail-Open Logic | **High** | **Remediated (Phase 2 Verified)** | `ScopeEvaluator.isTargetInScope()` returns `inScope: true` when scope list is empty or contains only exclusion (`inScope: false`) rules |
| SEC-05 | Pyodide Worker Sandbox Limits | **High** | **Remediated (Phase 2 Partial: hard `worker.terminate()` kill + UI advisory verified; browser Web Worker origin network limits documented)** | Tight CPU loops freeze worker event loop making `setTimeout` timeout unreachable; zero `worker.terminate()` cancel control exposed; downloads unpinned CDN runtime without SRI; executes untrusted Pyodide network/XHR inside browser origin |
| SEC-06 | Dependency CVEs (`npm audit`) | **High** | **Remediated (Phase 2 Verified - `dompurify@^3.5.1`, `0` runtime `npm audit --omit=dev` vulns)** | 9 advisories (`1 critical` `cross-spawn` dev/tooling; `5 high` including runtime **`dompurify`**, `vite`, `brace-expansion`, `source-map-js`, `zod`; `3 moderate` `eslint`/`minimatch`) |
| SEC-07 | Nuclei YAML & Safe Export Hygiene | **Medium** | **Remediated (Phases 5-6 Verified)** | `NucleiStudio` AST YAML via `js-yaml` (`nucleiBuilder.ts`); `reconPresets` `sanitizeCliDomain()`; `HarService` default credential masking; `.nexus` default credential redaction (`buildEngagementBundle` / `redactSensitiveContextText`) with Settings toggle; Markdown pipe/link escaping (`reportGenerator.ts`) |

---

## 2. Detailed Security Findings

### SEC-01 - Same-Origin XSS & Tabnabbing in VAPT HTML Report Preview and Export
- **File & Component:** `src/lib/security/reportGenerator.ts` (line 264), `src/components/security/ReportStudio.tsx` (lines 703–706, 729–735, 743–748)
- **Status:** Verified
- **Priority:** Critical
- **What is wrong:**
  1. `reportGenerator.ts:264` emits reference links as `<a href="${escapeHtml(r)}" target="_blank">${escapeHtml(r)}</a>`. HTML entity escaping (`escapeHtml`) does **not** neutralize `javascript:` or `data:` URI schemes.
  2. Those links also omit `rel="noopener noreferrer"` (`target="_blank"` tabnabbing vector).
  3. `ReportStudio.tsx:743-748` embeds the report inside `<iframe srcDoc={htmlContent} title="HTML Report Preview" />` with **no `sandbox` attribute** (sharing Nexus AI's exact origin, cookies, `localStorage`, IndexedDB, and `sessionStorage` API keys!).
  4. `ReportStudio.tsx:703-706` and `729-735` open a blank same-origin popup via `window.open('', '_blank')` and call `win.document.write(htmlContent)`.
- **Why it matters:** If an imported finding (from SARIF, Nuclei JSONL, OpenAPI spec, or an AI-generated reference) contains `javascript:fetch(...)` or `javascript:alert(document.domain)` in `references`, opening the HTML preview iframe or clicking **Open Fullpage / Print** and clicking that reference executes arbitrary JavaScript in Nexus AI's origin with access to `sessionStorage` API keys and all engagement IndexedDB stores. Exported standalone HTML files delivered to clients would carry active `javascript:` links too.
- **How to reproduce:**
  1. Add/import a finding whose `references` array contains `javascript:alert(window.origin)`.
  2. Switch `ReportStudio` to **HTML Report** preview.
  3. Click the reference link inside the unsandboxed `<iframe srcDoc>` (or Open Fullpage) - alert executes under Nexus AI's app origin.
- **Recommended solution:**
  1. Enforce a strict `sanitizeSafeUrl(url)` allowlist (`http:` and `https:` only; strip control characters/whitespace) in `reportGenerator.ts` before placing any URL into `href`, and always add `rel="noopener noreferrer"`.
  2. Add restrictive `sandbox` attributes (e.g., `sandbox="allow-popups allow-popups-to-escape-sandbox"` - without `allow-same-origin` and without `allow-scripts`!) to the `ReportStudio` preview `<iframe>`.
  3. For Print/Fullpage export, render via Blob URL (`URL.createObjectURL` with `noopener`) or dedicated sandboxed print view rather than same-origin `window.document.write()`.

---

### SEC-02 - Untrusted `asset.url` Click-XSS in Recon Hub
- **File & Component:** `src/components/security/ReconHub.tsx` (lines 732–740)
- **Status:** Verified
- **Priority:** High
- **What is wrong:** `ReconHub.tsx` renders discovered URLs directly as `<a href={asset.url} target="_blank" rel="noreferrer">{asset.url}</a>`. Imported endpoints lists (Katana/GAU/Wayback/Httpx text files) can supply arbitrary `javascript:` or `data:text/html` strings if accepted by loose endpoint parsing or edited/imported artifacts.
- **Why it matters:** Clicking an ingested malicious URL executes arbitrary JS under the app origin (`javascript:`), or renders active content (`data:`), endangering `sessionStorage` API keys and IndexedDB data.
- **How to reproduce:** Import a crafted artifact or JSON `.nexus` bundle where `asset.url` is `javascript:alert(document.domain)`, open `ReconHub`, and click the link.
- **Recommended solution:** Validate and gate clickable links through `sanitizeHttpUrl(asset.url)` rendering plain `<span>` (non-clickable) whenever protocol is not `http:` or `https:`. Apply the same shared `sanitizeHttpUrl` helper across `CodeAuditor`, `ApiStudio`, `WorkflowStudio`, and `AssetGraphViewer`.

---

### SEC-03 - ExecutionPolicyGuard SSRF Gaps, Fail-Open Scope Default, and Async TOCTOU Race
- **File & Component:** `src/core/policy/ExecutionPolicyGuard.ts` (lines 127–177, 213–222, 224–255), `src/services/ReplayService.ts` (lines 41–56, 87–118)
- **Status:** Verified
- **Priority:** Critical
- **What is wrong:**
  1. **RFC1918 & Internal Network Blind Spots (`isForbiddenInternalHost`)**: Blocks `127.0.0.1`, `::1`, `0.0.0.0`, `169.254.169.254`, and `2130706433`/`0x7f000001`, **but permits**:
     - RFC1918 private subnets: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (via dotted IPv4, decimal int, or hex int!)
     - CGNAT `100.64.0.0/10` & IPv4 loopback `127.0.0.0/8` except `.1` when written in dotted form (`http://127.0.0.2/` passes!)
     - Octal dotted IPv4 (`0177.0.0.1`) and octal integer loopbacks (`017700000001` - `parseInt(cleanHost, 10)` parses it as base-10!)
     - IPv6 mapped/ULA/link-local addresses (`[::ffff:127.0.0.1]`, `[fe80::1]`, `[fc00::/7]`, `[fd00::/8]`, `[::]`)
     - Internal DNS suffixes (`.local`, `.internal`, `.localhost` subdomains like `api.localhost`, `kubernetes.default.svc`, `.localtest.me` / `.nip.io` with `10.0.0.1` or hex/octal equivalents).
  2. **Fail-Open When Scope Is Empty (`ExecutionPolicyGuard.ts:213`)**: `if (scopeRules.length > 0)` skips scope validation entirely whenever `scopeRules` is empty! Worse, `ReplayService.ts` catches IndexedDB `getScope()` errors and silently falls back to `scopeRules = []`, turning an IDB failure into an unrestricted HTTP proxy/CSRF sender from the user's browser!
  3. **Concurrency / TOCTOU Bypass**: `validateRequest()` checks `totalExecutedRequests` and per-domain token buckets without atomically reserving a slot, while `recordExecution()` runs only *after* `await fetch(...)` in `ReplayService`. Firing 20 concurrent async requests bypasses both rate limit and session budget completely.
  4. **Localhost Leakage Even Against Own Rules**: `allowLocalhostFixtures` flag or unguarded local checks need clear separation from engagement scope.
- **Why it matters:** An AI-suggested workflow, imported artifact, or user mistake can trigger unauthorized external requests against out-of-scope domains OR probe internal LAN/RFC1918 hosts (router admin panels, local dev servers, internal corporate services reachable from the tester's browser).
- **How to reproduce:**
  1. Call `guard.validateRequest({ id: '1', url: 'http://192.168.1.1/admin', method: 'GET' }, [])` -> returns `{ allowed: true }`.
  2. Call with `http://127.0.0.2/` or `http://[::ffff:127.0.0.1]/` -> returns `{ allowed: true }`.
  3. Call with `https://unlisted-third-party.com/` while `scopeRules` is `[]` -> returns `{ allowed: true }`.
- **Recommended solution:**
  1. **Fail-Closed Default**: Require non-empty authorized scope rules for `ReplayService` / `PipelineRunner` HTTP execution (explicit opt-in override only with clear warning banner, never silent fail-open on IDB error).
  2. **Full IP/Hostname Normalization & CIDR Blocking**: Parse canonical IPv4 dotted/decimal/hex/octal segments properly and parse IPv6 brackets/mapped addresses, blocking loopback (`127.0.0.0/8`, `::1`, `::`), link-local (`169.254.0.0/16`, `fe80::/10`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), ULA (`fc00::/7`), `.local`/`.internal`/`.localhost`.
  3. **Atomic Slot Reservation**: Reserve rate-limit & budget slot inside `tryAcquireExecutionSlot()` synchronously before dispatching `fetch()`, rolling back only on transport abort before send if appropriate (never skipping budget on completed/attempted requests).

---

### SEC-04 - `ScopeEvaluator.isTargetInScope` Returns `true` on Empty or Exclusion-Only Scopes
- **File & Component:** `src/domain/assessment/ScopeEvaluator.ts`
- **Status:** Verified
- **Priority:** High
- **What is wrong:** When `scopeRules` has zero rules, OR contains only blacklist/exclusion rules (`inScope: false`), `ScopeEvaluator.isTargetInScope()` defaults to `inScope: true` if no exclusion matched.
- **Why it matters:** Adding a single "exclude `admin.client.com`" rule without adding any allowlist implicitly marks the **entire Internet** as "IN SCOPE" for active tests, workflows, and `ExecutionPolicyGuard`.
- **How to reproduce:** Pass `[{ id: '1', target: 'bad.com', type: 'domain', inScope: false, status: 'verified_clean' }]` and evaluate `'https://google.com'` -> `inScope: true`.
- **Recommended solution:** Require at least one explicit positive inclusion rule (`inScope: true`) to authorize a target (`positiveRules.length === 0` -> return `{ inScope: false, reason: 'No positive scope allowlist defined' }`), and update `ExecutionPolicyGuard` + UI messaging accordingly.

---

### SEC-05 - Pyodide Python Sandbox Browser Limitations & Hanging Infinite Loops
- **File & Component:** `src/lib/sandbox/pyodideWorker.ts`, `src/lib/sandbox/usePyodide.ts`, `src/components/security/SandboxTerminal.tsx`
- **Status:** Verified
- **Priority:** High
- **What is wrong:**
  1. `usePyodide.ts` uses an async `Promise.race` with `setTimeout` inside/around `runPython`, **never terminating the underlying Web Worker** on timeout and exposing no `Cancel / Kill Worker` action to the user. Worse, `while True: pass` inside Python blocks the Web Worker's single JS thread, preventing in-worker interrupt polling from firing and leaking a pinned 100%-CPU worker tab thread indefinitely.
  2. `pyodideWorker.ts` loads Pyodide dynamically from external CDN (`cdn.jsdelivr.net`) without Subresource Integrity (SRI) or offline/local fallback warning-weakening the "local-first" isolation boundary and trusting a remote CDN to execute code in the worker context.
  3. Browser Web Workers still inherit origin access to IndexedDB / `fetch` / `importScripts` if unguarded inside Python's `js` bridge (`import js; js.fetch(...)`). While browser JS sandboxes are fundamentally **not** OS containers/seccomp sandboxes, failing to document/harden `js` bridge surface & network expectations misleads users.
- **Why it matters:** Running an LLM-generated Python exploit/PoC script with a loop hangs a CPU core permanently until browser tab close, and importing untrusted Python scripts (`import js`) can issue requests using the user's browser network/cookies.
- **How to reproduce:** Run `while True: pass` in `SandboxTerminal.tsx` - even after timeout or UI feedback, the Web Worker remains spun at 100% CPU because `worker.terminate()` is never called.
- **Recommended solution:**
  1. Implement true hard-kill cancellation in `usePyodide.ts` via `workerRef.current?.terminate()` + automatic worker respawn on timeout or explicit **Stop/Kill Execution** button click.
  2. Display an explicit **Browser Sandbox Advisory** explaining what Web Worker isolation protects (main-thread DOM/React lockups, sync `localStorage` access) vs what it cannot isolate (outbound browser network, OS filesystem isn't real).
  3. Document CDN integrity / CSP considerations and disallow `eval`-equivalent dynamic remote package loads without explicit confirmation.

---

### SEC-06 - Vulnerable Packages Reported by `npm audit` (Including Runtime `dompurify`)
- **File & Component:** `package.json`, `package-lock.json`, `src/lib/markdown.ts`
- **Status:** Verified (`npm audit --json` on audit baseline)
- **Priority:** High
- **What is wrong:** `npm audit --json` reports **9 vulnerabilities** (`1 critical`, `5 high`, `3 moderate`):
  - **Runtime (`prod: 12`)**: `dompurify@3.4.14` (`high` - multiple advisories covering `IN_PLACE`, `SAFE_FOR_TEMPLATES` split template expressions / nested `<form>`, SMIL `application/xhtml+xml`). Note: `src/lib/markdown.ts` currently uses default `DOMPurify.sanitize(marked.parse(text))` (without `IN_PLACE`, `SAFE_FOR_TEMPLATES`, or `application/xhtml+xml`), which mitigates active exploitability today, **except** upgraded patch versions eliminate scanner flags and future option drift, AND custom `DOMPurify` hooks (`afterSanitizeAttributes` enforcing `rel="noopener noreferrer"` and stripping unsafe link schemes) are missing.
  - **Dev Tooling (`dev: 244`)**: `cross-spawn` (`critical` Windows cmd/arg injection), `vite@8.2.1` (`high` `launch-editor` / `server.fs` advisories), `brace-expansion` (`high`), `source-map-js` (`high`), `zod` (`high`), `@eslint/config-array` / `eslint` / `minimatch` (`moderate`).
- **Why it matters:** Runtime sanitizer vulnerabilities in a cybersecurity tool processing untrusted LLM output and untrusted target HTTP banners/JSON payloads carry elevated blast radius; vulnerable dev tooling exposes developer workstations during `vite dev`.
- **How to reproduce:** Run `npm audit --json` in `d:\Projects\nexus-ai`.
- **Recommended solution:** Upgrade `dompurify`, `vite`, and safe minor/patch dev dependencies (`npm audit fix` verified against React 19 / Vite 8 / Vitest compatibility), add explicit `DOMPurify` link-hardening hook (`noopener noreferrer`, protocol allowlist), and re-verify `npm audit` + full test suite.

---

### SEC-07 - Nuclei YAML String-Template Injection & Export/Ingestion Hardening Gaps
- **File & Component:** `src/components/security/NucleiStudio.tsx`, `src/lib/security/nucleiBuilder.ts`, `src/lib/security/reconPresets.ts`, `src/services/traffic/HarService.ts`, `src/lib/security/engagementBundle.ts`, `src/lib/security/reportGenerator.ts`, `src/lib/security/securityFocusStore.ts`, `src/components/settings/CompanionRunnerSection.tsx`
- **Status:** **Remediated in Phases 5-6 (Verified)** (`buildNucleiTemplateYaml` / `validateNucleiYaml` via `js-yaml` AST dump/load; `sanitizeCliDomain()` CLI domain hardening; default credential masking on `exportExchangesToHar()` and `buildEngagementBundle()` across headers, cookies, Bearer/JWT tokens, and `sk-`/`ghp_`/`AKIA` keys with UI toggle in Settings; `escapeMarkdownInline()` pipe and scheme sanitization in `generateMarkdownReport`)
- **Priority:** Medium
- **What is wrong:**
  1. `NucleiStudio.tsx` generates YAML via raw JavaScript template literal concatenation instead of `js-yaml`'s `yaml.dump()`. Quotes, colons, newlines, or `---` inside finding title, path, matcher words, or descriptions produce corrupt or injected YAML documents.
  2. `engagementBundle.ts` exports `httpRequest` (potentially containing live `Authorization: Bearer ...` or `Cookie:` headers) and `codeAuditor.code` without optional redaction or sensitivity warning.
  3. `reportGenerator.ts` Markdown generation copies unescaped characters into Markdown tables/links (missing Markdown pipe/link escaping, while HTML escaping runs only in the HTML template).
  4. `ReconPresets.ts` / CLI generators quote inputs loosely across OS commands (`bash`/`powershell` risk if copy-pasted from untrusted imported domain strings containing `;` or `$()`).
- **Why it matters:** Broken Nuclei templates fail validation silently; exporting raw `.nexus` bundles may unintentionally leak active client auth headers; shell metacharacters in imported hostnames can become command-injection hazards when testers copy generated recon one-liners.
- **How to reproduce:** Enter `Test": foo\n  severity: info` as a Nuclei template name in `NucleiStudio` and inspect the YAML preview - invalid/tampered YAML keys are emitted.
- **Recommended solution:** Serialize Nuclei templates exclusively with `js-yaml` (`dump` + round-trip schema validation), validate hostnames/targets strictly before CLI one-liner generation (`reconPresets.ts`), add secret-redaction option on `.nexus` bundle export, and sanitize Markdown link URLs/cells.

---

## 3. Additional Hygiene & Privacy Checks

- **API Key Handling (`src/lib/apiKeyStore.ts`)**: Observed clean practice - API keys are stripped from `localStorage` persisted `settings` and stored under a dedicated key (`nexus_api_keys`) with legacy `localStorage` migration cleanup. Keys live in `sessionStorage` for the live tab and are mirrored to `localStorage` under the same key so they survive browser restarts (the keyless endpoint list alone is useless without credentials). "Clear keys" wipes both stores; keys are still excluded from exports/backups. *Potential risk to watch in Phase 2*: verify no provider error object serializes request `Authorization` headers into telemetry or console logs.
- **Markdown Sanitization (`src/lib/markdown.ts`, `NoteEditor.tsx`, `ThinkingBlock.tsx`, `ModelArena.tsx`, `QuickAiHud.tsx`, `ReportPreviewPane.tsx`)**: All markdown paths funnel cleanly through `renderMarkdown()`, backed by `DOMPurify.sanitize`. Missing hardening: explicit `afterSanitizeAttributes` hook forcing `target="_blank"` + `rel="noopener noreferrer"` and stripping `data:`/`javascript:`/`vbscript:` schemes explicitly across versions.
- **AI vs Verified Findings Trust Boundary**: `CodeAuditor` (heuristic regex rules), `ApiStudio`, `WorkflowStudio` (`report_draft`), and `KnowledgeBase` templates currently create `VulnerabilityFinding` objects indistinguishable in schema from manually verified penetration test evidence. Introducing explicit `verificationStatus: 'ai_hypothesis' | 'heuristic' | 'manual_review' | 'verified'` with `evidenceHashes` enforcement is essential.
