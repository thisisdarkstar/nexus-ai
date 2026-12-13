import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { load as loadYaml } from 'js-yaml';
import { scannerAdapterRegistry } from '../adapters';
import { parseHarToExchanges, exportExchangesToHar } from '../services/traffic/HarService';
import { parseSecurityArtifact, parseSecurityArtifactAsync } from '../lib/security/artifactParsers';
import { updateRawHttpHeader, updateRawHttpQueryParam } from '../lib/security/httpHelpers';
import { buildReconPipelines, sanitizeCliDomain } from '../lib/security/reconPresets';
import { buildNucleiTemplateYaml, validateNucleiYaml } from '../lib/security/nucleiBuilder';
import { calculateCVSS, calculateCVSS40, DEFAULT_CVSS } from '../lib/security/cvss';
import { parseJWT, verifyJwtHmacSignature } from '../lib/security/transformers';
import { isLoopbackRunnerUrl, runnerClient } from '../services/companion/RunnerClient';
import { executeWorkbenchTool } from '../core/tools/workbenchTools';
import { storageManager } from '../core/storage/StorageManager';
import CvssCalculator from '../components/security/CvssCalculator';

describe('Phase 5: Adapters, HAR 1.2, Hardening, CVSS 4.0, JWT & Companion Runner', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await storageManager.init();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('parses Gitleaks JSON via ScannerAdapterRegistry with masked secret previews and candidate provenance', async () => {
    const gitleaksJson = JSON.stringify([
      {
        RuleID: 'aws-access-token',
        Description: 'AWS Access Key leaked in config',
        File: 'src/config/aws.ts',
        StartLine: 14,
        EndLine: 14,
        Secret: 'AKIAIOSFODNN7EXAMPLE9999',
        Commit: 'abc123def456',
      },
    ]);

    const parsed = await parseSecurityArtifactAsync(gitleaksJson, 'gitleaks-report.json', 'proj-p5');
    expect(parsed.sourceType).toBe('gitleaks');
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].cweId).toBe('CWE-798');
    expect(parsed.findings[0].verificationStatus).toBe('candidate');
    expect(parsed.findings[0].sourceTool).toBe('gitleaks');
    expect(parsed.findings[0].description).not.toContain('AKIAIOSFODNN7EXAMPLE9999');
    expect(parsed.findings[0].description).toContain('AKIA');
    expect(scannerAdapterRegistry.detectAdapter(gitleaksJson, 'gitleaks-report.json')?.id).toBe(
      'gitleaks-adapter'
    );
  });

  it('imports/exports HAR 1.2 cleanly with credential redaction, binary body omission, and IDB persistence', async () => {
    const harSample = JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: '2026-12-01T00:00:00.000Z',
            time: 42,
            request: {
              method: 'POST',
              url: 'https://api.target.example/v1/profile',
              headers: [
                { name: 'Authorization', value: 'Bearer topsecret-jwt-token' },
                { name: 'Content-Type', value: 'application/json' },
              ],
              postData: { mimeType: 'application/json', text: '{"role":"admin"}' },
            },
            response: {
              status: 200,
              statusText: 'OK',
              headers: [
                { name: 'Set-Cookie', value: 'sid=secret-session-cookie; HttpOnly' },
                { name: 'Content-Type', value: 'application/json' },
              ],
              content: { mimeType: 'application/json', text: '{"ok":true}' },
            },
          },
          {
            startedDateTime: '2026-12-01T00:00:01.000Z',
            time: 12,
            request: { method: 'GET', url: 'https://api.target.example/logo.png', headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              headers: [{ name: 'Content-Type', value: 'image/png' }],
              content: { mimeType: 'image/png', text: 'binary-payload' },
            },
          },
        ],
      },
    });

    const parsedAsync = await parseSecurityArtifactAsync(harSample, 'session.har', 'proj-har');
    expect(parsedAsync.sourceType).toBe('har');
    expect(parsedAsync.httpExchanges).toHaveLength(2);

    const maskedImport = parseHarToExchanges(harSample, 'proj-har', { maskCredentials: true });
    expect(maskedImport.skippedBinaryCount).toBe(1);
    const first = maskedImport.exchanges[0];
    expect(first.requestRaw).toContain('Authorization: [REDACTED]');
    expect(first.requestRaw).toContain('{"role":"admin"}');
    expect(first.responseHeaders?.['Set-Cookie']).toBe('[REDACTED]');
    expect(maskedImport.exchanges[1].responseBody).toBe(
      '[Binary payload omitted by 256 KiB capture policy]'
    );

    await storageManager.saveHttpExchanges(maskedImport.exchanges);
    const stored = await storageManager.getHttpHistory('proj-har');
    expect(stored).toHaveLength(2);
    expect(stored.map((s) => s.url).sort()).toEqual([
      'https://api.target.example/logo.png',
      'https://api.target.example/v1/profile',
    ]);

    const exportedJson = exportExchangesToHar([
      {
        ...first,
        requestRaw: 'POST /v1/profile HTTP/1.1\nHost: api.target.example\nAuthorization: Bearer live-secret-123\n\n{}',
      },
    ]);
    expect(exportedJson).toContain('"version": "1.2"');
    expect(exportedJson).not.toContain('live-secret-123');
    expect(exportedJson).toContain('[REDACTED]');
  });

  it('parses >50 OpenAPI YAML paths and worker-safe Burp XML without DOMParser', () => {
    const pathsBlock = Array.from(
      { length: 55 },
      (_, i) => `  /v1/resource-${i}:\n    get:\n      summary: Endpoint ${i}`
    ).join('\n');
    const openApiYaml = `openapi: 3.0.3\ninfo:\n  title: Large API\n  version: 1.0.0\nservers:\n  - url: https://api.acme.example\npaths:\n${pathsBlock}\n`;

    const res = parseSecurityArtifact(openApiYaml, 'openapi.yaml');
    expect(res.sourceType).toBe('openapi');
    expect(res.scopeItems).toHaveLength(55);
    expect(res.reconAssets).toHaveLength(55);

    const burpXml = `<items><item><url>https://app.acme.example/search?q=1</url><host>app.acme.example</host><port>443</port><protocol>https</protocol><request><![CDATA[GET /search?q=1 HTTP/1.1\nHost: app.acme.example\n\n]]></request></item></items>`;
    const burpParsed = parseSecurityArtifact(burpXml, 'burp.xml');
    expect(burpParsed.sourceType).toBe('burp');
    expect(burpParsed.rawRequests).toHaveLength(1);
    expect(burpParsed.scopeItems[0].target).toBe('https://app.acme.example');

    const nmapXml = `<nmaprun><host><address addr="10.0.0.5"/><hostnames><hostname name="vpn.acme.example"/></hostnames><ports><port portid="443"><state state="open"/></port></ports></host></nmaprun>`;
    const nmapParsed = parseSecurityArtifact(nmapXml, 'nmap.xml');
    expect(nmapParsed.sourceType).toBe('nmap');
    expect(nmapParsed.scopeItems).toHaveLength(1);
    expect(nmapParsed.scopeItems[0].target).toBe('vpn.acme.example');
    expect(nmapParsed.scopeItems[0].techStack).toEqual(['Ports: 443']);
  });

  it('updates raw HTTP headers and query parameters deterministically in HttpStudio helpers', () => {
    const raw = 'GET /api/items?page=1 HTTP/1.1\nHost: api.example.com\nAccept: application/json\n\n';
    const withParam = updateRawHttpQueryParam(raw, 1, 'filter', 'admin');
    expect(withParam.split('\n')[0]).toBe('GET /api/items?page=1&filter=admin HTTP/1.1');

    const withHeader = updateRawHttpHeader(withParam, 2, 'X-Debug', 'true');
    expect(withHeader).toContain('X-Debug: true');
    const updatedHeader = updateRawHttpHeader(withHeader, 1, 'Accept', 'text/plain');
    expect(updatedHeader).toContain('Accept: text/plain');
    expect(updatedHeader).not.toContain('Accept: application/json');
  });

  it('sanitizes recon domains against shell injection and builds injection-safe Nuclei YAML', () => {
    expect(sanitizeCliDomain('https://target.example:8443/login?a=1;rm -rf /')).toBe('target.example');
    const steps = buildReconPipelines('https://app.example;id`whoami`');
    for (const s of steps) {
      expect(s.command).not.toContain('id`whoami`');
      expect(s.command).not.toContain(';');
    }

    const maliciousName = 'Injected": foo\n  severity: info\n  x-evil: true';
    const yamlOut = buildNucleiTemplateYaml({
      templateId: 'Test Injection!!',
      name: maliciousName,
      author: 'tester',
      severity: 'high',
      description: 'Desc:\n  nested: bad',
      tags: 'cve, test',
      method: 'GET',
      path: '{{BaseURL}}/admin\r\nX-Injected: 1',
      headers: 'X-Test: ok\nBadHeaderNoColon',
      body: '',
      matcherStatus: '200,403',
      matcherWords: '"secret", "token"',
      matcherCondition: 'or',
      extractorRegex: 'token=([a-z]+)',
      extractorPart: 'body',
    });

    const validation = validateNucleiYaml(yamlOut);
    expect(validation.valid).toBe(true);
    const parsedDoc = loadYaml(yamlOut) as { info: Record<string, unknown>; http: Array<{ raw: string[] }> };
    expect(parsedDoc.info.severity).toBe('high');
    expect(parsedDoc.info['x-evil']).toBeUndefined();
    expect(parsedDoc.http[0].raw[0]).not.toContain('X-Injected:');
    expect(parsedDoc.http[0].raw[0]).not.toContain('BadHeaderNoColon');
  });

  it('computes CVSS v4.0 vectors accurately and supports v3.1/v4.0 switcher in CvssCalculator', () => {
    const crit = calculateCVSS40({
      ...DEFAULT_CVSS,
      version: '4.0',
      at: 'N',
      ui4: 'N',
      vc: 'H',
      vi: 'H',
      va: 'H',
      sc: 'N',
      si: 'N',
      sa: 'N',
    });
    expect(crit.score).toBe(9.3);
    expect(crit.severity).toBe('critical');
    expect(crit.vectorString).toBe('CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N');

    const zero = calculateCVSS40({
      ...DEFAULT_CVSS,
      version: '4.0',
      vc: 'N',
      vi: 'N',
      va: 'N',
      sc: 'N',
      si: 'N',
      sa: 'N',
    });
    expect(zero.score).toBe(0);
    expect(zero.severity).toBe('info');

    const onMetricChange = vi.fn();
    render(
      <CvssCalculator
        metrics={calculateCVSS({ ...DEFAULT_CVSS, version: '4.0' })}
        onMetricChange={onMetricChange}
        onApply={vi.fn()}
      />
    );
    expect(screen.getByText(/CVSS v4.0 Score:/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'v3.1' }));
    expect(onMetricChange).toHaveBeenCalledWith('version', '3.1');
  });

  it('detects JWT jku/x5u/kid/nbf hazards and verifies HS256 signatures with WebCrypto', async () => {
    const b64u = (obj: unknown) =>
      btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    const header = {
      alg: 'HS256',
      typ: 'JWT',
      jku: 'https://evil.example/jwks.json',
      kid: '../../etc/passwd',
    };
    const payload = { sub: 'u1', nbf: futureSec, exp: futureSec + 3600 };
    const signingInput = `${b64u(header)}.${b64u(payload)}`;

    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('super-secret-hmac-key'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
    const sigArr = Array.from(new Uint8Array(sigBuf), (b) => String.fromCharCode(b)).join('');
    const sigB64u = btoa(sigArr).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const token = `${signingInput}.${sigB64u}`;

    const decoded = parseJWT(token);
    expect(decoded).not.toBeNull();
    const warnings = decoded?.warnings ?? [];
    expect(warnings.some((w) => w.includes('CWE-347'))).toBe(true);
    expect(warnings.some((w) => w.includes('"kid"'))).toBe(true);
    expect(warnings.some((w) => w.includes('"nbf"'))).toBe(true);

    const validRes = await verifyJwtHmacSignature(token, 'super-secret-hmac-key');
    expect(validRes.valid).toBe(true);

    const invalidRes = await verifyJwtHmacSignature(token, 'wrong-secret');
    expect(invalidRes.valid).toBe(false);
  });

  it('enforces loopback-only Companion Runner URLs and degrades honestly offline without faking execution', async () => {
    expect(isLoopbackRunnerUrl('http://127.0.0.1:8787')).toBe(true);
    expect(isLoopbackRunnerUrl('http://localhost:8787')).toBe(true);
    expect(isLoopbackRunnerUrl('http://169.254.169.254:8787')).toBe(false);
    expect(() => runnerClient.setConfig({ baseUrl: 'https://remote.evil.com' })).toThrow();

    const offlineRes = await executeWorkbenchTool(
      'external_cli_runner',
      { argv: ['nmap', '-sV', 'target.example'] },
      { projectId: 'proj-p5' }
    );
    expect(offlineRes.executed).toBe(false);
    expect(offlineRes.status).toBe('requires_local_runner');

    runnerClient.setConfig({ baseUrl: 'http://127.0.0.1:8787', token: 'test-runner-token' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          executed: true,
          exitCode: 0,
          stdout: 'PORT 443/tcp open https',
          stderr: '',
          durationMs: 120,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const liveRes = await executeWorkbenchTool(
      'external_cli_runner',
      { argv: ['nmap', '-sV', 'target.example'] },
      { projectId: 'proj-p5' }
    );
    expect(liveRes.executed).toBe(true);
    expect(liveRes.status).toBe('ok');
    expect(liveRes.evidenceHashes?.length).toBe(1);
  });
});
