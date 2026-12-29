import { eventBus } from '../../core/bus/EventBus';
import { getActiveProjectId, projectLocalStorage } from '../../core/storage/projectStorage';

export interface HuntingAccountSlot {
  label: string;
  authorization: string;
  cookie: string;
}

export interface MandatoryHeaderRule {
  name: string;
  value: string;
  enabled: boolean;
}

export interface HuntingProfile {
  programName: string;
  programHandle: string;
  rewardChart: string;
  excludedVulnClasses: string[];
  mandatoryHeaders: MandatoryHeaderRule[];
  autoInjectHeaders: boolean;
  keepAuthSessionOnly: boolean;
  oobDomain: string;
  accountA: HuntingAccountSlot;
  accountB: HuntingAccountSlot;
  adminAccount: HuntingAccountSlot;
  updatedAt: number;
}

export const HUNTING_PROFILE_STORAGE_KEY = 'nexus_bounty_hunting_profile_v1';
const SESSION_CREDS_PREFIX = 'nexus_bounty_hunting_creds_session_v1::';

export const COMMON_EXCLUSIONS = [
  'DoS / DDoS / Load Testing',
  'Self-XSS',
  'Missing Security Headers',
  'Login Rate Limiting',
  'CSRF on Logout',
  'Clickjacking on Non-Sensitive Pages',
  'SPF / DKIM / DMARC',
  'Banner / Version Disclosure',
  'Social Engineering / Phishing',
];

export function createEmptyHuntingProfile(): HuntingProfile {
  return {
    programName: '',
    programHandle: '',
    rewardChart: '',
    excludedVulnClasses: [],
    mandatoryHeaders: [],
    autoInjectHeaders: true,
    keepAuthSessionOnly: false,
    oobDomain: '',
    accountA: { label: 'Account A (Primary)', authorization: '', cookie: '' },
    accountB: { label: 'Account B (Secondary)', authorization: '', cookie: '' },
    adminAccount: { label: 'Admin Account', authorization: '', cookie: '' },
    updatedAt: 0,
  };
}

interface SessionCredsBundle {
  accountA?: Pick<HuntingAccountSlot, 'authorization' | 'cookie'>;
  accountB?: Pick<HuntingAccountSlot, 'authorization' | 'cookie'>;
  adminAccount?: Pick<HuntingAccountSlot, 'authorization' | 'cookie'>;
}

function readSessionCreds(projectId: string): SessionCredsBundle | null {
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_CREDS_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as SessionCredsBundle) : null;
  } catch {
    return null;
  }
}

function writeSessionCreds(projectId: string, creds: SessionCredsBundle | null): void {
  try {
    const key = `${SESSION_CREDS_PREFIX}${projectId}`;
    if (!creds) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(creds));
    }
  } catch {
    // ignore storage errors
  }
}

function normalizeSlot(raw: Partial<HuntingAccountSlot> | undefined, fallbackLabel: string): HuntingAccountSlot {
  return {
    label: typeof raw?.label === 'string' && raw.label.trim() ? raw.label : fallbackLabel,
    authorization: typeof raw?.authorization === 'string' ? raw.authorization : '',
    cookie: typeof raw?.cookie === 'string' ? raw.cookie : '',
  };
}

export function loadHuntingProfile(explicitProjectId?: string): HuntingProfile {
  const projectId = explicitProjectId || getActiveProjectId();
  const empty = createEmptyHuntingProfile();
  try {
    const raw =
      projectId === getActiveProjectId()
        ? projectLocalStorage.getItem(HUNTING_PROFILE_STORAGE_KEY)
        : window.localStorage.getItem(`${HUNTING_PROFILE_STORAGE_KEY}__${projectId}`);
    const parsed = raw ? (JSON.parse(raw) as Partial<HuntingProfile>) : {};
    const profile: HuntingProfile = {
      ...empty,
      ...parsed,
      excludedVulnClasses: Array.isArray(parsed.excludedVulnClasses)
        ? parsed.excludedVulnClasses.filter((x): x is string => typeof x === 'string')
        : [],
      mandatoryHeaders: Array.isArray(parsed.mandatoryHeaders)
        ? parsed.mandatoryHeaders.filter(
            (h): h is MandatoryHeaderRule =>
              Boolean(h) && typeof h.name === 'string' && typeof h.value === 'string'
          )
        : [],
      autoInjectHeaders: parsed.autoInjectHeaders !== false,
      keepAuthSessionOnly: Boolean(parsed.keepAuthSessionOnly),
      accountA: normalizeSlot(parsed.accountA, empty.accountA.label),
      accountB: normalizeSlot(parsed.accountB, empty.accountB.label),
      adminAccount: normalizeSlot(parsed.adminAccount, empty.adminAccount.label),
    };

    if (profile.keepAuthSessionOnly) {
      const sessionCreds = readSessionCreds(projectId);
      if (sessionCreds?.accountA) {
        profile.accountA.authorization = sessionCreds.accountA.authorization || '';
        profile.accountA.cookie = sessionCreds.accountA.cookie || '';
      }
      if (sessionCreds?.accountB) {
        profile.accountB.authorization = sessionCreds.accountB.authorization || '';
        profile.accountB.cookie = sessionCreds.accountB.cookie || '';
      }
      if (sessionCreds?.adminAccount) {
        profile.adminAccount.authorization = sessionCreds.adminAccount.authorization || '';
        profile.adminAccount.cookie = sessionCreds.adminAccount.cookie || '';
      }
    }

    return profile;
  } catch {
    return empty;
  }
}

export function saveHuntingProfile(
  profile: HuntingProfile,
  explicitProjectId?: string
): HuntingProfile {
  const projectId = explicitProjectId || getActiveProjectId();
  const normalized: HuntingProfile = {
    ...profile,
    updatedAt: Date.now(),
  };

  let persistedCopy: HuntingProfile = normalized;
  if (normalized.keepAuthSessionOnly) {
    writeSessionCreds(projectId, {
      accountA: {
        authorization: normalized.accountA.authorization,
        cookie: normalized.accountA.cookie,
      },
      accountB: {
        authorization: normalized.accountB.authorization,
        cookie: normalized.accountB.cookie,
      },
      adminAccount: {
        authorization: normalized.adminAccount.authorization,
        cookie: normalized.adminAccount.cookie,
      },
    });
    persistedCopy = {
      ...normalized,
      accountA: { ...normalized.accountA, authorization: '', cookie: '' },
      accountB: { ...normalized.accountB, authorization: '', cookie: '' },
      adminAccount: { ...normalized.adminAccount, authorization: '', cookie: '' },
    };
  } else {
    writeSessionCreds(projectId, null);
  }

  try {
    const serialized = JSON.stringify(persistedCopy);
    if (projectId === getActiveProjectId()) {
      projectLocalStorage.setItem(HUNTING_PROFILE_STORAGE_KEY, serialized);
    } else {
      window.localStorage.setItem(`${HUNTING_PROFILE_STORAGE_KEY}__${projectId}`, serialized);
    }
  } catch (err) {
    console.error('Failed to save hunting profile:', err);
  }

  // Mirror OOB domain + primary token/cookie into bounty workspace vars when non-empty
  try {
    const rawVars = projectLocalStorage.getItem('nexus_bounty_workspace_vars');
    const existingVars = rawVars ? (JSON.parse(rawVars) as Record<string, string>) : {};
    const nextVars: Record<string, string> = { ...existingVars };
    let changed = false;
    if (normalized.oobDomain.trim() && nextVars.collab !== normalized.oobDomain.trim()) {
      nextVars.collab = normalized.oobDomain.trim();
      changed = true;
    }
    if (
      normalized.accountA.authorization.trim() &&
      !normalized.keepAuthSessionOnly
    ) {
      const stripped = normalized.accountA.authorization.trim().replace(/^Bearer\s+/i, '');
      if (nextVars.token !== stripped) {
        nextVars.token = stripped;
        changed = true;
      }
    }
    if (normalized.accountA.cookie.trim() && !normalized.keepAuthSessionOnly) {
      if (nextVars.cookie !== normalized.accountA.cookie.trim()) {
        nextVars.cookie = normalized.accountA.cookie.trim();
        changed = true;
      }
    }
    if (changed && projectId === getActiveProjectId()) {
      projectLocalStorage.setItem('nexus_bounty_workspace_vars', JSON.stringify(nextVars));
      eventBus.publish('bounty:workspace-vars', { vars: nextVars, projectId });
    }
  } catch {
    // ignore vars sync failure
  }

  eventBus.publish('bounty:hunting-profile', { profile: normalized, projectId });
  return normalized;
}

export function hasAccountCredentials(slot: HuntingAccountSlot | undefined): boolean {
  if (!slot) return false;
  return Boolean(slot.authorization.trim() || slot.cookie.trim());
}

/**
 * Merges enabled mandatory headers (e.g., X-Bug-Bounty handle or custom User-Agent)
 * into a request header map without overwriting explicitly set non-empty values.
 */
export function applyMandatoryHeaders(
  baseHeaders: Record<string, string>,
  profile: HuntingProfile
): { headers: Record<string, string>; injectedCount: number } {
  const result: Record<string, string> = { ...baseHeaders };
  if (!profile.autoInjectHeaders) return { headers: result, injectedCount: 0 };

  const existingLower = new Map<string, string>();
  for (const [k, v] of Object.entries(result)) {
    existingLower.set(k.toLowerCase(), v);
  }

  let injectedCount = 0;
  for (const rule of profile.mandatoryHeaders) {
    const name = rule.name.trim();
    const value = rule.value.trim();
    if (!rule.enabled || !name || !value) continue;
    const lower = name.toLowerCase();
    const current = existingLower.get(lower);
    if (!current || !current.trim()) {
      result[name] = value;
      existingLower.set(lower, value);
      injectedCount += 1;
    }
  }

  return { headers: result, injectedCount };
}

const AUTH_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'x-auth-token',
  'x-api-key',
  'x-session-token',
]);

/**
 * Produces a request header map representing a specific account slot or unauthenticated replay.
 */
export function applyAccountToHeaders(
  baseHeaders: Record<string, string>,
  options: { account?: HuntingAccountSlot; stripAuth?: boolean }
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseHeaders)) {
    if (options.stripAuth && AUTH_HEADER_KEYS.has(k.toLowerCase())) {
      continue;
    }
    if (
      options.account &&
      (k.toLowerCase() === 'authorization' || k.toLowerCase() === 'cookie')
    ) {
      // Replaced below when the slot defines that header, otherwise kept for Authorization/Cookie if untouched.
      if (k.toLowerCase() === 'authorization' && options.account.authorization.trim()) {
        continue;
      }
      if (k.toLowerCase() === 'cookie' && options.account.cookie.trim()) {
        continue;
      }
    }
    next[k] = v;
  }

  if (options.stripAuth || !options.account) return next;

  if (options.account.authorization.trim()) {
    const authVal = options.account.authorization.trim();
    next.Authorization = /^(Bearer|Basic|Token|ApiKey)\s+/i.test(authVal)
      ? authVal
      : `Bearer ${authVal}`;
  }
  if (options.account.cookie.trim()) {
    next.Cookie = options.account.cookie.trim();
  }
  return next;
}
