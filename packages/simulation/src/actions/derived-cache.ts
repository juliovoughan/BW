import {
  ACTION_INTERRUPT_POLICIES, ACTION_SOURCES, ACTION_TYPES, MAX_ACTION_DEPENDENCIES, MAX_ACTION_QUEUE,
  type ActionRequest, type ComputationalCacheRequest, type ComputationalCacheSystem,
} from '@blackwater/core';
import { causalLocator } from '../causal/fingerprint';

type TurnPlanStorage = Pick<ComputationalCacheSystem, 'get' | 'put' | 'flush' | 'clearTurnCache' | 'getCacheStats'>
  & Partial<Pick<ComputationalCacheSystem, 'cacheBytes' | 'clearCache'>>;

export interface ActionPlanCacheOptions {
  /** Maximum encoded bytes for the resident requests and their input proofs. */
  maxBytes?: number;
  maxEntries?: number;
  /** Use a dedicated BCCS identity when reset should preserve other Turn Cache data. */
  turnCache?: TurnPlanStorage;
}

interface ResidentPlan {
  key: string;
  requests: readonly ActionRequest[];
  bytes: number;
}

interface PersistedPlan {
  version: 1;
  key: string;
  /** Preserve request property order through BCCS's sorted JSON envelopes. */
  requestsJson: string;
}

const REQUEST_FIELDS = new Set([
  'actorId', 'type', 'source', 'priorityTier', 'utilityScore', 'targetId', 'destination', 'goodId', 'quantity',
  'purpose', 'affordanceId', 'earliestStart', 'deadline', 'expectedDuration', 'interruptPolicy', 'dependsOn', 'parentIntentId',
]);
const encoder = new TextEncoder();

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, maxLength = 256): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function at(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Shape and range checks shared by every disposable action memo read from storage. */
export function isCachedActionRequest(value: unknown, actorId: string): value is ActionRequest {
  if (!record(value) || !Object.keys(value).every(field => REQUEST_FIELDS.has(field))) return false;
  const row = value as Partial<ActionRequest>;
  if (row.actorId !== actorId || row.type === undefined || !ACTION_TYPES.includes(row.type)
    || row.source === undefined || !ACTION_SOURCES.includes(row.source)
    || !at(row.priorityTier) || row.priorityTier < 1 || row.priorityTier > 5 || !Number.isFinite(row.utilityScore)) return false;
  if ([row.targetId, row.goodId, row.purpose, row.affordanceId, row.parentIntentId].some(id => id !== undefined && !text(id))) return false;
  if ([row.earliestStart, row.deadline, row.expectedDuration].some(time => time !== undefined && !at(time))) return false;
  if (row.earliestStart !== undefined && row.deadline !== undefined && row.deadline < row.earliestStart) return false;
  if (row.interruptPolicy !== undefined && !ACTION_INTERRUPT_POLICIES.includes(row.interruptPolicy)) return false;
  if (row.quantity !== undefined && (!at(row.quantity) || row.quantity < 1 || row.quantity > 1000)) return false;
  if (row.dependsOn !== undefined && (!Array.isArray(row.dependsOn) || row.dependsOn.length > MAX_ACTION_DEPENDENCIES
    || new Set(row.dependsOn).size !== row.dependsOn.length || !row.dependsOn.every(id => text(id)))) return false;
  const position = row.destination;
  return position === undefined || record(position) && Object.keys(position).length === 3
    && Number.isFinite(position.x) && Number.isFinite(position.y) && text(position.regionId);
}

function isPlan(value: unknown, actorId: string): value is ActionRequest[] {
  if (!Array.isArray(value) || value.length > MAX_ACTION_QUEUE) return false;
  for (const row of value) if (!isCachedActionRequest(row, actorId)) return false;
  return true;
}

/** A disposable memo of pure planning requests, outside scheduler and save state.
 * The caller supplies the exact proof of the local inputs to its planner. */
export class ActionPlanCache {
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly hot = new Map<string, ResidentPlan>();
  private residentBytes = 0;
  private mutation = 0;
  private readonly stats = {
    hits: 0, misses: 0, writes: 0, rejectedWrites: 0, evictions: 0, invalidations: 0, resets: 0, peakResidentBytes: 0,
    persistedEntries: 0, hydratedEntries: 0, hydrationMisses: 0, malformedEntries: 0, storageErrors: 0,
  };

  constructor(private readonly options: ActionPlanCacheOptions = {}) {
    this.maxBytes = options.maxBytes ?? 1024 * 1024;
    this.maxEntries = options.maxEntries ?? 4096;
    if (!at(this.maxBytes) || !at(this.maxEntries)) throw new RangeError('Invalid action plan cache limits');
  }

  get cacheBytes(): number { return this.residentBytes; }

  /** The BCCS hot/pending bytes this memo keeps alive, for the host memory budget. */
  storageResidency(): { readonly cacheBytes?: number; clearCache?(): void } | undefined {
    return this.options.turnCache;
  }

  metrics() {
    return { ...this.stats, entries: this.hot.size, residentBytes: this.residentBytes,
      ...(this.options.turnCache ? { storage: this.options.turnCache.getCacheStats() } : {}) };
  }

  /** Synchronous LRU lookup. A version mismatch retires only the actor's entry. */
  read(actorId: string, key: string): readonly ActionRequest[] | undefined {
    const entry = this.hot.get(actorId);
    if (!entry || entry.key !== key) {
      this.stats.misses++;
      if (entry) this.invalidate(actorId);
      return undefined;
    }
    this.hot.delete(actorId);
    this.hot.set(actorId, entry);
    this.stats.hits++;
    return entry.requests;
  }

  write(actorId: string, key: string, requests: readonly ActionRequest[]): boolean {
    if (!text(actorId) || !text(key, 4096) || !isPlan(requests, actorId) || !this.remember(actorId, key, requests)) {
      this.stats.rejectedWrites++;
      return false;
    }
    this.stats.writes++;
    return true;
  }

  invalidate(actorId: string): void {
    this.mutation++;
    if (this.forget(actorId)) this.stats.invalidations++;
  }

  clearCache(): void {
    this.mutation++;
    this.hot.clear();
    this.residentBytes = 0;
    this.stats.resets++;
  }

  /** Persist an existing memo outside deterministic dispatch. Use the input's logical epoch. */
  async persist(actorId: string, key: string, planningEpoch: number): Promise<boolean> {
    const backend = this.options.turnCache, entry = this.hot.get(actorId);
    if (!backend || entry?.key !== key || !at(planningEpoch)) return false;
    try {
      const value: PersistedPlan = { version: 1, key, requestsJson: JSON.stringify(entry.requests) };
      if (!await backend.put('turn', this.address(actorId, key, planningEpoch), value)) return false;
      this.stats.persistedEntries++;
      return true;
    } catch {
      this.stats.storageErrors++;
      return false;
    }
  }

  /** Optional prewarm. An intervening write or clear leaves the new hot state intact. */
  async hydrate(actorId: string, key: string, planningEpoch: number): Promise<boolean> {
    if (!this.options.turnCache || !text(actorId) || !text(key, 4096) || !at(planningEpoch)) return false;
    if (this.hot.get(actorId)?.key === key) return true;
    const mutation = this.mutation;
    try {
      const value = await this.options.turnCache.get<unknown>('turn', this.address(actorId, key, planningEpoch));
      if (mutation !== this.mutation || value === undefined) {
        this.stats.hydrationMisses++;
        return false;
      }
      if (!record(value) || value.version !== 1 || value.key !== key || !text(value.requestsJson, 16384)) {
        this.stats.malformedEntries++;
        this.stats.hydrationMisses++;
        return false;
      }
      let requests: unknown;
      try { requests = JSON.parse(value.requestsJson) as unknown; }
      catch { this.stats.malformedEntries++; this.stats.hydrationMisses++; return false; }
      if (!isPlan(requests, actorId)) {
        this.stats.malformedEntries++;
        this.stats.hydrationMisses++;
        return false;
      }
      if (!this.remember(actorId, key, requests)) { this.stats.hydrationMisses++; return false; }
      this.stats.hydratedEntries++;
      return true;
    } catch {
      this.stats.storageErrors++;
      this.stats.hydrationMisses++;
      return false;
    }
  }

  /** True only when the backend reported no storage error during this flush. */
  async flush(): Promise<boolean> {
    return this.storageCall(backend => backend.flush());
  }

  /** Clear resident plans immediately and request deletion of this BCCS Turn namespace.
   * True only when the backend reported no storage error during the removal. */
  async reset(): Promise<boolean> {
    this.clearCache();
    return this.storageCall(backend => backend.clearTurnCache());
  }

  private async storageCall(operation: (backend: TurnPlanStorage) => Promise<void>): Promise<boolean> {
    const backend = this.options.turnCache;
    if (!backend) return true;
    const before = backend.getCacheStats().storageErrors;
    try { await operation(backend); }
    catch { this.stats.storageErrors++; return false; }
    if (backend.getCacheStats().storageErrors === before) return true;
    this.stats.storageErrors++;
    return false;
  }

  private address(actorId: string, key: string, planningEpoch: number): ComputationalCacheRequest {
    const version = causalLocator(key);
    return { operationId: `action-plan:v1:${actorId}`, sourceVersion: version, logicalAt: planningEpoch,
      dependencies: [{ kind: 'derived', scope: 'action-plan-input', id: actorId, version }] };
  }

  private remember(actorId: string, key: string, requests: readonly ActionRequest[]): boolean {
    if (!this.maxBytes || !this.maxEntries) return false;
    const bytes = encoder.encode(JSON.stringify([actorId, key, requests])).byteLength;
    if (bytes > this.maxBytes) return false;
    const detached = requests.map(request => {
      const copy = { ...request };
      if (copy.destination) copy.destination = Object.freeze({ ...copy.destination });
      if (copy.dependsOn) { copy.dependsOn = [...copy.dependsOn]; Object.freeze(copy.dependsOn); }
      return Object.freeze(copy);
    });
    this.mutation++;
    this.forget(actorId);
    while ((this.residentBytes + bytes > this.maxBytes || this.hot.size >= this.maxEntries) && this.hot.size) {
      this.forget(this.hot.keys().next().value!);
      this.stats.evictions++;
    }
    this.hot.set(actorId, { key, requests: Object.freeze(detached), bytes });
    this.residentBytes += bytes;
    this.stats.peakResidentBytes = Math.max(this.stats.peakResidentBytes, this.residentBytes);
    return true;
  }

  private forget(actorId: string): boolean {
    const entry = this.hot.get(actorId);
    if (!entry) return false;
    this.hot.delete(actorId);
    this.residentBytes -= entry.bytes;
    return true;
  }
}
