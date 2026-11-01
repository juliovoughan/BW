import type { CheckpointStorage } from './types';

/** Bounded record adapter. It does not replace or upgrade the legacy IndexedDB save database. */
export class IndexedDbCheckpointStorage implements CheckpointStorage {
  private database?: Promise<IDBDatabase>;
  constructor(readonly databaseName = 'blackwater-segmented-v1', private readonly factory: IDBFactory = globalThis.indexedDB) {
    if (!factory) throw new Error('IndexedDB is unavailable in this environment');
  }
  async read(key: string, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array | undefined> {
    this.key(key); const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readonly'), request = tx.objectStore('blobs').get(key); let value: Uint8Array | undefined;
      request.onsuccess = () => {
        const data: unknown = request.result;
        if (data === undefined) return;
        if (!(data instanceof Uint8Array) || data.byteLength > maxBytes) { tx.abort(); return; }
        value = data;
      };
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Invalid or oversized IndexedDB checkpoint record'));
    });
  }
  async put(key: string, bytes: Uint8Array): Promise<boolean> {
    this.key(key); const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readwrite'), store = tx.objectStore('blobs'), request = store.get(key); let created = false, failure: Error | undefined;
      request.onsuccess = () => {
        const old: unknown = request.result;
        if (old === undefined) { created = true; store.add(bytes, key); return; }
        if (!(old instanceof Uint8Array) || old.byteLength !== bytes.byteLength || !old.every((byte, index) => byte === bytes[index])) { failure = new Error('Immutable IndexedDB checkpoint record differs'); tx.abort(); }
      };
      tx.oncomplete = () => resolve(created);
      tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('IndexedDB checkpoint write aborted'));
    });
  }
  async active(slot: string): Promise<string | undefined> {
    this.slot(slot); const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('slots', 'readonly'), request = tx.objectStore('slots').get(slot); let value: string | undefined, invalid = false;
      request.onsuccess = () => { const result: unknown = request.result; if (result === undefined) return; if (typeof result !== 'string' || !/^[a-f0-9]{64}$/.test(result)) invalid = true; else value = result; };
      tx.oncomplete = () => invalid ? reject(new Error('Invalid IndexedDB checkpoint pointer')) : resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB pointer read aborted'));
    });
  }
  async commit(slot: string, expected: string | undefined, next: string): Promise<boolean> {
    this.slot(slot); if (!/^[a-f0-9]{64}$/.test(next)) throw new Error('Invalid checkpoint commit ID'); const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('slots', 'readwrite'), store = tx.objectStore('slots'), request = store.get(slot); let committed = false;
      request.onsuccess = () => { if (request.result !== expected) return; committed = true; store.put(next, slot); };
      // The read and conditional write remain in one short IndexedDB transaction, without external awaits.
      tx.oncomplete = () => resolve(committed);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB checkpoint activation aborted'));
    });
  }
  async close(): Promise<void> { const pending = this.database; this.database = undefined; if (pending) (await pending).close(); }
  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      const request = this.factory.open(this.databaseName, 1);
      request.onupgradeneeded = () => { const db = request.result; db.createObjectStore('blobs'); db.createObjectStore('slots'); };
      request.onsuccess = () => { const db = request.result; db.onversionchange = () => db.close(); resolve(db); };
      request.onerror = () => reject(request.error ?? new Error('Unable to open IndexedDB checkpoint storage'));
      request.onblocked = () => reject(new Error('IndexedDB checkpoint database upgrade is blocked'));
    });
  }
  private key(key: string): void { if (!/^(blobs|manifests)\/[a-f0-9]{64}$/.test(key)) throw new Error('Invalid checkpoint blob key'); }
  private slot(slot: string): void { if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slot)) throw new Error('Invalid checkpoint slot'); }
}
