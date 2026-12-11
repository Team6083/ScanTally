import type { FailureInfo, QueuedEvent } from '../types';

export interface Queue {
  enqueue(item: QueuedEvent): Promise<void>;
  /** Stores all items in a single transaction/write, so a group is never half-persisted. */
  enqueueMany(items: QueuedEvent[]): Promise<void>;
  listPending(token: string): Promise<QueuedEvent[]>;
  remove(ids: string[]): Promise<void>;
  countPending(token: string): Promise<number>;
  /** Keeps the events stored, but flags them as failed so they are no longer returned by listPending. */
  markFailed(ids: string[], failure: FailureInfo): Promise<void>;
  listFailed(token: string): Promise<QueuedEvent[]>;
  countFailed(token: string): Promise<number>;
  /** Clears the failure flag so the events are sent again; returns the ids it requeued, read in the same operation. */
  retryFailed(token: string): Promise<string[]>;
}

const DB_NAME = 'scantally';
const STORE_NAME = 'queue';
const DB_VERSION = 1;
const LOCAL_STORAGE_KEY = 'st_queue';

function sortByEnqueuedAt(items: QueuedEvent[]): QueuedEvent[] {
  return items.slice().sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
}

function withoutFailure(e: QueuedEvent): QueuedEvent {
  const copy = { ...e };
  delete copy.failure;
  return copy;
}

class IndexedDbQueue implements Queue {
  constructor(private readonly db: IDBDatabase) {}

  private store(mode: IDBTransactionMode): IDBObjectStore {
    return this.db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  private requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async enqueue(item: QueuedEvent): Promise<void> {
    await this.requestToPromise(this.store('readwrite').put(item));
  }

  enqueueMany(items: QueuedEvent[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const item of items) store.put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  private async listForToken(token: string): Promise<QueuedEvent[]> {
    const all = await this.requestToPromise(this.store('readonly').getAll());
    return sortByEnqueuedAt((all as QueuedEvent[]).filter((e) => e.token === token));
  }

  async listPending(token: string): Promise<QueuedEvent[]> {
    return (await this.listForToken(token)).filter((e) => !e.failure);
  }

  async listFailed(token: string): Promise<QueuedEvent[]> {
    return (await this.listForToken(token)).filter((e) => !!e.failure);
  }

  /** Rewrites the stored events in one transaction so a group is never half-flagged. */
  private updateMany(ids: string[], update: (e: QueuedEvent) => QueuedEvent): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        const req = store.get(id);
        req.onsuccess = () => {
          if (req.result) store.put(update(req.result as QueuedEvent));
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  markFailed(ids: string[], failure: FailureInfo): Promise<void> {
    return this.updateMany(ids, (e) => ({ ...e, failure }));
  }

  /** Lists and clears the failed events of this token in one readwrite transaction, so the returned ids are exactly the ones requeued. */
  retryFailed(token: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const ids: string[] = [];
      const req = store.getAll();
      req.onsuccess = () => {
        const failed = sortByEnqueuedAt((req.result as QueuedEvent[]).filter((e) => e.token === token && !!e.failure));
        for (const e of failed) {
          ids.push(e.id);
          store.put(withoutFailure(e));
        }
      };
      tx.oncomplete = () => resolve(ids);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async countFailed(token: string): Promise<number> {
    return (await this.listFailed(token)).length;
  }

  async remove(ids: string[]): Promise<void> {
    const store = this.store('readwrite');
    await Promise.all(ids.map((id) => this.requestToPromise(store.delete(id))));
  }

  async countPending(token: string): Promise<number> {
    return (await this.listPending(token)).length;
  }
}

class LocalStorageQueue implements Queue {
  private read(): QueuedEvent[] {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as QueuedEvent[]) : [];
    } catch {
      return [];
    }
  }

  private write(items: QueuedEvent[]): void {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(items));
  }

  async enqueue(item: QueuedEvent): Promise<void> {
    const items = this.read().filter((e) => e.id !== item.id);
    items.push(item);
    this.write(items);
  }

  async enqueueMany(items: QueuedEvent[]): Promise<void> {
    const ids = new Set(items.map((e) => e.id));
    this.write([...this.read().filter((e) => !ids.has(e.id)), ...items]);
  }

  async listPending(token: string): Promise<QueuedEvent[]> {
    return sortByEnqueuedAt(this.read().filter((e) => e.token === token && !e.failure));
  }

  async listFailed(token: string): Promise<QueuedEvent[]> {
    return sortByEnqueuedAt(this.read().filter((e) => e.token === token && !!e.failure));
  }

  async markFailed(ids: string[], failure: FailureInfo): Promise<void> {
    const idSet = new Set(ids);
    this.write(this.read().map((e) => (idSet.has(e.id) ? { ...e, failure } : e)));
  }

  async retryFailed(token: string): Promise<string[]> {
    const ids: string[] = [];
    this.write(
      this.read().map((e) => {
        if (e.token !== token || !e.failure) return e;
        ids.push(e.id);
        return withoutFailure(e);
      }),
    );
    return ids;
  }

  async countFailed(token: string): Promise<number> {
    return (await this.listFailed(token)).length;
  }

  async remove(ids: string[]): Promise<void> {
    const idSet = new Set(ids);
    this.write(this.read().filter((e) => !idSet.has(e.id)));
  }

  async countPending(token: string): Promise<number> {
    return (await this.listPending(token)).length;
  }
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexedDB open failed'));
    request.onblocked = () => reject(new Error('indexedDB open blocked'));
  });
}

let queuePromise: Promise<Queue> | null = null;

/** Picks IndexedDB when available, falling back to localStorage (spec: "Offline queue"). */
export function getQueue(): Promise<Queue> {
  if (!queuePromise) {
    queuePromise = openIndexedDb()
      .then((db): Queue => new IndexedDbQueue(db))
      .catch((): Queue => new LocalStorageQueue());
  }
  return queuePromise;
}
