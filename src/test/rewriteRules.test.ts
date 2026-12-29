import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyRequestRewriteRules,
  applyResponseRewriteRules,
  type RewriteRule,
} from '../services/traffic/rewriteRules';

describe('Phase 3: Match-and-Replace Traffic Rewrite Rules (ARTEX pattern)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('applies enabled request/response rules ascending by priority, respects *.host subdomain rule, and fails open on bad regex', () => {
    const rules: RewriteRule[] = [
      {
        id: 'r1',
        name: 'Strip If-None-Match',
        enabled: true,
        phase: 'request',
        priority: 10,
        matchers: { host: '*.acme.test' },
        actions: [{ type: 'remove_header', key: 'If-None-Match' }],
      },
      {
        id: 'r2',
        name: 'Inject Custom Header',
        enabled: true,
        phase: 'request',
        priority: 20,
        matchers: { host: '*.acme.test' },
        actions: [{ type: 'set_header', key: 'X-Mode', value: 'audit' }],
      },
      {
        id: 'r3',
        name: 'Bad Regex Rule (fail open)',
        enabled: true,
        phase: 'request',
        priority: 30,
        matchers: { urlRegex: '[unclosed' },
        actions: [{ type: 'set_header', key: 'X-Bad', value: '1' }],
      },
      {
        id: 'r4',
        name: 'Disabled Rule',
        enabled: false,
        phase: 'request',
        priority: 40,
        matchers: {},
        actions: [{ type: 'set_header', key: 'X-Off', value: '1' }],
      },
      {
        id: 'r5',
        name: 'Mask Response Debug Banner',
        enabled: true,
        phase: 'response',
        priority: 10,
        matchers: { statusCodes: ['2xx'] },
        actions: [{ type: 'replace_body', match: 'SECRET_DEBUG', value: 'REDACTED' }],
      },
    ];

    // Apex acme.test must NOT match *.acme.test
    const apexOut = applyRequestRewriteRules(
      { url: 'https://acme.test/api', method: 'GET', headers: { 'If-None-Match': 'etag1' } },
      rules
    );
    expect(apexOut.headers['If-None-Match']).toBe('etag1');
    expect(apexOut.appliedRules).toEqual([]);

    // Subdomain api.acme.test matches r1 & r2, skips broken r3 & disabled r4
    const subOut = applyRequestRewriteRules(
      { url: 'https://api.acme.test/api', method: 'GET', headers: { 'If-None-Match': 'etag1' } },
      rules
    );
    expect(subOut.headers['If-None-Match']).toBeUndefined();
    expect(subOut.headers['X-Mode']).toBe('audit');
    expect(subOut.headers['X-Bad']).toBeUndefined();
    expect(subOut.headers['X-Off']).toBeUndefined();
    expect(subOut.appliedRules).toEqual(['Strip If-None-Match', 'Inject Custom Header']);

    const respOut = applyResponseRewriteRules(
      { status: 200, headers: {}, body: 'ok SECRET_DEBUG here' },
      subOut,
      rules
    );
    expect(respOut.body).toBe('ok REDACTED here');
    expect(respOut.appliedRules).toEqual(['Mask Response Debug Banner']);
  });
});
