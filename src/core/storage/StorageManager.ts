import {
  DB_NAME,
  DB_VERSION,
  type StorageAsset,
  type StorageChecklist,
  type StorageEvidence,
  type StorageFinding,
  type StorageHttpExchange,
  type StorageMission,
  type StorageReportMeta,
} from './schema';
import type { ScopeItem, SecurityChecklistItem } from '../../types';

type ProjectStoreName =
  | 'assets'
  | 'findings'
  | 'scope'
  | 'checklists'
  | 'evidence'
  | 'httpHistory'
  | 'missions';

function scopedId(projectId: string, id: string): string {
  const prefix = `${projectId}::`;
  return id.startsWith(prefix) ? id : `${prefix}${id}`;
}

function unscopeId(projectId: string, id: string): string {
  const prefix = `${projectId}::`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

export class StorageManager {
  private static instance: StorageManager;
  private db: IDBDatabase | null = null;
  private initPromise: Promise<IDBDatabase> | null = null;

  private constructor() {}

  public static getInstance(): StorageManager {
    if (!StorageManager.instance) {
      StorageManager.instance = new StorageManager();
    }
    return StorageManager.instance;
  }

  public async init(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onerror = () => {
        this.initPromise = null;
        reject(request.error);
      };

      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          this.db = null;
          this.initPromise = null;
        };
        this.db = database;
        resolve(database);
      };

      request.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;

        if (!db.objectStoreNames.contains('assets')) {
          const assetStore = db.createObjectStore('assets', { keyPath: 'id' });
          assetStore.createIndex('projectId', 'projectId', { unique: false });
          assetStore.createIndex('riskScore', 'riskScore', { unique: false });
          assetStore.createIndex('host', 'host', { unique: false });
        }

        if (!db.objectStoreNames.contains('findings')) {
          const findingStore = db.createObjectStore('findings', { keyPath: 'id' });
          findingStore.createIndex('projectId', 'projectId', { unique: false });
          findingStore.createIndex('severity', 'severity', { unique: false });
        }

        if (!db.objectStoreNames.contains('scope')) {
          const scopeStore = db.createObjectStore('scope', { keyPath: 'id' });
          scopeStore.createIndex('projectId', 'projectId', { unique: false });
        }

        if (!db.objectStoreNames.contains('checklists')) {
          const clStore = db.createObjectStore('checklists', { keyPath: 'id' });
          clStore.createIndex('projectId', 'projectId', { unique: false });
        }

        if (!db.objectStoreNames.contains('evidence')) {
          const evStore = db.createObjectStore('evidence', { keyPath: 'id' });
          evStore.createIndex('projectId', 'projectId', { unique: false });
          evStore.createIndex('sha256Hash', 'sha256Hash', { unique: false });
        }

        // v2 stores: report metadata & recorded HTTP exchanges
        if (!db.objectStoreNames.contains('reports')) {
          db.createObjectStore('reports', { keyPath: 'projectId' });
        }

        if (!db.objectStoreNames.contains('httpHistory')) {
          const httpStore = db.createObjectStore('httpHistory', { keyPath: 'id' });
          httpStore.createIndex('projectId', 'projectId', { unique: false });
          httpStore.createIndex('timestamp', 'timestamp', { unique: false });
        }

        // v3 store: autonomous agent missions, exploration graphs, coverage ledgers
        if (!db.objectStoreNames.contains('missions')) {
          const missionStore = db.createObjectStore('missions', { keyPath: 'id' });
          missionStore.createIndex('projectId', 'projectId', { unique: false });
          missionStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
    });

    return this.initPromise;
  }

  private async getByProject<T extends { id: string }>(
    storeName: ProjectStoreName,
    projectId: string
  ): Promise<T[]> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const index = store.index('projectId');
      const req = index.getAll(IDBKeyRange.only(projectId));
      req.onsuccess = () => {
        const rows = (req.result as T[]) || [];
        resolve(rows.map((r) => ({ ...r, id: unscopeId(projectId, r.id) })));
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Atomically replaces all records for one engagement inside a single IDB transaction. */
  private async replaceByProject<T>(
    storeName: ProjectStoreName,
    projectId: string,
    items: T[]
  ): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const index = store.index('projectId');
      const keysReq = index.getAllKeys(IDBKeyRange.only(projectId));
      keysReq.onsuccess = () => {
        keysReq.result.forEach((key) => store.delete(key));
        items.forEach((item) => store.put(item));
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error(`Transaction aborted on ${storeName}`));
    });
  }

  private async clearStoreByProject(
    storeName: ProjectStoreName,
    projectId: string
  ): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const index = store.index('projectId');
      const req = index.getAllKeys(IDBKeyRange.only(projectId));
      req.onsuccess = () => {
        req.result.forEach((key) => store.delete(key));
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error(`Clear aborted on ${storeName}`));
    });
  }

  // Assets Operations
  public async getAssets(projectId: string = 'default'): Promise<StorageAsset[]> {
    return this.getByProject<StorageAsset>('assets', projectId);
  }

  public async saveAssets(assets: StorageAsset[]): Promise<void> {
    if (assets.length === 0) return;
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('assets', 'readwrite');
      const store = tx.objectStore('assets');
      assets.forEach((a) => {
        const pid = a.projectId || 'default';
        store.put({ ...a, projectId: pid, id: scopedId(pid, a.id) });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveAssets aborted'));
    });
  }

  public async clearAssets(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('assets', projectId);
  }

  // Findings Operations
  public async getFindings(projectId: string = 'default'): Promise<StorageFinding[]> {
    return this.getByProject<StorageFinding>('findings', projectId);
  }

  public async saveFinding(finding: StorageFinding): Promise<void> {
    const db = await this.init();
    const pid = finding.projectId || 'default';
    return new Promise((resolve, reject) => {
      const tx = db.transaction('findings', 'readwrite');
      const store = tx.objectStore('findings');
      store.put({ ...finding, projectId: pid, id: scopedId(pid, finding.id) });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveFinding aborted'));
    });
  }

  public async saveFindings(findings: StorageFinding[]): Promise<void> {
    if (findings.length === 0) return;
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('findings', 'readwrite');
      const store = tx.objectStore('findings');
      findings.forEach((f) => {
        const pid = f.projectId || 'default';
        store.put({ ...f, projectId: pid, id: scopedId(pid, f.id) });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveFindings aborted'));
    });
  }

  public async replaceFindings(
    findings: StorageFinding[],
    projectId: string = 'default'
  ): Promise<void> {
    const normalized = findings.map((f) => ({
      ...f,
      id: scopedId(projectId, f.id),
      projectId,
    }));
    await this.replaceByProject('findings', projectId, normalized);
  }

  public async deleteFinding(id: string, projectId: string = 'default'): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('findings', 'readwrite');
      const store = tx.objectStore('findings');
      store.delete(id);
      store.delete(scopedId(projectId, id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('deleteFinding aborted'));
    });
  }

  // Scope Operations
  public async getScope(projectId: string = 'default'): Promise<ScopeItem[]> {
    return this.getByProject<ScopeItem>('scope', projectId);
  }

  public async saveScope(
    items: Array<ScopeItem & { projectId?: string }>,
    projectId: string = 'default'
  ): Promise<void> {
    if (items.length === 0) return;
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('scope', 'readwrite');
      const store = tx.objectStore('scope');
      items.forEach((item) => {
        const pid = item.projectId || projectId;
        store.put({
          ...item,
          id: scopedId(pid, item.id),
          projectId: pid,
        });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveScope aborted'));
    });
  }

  public async replaceScope(
    items: ScopeItem[],
    projectId: string = 'default'
  ): Promise<void> {
    const scoped = items.map((item) => ({
      ...item,
      id: scopedId(projectId, item.id),
      projectId,
    }));
    await this.replaceByProject('scope', projectId, scoped);
  }

  // Checklist Operations
  public async getChecklists(projectId: string = 'default'): Promise<StorageChecklist[]> {
    return this.getByProject<StorageChecklist>('checklists', projectId);
  }

  public async saveChecklists(
    items: SecurityChecklistItem[],
    projectId: string = 'default'
  ): Promise<void> {
    if (items.length === 0) return;
    const db = await this.init();
    const now = Date.now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('checklists', 'readwrite');
      const store = tx.objectStore('checklists');
      items.forEach((item) => {
        store.put({
          ...item,
          id: scopedId(projectId, item.id),
          projectId,
          updatedAt: now,
        });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveChecklists aborted'));
    });
  }

  public async replaceChecklists(
    items: SecurityChecklistItem[],
    projectId: string = 'default'
  ): Promise<void> {
    const now = Date.now();
    const scoped: StorageChecklist[] = items.map((item) => ({
      ...item,
      id: scopedId(projectId, item.id),
      projectId,
      updatedAt: now,
    }));
    await this.replaceByProject('checklists', projectId, scoped);
  }

  // Report Metadata Operations
  public async getReportMeta(projectId: string = 'default'): Promise<StorageReportMeta | null> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('reports', 'readonly');
      const store = tx.objectStore('reports');
      const req = store.get(projectId);
      req.onsuccess = () => resolve((req.result as StorageReportMeta) || null);
      req.onerror = () => reject(req.error);
    });
  }

  public async saveReportMeta(meta: StorageReportMeta): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('reports', 'readwrite');
      const store = tx.objectStore('reports');
      store.put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveReportMeta aborted'));
    });
  }

  // Evidence Operations
  public async saveEvidenceRecords(records: StorageEvidence[]): Promise<void> {
    if (records.length === 0) return;
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('evidence', 'readwrite');
      const store = tx.objectStore('evidence');
      records.forEach((ev) => store.put(ev));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveEvidenceRecords aborted'));
    });
  }

  public async clearReportMeta(projectId: string = 'default'): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('reports', 'readwrite');
      tx.objectStore('reports').delete(projectId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('clearReportMeta aborted'));
    });
  }

  public async clearFindings(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('findings', projectId);
  }

  public async clearScope(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('scope', projectId);
  }

  public async clearChecklists(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('checklists', projectId);
  }

  public async clearEvidence(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('evidence', projectId);
  }

  public async clearHttpHistory(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('httpHistory', projectId);
  }

  public async getHttpHistory(projectId: string = 'default'): Promise<StorageHttpExchange[]> {
    const rows = await this.getByProject<StorageHttpExchange>('httpHistory', projectId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  }

  public async saveHttpExchanges(exchanges: StorageHttpExchange[]): Promise<void> {
    if (exchanges.length === 0) return;
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('httpHistory', 'readwrite');
      const store = tx.objectStore('httpHistory');
      exchanges.forEach((ex) => {
        const pid = ex.projectId || 'default';
        store.put({
          ...ex,
          projectId: pid,
          id: scopedId(pid, ex.id),
        });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveHttpExchanges aborted'));
    });
  }

  // Autonomous Mission Operations
  public async getMissions(projectId: string = 'default'): Promise<StorageMission[]> {
    const rows = await this.getByProject<StorageMission>('missions', projectId);
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public async getMission(
    missionId: string,
    projectId: string = 'default'
  ): Promise<StorageMission | null> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('missions', 'readonly');
      const store = tx.objectStore('missions');
      const req = store.get(scopedId(projectId, missionId));
      req.onsuccess = () => {
        const res = req.result as StorageMission | undefined;
        if (!res) {
          resolve(null);
          return;
        }
        resolve({ ...res, id: unscopeId(projectId, res.id) });
      };
      req.onerror = () => reject(req.error);
    });
  }

  public async saveMission(mission: StorageMission): Promise<void> {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('missions', 'readwrite');
      const store = tx.objectStore('missions');
      store.put({
        ...mission,
        id: scopedId(mission.projectId, mission.id),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveMission aborted'));
    });
  }

  public async clearMissions(projectId: string = 'default'): Promise<void> {
    await this.clearStoreByProject('missions', projectId);
  }
}

export const storageManager = StorageManager.getInstance();
