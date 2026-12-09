import { webSha256, type ContentDigest } from '../storage/types';
import { cacheJson } from './json';
import { MemoryComputationalCacheStorage } from './memory';
import {
  ComputationalCacheBackpressureError, ComputationalCacheReadLimitError, DEFAULT_COMPUTATIONAL_CACHE_BUDGET, cacheAbort,
  type ComputationalCacheBudget, type ComputationalCacheCleanup, type ComputationalCacheIdentity,
  type ComputationalCacheNamespace, type ComputationalCacheRequest, type ComputationalCacheStats,
  type ComputationalCacheStorage, type ComputationalCacheValidation, type ComputationalDependency,
} from './types';

interface StoredEntry {
  key: string;
  request: ComputationalCacheRequest;
  /** Detached strict JSON. Keeping it encoded also bounds resident payload accounting. */
  value: string;
  createdAt: number;
}
interface SegmentPayload {
  format: 'blackwater-computational-cache'; version: 1;
  namespace: ComputationalCacheNamespace; identity: ComputationalCacheIdentity;
  entries: StoredEntry[];
}
interface SegmentEnvelope { payload: SegmentPayload; digest: string }
interface PendingEntry { namespace: ComputationalCacheNamespace; request: ComputationalCacheRequest; json: string; bytes: number; generation: number; path: string; hash: string }
interface HotEntry { json: string; bytes: number; expiresAt?: number }

/**
 * Two disposable stores. Canonical state, journal receipts and RNG are never
 * accepted implicitly: callers provide only small reconstructible JSON results.
 * The same public request identifies the hot record and its persistent segment.
 */
export class ComputationalCacheSystem {
  readonly identity: Readonly<ComputationalCacheIdentity>;
  private budget: ComputationalCacheBudget;
  private readonly storage: ComputationalCacheStorage;
  private readonly digest: ContentDigest;
  private readonly identityHash: Promise<string>;
  private readonly hot = new Map<string, HotEntry>();
  private readonly pending = new Map<string, PendingEntry>();
  private hotBytes = 0;
  private pendingBytes = 0;
  private reservedWriteBytes = 0;
  private flushRequested = false;
  private generation = 0;
  private queued = 0;
  private tail: Promise<void> = Promise.resolve();
  private readonly counts = {
    hits: 0, hotHits: 0, diskHits: 0, misses: 0, bytesRead: 0, bytesWritten: 0,
    segmentWrites: 0, corruptSegments: 0, storageErrors: 0, droppedEntries: 0,
    evictedEntries: 0, evictedSegments: 0,
  };
  private diskBytes = { turn: 0, world: 0 };
  private diskScanned = false;

  constructor(storage: ComputationalCacheStorage | undefined, identity: ComputationalCacheIdentity,
    budget: Partial<ComputationalCacheBudget> = {}, digest: ContentDigest = webSha256) {
    this.budget = this.validBudget({ ...DEFAULT_COMPUTATIONAL_CACHE_BUDGET, ...budget });
    this.storage = storage ?? new MemoryComputationalCacheStorage(); this.digest = digest;
    this.assertIdentity(identity);
    this.identity = Object.freeze(JSON.parse(cacheJson(identity, 8192)) as ComputationalCacheIdentity);
    // Deferred rejection is consumed by each I/O operation and falls back to hot computation.
    this.identityHash = this.digest(new TextEncoder().encode(cacheJson(this.identity, 8192)));
    void this.identityHash.catch(() => undefined);
  }

  /** Declared resident bytes (encoded payloads + request keys), not a V8 heap estimate. */
  get cacheBytes(): number { return this.hotBytes + this.pendingBytes + this.reservedWriteBytes; }
  getCacheStats(): ComputationalCacheStats {
    return { ...this.counts, hotBytes: this.hotBytes, pendingWriteBytes: this.pendingBytes + this.reservedWriteBytes,
      queuedOperations: this.queued, diskBytes: { ...this.diskBytes }, diskScanned: this.diskScanned, generation: this.generation };
  }
  getCacheBudget(): Readonly<ComputationalCacheBudget> { return { ...this.budget }; }

  /** No I/O, RNG or world reads. A miss simply sends execution down its normal path. */
  peek<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest): T | undefined {
    const key = this.requestKey(namespace, request), entry = this.hot.get(key);
    if (!entry || entry.expiresAt !== undefined && request.logicalAt > entry.expiresAt) {
      if (entry) this.dropHot(key); this.counts.misses++; return undefined;
    }
    this.hot.delete(key); this.hot.set(key, entry); this.counts.hits++; this.counts.hotHits++;
    return JSON.parse(entry.json) as T;
  }

  async get<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest,
    options: { signal?: AbortSignal } = {}): Promise<T | undefined> {
    cacheAbort(options.signal);
    const key = this.requestKey(namespace, request), hot = this.hot.get(key);
    if (hot && (hot.expiresAt === undefined || request.logicalAt <= hot.expiresAt)) return this.peek<T>(namespace, request);
    const generation = this.generation;
    return this.serial(async () => {
      cacheAbort(options.signal);
      const waiting = this.pending.get(key);
      if (waiting && waiting.generation === generation) {
        this.remember(key, waiting.json, request.expiresAt); this.counts.hits++; this.counts.hotHits++;
        return JSON.parse(waiting.json) as T;
      }
      try {
        const { path, hash } = await this.location(namespace, key);
        const segment = await this.readSegment(path, namespace, options.signal);
        cacheAbort(options.signal);
        if (generation !== this.generation) { this.counts.misses++; return undefined; }
        const entry = segment?.entries.find(item => item.key === hash);
        if (!entry || entry.request.expiresAt !== undefined && request.logicalAt > entry.request.expiresAt ||
          this.requestKey(namespace, entry.request) !== key || Date.now() - entry.createdAt > this.budget.maxAgeMs) {
          this.counts.misses++; return undefined;
        }
        this.remember(key, entry.value, entry.request.expiresAt); this.counts.hits++; this.counts.diskHits++;
        return JSON.parse(entry.value) as T;
      } catch (error) { cacheAbort(options.signal); this.counts.storageErrors++; this.counts.misses++; return undefined; }
    }, undefined);
  }

  async put<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest, value: T,
    options: { signal?: AbortSignal } = {}): Promise<boolean> {
    cacheAbort(options.signal);
    const key = this.requestKey(namespace, request), generation = this.generation;
    let json: string;
    try { json = cacheJson(value, this.budget.maxEntryBytes); }
    catch { this.counts.droppedEntries++; return false; }
    let requestJson: string;
    try { requestJson = cacheJson(request, this.budget.maxEntryBytes); }
    catch { this.counts.droppedEntries++; return false; }
    const bytes = new TextEncoder().encode(key).byteLength + new TextEncoder().encode(json).byteLength + new TextEncoder().encode(requestJson).byteLength;
    if (bytes > this.budget.pendingWriteBytes || bytes + 1024 > this.budget.maxSegmentBytes) { this.counts.droppedEntries++; return false; }
    if (this.pendingBytes + this.reservedWriteBytes + bytes > this.budget.pendingWriteBytes) {
      // Refuse admission rather than retaining unlimited JSON in queued closures.
      // The hot projection can still be useful while a bounded background flush drains.
      this.counts.droppedEntries++; this.remember(key, json, request.expiresAt); this.requestFlush(); return false;
    }
    this.reservedWriteBytes += bytes; let reserved = true;
    try {
      return await this.serial(async () => {
        cacheAbort(options.signal); if (generation !== this.generation) return false;
        if (bytes > this.budget.pendingWriteBytes || this.pendingBytes + this.reservedWriteBytes > this.budget.pendingWriteBytes) return false;
        let location: { path: string; hash: string };
        try { location = await this.location(namespace, key); }
        catch { this.counts.storageErrors++; this.remember(key, json, request.expiresAt); return true; }
        if (generation !== this.generation) return false;
        const old = this.pending.get(key); if (old) this.pendingBytes -= old.bytes;
        // JSON round-trip detaches the dependency array too; mutation by the caller is harmless.
        const detached = JSON.parse(requestJson) as ComputationalCacheRequest;
        this.pending.set(key, { namespace, request: detached, json, bytes, generation, ...location }); this.pendingBytes += bytes;
        this.reservedWriteBytes -= bytes; reserved = false;
        this.remember(key, json, request.expiresAt); return true;
      }, false);
    } finally { if (reserved) this.reservedWriteBytes -= bytes; }
  }

  /** Batches entries sharing a bucket; bounded segments are atomically replaced. */
  async flush(options: { signal?: AbortSignal } = {}): Promise<void> {
    await this.serial(async () => { await this.flushPending(options.signal); await this.enforceDiskBudget(options.signal); }, undefined, true);
  }

  /** Memory-budget reclaimer: discarded pending work is also safe to reconstruct. */
  clearCache(): void {
    this.generation++; this.hot.clear(); this.hotBytes = 0; this.pending.clear(); this.pendingBytes = 0;
  }

  async clearTurnCache(options: { allIdentities?: boolean; signal?: AbortSignal } = {}): Promise<void> { await this.clear('turn', options); }
  async clearWorldCache(options: { allIdentities?: boolean; signal?: AbortSignal } = {}): Promise<void> { await this.clear('world', options); }
  async clearAllComputationalCaches(options: { allIdentities?: boolean; signal?: AbortSignal } = {}): Promise<void> { await this.clear(undefined, options); }

  async configureCacheBudget(update: Partial<ComputationalCacheBudget>): Promise<void> {
    this.budget = this.validBudget({ ...this.budget, ...update });
    while (this.hotBytes > this.budget.hotBytes && this.hot.size) this.dropHot(this.hot.keys().next().value!);
    if (this.pendingBytes > this.budget.pendingWriteBytes) { this.pending.clear(); this.pendingBytes = 0; this.counts.droppedEntries++; }
    await this.serial(() => this.enforceDiskBudget(), undefined, true);
  }

  async validateCache(options: ComputationalCacheCleanup & { signal?: AbortSignal } = {}): Promise<ComputationalCacheValidation> {
    return this.serial(async () => {
      const result: ComputationalCacheValidation = { checkedSegments: 0, validSegments: 0, removedSegments: 0, checkedEntries: 0, removedEntries: 0 };
      try {
        const namespaces: ComputationalCacheNamespace[] = options.namespace ? [options.namespace] : ['turn', 'world'];
        const identityHash = await this.identityHash;
        for (const namespace of namespaces) {
          const prefix = options.allIdentities ? `${namespace}/` : `${namespace}/${identityHash}/`;
          for await (const file of this.storage.list(prefix, options.signal)) {
            cacheAbort(options.signal); result.checkedSegments++;
            if (options.olderThanMs !== undefined && Date.now() - file.modifiedAt > options.olderThanMs) {
              await this.storage.remove(file.key, options.signal); result.removedSegments++; continue;
            }
            const segment = await this.readSegment(file.key, namespace, options.signal, options.allIdentities === true);
            if (!segment) { result.removedSegments++; continue; }
            result.checkedEntries += segment.entries.length;
            const retained = segment.entries.filter(entry => {
              const discard = Date.now() - entry.createdAt > this.budget.maxAgeMs ||
                options.beforeLogicalAt !== undefined && entry.request.logicalAt < options.beforeLogicalAt ||
                options.dependencyIsObsolete !== undefined && entry.request.dependencies.some(options.dependencyIsObsolete) ||
                options.entryIsObsolete?.(entry.request, JSON.parse(entry.value));
              if (discard) result.removedEntries++; return !discard;
            });
            if (!retained.length) { await this.storage.remove(file.key, options.signal); result.removedSegments++; }
            else if (retained.length !== segment.entries.length) await this.writeSegment(file.key, { ...segment, entries: retained }, options.signal);
            result.validSegments++;
          }
        }
        await this.enforceDiskBudget(options.signal);
      } catch { cacheAbort(options.signal); this.counts.storageErrors++; }
      // Invalidate hot/pending copies after explicit dependency/age pruning too.
      this.clearCache(); return result;
    }, { checkedSegments: 0, validSegments: 0, removedSegments: 0, checkedEntries: 0, removedEntries: 0 }, true);
  }

  /** Rebuild through bounded client batches; each result must remain derivable without this cache. */
  async rebuildCache(namespace: ComputationalCacheNamespace,
    entries: AsyncIterable<{ request: ComputationalCacheRequest; value: unknown }> | Iterable<{ request: ComputationalCacheRequest; value: unknown }>,
    options: { signal?: AbortSignal } = {}): Promise<number> {
    let count = 0;
    for await (const item of entries) { cacheAbort(options.signal); if (await this.put(namespace, item.request, item.value, options)) count++; }
    await this.flush(options); return count;
  }

  async close(): Promise<void> {
    // Normal shutdown drains admitted work first; an internal background flush
    // must not make closing a one-slot queue fail its own backpressure check.
    await this.tail; await this.flush(); await this.storage.close?.(); this.clearCache();
  }

  private async clear(namespace: ComputationalCacheNamespace | undefined, options: { allIdentities?: boolean; signal?: AbortSignal }): Promise<void> {
    cacheAbort(options.signal);
    // Immediately prevent in-flight preparation from publishing stale hot entries.
    this.generation++;
    for (const key of this.hot.keys()) if (!namespace || key.startsWith(`${namespace}:`)) this.dropHot(key);
    for (const [key, entry] of this.pending) {
      if (!namespace || entry.namespace === namespace) { this.pendingBytes -= entry.bytes; this.pending.delete(key); }
      else entry.generation = this.generation;
    }
    await this.serial(async () => {
      try {
        const hash = await this.identityHash, namespaces: ComputationalCacheNamespace[] = namespace ? [namespace] : ['turn', 'world'];
        for (const selected of namespaces) for await (const file of this.storage.list(options.allIdentities ? `${selected}/` : `${selected}/${hash}/`, options.signal)) {
          await this.storage.remove(file.key, options.signal);
        }
        await this.enforceDiskBudget(options.signal);
      } catch { cacheAbort(options.signal); this.counts.storageErrors++; }
    }, undefined, true);
  }

  private requestKey(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest): string {
    if (namespace !== 'turn' && namespace !== 'world') throw new Error('Unknown computational cache namespace');
    this.assertRequest(request);
    const dependencies = request.dependencies.map(dependency => ({ ...dependency })).sort((a, b) =>
      `${a.kind}:${a.scope}:${a.id}:${a.version}`.localeCompare(`${b.kind}:${b.scope}:${b.id}:${b.version}`, 'en'));
    return `${namespace}:${cacheJson({ operationId: request.operationId, sourceVersion: request.sourceVersion,
      logicalAt: request.logicalAt, dependencies }, this.budget.maxEntryBytes)}`;
  }

  private remember(key: string, json: string, expiresAt?: number): void {
    this.dropHot(key, false);
    const bytes = new TextEncoder().encode(key).byteLength + new TextEncoder().encode(json).byteLength;
    if (bytes > this.budget.hotBytes) return;
    while (this.hotBytes + bytes > this.budget.hotBytes && this.hot.size) this.dropHot(this.hot.keys().next().value!);
    this.hot.set(key, { json, bytes, expiresAt }); this.hotBytes += bytes;
  }
  private dropHot(key: string, evicted = true): void {
    const entry = this.hot.get(key); if (!entry) return;
    this.hotBytes -= entry.bytes; this.hot.delete(key); if (evicted) this.counts.evictedEntries++;
  }
  private async location(namespace: ComputationalCacheNamespace, key: string): Promise<{ path: string; hash: string }> {
    const hash = await this.digest(new TextEncoder().encode(key));
    return { path: `${namespace}/${await this.identityHash}/${hash.slice(0, 2)}.json`, hash };
  }

  private async flushPending(signal?: AbortSignal): Promise<void> {
    cacheAbort(signal);
    // Select at most one segment-sized group at a time; the rest remains encoded.
    while (this.pending.size) {
      const first = this.pending.entries().next().value!;
      const generation = this.generation, [, firstEntry] = first;
      try {
        const location = { path: firstEntry.path, hash: firstEntry.hash };
        const selected: { requestKey: string; hash: string; entry: PendingEntry }[] = [];
        let selectedBytes = 0;
        for (const [requestKey, entry] of this.pending) {
          cacheAbort(signal);
          if (entry.namespace !== firstEntry.namespace) continue;
          if (entry.path !== location.path) continue;
          if (selectedBytes + entry.bytes > this.budget.maxSegmentBytes / 2 && selected.length) break;
          selected.push({ requestKey, hash: entry.hash, entry }); selectedBytes += entry.bytes;
        }
        if (generation !== this.generation) continue;
        const previous = await this.readSegment(location.path, firstEntry.namespace, signal);
        if (generation !== this.generation) continue;
        const replacements = new Map((previous?.entries ?? []).map(entry => [entry.key, entry]));
        for (const selectedEntry of selected) replacements.set(selectedEntry.hash, { key: selectedEntry.hash,
          request: selectedEntry.entry.request, value: selectedEntry.entry.json, createdAt: Date.now() });
        const entries = [...replacements.values()].sort((a, b) => (a.request.rebuildCost ?? 0) - (b.request.rebuildCost ?? 0) || a.createdAt - b.createdAt || a.key.localeCompare(b.key));
        const payload: SegmentPayload = { format: 'blackwater-computational-cache', version: 1,
          namespace: firstEntry.namespace, identity: this.identity, entries };
        let encoded = await this.encodeSegment(payload);
        while (encoded.byteLength > this.budget.maxSegmentBytes && entries.length) { entries.shift(); this.counts.evictedEntries++; encoded = await this.encodeSegment(payload); }
        cacheAbort(signal);
        if (generation !== this.generation) continue;
        if (entries.length && this.diskLimit(firstEntry.namespace) > 0) {
          await this.storage.write(location.path, encoded, signal); this.counts.bytesWritten += encoded.byteLength; this.counts.segmentWrites++;
        }
        for (const item of selected) {
          if (this.pending.get(item.requestKey) === item.entry) { this.pending.delete(item.requestKey); this.pendingBytes -= item.entry.bytes; }
        }
      } catch {
        cacheAbort(signal); this.counts.storageErrors++;
        // A cache I/O failure drops disposable pending writes; hot results still work.
        this.pending.clear(); this.pendingBytes = 0; return;
      }
    }
  }

  private async readSegment(path: string, namespace: ComputationalCacheNamespace, signal?: AbortSignal, anyIdentity = false): Promise<SegmentPayload | undefined> {
    let bytes: Uint8Array | undefined;
    try { bytes = await this.storage.read(path, this.budget.maxSegmentBytes, signal); }
    catch (error) {
      cacheAbort(signal);
      if (!(error instanceof ComputationalCacheReadLimitError)) throw error;
      this.counts.corruptSegments++; await this.storage.remove(path, signal); return undefined;
    }
    if (!bytes) return undefined; this.counts.bytesRead += bytes.byteLength;
    try {
      const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as SegmentEnvelope;
      const payload = envelope.payload;
      if (!payload || payload.format !== 'blackwater-computational-cache' || payload.version !== 1 || payload.namespace !== namespace || !Array.isArray(payload.entries)) throw Error('Incompatible cache segment');
      this.assertIdentity(payload.identity);
      if (!anyIdentity && cacheJson(payload.identity, 8192) !== cacheJson(this.identity, 8192)) throw Error('Cache belongs to a different world');
      if (await this.digest(new TextEncoder().encode(cacheJson(payload, this.budget.maxSegmentBytes))) !== envelope.digest) throw Error('Cache checksum mismatch');
      const identityHash = await this.digest(new TextEncoder().encode(cacheJson(payload.identity, 8192)));
      if (!path.startsWith(`${namespace}/${identityHash}/`)) throw Error('Cache identity path mismatch');
      for (const entry of payload.entries) {
        this.assertRequest(entry.request);
        if (typeof entry.value !== 'string' || !Number.isFinite(entry.createdAt)) throw Error('Invalid cache entry');
        cacheJson(JSON.parse(entry.value), this.budget.maxEntryBytes);
        const key = this.requestKey(namespace, entry.request), hash = await this.digest(new TextEncoder().encode(key));
        if (entry.key !== hash || !path.endsWith(`/${hash.slice(0, 2)}.json`)) throw Error('Cache operation key mismatch');
      }
      return payload;
    } catch {
      cacheAbort(signal); this.counts.corruptSegments++;
      await this.storage.remove(path, signal); return undefined;
    }
  }
  private async encodeSegment(payload: SegmentPayload): Promise<Uint8Array> {
    // The temporary bound includes one incoming entry; it is reduced before storage.
    const payloadJson = cacheJson(payload, this.budget.maxSegmentBytes + this.budget.maxEntryBytes * 4 + 8192);
    const digest = await this.digest(new TextEncoder().encode(payloadJson));
    return new TextEncoder().encode(JSON.stringify({ payload, digest }));
  }
  private async writeSegment(path: string, payload: SegmentPayload, signal?: AbortSignal): Promise<void> {
    const bytes = await this.encodeSegment(payload);
    if (bytes.byteLength > this.budget.maxSegmentBytes) throw Error('Computational segment exceeds budget');
    await this.storage.write(path, bytes, signal); this.counts.bytesWritten += bytes.byteLength; this.counts.segmentWrites++;
  }

  private diskLimit(namespace: ComputationalCacheNamespace): number { return namespace === 'turn' ? this.budget.turnDiskBytes : this.budget.worldDiskBytes; }
  private async enforceDiskBudget(signal?: AbortSignal): Promise<void> {
    try {
      for (const namespace of ['turn', 'world'] as const) {
        const files = []; let total = 0;
        // All identities share the adapter's namespace budget. No save files can occur here.
        for await (const file of this.storage.list(`${namespace}/`, signal)) { files.push(file); total += file.bytes; }
        files.sort((a, b) => a.modifiedAt - b.modifiedAt || a.key.localeCompare(b.key));
        for (const file of files) {
          if (Date.now() - file.modifiedAt <= this.budget.maxAgeMs && total <= this.diskLimit(namespace)) break;
          await this.storage.remove(file.key, signal); total -= file.bytes; this.counts.evictedSegments++;
        }
        this.diskBytes[namespace] = total;
      }
      this.diskScanned = true;
    } catch { cacheAbort(signal); this.counts.storageErrors++; }
  }

  private async serial<T>(operation: () => Promise<T>, dropped: T, required = false): Promise<T> {
    if (this.queued >= this.budget.maxQueuedOperations) {
      this.counts.droppedEntries++;
      if (required) throw new ComputationalCacheBackpressureError('Computational cache operation queue is full; retry after it drains');
      return dropped;
    }
    this.queued++;
    const pending = this.tail.then(operation);
    this.tail = pending.then(() => undefined, () => undefined);
    try { return await pending; } finally { this.queued--; }
  }
  private requestFlush(): void {
    if (this.flushRequested || !this.pending.size || this.queued >= this.budget.maxQueuedOperations) return;
    this.flushRequested = true;
    void this.flush().catch(() => undefined).finally(() => { this.flushRequested = false; });
  }
  private validBudget(budget: ComputationalCacheBudget): ComputationalCacheBudget {
    for (const value of Object.values(budget)) if (!Number.isSafeInteger(value) || value < 0) throw Error('Cache budgets must be non-negative safe integers');
    if (budget.maxSegmentBytes < 2048 || budget.maxEntryBytes < 64 || budget.maxEntryBytes >= budget.maxSegmentBytes || budget.maxQueuedOperations < 1) throw Error('Invalid computational cache segment/entry/queue budget');
    return budget;
  }
  private assertIdentity(identity: ComputationalCacheIdentity): void {
    if (!identity || !this.string(identity.worldId) || !this.string(identity.rulesVersion) || !this.string(identity.configurationHash) ||
      !Number.isSafeInteger(identity.schemaVersion) || identity.schemaVersion < 1 || identity.branchId !== undefined && !this.string(identity.branchId)) throw Error('Invalid computational cache identity');
  }
  private assertRequest(request: ComputationalCacheRequest): void {
    if (!request || !this.string(request.operationId) || !this.inputVersion(request.sourceVersion) || !Number.isSafeInteger(request.logicalAt) || request.logicalAt < 0 ||
      !Array.isArray(request.dependencies) || request.dependencies.length > 64 ||
      request.expiresAt !== undefined && (!Number.isSafeInteger(request.expiresAt) || request.expiresAt < request.logicalAt) ||
      request.rebuildCost !== undefined && (!Number.isFinite(request.rebuildCost) || request.rebuildCost < 0)) throw Error('Invalid computational cache request');
    for (const dependency of request.dependencies as readonly ComputationalDependency[]) {
      if (!dependency || !['cognitive', 'physical', 'derived'].includes(dependency.kind) || !this.string(dependency.scope) || !this.string(dependency.id) || !this.inputVersion(dependency.version)) throw Error('Invalid computational cache dependency');
    }
  }
  private string(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 2048; }
  private inputVersion(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= this.budget.maxEntryBytes; }
}
