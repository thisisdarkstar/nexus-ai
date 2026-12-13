import type { ScopeItem } from '../../types';

export interface ScopeEvaluationResult {
  inScope: boolean;
  matchedRule?: ScopeItem;
  reason: string;
}

/**
 * Parses a strict dotted IPv4 address (four 0..255 decimal octets) into an unsigned 32-bit int.
 */
function parseStrictIpv4(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    acc = (acc << 8) + val;
  }
  return acc >>> 0;
}

/**
 * Checks whether an IPv4 address falls within a given CIDR block.
 */
function ipInCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const ipLong = parseStrictIpv4(ip);
  const rangeLong = parseStrictIpv4(range);
  if (ipLong === null || rangeLong === null) return false;

  const bits = bitsStr !== undefined ? Number(bitsStr) : 32;
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;

  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipLong & mask) === (rangeLong & mask);
}

/**
 * Checks if a hostname matches a wildcard domain pattern (e.g. *.example.com)
 */
function matchDomainWildcard(hostname: string, pattern: string): boolean {
  const cleanHost = hostname.toLowerCase().trim().replace(/\.+$/, '');
  const cleanPattern = pattern
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/\.+$/, '');

  if (!cleanHost || !cleanPattern) return false;

  // Exact match
  if (cleanHost === cleanPattern) return true;

  // Wildcard pattern: *.domain.com
  if (cleanPattern.startsWith('*.')) {
    const rootDomain = cleanPattern.slice(2);
    if (!rootDomain) return false;
    // Matches example.com (the apex itself)
    if (cleanHost === rootDomain) return true;
    // Matches sub.example.com or a.b.example.com
    if (cleanHost.endsWith('.' + rootDomain)) return true;
  }

  return false;
}

/**
 * Evaluates whether a target asset URL or Host complies with active Scope items.
 * Operates fail-closed: an explicit positive inclusion rule must match and no exclusion
 * rule may match.
 */
export class ScopeEvaluator {
  private scopeItems: ScopeItem[];

  constructor(scopeItems: ScopeItem[] = []) {
    this.scopeItems = scopeItems;
  }

  public setScopeItems(items: ScopeItem[]): void {
    this.scopeItems = items;
  }

  public static isTargetInScope(targetUrlOrHost: string, rules: ScopeItem[]): ScopeEvaluationResult {
    return new ScopeEvaluator(rules).evaluate(targetUrlOrHost);
  }

  public evaluate(targetUrlOrHost: string): ScopeEvaluationResult {
    if (!this.scopeItems || this.scopeItems.length === 0) {
      return {
        inScope: false,
        reason: 'No scope boundaries configured (fail-closed policy)',
      };
    }

    let hostname = targetUrlOrHost;
    let pathname = '/';
    try {
      if (targetUrlOrHost.includes('://')) {
        const u = new URL(targetUrlOrHost);
        hostname = u.hostname.replace(/^\[|\]$/g, '');
        pathname = u.pathname;
      } else {
        const parts = targetUrlOrHost.split('/');
        hostname = parts[0].split(':')[0];
        if (parts.length > 1) {
          pathname = '/' + parts.slice(1).join('/');
        }
      }
    } catch {
      hostname = targetUrlOrHost;
    }

    hostname = hostname.toLowerCase().trim().replace(/\.+$/, '');

    // 1. Check Out-of-Scope exclusion rules first (Blacklist overrides Whitelist)
    const outOfScopeItems = this.scopeItems.filter((s) => !s.inScope);
    for (const rule of outOfScopeItems) {
      if (this.matchesRule(hostname, pathname, rule)) {
        return {
          inScope: false,
          matchedRule: rule,
          reason: `Explicitly excluded by out-of-scope rule: ${rule.target}`,
        };
      }
    }

    // 2. Check In-Scope inclusion rules (Fail-closed: at least one explicit inclusion rule required)
    const inScopeItems = this.scopeItems.filter((s) => s.inScope);
    if (inScopeItems.length === 0) {
      return {
        inScope: false,
        reason: 'No explicit in-scope allowlist rules defined (fail-closed policy)',
      };
    }

    for (const rule of inScopeItems) {
      if (this.matchesRule(hostname, pathname, rule)) {
        return {
          inScope: true,
          matchedRule: rule,
          reason: `Matched in-scope rule: ${rule.target}`,
        };
      }
    }

    return {
      inScope: false,
      reason: `Target ${hostname} does not match any configured in-scope boundaries`,
    };
  }

  private matchesRule(hostname: string, pathname: string, rule: ScopeItem): boolean {
    const rawTarget = rule.target.trim();

    if (rule.type === 'ip_range' || /^[0-9.]+(\/[0-9]+)?$/.test(rawTarget)) {
      if (rawTarget.includes('/')) {
        return ipInCidr(hostname, rawTarget);
      }
      return hostname === rawTarget;
    }

    if (rule.type === 'api' || rawTarget.startsWith('/')) {
      const cleanPrefix = rawTarget.replace(/\*$/, '');
      return pathname.startsWith(cleanPrefix);
    }

    // Domain wildcard matching
    return matchDomainWildcard(hostname, rawTarget);
  }
}

