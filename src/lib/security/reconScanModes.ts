export type ReconScanModeId =
  | 'passive_osint'
  | 'stealth'
  | 'js_deep'
  | 'api_focus'
  | 'full_web';

export interface ReconScanMode {
  id: ReconScanModeId;
  label: string;
  description: string;
  targetTab: 'surface_explorer' | 'js_secrets' | 'pipelines' | 'google_dorks' | 'github_secrets' | 'cloud_s3';
  maxRequestsPerSecond: number;
  maxSessionBudget: number;
  noiseLevel: 'silent' | 'low' | 'medium' | 'high';
}

/**
 * Scan mode presets inspired by Sn1per/modes/ — adjusts rate-limit & budget policy
 * and steers operators straight to the matching Recon Hub workflow.
 */
export const RECON_SCAN_MODES: readonly ReconScanMode[] = [
  {
    id: 'passive_osint',
    label: 'Passive OSINT',
    description: 'Zero active target hits — jump to Google/GitHub dorks & S3 discovery.',
    targetTab: 'google_dorks',
    maxRequestsPerSecond: 1,
    maxSessionBudget: 25,
    noiseLevel: 'silent',
  },
  {
    id: 'stealth',
    label: 'Stealth',
    description: 'Low-and-slow 1 req/s rate limit to respect strict program noise caps.',
    targetTab: 'pipelines',
    maxRequestsPerSecond: 1,
    maxSessionBudget: 120,
    noiseLevel: 'low',
  },
  {
    id: 'js_deep',
    label: 'JS Deep Dive',
    description: 'Mine bundles for routes, secrets, and high-value parameters.',
    targetTab: 'js_secrets',
    maxRequestsPerSecond: 2,
    maxSessionBudget: 150,
    noiseLevel: 'low',
  },
  {
    id: 'api_focus',
    label: 'API Focus',
    description: 'Conservative 2 req/s surface mapping focused on REST & GraphQL routes.',
    targetTab: 'surface_explorer',
    maxRequestsPerSecond: 2,
    maxSessionBudget: 250,
    noiseLevel: 'medium',
  },
  {
    id: 'full_web',
    label: 'Full Web',
    description: 'Standard 5 req/s bug bounty workflow across all recon pipelines.',
    targetTab: 'pipelines',
    maxRequestsPerSecond: 5,
    maxSessionBudget: 500,
    noiseLevel: 'high',
  },
];
