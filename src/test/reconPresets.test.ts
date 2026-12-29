import { describe, it, expect } from 'vitest';
import { buildReconPipelines } from '../lib/security/reconPresets';

describe('Recon pipeline execution limits', () => {
  const pipelines = buildReconPipelines('example.com');
  const byId = new Map(pipelines.map((pipeline) => [pipeline.id, pipeline]));

  it('bounds every external recon tool with a hard timeout', () => {
    expect(byId.get('subdomain_passive')?.command).toContain(
      'timeout -k 10 300 subfinder -d example.com'
    );
    expect(byId.get('subdomain_passive')?.command).toContain(
      'timeout -k 10 180 assetfinder --subs-only example.com'
    );
    expect(byId.get('host_probe')?.command).toContain('timeout -k 10 600 httpx');
    expect(byId.get('host_probe')?.command).toContain("jq -Rr 'fromjson? | .url // empty'");
    expect(byId.get('crawl_endpoints')?.command).toContain('timeout -k 10 480 katana');
    expect(byId.get('crawl_endpoints')?.command).toContain('timeout -k 10 360 gau');
    expect(byId.get('nuclei_scan')?.command).toContain('timeout -k 10 900 nuclei');
    expect(byId.get('nuclei_scan')?.command).toContain(
      '-jsonl -o nuclei_example.com.jsonl'
    );
    expect(byId.get('nuclei_scan')?.command).not.toContain(' -json ');
    expect(byId.get('nuclei_scan')?.command).toContain(
      '-t /opt/nuclei-templates/http/cves/,/opt/nuclei-templates/http/vulnerabilities/,/opt/nuclei-templates/http/exposures/'
    );
    expect(byId.get('js_secrets')?.command).toContain(
      '-t /opt/nuclei-templates/http/exposures/tokens/'
    );
    // Always use the baked-in templates offline; never let nuclei bootstrap a
    // second template tree into the writable workspace volume.
    expect(byId.get('nuclei_scan')?.command).toContain(
      'nuclei -ud /opt/nuclei-templates -duc'
    );
    expect(byId.get('js_secrets')?.command).toContain(
      'nuclei -ud /opt/nuclei-templates -duc'
    );
    expect(byId.get('dir_fuzzing')?.command).toContain(
      '-w /usr/share/dirb/wordlists/common.txt'
    );
    expect(byId.get('dir_fuzzing')?.command).toContain('timeout -k 10 600 ffuf');
    expect(byId.get('js_secrets')?.command).toContain('timeout -k 10 600 nuclei');
  });

  it('bounds katana and gau with tool-native limits and always merges partial output', () => {
    const command = byId.get('crawl_endpoints')?.command || '';
    expect(command).toContain('-ct 5m');
    expect(command).toContain('-c 20 -rl 100 -timeout 10 -retry 1');
    expect(command).toContain('gau --subs --timeout 20 --retries 1 --threads 5');
    expect(command).toContain('[warn] katana hit the 8m limit - keeping partial results');
    expect(command).toContain('[warn] gau hit the 6m limit - keeping partial results');
    expect(command).toContain(
      'cat katana_example.com.txt gau_example.com.txt 2>/dev/null | sort -u > endpoints_example.com.txt'
    );
    // No fail-fast && chain: one bounded source must not erase the other's output.
    expect(command).not.toContain('&&');
    // Timeouts are partial success, but genuine CLI failures remain failures.
    expect(command).toContain('echo "[error] katana exited with code $rc"');
    expect(command).toContain('nexus_rc=$rc');
    expect(command.trim().endsWith('exit "$nexus_rc"')).toBe(true);
  });

  it('validates prerequisite artifacts before running dependent steps', () => {
    expect(byId.get('host_probe')?.command).toContain(
      'if [ ! -s subdomains_example.com.txt ]'
    );
    expect(byId.get('host_probe')?.command).toContain(
      '[error] subdomains_example.com.txt not found or empty - run Step 1 first'
    );
    expect(byId.get('crawl_endpoints')?.command).toContain('if [ ! -s live_example.com.txt ]');
    expect(byId.get('nuclei_scan')?.command).toContain('if [ ! -s live_example.com.txt ]');
    expect(byId.get('js_secrets')?.command).toContain('if [ ! -s endpoints_example.com.txt ]');
  });

  it('keeps generated shell free of command separators from untrusted input', () => {
    for (const pipeline of pipelines) {
      expect(pipeline.command).not.toContain(';');
      expect(pipeline.command).not.toContain('`');
    }
  });

  it('emits progress stages and summary counts for the live card/terminal log', () => {
    const command = byId.get('crawl_endpoints')?.command || '';
    expect(command).toContain('echo "[1/3] katana crawl (max 8m)"');
    expect(command).toContain('echo "[2/3] gau archive lookup (max 6m)"');
    expect(command).toContain('echo "[3/3] merging endpoints"');
    expect(command).toContain("printf 'endpoints: '\nwc -l < endpoints_example.com.txt");
  });
});
