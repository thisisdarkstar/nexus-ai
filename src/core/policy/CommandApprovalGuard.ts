import { projectLocalStorage } from '../storage/projectStorage';

export interface CommandEvaluation {
  command: string;
  segments: string[];
  isCompound: boolean;
  denied: boolean;
  allowAlwaysEligible: boolean;
  reasons: string[];
}

export interface ApprovalRecord {
  id: string;
  command: string;
  initiator: string;
  status: 'pending' | 'approved' | 'denied' | 'always_allowed';
  createdAt: number;
  resolvedAt?: number;
  reasons: string[];
}

const APPROVALS_KEY = 'nexus_command_approvals_v1';
const ALWAYS_ALLOW_KEY = 'nexus_command_always_allow_v1';

const DENYLIST_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+--recursive\b/i, reason: 'Recursive forced deletion blocked' },
  { re: /\b(?:mkfs|fdisk|parted|shred)\b/i, reason: 'Disk-destructive utility blocked' },
  { re: /\bdd\s+if=/i, reason: 'Raw block write via dd blocked' },
  { re: /\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash|zsh|pwsh|powershell)/i, reason: 'Remote pipe-to-shell execution blocked' },
  { re: /\b(?:nc|ncat|netcat)\b[^\n]*\s-e\s+/i, reason: 'Reverse shell flag (-e) blocked' },
  { re: /\bpowershell(?:\.exe)?\b[^\n]*-(?:enc|encodedcommand)\b/i, reason: 'Encoded PowerShell execution blocked' },
  { re: /\bchmod\s+777\b/i, reason: 'World-writable chmod 777 blocked' },
  { re: /\b(?:shutdown|reboot|halt|poweroff)\b/i, reason: 'System power command blocked' },
];

/**
 * Splits a shell command into top-level segments across `&&`, `||`, `;`, `|`, and newlines
 * while ignoring operators inside single or double quotes (modeled on ARTEX `argv_compound.go`).
 */
export function splitCompoundCommand(raw: string): { segments: string[]; hasSubshell: boolean } {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasSubshell = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (quote) {
      if (ch === '\\' && quote === '"' && next) {
        current += ch + next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '`' || (ch === '$' && next === '(')) {
      hasSubshell = true;
    }

    if (
      (ch === '&' && next === '&') ||
      (ch === '|' && next === '|')
    ) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    if (ch === ';' || ch === '|' || ch === '\n') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return { segments, hasSubshell };
}

/**
 * Evaluates a command before execution and determines whether "Always Allow" prefix
 * promotion is safe (compound/subshell/denylisted commands are NEVER eligible).
 */
export function evaluateCommandSafety(command: string): CommandEvaluation {
  const trimmed = (command || '').trim();
  const { segments, hasSubshell } = splitCompoundCommand(trimmed);
  const isCompound = segments.length > 1 || hasSubshell;
  const reasons: string[] = [];
  let denied = false;

  for (const rule of DENYLIST_PATTERNS) {
    if (rule.re.test(trimmed)) {
      denied = true;
      reasons.push(rule.reason);
    }
  }

  if (isCompound) {
    reasons.push(
      hasSubshell
        ? 'Command contains subshell expansion — manual approval required.'
        : 'Compound/chained command — cannot be promoted to Always Allow.'
    );
  }

  return {
    command: trimmed,
    segments,
    isCompound,
    denied,
    allowAlwaysEligible: !denied && !isCompound && segments.length === 1,
    reasons,
  };
}

export function loadApprovalRecords(): ApprovalRecord[] {
  try {
    const raw = projectLocalStorage.getItem(APPROVALS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ApprovalRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveApprovalRecords(records: ApprovalRecord[]): void {
  try {
    projectLocalStorage.setItem(APPROVALS_KEY, JSON.stringify(records.slice(0, 100)));
  } catch {
    // ignore
  }
}

export function loadAlwaysAllowPrefixes(): string[] {
  try {
    const raw = projectLocalStorage.getItem(ALWAYS_ALLOW_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function isCommandAlwaysAllowed(command: string): boolean {
  const evalRes = evaluateCommandSafety(command);
  if (!evalRes.allowAlwaysEligible) return false;
  const prefixes = loadAlwaysAllowPrefixes();
  const binary = evalRes.segments[0]?.split(/\s+/)[0]?.toLowerCase() || '';
  return Boolean(binary) && prefixes.some((p) => p.toLowerCase() === binary);
}

export function promoteAlwaysAllowPrefix(command: string): { ok: boolean; prefix?: string; reason?: string } {
  const evalRes = evaluateCommandSafety(command);
  if (!evalRes.allowAlwaysEligible) {
    return {
      ok: false,
      reason: evalRes.reasons[0] || 'Command is not eligible for Always Allow.',
    };
  }
  const binary = evalRes.segments[0]?.split(/\s+/)[0]?.toLowerCase() || '';
  if (!binary) return { ok: false, reason: 'Empty command prefix.' };
  const current = loadAlwaysAllowPrefixes();
  if (!current.includes(binary)) {
    try {
      projectLocalStorage.setItem(ALWAYS_ALLOW_KEY, JSON.stringify([...current, binary]));
    } catch {
      return { ok: false, reason: 'Storage write failed.' };
    }
  }
  return { ok: true, prefix: binary };
}
