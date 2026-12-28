import type {
  Conversation,
  MemoryItem,
  SandboxExecutionRecord,
  SandboxRecord,
  SyncOutboxItem,
} from '../types/openchat';

const DB_NAME = 'openchat_cache_v1';
const DB_VERSION = 2;

const STORE_CONVERSATIONS = 'conversations';
const STORE_MEMORIES = 'memories';
const STORE_OUTBOX = 'sync_outbox';
const STORE_SANDBOXES = 'sandboxes';
const STORE_SANDBOX_EXECUTIONS = 'sandbox_executions';

// In-memory fallback when IndexedDB is unavailable (e.g. private/test contexts)
const memoryFallback = {
  conversations: new Map<string, Conversation>(),
  memories: new Map<string, MemoryItem>(),
  outbox: new Map<string, SyncOutboxItem>(),
  sandboxes: new Map<string, SandboxRecord>(),
  sandboxExecutions: new Map<string, SandboxExecutionRecord>(),
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CONVERSATIONS)) {
          db.createObjectStore(STORE_CONVERSATIONS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_MEMORIES)) {
          db.createObjectStore(STORE_MEMORIES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SANDBOXES)) {
          db.createObjectStore(STORE_SANDBOXES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SANDBOX_EXECUTIONS)) {
          db.createObjectStore(STORE_SANDBOX_EXECUTIONS, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

async function getAllFromStore<T>(
  storeName: string,
  fallbackMap: Map<string, T>
): Promise<T[]> {
  const db = await openDb();
  if (!db) return Array.from(fallbackMap.values());

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as T[]) || []);
      req.onerror = () => resolve(Array.from(fallbackMap.values()));
    } catch {
      resolve(Array.from(fallbackMap.values()));
    }
  });
}

async function putIntoStore<T extends { id: string }>(
  storeName: string,
  item: T,
  fallbackMap: Map<string, T>
): Promise<void> {
  fallbackMap.set(item.id, item);
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function putBulkIntoStore<T extends { id: string }>(
  storeName: string,
  items: T[],
  fallbackMap: Map<string, T>
): Promise<void> {
  for (const item of items) {
    fallbackMap.set(item.id, item);
  }
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteFromStore<T>(
  storeName: string,
  id: string,
  fallbackMap: Map<string, T>
): Promise<void> {
  fallbackMap.delete(id);
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function clearStore<T>(
  storeName: string,
  fallbackMap: Map<string, T>
): Promise<void> {
  fallbackMap.clear();
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export const indexedDbStore = {
  async getAllConversations(): Promise<Conversation[]> {
    const list = await getAllFromStore(STORE_CONVERSATIONS, memoryFallback.conversations);
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async putConversation(conv: Conversation): Promise<void> {
    await putIntoStore(STORE_CONVERSATIONS, conv, memoryFallback.conversations);
  },

  async putConversationsBulk(convs: Conversation[]): Promise<void> {
    await putBulkIntoStore(STORE_CONVERSATIONS, convs, memoryFallback.conversations);
  },

  async deleteConversation(id: string): Promise<void> {
    await deleteFromStore(STORE_CONVERSATIONS, id, memoryFallback.conversations);
  },

  async clearConversations(): Promise<void> {
    await clearStore(STORE_CONVERSATIONS, memoryFallback.conversations);
  },

  async getAllMemories(): Promise<MemoryItem[]> {
    const list = await getAllFromStore(STORE_MEMORIES, memoryFallback.memories);
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async putMemory(mem: MemoryItem): Promise<void> {
    await putIntoStore(STORE_MEMORIES, mem, memoryFallback.memories);
  },

  async putMemoriesBulk(mems: MemoryItem[]): Promise<void> {
    await putBulkIntoStore(STORE_MEMORIES, mems, memoryFallback.memories);
  },

  async deleteMemory(id: string): Promise<void> {
    await deleteFromStore(STORE_MEMORIES, id, memoryFallback.memories);
  },

  async clearMemories(): Promise<void> {
    await clearStore(STORE_MEMORIES, memoryFallback.memories);
  },

  async getAllSandboxes(): Promise<SandboxRecord[]> {
    const list = await getAllFromStore(STORE_SANDBOXES, memoryFallback.sandboxes);
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async putSandbox(sandbox: SandboxRecord): Promise<void> {
    await putIntoStore(STORE_SANDBOXES, sandbox, memoryFallback.sandboxes);
  },

  async putSandboxesBulk(sandboxes: SandboxRecord[]): Promise<void> {
    await putBulkIntoStore(STORE_SANDBOXES, sandboxes, memoryFallback.sandboxes);
  },

  async deleteSandbox(id: string): Promise<void> {
    await deleteFromStore(STORE_SANDBOXES, id, memoryFallback.sandboxes);
  },

  async clearSandboxes(): Promise<void> {
    await clearStore(STORE_SANDBOXES, memoryFallback.sandboxes);
  },

  async getAllSandboxExecutions(): Promise<SandboxExecutionRecord[]> {
    const list = await getAllFromStore(
      STORE_SANDBOX_EXECUTIONS,
      memoryFallback.sandboxExecutions
    );
    return list.sort((a, b) => b.createdAt - a.createdAt);
  },

  async putSandboxExecution(exec: SandboxExecutionRecord): Promise<void> {
    await putIntoStore(STORE_SANDBOX_EXECUTIONS, exec, memoryFallback.sandboxExecutions);
  },

  async putSandboxExecutionsBulk(execs: SandboxExecutionRecord[]): Promise<void> {
    await putBulkIntoStore(STORE_SANDBOX_EXECUTIONS, execs, memoryFallback.sandboxExecutions);
  },

  async clearSandboxExecutions(): Promise<void> {
    await clearStore(STORE_SANDBOX_EXECUTIONS, memoryFallback.sandboxExecutions);
  },

  async getOutboxItems(): Promise<SyncOutboxItem[]> {
    const list = await getAllFromStore(STORE_OUTBOX, memoryFallback.outbox);
    return list.sort((a, b) => a.createdAt - b.createdAt);
  },

  async enqueueOutbox(item: SyncOutboxItem): Promise<void> {
    await putIntoStore(STORE_OUTBOX, item, memoryFallback.outbox);
  },

  async removeOutboxItem(id: string): Promise<void> {
    await deleteFromStore(STORE_OUTBOX, id, memoryFallback.outbox);
  },

  async clearOutbox(): Promise<void> {
    await clearStore(STORE_OUTBOX, memoryFallback.outbox);
  },
};
