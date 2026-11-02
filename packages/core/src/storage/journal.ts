import { validateSave, type SaveSnapshot } from '../persistence';
import { CheckpointStore } from './checkpoint';
import { encodeJsonBounded, jsonByteLength } from './stream';
import { CheckpointConflict, CheckpointCorruption, type CheckpointManifest, type CheckpointStorage, type ContentDigest, type SegmentReference } from './types';

export interface JournalOptions { checkpointEvery?: number; maxRecordBytes?: number; receiptEntries?: number }
export interface JournalWriteOptions { expectedHead?: string | null; signal?: AbortSignal }
export interface JournalCommitResult {
  headId: string; sequence: number; headSequence: number; stateId: string;
  recordId: string | null; duplicate: boolean; checkpointed: boolean; patches: number;
}
export interface JournalInspection {
  headId: string; sequence: number; baseSequence: number; replayRecords: number;
  stateId: string; baseCommitId: string; epoch: { time: number; revision: number };
}
interface Receipt { transactionId: string; sequence: number; stateId: string }
type ReceiptTree = { kind: 'bucket'; ref: SegmentReference } | { kind: 'branch'; children: Record<string, ReceiptTree> };
interface JournalHead {
  format: 'blackwater-journal-head'; version: 1; slot: string; seed: string;
  sequence: number; baseSequence: number; baseCommitId: string; stateId: string;
  tail: string | null; receipts: ReceiptTree | null; epoch: { time: number; revision: number };
  segmentEntries: number; maxSegmentBytes: number;
}
interface TreePatch { path: (string | number)[]; value: unknown }
interface JournalRecord {
  format: 'blackwater-state-delta'; version: 1; sequence: number; transactionId: string;
  previous: string | null; baseSequence: number; beforeStateId: string; afterStateId: string;
  epoch: { time: number; revision: number }; patches: TreePatch[];
}
const hashPattern = /^[a-f0-9]{64}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function corruption(condition: unknown, message: string): asserts condition { if (!condition) throw new CheckpointCorruption(message); }
function hash(value: unknown): asserts value is string { corruption(typeof value === 'string' && hashPattern.test(value), 'Invalid journal content hash'); }
function epoch(value: unknown): asserts value is { time: number; revision: number } {
  corruption(record(value) && integer(value.time) && integer(value.revision), 'Invalid journal epoch');
}
function transactionId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.length || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw new TypeError('Invalid journal transaction ID');
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!record(a) || !record(b)) return false;
  const keys = Object.keys(a), other = Object.keys(b);
  return keys.length === other.length && keys.every((key, i) => key === other[i] && same(a[key], b[key]));
}

/** Deltas describe confirmed canonical state at a durable batch boundary, never informational bus events.
 * The Merkle tree is metadata, not another WorldState. Pages are immutable and loaded only at recovery.
 * Appending still traverses the live snapshot to identify changed pages; this is not per-command WAL.
 */
export class JournalStore {
  readonly checkpointEvery: number;
  readonly maxRecordBytes: number;
  readonly receiptEntries: number;
  private readonly digest: ContentDigest;
  constructor(readonly checkpoints: CheckpointStore, digest?: ContentDigest, options: JournalOptions = {}) {
    this.digest = digest ?? checkpoints.contentDigest;
    this.checkpointEvery = options.checkpointEvery ?? 64;
    this.maxRecordBytes = options.maxRecordBytes ?? checkpoints.maxManifestBytes;
    this.receiptEntries = options.receiptEntries ?? 128;
    if (!Number.isSafeInteger(this.checkpointEvery) || this.checkpointEvery < 1 || this.checkpointEvery > 1_000_000) throw new RangeError('Invalid journal checkpoint interval');
    if (!Number.isSafeInteger(this.maxRecordBytes) || this.maxRecordBytes < 1024 || this.maxRecordBytes > 64 * 1024 * 1024) throw new RangeError('Invalid journal record budget');
    if (!Number.isSafeInteger(this.receiptEntries) || this.receiptEntries < 1 || this.receiptEntries > 100000) throw new RangeError('Invalid journal receipt budget');
  }
  private get storage(): CheckpointStorage { return this.checkpoints.storage; }

  async initialize(slot: string, snapshot: SaveSnapshot, options: JournalWriteOptions = {}): Promise<JournalCommitResult> {
    const pointer = await this.pointer(slot), previous = await this.storage.active(pointer);
    if (previous !== undefined) throw new CheckpointConflict('Journal already initialized');
    this.expected(previous, options);
    const alive = this.guard(snapshot, options), stateId = await this.stage(snapshot, options.signal); alive();
    const head: JournalHead = { format: 'blackwater-journal-head', version: 1, slot, seed: snapshot.world.seed,
      sequence: 0, baseSequence: 0, baseCommitId: stateId, stateId, tail: null, receipts: null,
      epoch: { time: snapshot.world.time, revision: snapshot.world.revision }, segmentEntries: this.checkpoints.segmentEntries, maxSegmentBytes: this.checkpoints.maxSegmentBytes };
    const headId = await this.put(head); alive();
    if (!await this.storage.commit(pointer, undefined, headId)) throw new CheckpointConflict();
    return { headId, sequence: 0, headSequence: 0, stateId, recordId: null, duplicate: false, checkpointed: true, patches: 0 };
  }

  async append(slot: string, id: string, snapshot: SaveSnapshot, options: JournalWriteOptions = {}): Promise<JournalCommitResult> {
    transactionId(id);
    const current = await this.head(slot); if (!current) throw new Error('Journal is not initialized');
    const { head, headId, pointer } = current;
    if (snapshot.world.seed !== head.seed) throw new CheckpointConflict('Journal/world seeds differ');
    if (head.segmentEntries !== this.checkpoints.segmentEntries || head.maxSegmentBytes !== this.checkpoints.maxSegmentBytes) throw new CheckpointConflict('Journal packing configuration changed');
    const alive = this.guard(snapshot, options), stateId = await this.stage(snapshot, options.signal); alive();
    const receiptHash = await this.idHash(id), old = await this.receipt(head.receipts, id, receiptHash);
    if (old) return this.duplicate(old, stateId, headId, head.sequence);
    this.expected(headId, options);
    if (snapshot.world.time < head.epoch.time || snapshot.world.revision < head.epoch.revision) throw new CheckpointConflict('Cannot rewind an existing journal');
    const before = await this.reconstruct(head), after = await this.checkpoints.manifest(stateId); alive();
    const patches = this.diff(before.root, after.root);
    const sequence = head.sequence + 1;
    if (!Number.isSafeInteger(sequence)) throw new RangeError('Journal sequence exhausted');
    const delta: JournalRecord = { format: 'blackwater-state-delta', version: 1, sequence, transactionId: id,
      previous: head.tail, baseSequence: head.baseSequence, beforeStateId: head.stateId, afterStateId: stateId,
      epoch: { ...after.epoch }, patches };
    const recordId = await this.put(delta), receipts = await this.insertReceipt(head.receipts, { transactionId: id, sequence, stateId }, receiptHash, 0);
    const checkpointed = sequence - head.baseSequence >= this.checkpointEvery;
    const next: JournalHead = { ...head, sequence, stateId, tail: checkpointed ? null : recordId, receipts, epoch: { ...after.epoch },
      baseSequence: checkpointed ? sequence : head.baseSequence, baseCommitId: checkpointed ? stateId : head.baseCommitId };
    const nextId = await this.put(next); alive();
    if (!await this.storage.commit(pointer, headId, nextId)) {
      const latest = await this.head(slot);
      const duplicate = latest && await this.receipt(latest.head.receipts, id, receiptHash);
      if (duplicate && latest) return this.duplicate(duplicate, stateId, latest.headId, latest.head.sequence);
      throw new CheckpointConflict();
    }
    return { headId: nextId, sequence, headSequence: sequence, stateId, recordId, duplicate: false, checkpointed, patches: patches.length };
  }

  async load(slot: string): Promise<SaveSnapshot | undefined> {
    const selected = await this.head(slot); if (!selected) return undefined;
    const manifest = await this.reconstruct(selected.head), bytes = encodeJsonBounded(manifest, this.checkpoints.maxManifestBytes);
    // Rebuilding a missing derived manifest proves recovery actually uses deltas, not a hidden latest save.
    await this.storage.put(`manifests/${selected.head.stateId}`, bytes);
    const snapshot = await this.checkpoints.load(slot, selected.head.stateId);
    corruption(snapshot && snapshot.world.seed === selected.head.seed, 'Recovered journal/world seeds differ');
    validateSave(snapshot); return snapshot;
  }

  /** Consolidates the active replay chain; the exact, paged transaction receipt index survives.
   * Immutable old blobs remain recoverable until an explicit future garbage collector removes them.
   */
  async consolidate(slot: string, options: JournalWriteOptions = {}): Promise<JournalInspection> {
    const selected = await this.head(slot); if (!selected) throw new Error('Journal is not initialized');
    this.expected(selected.headId, options); this.signal(options.signal);
    const manifest = await this.reconstruct(selected.head);
    await this.verifyPages(manifest.root); this.signal(options.signal);
    const bytes = encodeJsonBounded(manifest, this.checkpoints.maxManifestBytes);
    await this.storage.put(`manifests/${selected.head.stateId}`, bytes);
    const next: JournalHead = { ...selected.head, baseCommitId: selected.head.stateId, baseSequence: selected.head.sequence, tail: null };
    const headId = await this.put(next); this.signal(options.signal);
    if (!await this.storage.commit(selected.pointer, selected.headId, headId)) throw new CheckpointConflict();
    return this.inspection(next, headId);
  }

  async inspect(slot: string): Promise<JournalInspection | undefined> {
    const selected = await this.head(slot); return selected && this.inspection(selected.head, selected.headId);
  }
  private inspection(head: JournalHead, headId: string): JournalInspection {
    return { headId, sequence: head.sequence, baseSequence: head.baseSequence, replayRecords: head.sequence - head.baseSequence,
      stateId: head.stateId, baseCommitId: head.baseCommitId, epoch: { ...head.epoch } };
  }
  private async stage(snapshot: SaveSnapshot, signal?: AbortSignal): Promise<string> {
    // The page packer publishes no checkpoint slot. The journal pointer is the sole durable commit boundary.
    const storage: CheckpointStorage = { read: (...args) => this.storage.read(...args), put: (...args) => this.storage.put(...args),
      async active() { return undefined; }, async commit(_slot, expected) { return expected === undefined; } };
    const staging = new CheckpointStore(storage, this.digest, { segmentEntries: this.checkpoints.segmentEntries,
      maxSegmentBytes: this.checkpoints.maxSegmentBytes, maxManifestBytes: this.checkpoints.maxManifestBytes, cacheBytes: 0 });
    return (await staging.save('journal-stage', snapshot, { expectedCommit: null, signal })).commitId;
  }
  private guard(snapshot: SaveSnapshot, options: JournalWriteOptions): () => void {
    validateSave(snapshot); const at = snapshot.world.time, revision = snapshot.world.revision;
    return () => { this.signal(options.signal); if (snapshot.world.time !== at || snapshot.world.revision !== revision) throw new CheckpointConflict('World advanced during journal commit'); };
  }
  private signal(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new Error('Journal operation aborted'); }
  private expected(current: string | undefined, options: JournalWriteOptions): void {
    if (Object.hasOwn(options, 'expectedHead') && current !== (options.expectedHead ?? undefined)) throw new CheckpointConflict('Journal head changed');
  }
  private async pointer(slot: string): Promise<string> {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slot)) throw new Error('Invalid journal slot');
    return `j_${await this.idHash(slot)}`;
  }
  private async idHash(id: string): Promise<string> { const result = await this.digest(encodeJsonBounded(id, 2048)); hash(result); return result; }
  private async put(value: unknown, limit = this.maxRecordBytes): Promise<string> {
    const bytes = encodeJsonBounded(value, limit), id = await this.digest(bytes); hash(id); await this.storage.put(`blobs/${id}`, bytes); return id;
  }
  private async read(id: string, maxBytes = this.maxRecordBytes, expectedBytes?: number): Promise<unknown> {
    hash(id); const bytes = await this.storage.read(`blobs/${id}`, maxBytes);
    corruption(bytes && bytes.byteLength <= maxBytes && (expectedBytes === undefined || bytes.byteLength === expectedBytes) && await this.digest(bytes) === id, 'Missing or corrupt journal record');
    try { return JSON.parse(decoder.decode(bytes)) as unknown; } catch { throw new CheckpointCorruption('Invalid journal JSON'); }
  }
  private async head(slot: string): Promise<{ pointer: string; headId: string; head: JournalHead } | undefined> {
    const pointer = await this.pointer(slot), headId = await this.storage.active(pointer); if (!headId) return undefined;
    const head = await this.read(headId);
    corruption(record(head) && head.format === 'blackwater-journal-head' && head.version === 1 && head.slot === slot && typeof head.seed === 'string', 'Invalid journal head');
    corruption(integer(head.sequence) && integer(head.baseSequence) && head.baseSequence <= head.sequence, 'Invalid journal sequence');
    hash(head.baseCommitId); hash(head.stateId); epoch(head.epoch);
    corruption(head.tail === null ? head.baseSequence === head.sequence : head.baseSequence < head.sequence, 'Invalid journal tail');
    if (head.tail !== null) hash(head.tail);
    corruption(head.sequence === 0 ? head.receipts === null : head.receipts !== null, 'Journal receipt index is missing');
    corruption(integer(head.segmentEntries) && head.segmentEntries > 0 && integer(head.maxSegmentBytes) && head.maxSegmentBytes >= 1024, 'Invalid journal layout');
    this.validateReceipts(head.receipts, 0);
    return { pointer, headId, head: head as unknown as JournalHead };
  }
  private async reconstruct(head: JournalHead): Promise<CheckpointManifest> {
    let result = await this.checkpoints.manifest(head.baseCommitId), cursor = head.tail, expected = head.sequence, afterId = head.stateId;
    const chain: JournalRecord[] = [];
    while (cursor !== null) {
      const value = await this.read(cursor);
      corruption(record(value) && value.format === 'blackwater-state-delta' && value.version === 1 && value.sequence === expected && value.baseSequence === head.baseSequence, 'Journal sequence gap or incompatible base');
      hash(value.beforeStateId); hash(value.afterStateId); epoch(value.epoch); transactionId(value.transactionId);
      corruption(value.afterStateId === afterId && Array.isArray(value.patches), 'Broken journal state hash chain');
      corruption(value.previous === null || typeof value.previous === 'string' && hashPattern.test(value.previous), 'Invalid journal predecessor');
      const delta = value as unknown as JournalRecord; chain.push(delta); expected--; afterId = delta.beforeStateId; cursor = delta.previous;
      corruption(expected >= head.baseSequence, 'Journal chain exceeds its base');
    }
    corruption(expected === head.baseSequence && afterId === head.baseCommitId, 'Journal chain is incomplete');
    for (const delta of chain.reverse()) {
      corruption(delta.epoch.time >= result.epoch.time && delta.epoch.revision >= result.epoch.revision, 'Journal epoch moved backwards');
      let tree: unknown = result.root;
      for (const patch of delta.patches) tree = this.applyPatch(tree, patch);
      result = { ...result, parent: null, root: tree as CheckpointManifest['root'], epoch: { ...delta.epoch } };
      const bytes = encodeJsonBounded(result, this.checkpoints.maxManifestBytes);
      corruption(await this.digest(bytes) === delta.afterStateId, 'Journal delta reconstructed a different state');
    }
    corruption(result.epoch.time === head.epoch.time && result.epoch.revision === head.epoch.revision, 'Journal epoch does not match replay');
    return result;
  }
  private diff(before: unknown, after: unknown, path: (string | number)[] = []): TreePatch[] {
    if (same(before, after)) return [];
    let parts: TreePatch[] = [];
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) parts = before.flatMap((value, i) => this.diff(value, after[i], [...path, i]));
    else if (record(before) && record(after) && same(Object.keys(before), Object.keys(after))) parts = Object.keys(before).flatMap(key => this.diff(before[key], after[key], [...path, key]));
    const replacement: TreePatch = { path, value: after };
    // Avoid a collection of tiny reference patches becoming larger than replacing one metadata subtree.
    return parts.length && jsonByteLength(parts) < jsonByteLength([replacement]) ? parts : [replacement];
  }
  private applyPatch(tree: unknown, patch: TreePatch): unknown {
    corruption(record(patch) && Array.isArray(patch.path) && patch.path.length <= 768 && Object.hasOwn(patch, 'value'), 'Invalid journal patch');
    if (!patch.path.length) return patch.value;
    let target = tree;
    for (let i = 0; i < patch.path.length; i++) {
      const key = patch.path[i]!;
      corruption(Array.isArray(target) ? Number.isSafeInteger(key) && (key as number) >= 0 && (key as number) < target.length : record(target) && typeof key === 'string' && Object.hasOwn(target, key), 'Journal patch path does not exist');
      if (i === patch.path.length - 1) Object.defineProperty(target, key, { value: patch.value, enumerable: true, writable: true, configurable: true });
      else target = (target as Record<string | number, unknown>)[key];
    }
    return tree;
  }
  private validateReceipts(tree: unknown, depth: number): asserts tree is ReceiptTree | null {
    corruption(depth <= 64, 'Journal receipt index is too deep'); if (tree === null) return;
    corruption(record(tree), 'Invalid journal receipt index');
    if (tree.kind === 'bucket') {
      corruption(record(tree.ref) && integer(tree.ref.bytes) && tree.ref.bytes > 0 && tree.ref.bytes <= this.checkpoints.maxSegmentBytes, 'Invalid receipt page'); hash(tree.ref.hash); return;
    }
    corruption(tree.kind === 'branch' && record(tree.children) && Object.keys(tree.children).length > 0, 'Invalid receipt branch');
    for (const [nibble, child] of Object.entries(tree.children)) { corruption(/^[a-f0-9]$/.test(nibble) && child !== null, 'Invalid receipt index path'); this.validateReceipts(child, depth + 1); }
  }
  private async bucket(ref: SegmentReference): Promise<Receipt[]> {
    const value = await this.read(ref.hash, this.checkpoints.maxSegmentBytes, ref.bytes);
    corruption(record(value) && value.format === 'blackwater-journal-receipts' && value.version === 1 && Array.isArray(value.entries) && value.entries.length > 0, 'Invalid receipt bucket');
    const ids = new Set<string>();
    for (const entry of value.entries) {
      corruption(record(entry) && integer(entry.sequence) && entry.sequence > 0, 'Invalid journal receipt'); transactionId(entry.transactionId); hash(entry.stateId);
      corruption(!ids.has(entry.transactionId), 'Duplicate receipt ID'); ids.add(entry.transactionId);
    }
    return value.entries as Receipt[];
  }
  private async receipt(tree: ReceiptTree | null, id: string, idHash: string, depth = 0): Promise<Receipt | undefined> {
    if (!tree) return undefined;
    if (tree.kind === 'bucket') return (await this.bucket(tree.ref)).find(receipt => receipt.transactionId === id);
    const next = tree.children[idHash[depth]!]; return next && this.receipt(next, id, idHash, depth + 1);
  }
  private async insertReceipt(tree: ReceiptTree | null, entry: Receipt, idHash: string, depth: number): Promise<ReceiptTree> {
    if (tree?.kind === 'branch') {
      const key = idHash[depth]!; return { kind: 'branch', children: { ...tree.children, [key]: await this.insertReceipt(tree.children[key] ?? null, entry, idHash, depth + 1) } };
    }
    const entries = tree ? await this.bucket(tree.ref) : []; entries.push(entry);
    return this.packReceipts(entries, depth);
  }
  private async packReceipts(entries: Receipt[], depth: number): Promise<ReceiptTree> {
    const page = { format: 'blackwater-journal-receipts', version: 1, entries };
    if ((entries.length <= this.receiptEntries || depth === 64) && jsonByteLength(page) <= this.checkpoints.maxSegmentBytes) {
      const bytes = encodeJsonBounded(page, this.checkpoints.maxSegmentBytes), id = await this.digest(bytes); hash(id);
      await this.storage.put(`blobs/${id}`, bytes); return { kind: 'bucket', ref: { hash: id, bytes: bytes.byteLength } };
    }
    if (depth >= 64) throw new RangeError('Receipt hash collision exceeds page budget');
    const groups = new Map<string, Receipt[]>();
    for (const entry of entries) { const nibble = (await this.idHash(entry.transactionId))[depth]!, group = groups.get(nibble) ?? []; group.push(entry); groups.set(nibble, group); }
    const children: Record<string, ReceiptTree> = {};
    for (const [key, group] of [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) children[key] = await this.packReceipts(group, depth + 1);
    return { kind: 'branch', children };
  }
  private duplicate(receipt: Receipt, stateId: string, headId: string, headSequence: number): JournalCommitResult {
    corruption(receipt.sequence <= headSequence, 'Journal receipt is from a future sequence');
    if (receipt.stateId !== stateId) throw new CheckpointConflict('Transaction ID was already committed with different state');
    return { headId, sequence: receipt.sequence, headSequence, stateId, recordId: null, duplicate: true, checkpointed: false, patches: 0 };
  }
  private async verifyPages(tree: CheckpointManifest['root']): Promise<void> {
    if (tree.kind === 'leaf') { await this.checkpoints.readSegment(tree.ref); return; }
    if (tree.kind === 'string') { for (const ref of tree.parts) await this.checkpoints.readSegment(ref); return; }
    for (const part of tree.parts) if (part.kind === 'page') await this.checkpoints.readSegment(part.ref); else await this.verifyPages(part.node);
  }
}
