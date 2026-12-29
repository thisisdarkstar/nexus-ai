import { projectLocalStorage } from '../../core/storage/projectStorage';

export interface StoredPayloadNote {
  worked?: boolean;
  note?: string;
  workspace?: string;
  updated: number;
}

export type PayloadNotesMap = Record<string, StoredPayloadNote>;

export const PAYLOAD_NOTES_STORAGE_KEY = 'nexus_bounty_payload_notes_v1';

export function buildPayloadNoteKey(category: string, rawPayload: string): string {
  return `${category}\u0000${rawPayload}`;
}

export function loadPayloadNotes(): PayloadNotesMap {
  try {
    const raw = projectLocalStorage.getItem(PAYLOAD_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as PayloadNotesMap;
  } catch {
    return {};
  }
}

export function savePayloadNotes(map: PayloadNotesMap): void {
  try {
    projectLocalStorage.setItem(PAYLOAD_NOTES_STORAGE_KEY, JSON.stringify(map));
  } catch (err) {
    console.error('Failed to persist payload notes:', err);
  }
}

export function upsertPayloadNote(
  category: string,
  rawPayload: string,
  patch: Partial<Omit<StoredPayloadNote, 'updated'>>,
  current?: PayloadNotesMap
): PayloadNotesMap {
  const base = current ? { ...current } : loadPayloadNotes();
  const key = buildPayloadNoteKey(category, rawPayload);
  const existing = base[key] || { updated: Date.now() };
  const nextEntry: StoredPayloadNote = {
    ...existing,
    ...patch,
    updated: Date.now(),
  };

  if (!nextEntry.worked && !(nextEntry.note || '').trim()) {
    delete base[key];
  } else {
    base[key] = nextEntry;
  }

  savePayloadNotes(base);
  return base;
}
