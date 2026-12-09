/** Disposable computations. None of these records are part of a save or journal. */
export type ComputationalCacheNamespace = 'turn' | 'world';
export interface ComputationalCacheIdentity {
  /** A save lineage/branch identity, never merely its display name or seed. */
  worldId: string;
  branchId?: string;
  schemaVersion: number;
  rulesVersion: string;
  configurationHash: string;
}
export interface ComputationalDependency {
  kind: 'cognitive' | 'physical' | 'derived';
  scope: string;
  id: string;
  version: string;
}
export interface ComputationalCacheRequest {
  operationId: string;
  /** Hash/version of this operation's inputs, rather than a global revision. */
  sourceVersion: string;
  logicalAt: number;
  expiresAt?: number;
  dependencies: readonly ComputationalDependency[];
  /** Retention hint only. It cannot affect simulation order or results. */
  rebuildCost?: number;
}
export interface ComputationalCacheBudget {
  turnDiskBytes: number;
  worldDiskBytes: number;
  hotBytes: number;
  pendingWriteBytes: number;
  maxSegmentBytes: number;
  maxEntryBytes: number;
  maxQueuedOperations: number;
  maxAgeMs: number;
}
export interface ComputationalCacheFile { key: string; bytes: number; modifiedAt: number }
/** Atomic replacement per bounded segment. Store this adapter apart from durable world data. */
export interface ComputationalCacheStorage {
  read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | undefined>;
  write(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  remove(key: string, signal?: AbortSignal): Promise<void>;
  list(prefix: string, signal?: AbortSignal): AsyncIterable<ComputationalCacheFile>;
  close?(): Promise<void>;
}
/** A disposable segment cannot be hydrated within the configured read budget. */
export class ComputationalCacheReadLimitError extends Error {
  override name = 'ComputationalCacheReadLimitError';
}
/** Admission is bounded even for maintenance; callers may retry after pending work drains. */
export class ComputationalCacheBackpressureError extends Error {
  override name = 'ComputationalCacheBackpressureError';
}
export interface ComputationalCacheStats {
  hits: number; hotHits: number; diskHits: number; misses: number;
  bytesRead: number; bytesWritten: number; segmentWrites: number;
  corruptSegments: number; storageErrors: number; droppedEntries: number;
  evictedEntries: number; evictedSegments: number;
  hotBytes: number; pendingWriteBytes: number; queuedOperations: number;
  diskBytes: { turn: number; world: number };
  /** Disk figures are refreshed by flush, validation or pruning. */
  diskScanned: boolean;
  generation: number;
}
export interface ComputationalCacheCleanup {
  namespace?: ComputationalCacheNamespace;
  /** By default only this identity is touched. */
  allIdentities?: boolean;
  olderThanMs?: number;
  beforeLogicalAt?: number;
  /** Rebuildable dependency revisions supplied by the owner, not world observation. */
  dependencyIsObsolete?: (dependency: ComputationalDependency) => boolean;
  /** Inspect a stored entry whose cleanup dependencies are part of the computed value. */
  entryIsObsolete?: (request: Readonly<ComputationalCacheRequest>, value: unknown) => boolean;
}
export interface ComputationalCacheValidation {
  checkedSegments: number; validSegments: number; removedSegments: number;
  checkedEntries: number; removedEntries: number;
}
export const DEFAULT_COMPUTATIONAL_CACHE_BUDGET: Readonly<ComputationalCacheBudget> = Object.freeze({
  turnDiskBytes: 8 * 1024 * 1024,
  worldDiskBytes: 32 * 1024 * 1024,
  hotBytes: 2 * 1024 * 1024,
  pendingWriteBytes: 1024 * 1024,
  maxSegmentBytes: 64 * 1024,
  maxEntryBytes: 16 * 1024,
  maxQueuedOperations: 32,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
});

export function assertCacheKey(key: string): void {
  if (!/^(turn|world)\/[a-f0-9]{64}\/[a-f0-9]{2}\.json$/.test(key)) throw new Error('Invalid computational cache key');
}
export function assertCachePrefix(prefix: string): void {
  if (!/^(?:(?:turn|world)\/(?:[a-f0-9]{64}\/?)?)?$/.test(prefix)) throw new Error('Invalid computational cache prefix');
}
export function cacheAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Computational cache operation cancelled');
}
