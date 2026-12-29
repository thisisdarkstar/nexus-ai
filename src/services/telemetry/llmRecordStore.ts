import { projectLocalStorage } from '../../core/storage/projectStorage';
import { redactSensitiveContextText } from '../../lib/security/securityFocusStore';

export interface LlmCallRecord {
  id: string;
  timestamp: number;
  provider: string;
  model: string;
  latencyMs: number;
  promptTokensEst: number;
  outputTokensEst: number;
  promptExcerpt: string;
  status: 'ok' | 'cancelled' | 'error';
  errorMessage?: string;
}

const LLM_REC_KEY = 'nexus_llm_call_records_v1';
const MAX_RECORDS = 60;

export function loadLlmCallRecords(): LlmCallRecord[] {
  try {
    const raw = projectLocalStorage.getItem(LLM_REC_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LlmCallRecord[]) : [];
  } catch {
    return [];
  }
}

export function recordLlmCall(entry: Omit<LlmCallRecord, 'id' | 'timestamp'>): LlmCallRecord {
  const safe: LlmCallRecord = {
    ...entry,
    id: `llm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    promptExcerpt: redactSensitiveContextText(entry.promptExcerpt || '').slice(0, 320),
  };
  const next = [safe, ...loadLlmCallRecords()].slice(0, MAX_RECORDS);
  try {
    projectLocalStorage.setItem(LLM_REC_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return safe;
}

export function clearLlmCallRecords(): void {
  try {
    projectLocalStorage.removeItem(LLM_REC_KEY);
  } catch {
    // ignore
  }
}
