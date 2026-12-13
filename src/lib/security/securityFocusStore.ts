import { getActiveProjectId } from '../../core/storage/projectStorage';
import type { SecurityTab } from '../../types';

export interface ModuleFocusSnapshot {
  tab: SecurityTab;
  itemId?: string;
  itemLabel?: string;
  summary: string;
  updatedAt: number;
}

const SENSITIVE_HEADER_LINE =
  /^((?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)\s*:\s*)(.+)$/gim;

const INLINE_SENSITIVE_HEADER =
  /\b((?:cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)\s*:\s*)([^\s\n]+(?:;\s*[^\s\n]+)*)/gi;
const INLINE_CREDENTIAL_PARAM =
  /\b(session_id|sid|auth_token|api_key|apikey|access_token)=([^\s;&"'\n]+)/gi;

const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const API_KEY_TOKEN_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16})\b/g;

/**
 * Redacts HTTP credentials, cookies, bearer/JWT tokens, and common cloud/AI API keys
 * before telemetry injection, HAR export, or `.nexus` bundle archival.
 */
export function redactSensitiveContextText(text: string): string {
  if (!text) return '';
  return text
    .replace(SENSITIVE_HEADER_LINE, '$1[REDACTED]')
    .replace(INLINE_SENSITIVE_HEADER, '$1[REDACTED]')
    .replace(INLINE_CREDENTIAL_PARAM, '$1=[REDACTED]')
    .replace(BEARER_TOKEN_PATTERN, '$1[REDACTED]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(API_KEY_TOKEN_PATTERN, '[REDACTED_KEY]');
}

class SecurityFocusStore {
  private byProject = new Map<string, Partial<Record<SecurityTab, ModuleFocusSnapshot>>>();
  private listeners = new Set<() => void>();

  public setFocus(
    snapshot: Omit<ModuleFocusSnapshot, 'updatedAt'>,
    explicitProjectId?: string
  ): void {
    const projectId = explicitProjectId || getActiveProjectId();
    const projectFocus = this.byProject.get(projectId) || {};
    projectFocus[snapshot.tab] = {
      ...snapshot,
      summary: redactSensitiveContextText(snapshot.summary).slice(0, 1200),
      updatedAt: Date.now(),
    };
    this.byProject.set(projectId, projectFocus);
    this.notify();
  }

  public getFocus(
    tab: SecurityTab,
    explicitProjectId?: string
  ): ModuleFocusSnapshot | undefined {
    const projectId = explicitProjectId || getActiveProjectId();
    return this.byProject.get(projectId)?.[tab];
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public clearProject(projectId: string): void {
    this.byProject.delete(projectId);
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore listener failure
      }
    });
  }
}

export const securityFocusStore = new SecurityFocusStore();
