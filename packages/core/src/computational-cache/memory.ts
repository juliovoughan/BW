import { ComputationalCacheReadLimitError, assertCacheKey, assertCachePrefix, cacheAbort, type ComputationalCacheFile, type ComputationalCacheStorage } from './types';

/** A volatile adapter, also useful when persistent storage is unavailable. */
export class MemoryComputationalCacheStorage implements ComputationalCacheStorage {
  private readonly records = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  async read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    assertCacheKey(key); cacheAbort(signal); const record = this.records.get(key);
    if (record && record.bytes.byteLength > maxBytes) throw new ComputationalCacheReadLimitError('Computational cache segment exceeds read budget');
    return record?.bytes.slice();
  }
  async write(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    assertCacheKey(key); cacheAbort(signal); this.records.set(key, { bytes: bytes.slice(), modifiedAt: Date.now() });
  }
  async remove(key: string, signal?: AbortSignal): Promise<void> { assertCacheKey(key); cacheAbort(signal); this.records.delete(key); }
  async *list(prefix: string, signal?: AbortSignal): AsyncIterable<ComputationalCacheFile> {
    assertCachePrefix(prefix);
    for (const [key, record] of this.records) { cacheAbort(signal); if (key.startsWith(prefix)) yield { key, bytes: record.bytes.byteLength, modifiedAt: record.modifiedAt }; }
  }
}
