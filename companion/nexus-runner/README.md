# Nexus Companion Runner (Optional Localhost Tool Bridge)

`nexus-runner` is a lightweight, zero-dependency Node.js companion process for **Nexus AI**.
Nexus AI runs browser-first by default and **never simulates** CLI scan outputs when this runner is absent.

When you explicitly start `nexus-runner` locally, Nexus AI can:
1. Dispatch allowlisted security CLI tools via `/api/exec` (`nmap`, `nuclei`, `subfinder`, `amass`, `httpx`, `semgrep`, `gitleaks`, `playwright`) without using a shell (`execFile(..., { shell: false })`).
2. Relay **HTTP Studio ("Repeater")** requests via `/api/http-replay` so operators can send custom request headers (`Cookie`, `Origin`, `Referer`, `User-Agent`) and inspect cross-origin responses without browser CORS errors (while preserving scope and DNS-rebinding SSRF blocks).

## Security Controls Built In

1. **Loopback Only**: Binds exclusively to `127.0.0.1` (`::1` optional). Refuses `0.0.0.0`.
2. **Startup Bearer Secret**: Generates a 256-bit random token on startup (`crypto.randomBytes(32)`) checked via `crypto.timingSafeEqual`. Store the token in `sessionStorage` inside Nexus AI (`nexus_runner_token`); it is never written to `localStorage`.
3. **DNS Rebinding & CSWSH Guard**: Validates both `Host` and `Origin` headers to allow only `localhost`, `127.0.0.1`, or `[::1]`.
4. **Zero Shell Execution**: Uses Node `child_process.execFile` with `shell: false`, binary allowlisting, forbidden wrapper rejection (`sh`, `bash`, `cmd`, `powershell`, `sudo`), shell metacharacter filtering, and cloud metadata target rejection (`169.254.169.254`, `metadata.google.internal`).

## Start Locally

```bash
cd companion/nexus-runner
node server.mjs
```
