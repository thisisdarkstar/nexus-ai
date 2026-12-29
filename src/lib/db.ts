import type { Chat, Project } from '../types';

/** Chat rows carry both keys: workspaceId is the legacy field still used by readers. */
type PersistedChat = Chat & { projectId?: string };

function withProjectId(chat: Chat | PersistedChat): PersistedChat {
  return { ...chat, projectId: (chat as PersistedChat).projectId || chat.workspaceId };
}

export class StorageDB {
  dbName: string;
  dbVersion: number;
  db: IDBDatabase | null;
  private initPromise: Promise<void> | null;

  constructor() {
    this.dbName = 'nexus_ai_react_db';
    this.dbVersion = 4;
    this.db = null;
    this.initPromise = null;
  }

  async init(): Promise<void> {
    if (this.db) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);
      request.onerror = () => {
        this.initPromise = null;
        reject(request.error);
      };
      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };
      request.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        let chatsStore: IDBObjectStore;
        if (!db.objectStoreNames.contains('chats')) {
          chatsStore = db.createObjectStore('chats', { keyPath: 'id' });
        } else {
          chatsStore = (e.target as IDBOpenDBRequest).transaction!.objectStore('chats');
        }
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (e.oldVersion < 3) {
          if (!chatsStore.indexNames.contains('projectId')) {
            chatsStore.createIndex('projectId', 'projectId', { unique: false });
          }
          if (!chatsStore.indexNames.contains('updatedAt')) {
            chatsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
        }
        if (e.oldVersion < 4) {
          // The index above was created on a field chats never actually store.
          // Add the real one, then backfill both fields on existing rows.
          if (!chatsStore.indexNames.contains('workspaceId')) {
            chatsStore.createIndex('workspaceId', 'workspaceId', { unique: false });
          }
          const cursorRequest = chatsStore.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = cursor.value as PersistedChat;
            const projectId = value.projectId || value.workspaceId;
            if (projectId && (value.projectId !== projectId || !value.workspaceId)) {
              cursor.update({ ...value, workspaceId: value.workspaceId || projectId, projectId });
            }
            cursor.continue();
          };
        }
      };
    });
    return this.initPromise;
  }

  private assertDb(): IDBDatabase {
    if (!this.db) throw new Error('Database not initialized. Call init() first.');
    return this.db;
  }

  async saveChat(chat: Chat): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('chats', 'readwrite');
      const store = tx.objectStore('chats');
      store.put(withProjectId(chat));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveChat transaction aborted'));
    });
  }

  /**
   * Atomically updates a persisted chat's title inside one readwrite transaction
   * so background title generation never clobbers concurrent message/provider updates.
   */
  async updateChatTitle(id: string, newTitle: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('chats', 'readwrite');
      const store = tx.objectStore('chats');
      const req = store.get(id);
      let updated = false;
      req.onsuccess = () => {
        const existing = req.result as PersistedChat | undefined;
        if (existing) {
          store.put(withProjectId({ ...existing, title: newTitle }));
          updated = true;
        }
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('updateChatTitle transaction aborted'));
    });
  }

  async getChats(): Promise<Chat[]> {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('chats', 'readonly');
      const store = tx.objectStore('chats');
      const req = store.getAll();
      req.onsuccess = () => {
        const chats = req.result as Chat[];
        chats.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(chats);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveProject(project: Project): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      store.put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('saveProject transaction aborted'));
    });
  }

  async getProjects(): Promise<Project[]> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const req = store.getAll();
      req.onsuccess = () => {
        const projects = req.result as Project[];
        projects.sort((a, b) => b.createdAt - a.createdAt);
        resolve(projects);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async deleteProject(id: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('deleteProject transaction aborted'));
    });
  }

  async deleteChat(id: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('chats', 'readwrite');
      const store = tx.objectStore('chats');
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('deleteChat transaction aborted'));
    });
  }

  async clearAll(): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.assertDb().transaction('chats', 'readwrite');
      const store = tx.objectStore('chats');
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('clearAll transaction aborted'));
    });
  }

  async updateChatTags(chatId: string, tags: string[]): Promise<void> {
    const chats = await this.getChats();
    const chat = chats.find((c) => c.id === chatId);
    if (chat) {
      chat.tags = tags;
      await this.saveChat(chat);
    }
  }

  async exportAll(): Promise<string> {
    const chats = await this.getChats();
    const projects = await this.getProjects();
    return JSON.stringify({ version: 1, exportedAt: Date.now(), chats, projects }, null, 2);
  }

  async importData(jsonData: string): Promise<void> {
    try {
      const parsed = JSON.parse(jsonData);
      const chats: Chat[] = Array.isArray(parsed) ? parsed : parsed.chats || [];
      const projects: Project[] = Array.isArray(parsed) ? [] : parsed.projects || [];

      if (!Array.isArray(chats)) throw new Error('Invalid format');

      for (const chat of chats as PersistedChat[]) {
        if (
          chat.id &&
          typeof chat.id === 'string' &&
          chat.messages &&
          Array.isArray(chat.messages) &&
          typeof chat.title === 'string'
        ) {
          const workspaceId =
            typeof chat.workspaceId === 'string'
              ? chat.workspaceId
              : typeof chat.projectId === 'string'
                ? chat.projectId
                : 'default';
          const sanitized = withProjectId({
            id: chat.id,
            workspaceId,
            title: chat.title.replace(/<[^>]*>/g, '').slice(0, 200),
            messages: chat.messages
              .filter((m) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'ai'))
              .map((m) => ({
                ...m,
                content: m.content.slice(0, 100000),
              })),
            createdAt: typeof chat.createdAt === 'number' ? chat.createdAt : Date.now(),
            updatedAt: typeof chat.updatedAt === 'number' ? chat.updatedAt : Date.now(),
            systemPrompt: typeof chat.systemPrompt === 'string' ? chat.systemPrompt.slice(0, 20000) : '',
            tags: Array.isArray(chat.tags) ? chat.tags.filter((t: unknown) => typeof t === 'string') : [],
            pinned: chat.pinned === true,
            provider: typeof chat.provider === 'string' ? chat.provider : undefined,
            model: typeof chat.model === 'string' ? chat.model : undefined,
          });
          await this.saveChat(sanitized);
        }
      }
      for (const project of projects) {
        if (project.id && typeof project.id === 'string' && project.name && typeof project.name === 'string') {
          const sanitized: Project = {
            id: project.id,
            name: project.name.replace(/<[^>]*>/g, '').slice(0, 100),
            createdAt: typeof project.createdAt === 'number' ? project.createdAt : Date.now(),
          };
          await this.saveProject(sanitized);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const err = new Error('Failed to import data: ' + msg);
      err.cause = e;
      throw err;
    }
  }
}

export const db = new StorageDB();
