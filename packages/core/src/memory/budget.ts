/** A declared temporary-memory budget for asynchronous I/O, separate from logical time.
 * It bounds admitted work and registered caches; it is not an RSS limit or a reason
 * to omit simulation rules. Callers declare a conservative allocation estimate.
 */
export interface MemoryBudgetOptions { maxBytes: number; maxConcurrent?: number; maxQueued?: number }
export interface MemoryBudgetRequest { id: string; estimatedBytes: number; signal?: AbortSignal }
export interface MemoryLease { readonly id: string; readonly estimatedBytes: number; readonly released: boolean; release(): void }
export interface MemoryCacheReclaimer { id: string; bytes(): number; clear(): void }
export interface MemoryBudgetSnapshot {
  maxBytes: number; maxConcurrent: number; maxQueued: number;
  active: number; queued: number; reservedBytes: number; cacheBytes: number;
  peakReservedBytes: number; peakAccountedBytes: number; peakActive: number; peakQueued: number;
  requested: number; started: number; completed: number; rejected: number; cancelled: number; failedOperations: number;
  reclaimCalls: number; reclaimFailures: number; reclaimedBytes: number;
  queue: { id: string; estimatedBytes: number }[];
}
export class MemoryBudgetExceeded extends Error {
  constructor(readonly requestedBytes: number, readonly maxBytes: number, message = 'Operation exceeds the temporary memory budget') { super(message); this.name = 'MemoryBudgetExceeded'; }
}
export class MemoryBudgetQueueFull extends Error { constructor() { super('Memory budget queue is full'); this.name = 'MemoryBudgetQueueFull'; } }
interface Waiting {
  request: MemoryBudgetRequest; resolve(lease: MemoryLease): void; reject(reason: unknown): void; abort?: () => void;
}
const integer = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const aborted = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('Memory operation aborted', 'AbortError');

/** FIFO admission, cancellation and cache reclamation for persistence/streaming.
 * An active abort never frees a lease prematurely: the operation must settle first.
 * All counters are operational diagnostics and never enter the deterministic save.
 */
export class MemoryBudgetManager {
  readonly maxBytes: number; readonly maxConcurrent: number; readonly maxQueued: number;
  private readonly waiting: Waiting[] = [];
  private readonly caches = new Map<string, MemoryCacheReclaimer>();
  private reserved = 0; private active = 0; private draining = false;
  private readonly stats = { peakReservedBytes: 0, peakAccountedBytes: 0, peakActive: 0, peakQueued: 0,
    requested: 0, started: 0, completed: 0, rejected: 0, cancelled: 0, failedOperations: 0,
    reclaimCalls: 0, reclaimFailures: 0, reclaimedBytes: 0 };
  constructor(options: MemoryBudgetOptions) {
    this.maxBytes = options.maxBytes; this.maxConcurrent = options.maxConcurrent ?? 1; this.maxQueued = options.maxQueued ?? 64;
    if (!integer(this.maxBytes) || this.maxBytes < 1 || !integer(this.maxConcurrent) || this.maxConcurrent < 1 || !integer(this.maxQueued)) throw new RangeError('Invalid memory budget configuration');
  }
  acquire(request: MemoryBudgetRequest): Promise<MemoryLease> {
    if (!request.id || typeof request.id !== 'string' || !integer(request.estimatedBytes)) return Promise.reject(new RangeError('Invalid memory budget request'));
    this.stats.requested++;
    if (request.signal?.aborted) { this.stats.cancelled++; return Promise.reject(aborted(request.signal)); }
    if (request.estimatedBytes > this.maxBytes) { this.stats.rejected++; return Promise.reject(new MemoryBudgetExceeded(request.estimatedBytes, this.maxBytes)); }
    // Copy the request so a caller cannot alter a pending reservation after checking it.
    const copied = { ...request };
    return new Promise<MemoryLease>((resolve, reject) => {
      const item: Waiting = { request: copied, resolve, reject };
      if (copied.signal) {
        item.abort = () => {
          const index = this.waiting.indexOf(item); if (index < 0) return;
          this.waiting.splice(index, 1); this.detach(item); this.stats.cancelled++; reject(aborted(copied.signal!)); this.drain();
        };
        copied.signal.addEventListener('abort', item.abort, { once: true });
      }
      // Try direct admission before applying the bound on *waiting* operations.
      this.waiting.push(item); this.drain();
      if (this.waiting.includes(item) && this.waiting.length > this.maxQueued) {
        this.waiting.splice(this.waiting.indexOf(item), 1); this.detach(item); this.stats.rejected++; reject(new MemoryBudgetQueueFull());
      }
      this.stats.peakQueued = Math.max(this.stats.peakQueued, this.waiting.length);
    });
  }
  async run<T>(request: MemoryBudgetRequest, operation: (lease: MemoryLease) => T | Promise<T>): Promise<T> {
    const lease = await this.acquire(request);
    try { return await operation(lease); }
    catch (error) { this.stats.failedOperations++; throw error; }
    finally { lease.release(); }
  }
  /** Alias useful when an operation already has its own request object. */
  withBudget<T>(request: MemoryBudgetRequest, operation: (lease: MemoryLease) => T | Promise<T>): Promise<T> { return this.run(request, operation); }
  registerCache(cache: MemoryCacheReclaimer): () => void {
    if (!cache.id || this.caches.has(cache.id) || typeof cache.bytes !== 'function' || typeof cache.clear !== 'function') throw new Error('Invalid or duplicate memory cache registration');
    this.cacheSize(cache); this.caches.set(cache.id, cache);
    return () => { if (this.caches.get(cache.id) === cache) { this.caches.delete(cache.id); this.drain(); } };
  }
  /** Notify after a cache shrinks externally; no timer or logical task is created. */
  capacityChanged(): void { this.drain(); }
  inspect(): MemoryBudgetSnapshot {
    return { maxBytes: this.maxBytes, maxConcurrent: this.maxConcurrent, maxQueued: this.maxQueued,
      active: this.active, queued: this.waiting.length, reservedBytes: this.reserved, cacheBytes: this.cacheBytes(), ...this.stats,
      queue: this.waiting.map(item => ({ id: item.request.id, estimatedBytes: item.request.estimatedBytes })) };
  }
  private cacheSize(cache: MemoryCacheReclaimer): number {
    const bytes = cache.bytes(); if (!integer(bytes)) throw new RangeError(`Invalid byte accounting for cache ${cache.id}`); return bytes;
  }
  private cacheBytes(): number {
    let bytes = 0; for (const cache of this.caches.values()) { bytes += this.cacheSize(cache); if (!Number.isSafeInteger(bytes)) throw new RangeError('Cache byte accounting overflow'); } return bytes;
  }
  private reclaim(): number {
    for (const cache of this.caches.values()) {
      const before = this.cacheSize(cache); if (!before) continue;
      this.stats.reclaimCalls++;
      try { cache.clear(); } catch { this.stats.reclaimFailures++; }
      const after = this.cacheSize(cache); this.stats.reclaimedBytes += Math.max(0, before - after);
    }
    return this.cacheBytes();
  }
  private detach(item: Waiting): void { if (item.abort) item.request.signal?.removeEventListener('abort', item.abort); }
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.waiting.length && this.active < this.maxConcurrent) {
        const item = this.waiting[0]!;
        let cached: number;
        try {
          cached = this.cacheBytes();
          if (this.reserved + item.request.estimatedBytes + cached > this.maxBytes) cached = this.reclaim();
        } catch (error) {
          this.waiting.shift(); this.detach(item); this.stats.rejected++; item.reject(error); continue;
        }
        if (this.reserved + item.request.estimatedBytes + cached > this.maxBytes) {
          // With no active operation there is nothing left that could release a
          // reservation. Fail explicitly rather than leave an impossible promise.
          if (!this.active) { this.waiting.shift(); this.detach(item); this.stats.rejected++; item.reject(new MemoryBudgetExceeded(item.request.estimatedBytes + cached, this.maxBytes, 'Registered caches could not release sufficient temporary memory')); continue; }
          break;
        }
        this.waiting.shift(); this.detach(item); this.active++; this.reserved += item.request.estimatedBytes; this.stats.started++;
        this.stats.peakActive = Math.max(this.stats.peakActive, this.active);
        this.stats.peakReservedBytes = Math.max(this.stats.peakReservedBytes, this.reserved);
        this.stats.peakAccountedBytes = Math.max(this.stats.peakAccountedBytes, this.reserved + cached);
        let released = false;
        const lease: MemoryLease = { id: item.request.id, estimatedBytes: item.request.estimatedBytes,
          get released() { return released; },
          release: () => { if (released) return; released = true; this.active--; this.reserved -= item.request.estimatedBytes; this.stats.completed++; this.drain(); } };
        item.resolve(lease);
      }
    } finally { this.draining = false; }
  }
}
