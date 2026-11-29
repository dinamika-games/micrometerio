// A tiny key-value store on IndexedDB (falls back to memory where IndexedDB
// is not available, e.g. in some private browsing modes). Everything stays on
// the device.

const DB_NAME = "micrometerio";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class KeyValueStore {
  private db: Promise<IDBDatabase> | null;
  private readonly memory = new Map<string, unknown>();

  constructor() {
    this.db = typeof indexedDB === "undefined" ? null : open().catch(() => null as unknown as IDBDatabase);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.db;
    if (!db) return this.memory.get(key) as T | undefined;
    return new Promise((resolve) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => resolve(this.memory.get(key) as T | undefined);
    });
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.memory.set(key, value);
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }
}
