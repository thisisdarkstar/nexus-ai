import { storageManager } from '../../core/storage/StorageManager';
import type { StorageEvidence } from '../../core/storage/schema';

export interface EvidenceRecordInput {
  projectId?: string;
  title: string;
  type: 'http_trace' | 'source_snippet' | 'screenshot' | 'log_output' | 'raw_record';
  content: string;
}

export class EvidenceVault {
  private static instance: EvidenceVault;

  private constructor() {}

  public static getInstance(): EvidenceVault {
    if (!EvidenceVault.instance) {
      EvidenceVault.instance = new EvidenceVault();
    }
    return EvidenceVault.instance;
  }

  /**
   * Computes a cryptographic SHA-256 hex hash of any string payload.
   */
  public async computeSha256(content: string): Promise<string> {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle) {
        const encoder = new TextEncoder();
        const data = encoder.encode(content);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch {
      // Fallback below
    }

    // Lightweight deterministic fallback hash if Web Crypto is unavailable
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      hash = (hash << 5) - hash + content.charCodeAt(i);
      hash |= 0;
    }
    return `fallback-${Math.abs(hash).toString(16).padStart(16, '0')}`;
  }

  /**
   * Stores a cryptographically hashed evidence record into IndexedDB.
   */
  public async recordEvidence(input: EvidenceRecordInput): Promise<StorageEvidence> {
    const projectId = input.projectId || 'default';
    const sha256Hash = await this.computeSha256(input.content);
    const id = `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    const evidence: StorageEvidence = {
      id,
      projectId,
      title: input.title,
      type: input.type,
      sha256Hash,
      timestamp: Date.now(),
      content: input.content,
    };

    const db = await storageManager.init();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('evidence', 'readwrite');
      const store = tx.objectStore('evidence');
      store.put(evidence);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('recordEvidence aborted'));
    });

    return evidence;
  }

  /** Restores previously exported evidence records into IndexedDB scoped to projectId. */
  public async restoreEvidence(
    records: Array<Partial<StorageEvidence>>,
    projectId: string = 'default'
  ): Promise<number> {
    if (!Array.isArray(records) || records.length === 0) return 0;
    const valid: StorageEvidence[] = [];
    for (const r of records) {
      if (!r || typeof r.content !== 'string') continue;
      const hash =
        typeof r.sha256Hash === 'string' && r.sha256Hash.length > 0
          ? r.sha256Hash
          : await this.computeSha256(r.content);
      valid.push({
        id:
          typeof r.id === 'string' && r.id
            ? r.id
            : `ev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        projectId,
        title: typeof r.title === 'string' && r.title ? r.title : 'Restored Evidence',
        type:
          r.type === 'http_trace' ||
          r.type === 'source_snippet' ||
          r.type === 'screenshot' ||
          r.type === 'log_output' ||
          r.type === 'raw_record'
            ? r.type
            : 'raw_record',
        sha256Hash: hash,
        timestamp: typeof r.timestamp === 'number' ? r.timestamp : Date.now(),
        content: r.content,
      });
    }
    await storageManager.saveEvidenceRecords(valid);
    return valid.length;
  }

  /** Remove all evidence records belonging to an engagement. */
  public async clearEvidence(projectId: string = 'default'): Promise<void> {
    await storageManager.clearEvidence(projectId);
  }

  /**
   * Retrieves all evidence records for a given project.
   */
  public async getEvidence(projectId: string = 'default'): Promise<StorageEvidence[]> {
    const db = await storageManager.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('evidence', 'readonly');
      const store = tx.objectStore('evidence');
      const index = store.index('projectId');
      const req = index.getAll(IDBKeyRange.only(projectId));
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }
}

export const evidenceVault = EvidenceVault.getInstance();

