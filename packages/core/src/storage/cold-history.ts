import type { Transaction, WorldState } from '../model';
import type { SaveSnapshot } from '../persistence';
import { encodeJsonBounded } from './stream';
import { CheckpointConflict, CheckpointCorruption, webSha256, type CheckpointStorage, type ContentDigest, type SegmentReference } from './types';

export interface ColdTransactionSegment extends SegmentReference { count: number; firstOrdinal: number; lastOrdinal: number }
/** Ordinals preserve original ledger order while player transactions remain immediately available. */
export interface ColdHistoryState {
  version: 1; archivedCount: number; logicalCountAtArchive: number; nextIdFloor: number; maxPageBytes: number;
  retainedOrdinals: number[]; segments: ColdTransactionSegment[];
}
/** Optional placement for cached pages outside the JS heap. Never authoritative: the store verifies every returned page
 * and reads durable storage whenever the backend misses, fails or returns different bytes.
 * Calls must be applied in the order made and settle in bounded time. `put` receives a private copy, and whatever `get`
 * returns is copied before it is verified, so a backend cannot change bytes the store has already checked.
 */
export interface ColdPageBackend {
  /** False means the page was declined (for example over the device budget); nothing is retained. */
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}
/** A backend that also decides placement. It tells its ordinary choices apart from a refusal, a lost page or bad bytes.
 * Every ColdPageBackend is one that always wants the page.
 * A page from `get` that fails verification is followed by `delete` of the same key before the next lookup, even if a clear
 * came in between: that is how a backend learns that it returned bad bytes. */
export interface PlacingPageBackend extends Omit<ColdPageBackend, 'get' | 'put'> {
  /** Asked after a disk read and before anything is evicted for the page. False: it stays on disk only and `put` is not called. */
  admit?(key: string, bytes: number): Promise<boolean>;
  /** False means the device was asked and refused. 'skipped': no device was asked, because the conditions of the admission no longer hold. */
  put(key: string, bytes: Uint8Array): Promise<boolean | 'skipped'>;
  /** 'bypass': the page is still held, but durable storage is to be read this time.
   * 'released': the backend itself no longer holds the page. Undefined is a held page that is missing without explanation. */
  get(key: string): Promise<Uint8Array | 'bypass' | 'released' | undefined>;
  /** Announces the durable read that belongs to this lookup, right before it. Every other read of the same storage (copies,
   * archive checks, reads requested before a clear) is none of the backend's business. */
  reading?(key: string): void;
}
/** `hits` + `misses` are all lookups; a bypassed, released or rejected page is also a miss, because durable storage was read. */
export interface ColdCacheStats {
  hits: number; misses: number; stored: number;
  /** The backend was asked to store a page and refused (for example over the device budget). */
  declined: number;
  /** The backend's placement did not want the page, or no device exists: nothing was asked of a device. */
  skipped: number;
  /** A held page was left where it is and durable storage read instead. */
  bypassed: number;
  /** A held page was given up by the backend: memory needed elsewhere or the end of its device. */
  released: number;
  evictions: number;
  /** Integrity only: wrong length, wrong digest, or missing without explanation. */
  rejected: number;
  backendErrors: number;
}
/** `cacheBytes` is the LRU capacity, in host memory by default or in `pageBackend` when one is given. */
export interface ColdHistoryOptions { maxPageBytes?: number; pageEntries?: number; cacheBytes?: number; pageBackend?: PlacingPageBackend }
export interface ColdArchiveOptions { keepRecent?: number; beforeAt?: number; signal?: AbortSignal }
export interface ColdArchiveResult { archivedTransactions: number; retainedTransactions: number; totalArchivedTransactions: number; logicalTransactions: number; writtenSegments: number; segmentBytes: number }
export interface ColdArchivePlan extends ColdArchiveResult { readonly epoch: Readonly<{ time: number; revision: number; nextId: number }> }
export interface ColdTransactionPage { offset: number; total: number; nextOffset?: number; transactions: Transaction[] }
type ColdWorld = WorldState & { coldHistory?: ColdHistoryState };
interface ColdRecord { ordinal: number; transaction: Transaction }
interface ColdPage { format: 'blackwater-cold-transactions'; version: 1; records: ColdRecord[] }
interface Prepared { world: ColdWorld; original: Transaction[]; length: number; oldState: ColdHistoryState | undefined; transactions: Transaction[]; nextState: ColdHistoryState | undefined }
const preparedPlans = new WeakMap<ColdArchivePlan, Prepared>();
const hashPattern = /^[a-f0-9]{64}$/;
const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function need(value: unknown, message: string): asserts value { if (!value) throw new CheckpointCorruption(message); }
function ordinalAt(world: ColdWorld, index: number): number {
  const state = world.coldHistory;
  return !state ? index : index < state.retainedOrdinals.length ? state.retainedOrdinals[index]! : state.logicalCountAtArchive + index - state.retainedOrdinals.length;
}
export function logicalTransactionCount(world: ColdWorld): number { return (world.coldHistory?.archivedCount ?? 0) + world.transactions.length; }
export function assertColdHistoryIntegrity(world: ColdWorld): void {
  const state = world.coldHistory; if (!state) return;
  need(state.version === 1 && nonnegative(state.archivedCount) && nonnegative(state.logicalCountAtArchive), 'Invalid cold history version/count');
  need(Number.isSafeInteger(state.maxPageBytes) && state.maxPageBytes >= 1024 && state.maxPageBytes <= 64 * 1024 * 1024, 'Invalid cold history page budget');
  need(nonnegative(state.nextIdFloor) && world.nextId >= state.nextIdFloor, 'Cold ledger identifier high-water mark moved backwards');
  need(Array.isArray(state.retainedOrdinals) && Array.isArray(state.segments), 'Missing cold history index');
  need(state.logicalCountAtArchive === state.archivedCount + state.retainedOrdinals.length && world.transactions.length >= state.retainedOrdinals.length, 'Cold history logical count differs from retained ledger');
  let previous = -1;
  for (const ordinal of state.retainedOrdinals) { need(nonnegative(ordinal) && ordinal > previous && ordinal < state.logicalCountAtArchive, 'Invalid retained transaction ordinal'); previous = ordinal; }
  let count = 0;
  for (const segment of state.segments) {
    need(segment && hashPattern.test(segment.hash) && nonnegative(segment.bytes) && segment.bytes > 0 && segment.bytes <= state.maxPageBytes && nonnegative(segment.count) && segment.count > 0
      && nonnegative(segment.firstOrdinal) && nonnegative(segment.lastOrdinal) && segment.firstOrdinal <= segment.lastOrdinal && segment.lastOrdinal < state.logicalCountAtArchive, 'Invalid cold transaction segment');
    count += segment.count;
  }
  need(count === state.archivedCount, 'Cold history segment count mismatch');
}
/** Only a successfully persisted plan from this module can be applied. Representation changes emit no gameplay event. */
export function applyColdArchivePlan(world: ColdWorld, plan: ColdArchivePlan): ColdArchiveResult {
  const prepared = preparedPlans.get(plan);
  if (!prepared || prepared.world !== world || prepared.original !== world.transactions || prepared.length !== world.transactions.length
    || prepared.oldState !== world.coldHistory || world.time !== plan.epoch.time || world.revision !== plan.epoch.revision || world.nextId !== plan.epoch.nextId) throw new CheckpointConflict('Cold history plan is stale, already applied, or not prepared by its store');
  if (plan.archivedTransactions) { world.transactions = prepared.transactions; world.coldHistory = prepared.nextState; }
  preparedPlans.delete(plan);
  return { archivedTransactions: plan.archivedTransactions, retainedTransactions: plan.retainedTransactions, totalArchivedTransactions: plan.totalArchivedTransactions,
    logicalTransactions: plan.logicalTransactions, writtenSegments: plan.writtenSegments, segmentBytes: plan.segmentBytes };
}

/** Immutable cold ledger pages outside the operational heap. No balances, IDs or receipts are discarded. */
export class ColdHistoryStore {
  readonly maxPageBytes: number; readonly pageEntries: number; readonly cacheLimitBytes: number;
  private readonly cache = new Map<string, Uint8Array>(); private cachedBytes = 0;
  private readonly backend: PlacingPageBackend | undefined;
  /** LRU order and sizes of backend pages only; no page bytes are held here. */
  private readonly offloaded = new Map<string, number>(); private offloadedTotal = 0; private generation = 0;
  /** Counts `clearCache` calls: a read requested before the latest one must not repopulate the cache. */
  private clears = 0;
  /** Settles when the last queued backend read does. It is deliberately void so that no page stays reachable. */
  private turn: Promise<void> = Promise.resolve();
  readonly cacheStats: ColdCacheStats = { hits: 0, misses: 0, stored: 0, declined: 0, skipped: 0, bypassed: 0, released: 0, evictions: 0, rejected: 0, backendErrors: 0 };
  constructor(readonly storage: CheckpointStorage, private readonly digest: ContentDigest = webSha256, options: ColdHistoryOptions = {}) {
    this.maxPageBytes = options.maxPageBytes ?? 262144; this.pageEntries = options.pageEntries ?? 256; this.cacheLimitBytes = options.cacheBytes ?? 0;
    if (!Number.isSafeInteger(this.maxPageBytes) || this.maxPageBytes < 1024 || this.maxPageBytes > 64 * 1024 * 1024) throw new RangeError('Invalid cold history page budget');
    if (!Number.isSafeInteger(this.pageEntries) || this.pageEntries < 1 || this.pageEntries > 100000) throw new RangeError('Invalid cold history entry budget');
    if (!nonnegative(this.cacheLimitBytes)) throw new RangeError('Invalid cold history cache budget');
    this.backend = options.pageBackend;
  }
  /** Host-resident page cache bytes; zero when pages are placed in a backend. */
  get cacheBytes(): number { return this.cachedBytes; }
  get offloadedCacheBytes(): number { return this.offloadedTotal; }
  /** Drops every cached page. Reads already queued or in flight still return verified bytes but cache nothing. */
  clearCache(): void {
    this.clears++; this.cache.clear(); this.cachedBytes = 0;
    if (this.backend && this.cacheLimitBytes) this.resetOffloaded();
  }
  async prepare(world: ColdWorld, options: ColdArchiveOptions = {}): Promise<ColdArchivePlan> {
    const keepRecent = options.keepRecent ?? 512, beforeAt = options.beforeAt ?? world.time;
    if (!nonnegative(keepRecent) || !nonnegative(beforeAt)) throw new RangeError('Invalid cold history archive cutoff');
    await this.validate(world);
    const original = world.transactions, length = original.length, oldState = world.coldHistory;
    const epoch = Object.freeze({ time: world.time, revision: world.revision, nextId: world.nextId });
    const unchanged = () => {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Cold archive aborted');
      if (world.time !== epoch.time || world.revision !== epoch.revision || world.nextId !== epoch.nextId || world.transactions !== original || original.length !== length || world.coldHistory !== oldState) throw new CheckpointConflict('World changed while preparing cold history');
    };
    unchanged();
    const retained: Transaction[] = [], retainedOrdinals: number[] = [], segments = [...(oldState?.segments ?? [])];
    let page: ColdRecord[] = [], archived = 0, writtenSegments = 0, segmentBytes = 0;
    const emptyBytes = encodeJsonBounded({ format: 'blackwater-cold-transactions', version: 1, records: [] }, this.maxPageBytes).length;
    let bytes = emptyBytes;
    const flush = async () => {
      if (!page.length) return; unchanged();
      const data = encodeJsonBounded({ format: 'blackwater-cold-transactions', version: 1, records: page }, this.maxPageBytes), hash = await this.digest(data);
      need(hashPattern.test(hash), 'Invalid cold history digest'); unchanged();
      if (await this.storage.put(`blobs/${hash}`, data)) writtenSegments++;
      // Confirm the immutable payload before permitting the resolver to release operational records.
      const stored = await this.storage.read(`blobs/${hash}`, this.maxPageBytes);
      need(stored && stored.byteLength === data.byteLength && await this.digest(stored) === hash, 'Cold history write was not recoverable'); unchanged();
      segments.push({ hash, bytes: data.byteLength, count: page.length, firstOrdinal: page[0]!.ordinal, lastOrdinal: page.at(-1)!.ordinal });
      segmentBytes += data.byteLength; page = []; bytes = emptyBytes;
    };
    for (let index = 0; index < length; index++) {
      const transaction = original[index]!, ordinal = ordinalAt(world, index);
      const protectedPlayer = transaction.from === world.player.accountId || transaction.to === world.player.accountId;
      if (index >= length - keepRecent || transaction.at > beforeAt || protectedPlayer) { retained.push(transaction); retainedOrdinals.push(ordinal); continue; }
      const record = { ordinal, transaction }, recordBytes = encodeJsonBounded(record, this.maxPageBytes).byteLength;
      if (page.length && (page.length >= this.pageEntries || bytes + recordBytes + 1 > this.maxPageBytes)) await flush();
      if (bytes + recordBytes > this.maxPageBytes) throw new RangeError('Single transaction exceeds cold history page budget');
      page.push(record); bytes += recordBytes + (page.length > 1 ? 1 : 0); archived++;
    }
    await flush(); unchanged();
    const nextState: ColdHistoryState | undefined = archived ? { version: 1, archivedCount: (oldState?.archivedCount ?? 0) + archived,
      logicalCountAtArchive: logicalTransactionCount(world), nextIdFloor: world.nextId, maxPageBytes: Math.max(oldState?.maxPageBytes ?? 0, this.maxPageBytes), retainedOrdinals, segments } : oldState;
    const plan: ColdArchivePlan = Object.freeze({ epoch, archivedTransactions: archived, retainedTransactions: retained.length, totalArchivedTransactions: nextState?.archivedCount ?? 0,
      logicalTransactions: logicalTransactionCount(world), writtenSegments, segmentBytes });
    preparedPlans.set(plan, { world, original, length, oldState, transactions: retained, nextState }); return plan;
  }
  /** Validate all external contents once before enabling a restored runtime; pages do not stay parsed in RAM. */
  async validate(world: ColdWorld): Promise<void> { return this.validateAtGeneration(world, this.clears); }
  private async validateAtGeneration(world: ColdWorld, clears: number): Promise<void> {
    assertColdHistoryIntegrity(world);
    const count = logicalTransactionCount(world), seenOrdinals = new Set<number>(), seenIds = new Set<string>();
    const accept = (ordinal: number, transaction: Transaction, knownHot = false) => {
      need(nonnegative(ordinal) && ordinal < count && !seenOrdinals.has(ordinal), 'Duplicate/out-of-range cold transaction ordinal'); seenOrdinals.add(ordinal);
      this.transaction(transaction, world, knownHot);
      need(!seenIds.has(transaction.id), 'Duplicate cold/hot transaction ID'); seenIds.add(transaction.id);
    };
    for (const segment of world.coldHistory?.segments ?? []) for (const record of await this.records(segment, clears)) accept(record.ordinal, record.transaction);
    // Hot entries are already members of the live ledger: searching it again per player entry is quadratic.
    for (let index = 0; index < world.transactions.length; index++) accept(ordinalAt(world, index), world.transactions[index]!, true);
    need(seenOrdinals.size === count, 'Cold history has an ordinal gap');
  }
  /** Offset addresses the complete original ledger, not only its operational tail. */
  async page(world: ColdWorld, options: { offset?: number; limit?: number } = {}): Promise<ColdTransactionPage> {
    const clears = this.clears;
    const offset = options.offset ?? 0, limit = options.limit ?? 100;
    if (!nonnegative(offset) || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Invalid cold ledger page window');
    const view: ColdWorld = { ...world, transactions: world.transactions.slice() }; assertColdHistoryIntegrity(view);
    const total = logicalTransactionCount(view), end = Math.min(total, offset + limit), selected = new Map<number, Transaction>();
    for (const segment of view.coldHistory?.segments ?? []) if (segment.lastOrdinal >= offset && segment.firstOrdinal < end)
      for (const record of await this.records(segment, clears)) if (record.ordinal >= offset && record.ordinal < end) { need(!selected.has(record.ordinal), 'Overlapping cold ledger pages'); selected.set(record.ordinal, record.transaction); }
    for (let index = 0; index < view.transactions.length; index++) { const ordinal = ordinalAt(view, index); if (ordinal >= offset && ordinal < end) { need(!selected.has(ordinal), 'Overlapping hot/cold ledger'); selected.set(ordinal, structuredClone(view.transactions[index]!)); } }
    const transactions: Transaction[] = [];
    for (let at = offset; at < end; at++) { const transaction = selected.get(at); need(transaction, 'Cold ledger page has a missing ordinal'); transactions.push(transaction); }
    return { offset, total, ...(end < total ? { nextOffset: end } : {}), transactions };
  }
  /** Iterate the canonical ledger without materializing it or copying its hot tail.
   * Only metadata is indexed. At most one decoded storage page and a bounded
   * ordinal window are retained, including after repeated archive passes whose
   * page ranges overlap. The caller must keep the world at an I/O boundary.
   */
  async *streamTransactions(world: ColdWorld, options: { signal?: AbortSignal; windowEntries?: number } = {}): AsyncGenerator<Transaction> {
    const clears = this.clears;
    const windowEntries = options.windowEntries ?? Math.min(this.pageEntries, 1000);
    if (!Number.isSafeInteger(windowEntries) || windowEntries < 1 || windowEntries > 1000) throw new RangeError('Invalid cold ledger stream window');
    assertColdHistoryIntegrity(world);
    const original = world.transactions, length = original.length, state = world.coldHistory;
    const epoch = { time: world.time, revision: world.revision, nextId: world.nextId };
    const unchanged = () => {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Cold ledger stream aborted');
      if (world.transactions !== original || original.length !== length || world.coldHistory !== state || world.time !== epoch.time || world.revision !== epoch.revision || world.nextId !== epoch.nextId)
        throw new CheckpointConflict('World changed during a cold ledger stream');
    };
    const segments = [...(state?.segments ?? [])].sort((a, b) => a.firstOrdinal - b.firstOrdinal || a.lastOrdinal - b.lastOrdinal);
    let nextSegment = 0, hotIndex = 0;
    const active: ColdTransactionSegment[] = [], total = logicalTransactionCount(world);
    unchanged();
    for (let offset = 0; offset < total; offset += windowEntries) {
      const end = Math.min(total, offset + windowEntries), selected = new Map<number, Transaction>();
      for (let at = active.length - 1; at >= 0; at--) if (active[at]!.lastOrdinal < offset) active.splice(at, 1);
      while (nextSegment < segments.length && segments[nextSegment]!.firstOrdinal < end) active.push(segments[nextSegment++]!);
      for (const segment of active) {
        unchanged(); const records = await this.records(segment, clears); unchanged();
        for (const record of records) if (record.ordinal >= offset && record.ordinal < end) {
          need(!selected.has(record.ordinal), 'Overlapping cold ledger stream pages'); this.transaction(record.transaction, world);
          selected.set(record.ordinal, record.transaction);
        }
      }
      while (hotIndex < length && ordinalAt(world, hotIndex) < end) {
        const ordinal = ordinalAt(world, hotIndex), transaction = original[hotIndex++]!;
        need(ordinal >= offset && !selected.has(ordinal), 'Overlapping hot/cold ledger stream'); this.transaction(transaction, world, true);
        selected.set(ordinal, transaction);
      }
      for (let ordinal = offset; ordinal < end; ordinal++) {
        unchanged(); const transaction = selected.get(ordinal); need(transaction, 'Cold ledger stream has a missing ordinal');
        // No caller receives a mutable reference owned by the live world.
        yield { ...transaction };
      }
      unchanged();
    }
  }
  /** A portable detached JSON save deliberately restores all ledger data, leaving the active world cold. */
  async hydrateSnapshot(snapshot: SaveSnapshot): Promise<SaveSnapshot> {
    const clears = this.clears;
    const copy = structuredClone(snapshot), world: ColdWorld = copy.world;
    await this.validateAtGeneration(world, clears);
    if (!world.coldHistory) return copy;
    const transactions = new Array<Transaction>(logicalTransactionCount(world));
    for (const segment of world.coldHistory.segments) for (const record of await this.records(segment, clears)) transactions[record.ordinal] = record.transaction;
    for (let index = 0; index < world.transactions.length; index++) transactions[ordinalAt(world, index)] = world.transactions[index]!;
    world.transactions = transactions; delete world.coldHistory; return copy;
  }
  /** Run before publishing a checkpoint or journal. Every dependency is read from durable storage, never from a cache,
   * even when the target is the source; another adapter then receives it and is read back.
   */
  async copyTo(world: ColdWorld, target: CheckpointStorage): Promise<void> {
    for (const segment of world.coldHistory?.segments ?? []) {
      const bytes = await this.durableBytes(segment); if (target === this.storage) continue;
      await target.put(`blobs/${segment.hash}`, new Uint8Array(bytes));
      const written = await target.read(`blobs/${segment.hash}`, this.maxPageBytes);
      need(written && written.byteLength === segment.bytes && await this.digest(written) === segment.hash, 'Copied cold history dependency is not recoverable');
    }
  }
  private transaction(value: Transaction, world: ColdWorld, knownHot = false): void {
    need(value && typeof value.id === 'string' && !!value.id && nonnegative(value.at) && Object.hasOwn(world.accounts, value.from) && Object.hasOwn(world.accounts, value.to)
      && Number.isSafeInteger(value.amountCents) && value.amountCents > 0 && typeof value.reason === 'string', 'Invalid archived financial transaction');
    need(knownHot || value.from !== world.player.accountId && value.to !== world.player.accountId || world.transactions.some(t => t.id === value.id), 'Player challenge transaction was incorrectly moved to cold storage');
  }
  private async records(segment: ColdTransactionSegment, clears: number): Promise<ColdRecord[]> {
    let page: ColdPage;
    try { page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await this.bytes(segment, clears))) as ColdPage; }
    catch (error) { if (error instanceof CheckpointCorruption) throw error; throw new CheckpointCorruption('Invalid cold history JSON'); }
    need(page?.format === 'blackwater-cold-transactions' && page.version === 1 && Array.isArray(page.records) && page.records.length === segment.count, 'Cold history page schema/count mismatch');
    let previous = -1;
    for (const record of page.records) { need(record && nonnegative(record.ordinal) && record.ordinal > previous, 'Cold page ordinals are not strictly ordered'); previous = record.ordinal; }
    need(page.records[0]?.ordinal === segment.firstOrdinal && page.records.at(-1)?.ordinal === segment.lastOrdinal, 'Cold history page ordinal range mismatch'); return page.records;
  }
  private async bytes(segment: SegmentReference, clears: number): Promise<Uint8Array> {
    need(hashPattern.test(segment.hash) && nonnegative(segment.bytes) && segment.bytes > 0 && segment.bytes <= this.maxPageBytes, 'Cold page exceeds configured read budget');
    if (clears !== this.clears) return this.durableBytes(segment);
    if (this.backend && this.cacheLimitBytes) {
      // One lookup at a time keeps the index and the backend's contents in step.
      const result = this.turn.then(() => this.offloadedBytes(segment, clears));
      this.turn = result.then(() => undefined, () => undefined);
      return result;
    }
    let bytes = this.cache.get(segment.hash);
    if (bytes) { this.cacheStats.hits++; this.cache.delete(segment.hash); this.cache.set(segment.hash, bytes); }
    else {
      this.cacheStats.misses++;
      bytes = await this.durableBytes(segment);
      if (bytes.byteLength <= this.cacheLimitBytes && clears === this.clears) {
        // Another read can populate this hash while storage/digest awaits yield.
        const existing = this.cache.get(segment.hash);
        if (existing) { this.cache.delete(segment.hash); this.cache.set(segment.hash, existing); bytes = existing; }
        else {
          while (this.cachedBytes + bytes.byteLength > this.cacheLimitBytes) { const key = this.cache.keys().next().value!; this.cachedBytes -= this.cache.get(key)!.byteLength; this.cache.delete(key); this.cacheStats.evictions++; }
          this.cache.set(segment.hash, bytes); this.cachedBytes += bytes.byteLength; this.cacheStats.stored++;
        }
      }
    }
    need(bytes.byteLength === segment.bytes, 'Cold history cached page length differs'); return bytes;
  }
  private async durableBytes(segment: SegmentReference): Promise<Uint8Array> {
    need(hashPattern.test(segment.hash) && nonnegative(segment.bytes) && segment.bytes > 0 && segment.bytes <= this.maxPageBytes, 'Cold page exceeds configured read budget');
    const bytes = await this.storage.read(`blobs/${segment.hash}`, this.maxPageBytes);
    need(bytes && bytes.byteLength === segment.bytes && await this.digest(bytes) === segment.hash, 'Missing or corrupt cold history page');
    return bytes;
  }
  private async offloadedBytes(segment: SegmentReference, clears: number): Promise<Uint8Array> {
    if (clears !== this.clears) return this.durableBytes(segment);
    const backend = this.backend!, key = segment.hash;
    let generation = this.generation;
    const size = this.offloaded.get(key);
    let bypassed = false;
    if (size !== undefined) {
      const touch = () => { if (generation === this.generation) { this.offloaded.delete(key); this.offloaded.set(key, size); } };
      try {
        const held = await backend.get(key);
        if (held === 'bypass') { this.cacheStats.bypassed++; bypassed = true; touch(); }
        else if (held === 'released') { this.cacheStats.released++; if (generation === this.generation) this.forget(key); }
        else {
          // A real copy (Buffer.slice is only a view): the backend keeps no handle on what gets verified and returned.
          const cached = held && held.byteLength === segment.bytes ? new Uint8Array(held) : undefined;
          if (cached && await this.digest(cached) === key) { touch(); this.cacheStats.hits++; return cached; }
          this.cacheStats.rejected++;
          if (generation === this.generation) this.forget(key);
          // Not only while the index still knows the page: after a clear the backend must hear of the bad bytes too. Lookups
          // run one at a time, so no newer copy can have been stored since.
          await backend.delete(key);
        }
      } catch { this.failed(); generation = this.generation; }
    }
    this.cacheStats.misses++;
    try { backend.reading?.(key); } catch { /* serves a measurement only, so it must not cost the durable read */ }
    const bytes = await this.durableBytes(segment);
    const stale = () => generation !== this.generation || clears !== this.clears;
    // A bypassed page is still held, so there is nothing to store.
    if (bypassed || bytes.byteLength > this.cacheLimitBytes || stale()) return bytes;
    try {
      // Placement comes first: a page that stays on disk must not push out one that is held.
      if (backend.admit && !await backend.admit(key, bytes.byteLength)) { this.cacheStats.skipped++; return bytes; }
      while (this.offloadedTotal + bytes.byteLength > this.cacheLimitBytes) {
        const oldest = this.offloaded.keys().next().value!; this.forget(oldest); this.cacheStats.evictions++; await backend.delete(oldest);
      }
      if (stale()) return bytes;
      const placed = await backend.put(key, new Uint8Array(bytes));
      if (placed === 'skipped') this.cacheStats.skipped++;
      else if (!placed) this.cacheStats.declined++;
      // A clear issued while the put was pending is applied after it by the ordered backend.
      else if (!stale()) { this.offloaded.set(key, bytes.byteLength); this.offloadedTotal += bytes.byteLength; this.cacheStats.stored++; }
    } catch { this.failed(); }
    return bytes;
  }
  private forget(key: string): void { this.offloadedTotal -= this.offloaded.get(key) ?? 0; this.offloaded.delete(key); }
  /** A timeout, reset or lost device invalidates everything the backend was holding. */
  private failed(): void { this.cacheStats.backendErrors++; this.resetOffloaded(); }
  private resetOffloaded(): void {
    this.offloaded.clear(); this.offloadedTotal = 0; this.generation++;
    try { void this.backend!.clear().catch(() => undefined); } catch { /* unavailable backend: durable storage remains */ }
  }
}
