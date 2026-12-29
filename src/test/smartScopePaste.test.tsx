import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { DEFAULT_PROJECT_ID, setActiveProjectId } from '../core/storage/projectStorage';
import { ToastProvider } from '../lib/toast';
import { parseSmartScopeText } from '../lib/security/smartScopeParser';
import ScopeManager from '../components/security/ScopeManager';

const BUGCROWD_SAMPLE = `Primary Targets
In scope
Payment reward chart
P1
$5000 – $7500
P2
$1000 – $2500
P3
$250 – $600
P4
$50 – $200
Name / Location
Tags
Known issues
website
[*.linktr.ee](https://linktr.ee)https://linktr.ee
Amazon S3
Website Testing
Ruby
+1
183
website
[*.linktree.com](https://linktree.com)https://linktree.com
Gatsby
Varnish
Website Testing
3
website
[*.tr.ee](https://tr.ee)
Out of scope
website
[status.linktr.ee](https://status.linktr.ee)https://status.linktr.ee
blog.linktr.ee
192.168.100.0/24`;

describe('Smart Bulk Scope Paste', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    await db.init();
    await storageManager.init();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('extracts clean wildcard targets, in/out sections, and tech stack tags while ignoring reward noise and glued duplicate links', () => {
    const parsed = parseSmartScopeText(BUGCROWD_SAMPLE);

    expect(parsed.items.map((i) => i.target)).toEqual([
      '*.linktr.ee',
      '*.linktree.com',
      '*.tr.ee',
      'status.linktr.ee',
      'blog.linktr.ee',
      '192.168.100.0/24',
    ]);

    expect(parsed.inScopeCount).toBe(3);
    expect(parsed.outOfScopeCount).toBe(3);

    const linktreeEe = parsed.items.find((i) => i.target === '*.linktr.ee');
    expect(linktreeEe?.inScope).toBe(true);
    expect(linktreeEe?.type).toBe('domain');
    expect(linktreeEe?.techStack).toEqual(['Amazon S3', 'Ruby']);

    const linktreeCom = parsed.items.find((i) => i.target === '*.linktree.com');
    expect(linktreeCom?.techStack).toEqual(['Gatsby', 'Varnish']);

    const status = parsed.items.find((i) => i.target === 'status.linktr.ee');
    expect(status?.inScope).toBe(false);

    const cidr = parsed.items.find((i) => i.target === '192.168.100.0/24');
    expect(cidr?.type).toBe('ip_range');
    expect(cidr?.inScope).toBe(false);
  });

  it('handles API paths, AWS ARNs, mobile package IDs, inline exclusions, and avoids false domains on Node.js/Next.js', () => {
    const messy = `
In scope
api
https://api.example.com/v2/*
Node.js
Next.js
/api/v3/billing
android
com.example.wallet
cloud
arn:aws:s3:::example-public-assets
*.cdn.example.com (out of scope)
!legacy.example.com
`;
    const parsed = parseSmartScopeText(messy);

    const api = parsed.items.find((i) => i.target === 'https://api.example.com/v2/*');
    expect(api?.type).toBe('api');
    expect(api?.inScope).toBe(true);
    expect(api?.techStack).toContain('Node.js');
    expect(api?.techStack).toContain('Next.js');
    expect(parsed.items.some((i) => i.target.toLowerCase() === 'node.js')).toBe(false);
    expect(parsed.items.some((i) => i.target.toLowerCase() === 'next.js')).toBe(false);

    const relApi = parsed.items.find((i) => i.target === '/api/v3/billing');
    expect(relApi?.type).toBe('api');

    const androidApp = parsed.items.find((i) => i.target === 'com.example.wallet');
    expect(androidApp?.type).toBe('mobile_app');
    expect(androidApp?.inScope).toBe(true);

    const arn = parsed.items.find((i) => i.target === 'arn:aws:s3:::example-public-assets');
    expect(arn?.type).toBe('cloud_resource');

    expect(parsed.items.find((i) => i.target === '*.cdn.example.com')?.inScope).toBe(false);
    expect(parsed.items.find((i) => i.target === 'legacy.example.com')?.inScope).toBe(false);
  });

  it('imports bulk pasted scope through ScopeManager UI and replaces starter sample target', async () => {
    render(
      <ToastProvider>
        <ScopeManager />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Bulk Paste Scope/i }));
    const textarea = screen.getByLabelText(/Raw scope text input/i);
    fireEvent.change(textarea, { target: { value: BUGCROWD_SAMPLE } });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Import 6 Targets/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Import 6 Targets/i }));

    await waitFor(() => {
      expect(screen.getByText('*.linktr.ee')).toBeTruthy();
      expect(screen.getByText('status.linktr.ee')).toBeTruthy();
      expect(screen.getByText('Amazon S3')).toBeTruthy();
    });
    expect(screen.queryByText('*.targetapp.com')).toBeNull();
  });

  it('auto-opens Bulk Paste panel when multi-line text is pasted into single target input', async () => {
    render(
      <ToastProvider>
        <ScopeManager />
      </ToastProvider>
    );

    const singleInput = screen.getByPlaceholderText(/Add Target/i);
    fireEvent.paste(singleInput, {
      clipboardData: {
        getData: () => 'api.demo.test\nadmin.demo.test',
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId('bulk-scope-paste-panel')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Import 2 Targets/i })).toBeTruthy();
    });
  });
});
