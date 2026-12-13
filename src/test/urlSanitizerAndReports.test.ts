import { describe, it, expect } from 'vitest';
import { sanitizeHttpUrl, sanitizeMarkdownHref } from '../lib/security/urlSanitizer';
import { renderMarkdown } from '../lib/markdown';
import {
  generateHTMLReport,
  generateMarkdownReport,
  SAMPLE_VAPT_REPORT,
} from '../lib/security/reportGenerator';
import { DEFAULT_CVSS } from '../lib/security/cvss';
import type { VAPTReport } from '../types';

describe('AppSec URL Sanitization, Markdown & VAPT Report Export Hardening', () => {
  it('blocks javascript:, data:, vbscript:, control-char scheme bypasses, and protocol-relative links', () => {
    const unsafeInputs = [
      'javascript:alert(1)',
      '  JaVaScRiPt:alert(document.domain)',
      'java\nscript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '//evil.example/payload',
    ];

    for (const input of unsafeInputs) {
      expect(sanitizeHttpUrl(input)).toBeNull();
      expect(sanitizeMarkdownHref(input)).toBeNull();
    }

    expect(sanitizeHttpUrl('https://security.example.com/advisory?id=1')).toBe(
      'https://security.example.com/advisory?id=1'
    );
    expect(sanitizeMarkdownHref('#finding-1')).toBe('#finding-1');
  });

  it('hardens renderMarkdown links with rel=noopener noreferrer and strips dangerous hrefs', () => {
    const html = renderMarkdown(
      '[Safe](https://owasp.org) | [XSS](javascript:alert(1)) | [Data](data:text/html,boom)'
    );
    expect(html).toContain('href="https://owasp.org/"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
  });

  it('neutralizes malicious reference URLs, adds CSP meta header, and escapes HTML classes/tables', () => {
    const taintedReport: VAPTReport = {
      ...SAMPLE_VAPT_REPORT,
      findings: [
        {
          ...SAMPLE_VAPT_REPORT.findings[0],
          severity: 'high"><script>alert(1)</script>' as never,
          status: 'open" onclick="alert(1)' as never,
          cvss: {
            ...DEFAULT_CVSS,
            version: '4.0',
            vectorString: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N',
            score: 9.3,
            severity: 'critical',
          },
          references: [
            'https://owasp.org/API-Security/',
            'javascript:alert(document.domain)',
            'data:text/html,<svg onload=alert(1)>',
          ],
        },
      ],
    };

    const html = generateHTMLReport(taintedReport);
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:;">'
    );
    expect(html).toContain('CVSS v4.0 Base Metric Vector');
    expect(html).toContain('href="https://owasp.org/API-Security/" target="_blank" rel="noopener noreferrer"');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('onclick="window.print()"');
    expect(html).not.toContain('<script>alert(1)</script>');

    const md = generateMarkdownReport(taintedReport);
    expect(md).toContain('[https://owasp.org/API-Security/](https://owasp.org/API-Security/)');
    expect(md).not.toContain('](javascript:');
    expect(md).not.toContain('](data:');
  });
});
