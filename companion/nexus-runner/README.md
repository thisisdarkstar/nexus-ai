# Nexus Companion Runner (Optional Localhost Tool Bridge)

`nexus-runner` is a lightweight, zero-dependency Node.js companion process for **Nexus AI**.
Nexus AI runs browser-first by default and **never simulates** CLI scan outputs when this runner is absent.

When you explicitly start `nexus-runner` locally, Nexus AI can:

1. **Isolated Sandbox Shell (Docker/Podman)** — run arbitrary commands inside a persistent,
   per-engagement container via `/api/sandbox/**`, streaming stdout/stderr and accepting stdin
   in real time. Used by the Sandbox terminal's **Shell (Docker Sandbox)** mode and by the
   agent's `sandbox_exec` / `sandbox_read_file` / `sandbox_write_file` / `sandbox_list_files` tools.
2. Dispatch allowlisted security CLI tools via `/api/exec` (`nmap`, `nuclei`, `subfinder`, `amass`,
   `httpx`, `semgrep`, `gitleaks`, `playwright`) without using a shell
   (`execFile(..., { shell: false })`).
3. Relay **HTTP Studio ("Repeater")** requests via `/api/http-replay` so operators can send custom
   request headers (`Cookie`, `Origin`, `Referer`, `User-Agent`) and inspect cross-origin responses
   without browser CORS errors (while preserving scope and DNS-rebinding SSRF blocks).

## Security Controls Built In

1. **Loopback Only**: Binds exclusively to `127.0.0.1` (`::1` optional). Refuses `0.0.0.0`.
2. **Startup Bearer Secret**: Generates a 256-bit random token on startup (`crypto.randomBytes(32)`)
   checked via `crypto.timingSafeEqual`. Store the token in `sessionStorage` inside Nexus AI
   (`nexus_runner_token`); it is never written to `localStorage`.
3. **DNS Rebinding & CSWSH Guard**: Validates both `Host` and `Origin` headers to allow only
   `localhost`, `127.0.0.1`, or `[::1]`.
4. **Zero Host Shell Execution**: Uses Node `child_process.execFile`/`spawn` with `shell: false`,
   binary allowlisting, forbidden wrapper rejection (`sh`, `bash`, `cmd`, `powershell`, `sudo`),
   shell metacharacter filtering, and cloud metadata target rejection
   (`169.254.169.254`, `metadata.google.internal`).
5. **Container Isolation**: Sandbox commands run inside a dedicated Docker/Podman container with:
   - `--read-only` root filesystem (only `/workspace` volume + `/tmp` tmpfs are writable)
   - `--cap-drop ALL` and `--security-opt no-new-privileges`
   - `--pids-limit`, `--memory`, and `--cpus` limits
   - `--network none` by default (opt-in `bridge` per session request)
   - no Docker socket mounted; workspace paths are normalized so they cannot escape `/workspace`
   - persistent named volume `nexus-workspace-<projectId>` mounted at `/workspace`

## Dev-Only Same-Origin Relay (Vite plugin)

Self-hosted OpenAI-compatible servers (llama.cpp on Kaggle behind a trycloudflare quick
tunnel, LM Studio, vLLM, …) typically send no `Access-Control-Allow-Origin` header, so the
browser blocks them even though `curl` works. `viteDevPlugin.mjs` mounts a loopback-only relay:

```
/__nexus/relay/<base64url-target>/<path>   ->   <target>/<path>
```

`OpenAIProvider.toTransportBaseUrl()` rewrites every non-loopback Base URL through it while
running in dev, so the browser only talks to the Vite origin and the Base URL saved in
Settings stays the real server URL (e.g. `https://xxx.trycloudflare.com/v1`). Methods, auth
headers and SSE (streaming chat) responses pass through unchanged; CORS never applies because
the hop is server-side.

Notes:

- Dev only (`npm run dev`). A production build calls the endpoint directly, so the server
  needs CORS headers (or a same-origin reverse proxy) there.
- `Host` and `Origin` must be loopback (`assertLoopbackDevRequest`), so it cannot be used as
  an open proxy from the LAN.
- Upstream failures surface as `502` with the real cause (e.g. `Upstream unreachable (ENOTFOUND)`),
  which the Settings **Test** button shows verbatim.

## Container Layout

| Resource | Name |
| --- | --- |
| Container | `nexus-sandbox-<projectId>` |
| Workspace volume | `nexus-workspace-<projectId>` → `/workspace` |
| Preferred image | `nexus-sandbox:latest` (falls back to `alpine:3.20` if not built) |

Build the full sandbox image:

```bash
cd companion/nexus-runner
npm run sandbox:build
# or: docker build -t nexus-sandbox:latest .
```

The `nexus-sandbox:latest` image is a Debian Bookworm environment running as the unprivileged
`sandbox` user (UID 1000). By design there is **no `sudo`/`apt install`** inside the container
(rootfs is read-only and all capabilities are dropped); instead the toolkit is preinstalled:

- **Core/dev:** bash, git, gcc/build-essential, `man` (with man pages), vim/nano, less, jq, file,
  xxd, tree, zip/unzip, curl, wget, openssl, netcat, dig/dnsutils, ping, ip/ss/netstat, whois,
  ps/pstree
- **Python:** python3, pip, venv, dev headers (`pip install --user` targets `/workspace/.local`,
  which is on PATH and persists in the workspace volume; system-wide installs are blocked)
- **Node.js:** v24 LTS (`node`, `npm`, `npx`) — local `npm install` works in `/workspace`
- **Recon / DNS / subdomains:** `nmap`, `naabu`, `subfinder`, `amass`, `assetfinder`, `dnsx`,
  `tlsx`, `dnsenum`, `dnsrecon`, `shuffledns`, `alterx`, `cdncheck`, `uncover`, `subzy`
  (subdomain takeover), `httpx` (also available as `httpx-toolkit`), `httprobe`, `interactsh-client`
- **Web fuzzing / crawling / discovery:** `ffuf`, `feroxbuster`, `gobuster`, `dirb`, `dirsearch`,
  `wfuzz`, `katana`, `gau`, `waybackurls`, `anew`, `unfurl`, `gf` (patterns preloaded into
  `/workspace/.gf`), `arjun`, `whatweb`, `wafw00f`
- **Vulnerability scanning / exploitation:** `nuclei` (14k+ templates preinstalled under
  `/opt/nuclei-templates`, used automatically), `nikto`, `sqlmap`, `dalfox`, `commix`, `wpscan`,
  `semgrep`, `gitleaks`
- **Active Directory / SMB:** `smbclient`, `ldap-utils`, `impacket` (`secretsdump.py`,
  `GetNPUsers.py`, ...), `certipy`, `enum4linux-ng`, `kerbrute`, `hydra`
- **Passwords:** `john` (pot directory symlinked into `/workspace/.john`), `hashcat`
- **Wordlists:** curated SecLists files under `/usr/share/wordlists/seclists` with shortcuts in
  `/usr/share/wordlists` (`common.txt`, `raft-medium-directories.txt`,
  `directory-list-2.3-medium.txt`, `subdomains-5000.txt`, `passwords-top-10000.txt`), plus the
  `dirb` wordlists in `/usr/share/dirb/wordlists`. `WORDLISTS` and `SECLISTS` env vars point at them.
- **Note on DirBuster:** OWASP DirBuster is a legacy Java GUI and is not usable in a headless
  terminal sandbox. Use `dirb`, `dirsearch`, `feroxbuster`, `gobuster`, `ffuf`, or `wfuzz` instead.

If an existing container was created from the fallback `alpine:3.20` image (or an older build of
`nexus-sandbox:latest`), the next `POST /api/sandbox/sessions`/exec automatically replaces the
container with the current preferred image while keeping the `nexus-workspace-<projectId>` volume.
Replacement is deferred while commands are still running in that container so concurrent work is
never terminated. Network modes get separate containers (`nexus-sandbox-<id>` for `none`,
`nexus-sandbox-<id>-bridge` for `bridge`) that share the same workspace volume, so running a bridge
pipeline never tears down an isolated shell (and vice versa).

## Start Locally

```bash
cd companion/nexus-runner
node server.mjs
```

`npm run dev` from the repo root auto-spawns the runner with an ephemeral per-session Bearer token
(`viteDevPlugin.mjs`) and pairs the browser automatically. In production/preview builds, configure the
loopback URL and token manually in **Settings → Companion Runner**.

## Sandbox API (Bearer-authenticated)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/sandbox/status` | Docker availability, version, image and limit info |
| `POST` | `/api/sandbox/sessions` | Ensure/create a session container (`{ projectId, network?, memoryMb?, cpus?, pidsLimit? }`) |
| `DELETE` | `/api/sandbox/sessions/:id` | Remove the container (workspace volume is retained) |
| `POST` | `/api/sandbox/sessions/:id/exec` | Run a command concurrently in a new process (`{ command, cwd?, timeoutMs?, env?, network? }`); streams NDJSON events (`started`, `stdout`, `stderr`, `exit`, `error`) |
| `POST` | `/api/sandbox/sessions/:id/runs/:runId/stdin` | Write stdin to a running command (`{ data }`) |
| `POST` | `/api/sandbox/sessions/:id/runs/:runId/signal` | Terminate a running command |
| `GET` | `/api/sandbox/sessions/:id/files?path=` | List a directory inside `/workspace` |
| `GET` | `/api/sandbox/sessions/:id/file?path=` | Read a text file inside `/workspace` |
| `PUT` | `/api/sandbox/sessions/:id/file` | Write a file inside `/workspace` (`{ path, content }`) |

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXUS_RUNNER_PORT` | `8787` | Loopback port (`0` picks a free port) |
| `NEXUS_RUNNER_HOST` | `127.0.0.1` | Loopback bind host |
| `NEXUS_RUNNER_TOKEN` | random per start | Bearer token |
| `NEXUS_DOCKER_BIN` | `docker` | Docker or Podman CLI binary |
| `NEXUS_DOCKER_DESKTOP_PATH` | auto-detected | Override Docker Desktop executable path for auto-start |
| `NEXUS_DOCKER_START_TIMEOUT_MS` | `90000` | Max wait for `Start Sandbox` to launch and probe Docker |
| `NEXUS_SANDBOX_IMAGE` | `nexus-sandbox:latest` | Preferred sandbox image |
| `NEXUS_SANDBOX_FALLBACK_IMAGE` | `alpine:3.20` | Fallback when preferred image is missing |
| `NEXUS_SANDBOX_NETWORK` | `none` | Default network mode (`none` or `bridge`) |
| `NEXUS_SANDBOX_EXEC_TIMEOUT_MS` | `1800000` | Default command timeout (30 minutes) |
| `NEXUS_SANDBOX_EXEC_MAX_TIMEOUT_MS` | `7200000` | Maximum allowed command timeout (2 hours); the Shell UI requests 1 hour |

### Notes

- `POST /api/sandbox/sessions` and the UI's **Start Sandbox** button automatically try to start
  Docker when the daemon is offline (`docker desktop start`, then platform Docker Desktop launch
  fallback on Windows/macOS) and wait up to `NEXUS_DOCKER_START_TIMEOUT_MS` for the engine to become
  ready. Pass `{ autoStartDaemon: false }` to disable this per request.
- **Outbound network** is off by default (`--network none`). In the Shell UI tick **Outbound
  network** before pressing **Start Sandbox** to launch with `--network bridge` for scans, `curl`,
  `nuclei -update-templates`, `pip install --user`, or `npm install`. Separate network containers
  share the workspace volume; an outdated image/network container is recreated only when idle.
- **Multiple commands/shells** can run at once: every command executes in its own process/exec,
  has its own `runId`, output stream, stop signal and stdin, and the terminal keeps the prompt
  available to start additional concurrent commands. Recon Hub pipelines are also independent per
  step, so several pipelines and terminal commands can run simultaneously.
- The workspace volume survives container deletion; `DELETE /api/sandbox/sessions/:id` only removes
  the container. Delete the volume manually (`docker volume rm nexus-workspace-<projectId>`) to wipe it.
- Each command is executed with `/bin/sh -lc <command>` **inside** the container as the `sandbox`
  user. The host is never passed a shell string. Commands run unprivileged; `sudo`/`apt` are not
  available by design — use preinstalled tools or user-level installs in `/workspace`.
- Long-running recon commands are supported: the backend default timeout is **30 minutes**, the
  interactive Shell UI allows **1 hour**, and callers can pass `timeoutMs` up to the configured
  maximum (2 hours by default, adjustable up to 24 hours via env). **Stop** cancels immediately.
- Recon Hub pipelines additionally bound every external tool with GNU `timeout` plus tool-native
  request/rate/duration limits (katana 8m, gau 6m, nuclei 15m, etc.). A timed-out source emits a
  `[warn]` line and the pipeline continues with its partial files, so a slow archive provider or
  huge wildcard crawl cannot hold a card open until the 1-hour backstop. Partial output files are
  still loaded into the UI and the warning is surfaced on the card.
- If the Docker/Podman daemon is not running, endpoints return a clear error and the UI/agent reports
  the sandbox as unavailable rather than fabricating output.
