import { projectLocalStorage } from '../../core/storage/projectStorage';

export interface SideQuestionEntry {
  id: string;
  chatId: string;
  question: string;
  answer: string;
  status: 'running' | 'done' | 'cancelled' | 'error';
  createdAt: number;
  model?: string;
}

const SIDE_Q_KEY = 'nexus_btw_history_v1';

export function loadSideQuestions(chatId: string): SideQuestionEntry[] {
  try {
    const raw = projectLocalStorage.getItem(SIDE_Q_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as SideQuestionEntry[]).filter((e) => e.chatId === chatId);
  } catch {
    return [];
  }
}

export function saveAllSideQuestions(entries: SideQuestionEntry[]): void {
  try {
    projectLocalStorage.setItem(SIDE_Q_KEY, JSON.stringify(entries.slice(-100)));
  } catch {
    // ignore
  }
}

export function loadAllSideQuestions(): SideQuestionEntry[] {
  try {
    const raw = projectLocalStorage.getItem(SIDE_Q_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SideQuestionEntry[]) : [];
  } catch {
    return [];
  }
}

export function clearSideQuestionsForChat(chatId: string): void {
  const remaining = loadAllSideQuestions().filter((e) => e.chatId !== chatId);
  saveAllSideQuestions(remaining);
}

export function parseBtwCommand(raw: string): { isBtw: boolean; question: string } {
  const trimmed = raw.trim();
  if (trimmed === '/btw') return { isBtw: true, question: '' };
  if (/^\/btw\s+/i.test(trimmed)) {
    return { isBtw: true, question: trimmed.replace(/^\/btw\s+/i, '').trim() };
  }
  return { isBtw: false, question: '' };
}
