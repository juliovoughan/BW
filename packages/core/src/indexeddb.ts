import { parseSave, serializeSave, type SaveSnapshot, type SaveStore } from './persistence';

/** Browser-only adapter. Importing core remains safe in Node; IndexedDB is used only when opening a store. */
export class IndexedDbSaveStore implements SaveStore {
  private database?: Promise<IDBDatabase>;
  constructor(readonly databaseName = 'blackwater-engine', readonly storeName = 'saves') {}
  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is unavailable in this environment')); return; }
      const request = indexedDB.open(this.databaseName, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(this.storeName)) request.result.createObjectStore(this.storeName); };
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); this.database = undefined; }; resolve(request.result); };
      request.onerror = () => { this.database = undefined; reject(request.error ?? new Error('Unable to open save database')); };
      request.onblocked = () => { this.database = undefined; reject(new Error('Save database upgrade blocked by another tab')); };
    });
  }
  async save(slot: string, snapshot: SaveSnapshot): Promise<void> {
    if (!slot) throw new Error('Save slot must not be empty');
    const text = serializeSave(snapshot), database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(this.storeName, 'readwrite'); transaction.objectStore(this.storeName).put(text, slot);
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error ?? new Error('Save write failed')); transaction.onabort = () => reject(transaction.error ?? new Error('Save write aborted'));
    });
  }
  async load(slot: string): Promise<SaveSnapshot | undefined> {
    const database = await this.open();
    const text = await new Promise<unknown>((resolve, reject) => {
      const request = database.transaction(this.storeName, 'readonly').objectStore(this.storeName).get(slot);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Save read failed'));
    });
    if (text === undefined) return undefined;
    if (typeof text !== 'string') throw new Error('Stored save is corrupt');
    return parseSave(text);
  }
  async delete(slot: string): Promise<void> {
    const database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(this.storeName, 'readwrite'); transaction.objectStore(this.storeName).delete(slot);
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error ?? new Error('Save deletion failed')); transaction.onabort = () => reject(transaction.error ?? new Error('Save deletion aborted'));
    });
  }
  async close(): Promise<void> { if (this.database) { (await this.database).close(); this.database = undefined; } }
}
/** Compatibility spelling for consumers that prefer IndexedDB's official capitalization. */
export { IndexedDbSaveStore as IndexedDBSaveStore };
