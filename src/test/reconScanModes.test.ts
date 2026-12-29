import { describe, expect, it } from 'vitest';
import { executionPolicyGuard } from '../core/policy/ExecutionPolicyGuard';
import { RECON_SCAN_MODES } from '../lib/security/reconScanModes';

describe('Phase 4: Recon Scan Mode Presets (Sn1per pattern)', () => {
  it('defines progressive noise profiles mapped cleanly to Recon tabs and policy guard limits', () => {
    const stealth = RECON_SCAN_MODES.find((m) => m.id === 'stealth');
    const full = RECON_SCAN_MODES.find((m) => m.id === 'full_web');
    const passive = RECON_SCAN_MODES.find((m) => m.id === 'passive_osint');

    expect(stealth?.maxRequestsPerSecond).toBe(1);
    expect(passive?.targetTab).toBe('google_dorks');
    expect((full?.maxRequestsPerSecond || 0) > (stealth?.maxRequestsPerSecond || 0)).toBe(true);

    executionPolicyGuard.updateConfig({
      maxRequestsPerSecondPerDomain: stealth!.maxRequestsPerSecond,
      maxSessionRequestBudget: stealth!.maxSessionBudget,
    });
    expect(executionPolicyGuard.getConfig().maxRequestsPerSecondPerDomain).toBe(1);
    expect(executionPolicyGuard.getConfig().maxSessionRequestBudget).toBe(120);

    // Restore default
    executionPolicyGuard.updateConfig({
      maxRequestsPerSecondPerDomain: 5,
      maxSessionRequestBudget: 500,
    });
  });
});
