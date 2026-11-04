import { ComputationalCacheReadLimitError, assertCacheKey, assertCachePrefix, cacheAbort, type ComputationalCacheFile, type ComputationalCacheStorage } from './types';

/** Independent database: clearing it cannot touch saves, checkpoints or journals. */
export class IndexedDbComputationalCacheStorage implements ComputationalCacheStorage {
  private database?: Promise<IDBDatabase>;
  constructor(readonly databaseName = 'blackwater-computational-cache-v1', private readonly factory: IDBFactory = globalThis.indexedDB) {
    if (!factory) throw Error('IndexedDB computational cache is unavailable');
  }
  async read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    assertCacheKey(key); cacheAbort(signal); const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['segments', 'metadata'], 'readonly'); let bytes: Uint8Array | undefined, failure: Error | undefined;
      const metadata = tx.objectStore('metadata').get(key);
      metadata.onsuccess = () => {
        const entry = metadata.result as ComputationalCacheFile | undefined;
        if (!entry) return;
        if (entry.bytes > maxBytes) { failure = new ComputationalCacheReadLimitError('IndexedDB cache segment exceeds read budget'); tx.abort(); return; }
        const request = tx.objectStore('segments').get(key);
        request.onsuccess = () => {
          const value: unknown = request.result;
          if (value === undefined) return;
          if (!(value instanceof Uint8Array) || value.byteLength > maxBytes) { failure = new ComputationalCacheReadLimitError('Invalid IndexedDB cache bytes'); tx.abort(); return; }
          bytes = value;
        };
      };
      const abort = () => tx.abort(); signal?.addEventListener('abort', abort, { once: true });
      tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(bytes); };
      tx.onerror = tx.onabort = () => { signal?.removeEventListener('abort', abort); reject(failure ?? signal?.reason ?? tx.error ?? Error('IndexedDB cache read aborted')); };
      if (signal?.aborted) tx.abort();
    });
  }
  async write(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    assertCacheKey(key); cacheAbort(signal); const db = await this.open();
    await this.mutate(db, key, bytes, signal);
  }
  async remove(key: string, signal?: AbortSignal): Promise<void> {
    assertCacheKey(key); cacheAbort(signal); const db = await this.open(); await this.mutate(db, key, undefined, signal);
  }
  async *list(prefix: string, signal?: AbortSignal): AsyncIterable<ComputationalCacheFile> {
    assertCachePrefix(prefix); cacheAbort(signal); const db = await this.open();
    // Page metadata only. Never hydrate all stored segment payloads for eviction.
    let after: string | undefined;
    for (;;) {
      const page = await new Promise<ComputationalCacheFile[]>((resolve, reject) => {
        const tx = db.transaction('metadata', 'readonly'), entries: ComputationalCacheFile[] = [];
        const range = after === undefined ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : IDBKeyRange.bound(after, `${prefix}\uffff`, true);
        const request = tx.objectStore('metadata').openCursor(range);
        request.onsuccess = () => {
          const cursor = request.result; if (!cursor || entries.length >= 128) return;
          const entry = cursor.value as ComputationalCacheFile;
          if (typeof entry.key === 'string' && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && Number.isFinite(entry.modifiedAt)) entries.push(entry);
          cursor.continue();
        };
        tx.oncomplete = () => resolve(entries);
        tx.onerror = tx.onabort = () => reject(tx.error ?? Error('IndexedDB cache enumeration failed'));
      });
      for (const entry of page) { cacheAbort(signal); after = entry.key; yield entry; }
      if (page.length < 128) break;
    }
  }
  async close(): Promise<void> {
    const pending = this.database; this.database = undefined;
    // An unavailable optional cache must not make normal session shutdown fail.
    if (pending) { try { (await pending).close(); } catch { /* No opened database to close. */ } }
  }
  private async mutate(db: IDBDatabase, key: string, bytes: Uint8Array | undefined, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['segments', 'metadata'], 'readwrite');
      if (bytes) {
        tx.objectStore('segments').put(bytes, key);
        tx.objectStore('metadata').put({ key, bytes: bytes.byteLength, modifiedAt: Date.now() } satisfies ComputationalCacheFile, key);
      } else { tx.objectStore('segments').delete(key); tx.objectStore('metadata').delete(key); }
      const abort = () => tx.abort(); signal?.addEventListener('abort', abort, { once: true });
      tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(); };
      tx.onerror = tx.onabort = () => { signal?.removeEventListener('abort', abort); reject(signal?.reason ?? tx.error ?? Error('IndexedDB cache write aborted')); };
      if (signal?.aborted) tx.abort();
    });
  }
  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      let abandoned = false;
      const request = this.factory.open(this.databaseName, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('segments'); request.result.createObjectStore('metadata'); };
      request.onsuccess = () => {
        const db = request.result; if (abandoned) { db.close(); return; }
        db.onversionchange = () => { db.close(); this.database = undefined; }; resolve(db);
      };
      request.onerror = () => { abandoned = true; this.database = undefined; reject(request.error ?? Error('Cannot open IndexedDB computational cache')); };
      request.onblocked = () => { abandoned = true; this.database = undefined; reject(Error('IndexedDB computational cache is blocked')); };
    });
  }
}
