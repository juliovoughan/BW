import { validateSave, type SaveSnapshot } from '../persistence';
import { encodeJsonBounded, jsonByteLengthBounded, StorageBudgetExceeded } from './stream';
import { CheckpointConflict, CheckpointCorruption, webSha256,
  type CheckpointManifest, type CheckpointOptions, type CheckpointStorage, type CheckpointWriteOptions,
  type CheckpointWriteResult, type ContentDigest, type SegmentReference, type SegmentTree } from './types';

const hashPattern = /^[a-f0-9]{64}$/;
const textDecoder = new TextDecoder('utf-8', { fatal: true });
function objectRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function putField(target: Record<string, unknown>, key: string, value: unknown): void { Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true }); }

/** A consistent manifest is activated only after all immutable pages have been written. */
export class CheckpointStore {
  readonly segmentEntries: number;
  readonly maxSegmentBytes: number;
  readonly maxManifestBytes: number;
  readonly cacheLimitBytes: number;
  private readonly cache = new Map<string, Uint8Array>();
  private cachedBytes = 0;
  constructor(readonly storage: CheckpointStorage, private readonly digest: ContentDigest = webSha256, options: CheckpointOptions = {}) {
    this.segmentEntries = options.segmentEntries ?? 256; this.maxSegmentBytes = options.maxSegmentBytes ?? 262144;
    this.maxManifestBytes = options.maxManifestBytes ?? 8 * 1024 * 1024; this.cacheLimitBytes = options.cacheBytes ?? 2 * 1024 * 1024;
    if (!Number.isSafeInteger(this.segmentEntries) || this.segmentEntries < 1 || this.segmentEntries > 100000) throw new RangeError('Invalid segment entry budget');
    for (const size of [this.maxSegmentBytes, this.maxManifestBytes]) if (!Number.isSafeInteger(size) || size < 1024 || size > 64 * 1024 * 1024) throw new RangeError('Invalid segment/manifest byte budget');
    if (!Number.isSafeInteger(this.cacheLimitBytes) || this.cacheLimitBytes < 0) throw new RangeError('Invalid cache byte budget');
  }
  get contentDigest(): ContentDigest { return this.digest; }
  get cacheBytes(): number { return this.cachedBytes; }
  clearCache(): void { this.cache.clear(); this.cachedBytes = 0; }

  async save(slot: string, snapshot: SaveSnapshot, options: CheckpointWriteOptions = {}): Promise<CheckpointWriteResult> {
    this.slot(slot); validateSave(snapshot);
    const previous = Object.hasOwn(options, 'expectedCommit') ? options.expectedCommit ?? undefined : await this.storage.active(slot);
    if (previous !== undefined) this.hash(previous);
    const epoch = { time: snapshot.world.time, revision: snapshot.world.revision };
    const result: CheckpointWriteResult = { commitId: '', previousCommit: previous ?? null, writtenSegments: 0, reusedSegments: 0, segmentBytes: 0, manifestBytes: 0 };
    const alive = () => {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Checkpoint aborted');
      if (snapshot.world.time !== epoch.time || snapshot.world.revision !== epoch.revision) throw new CheckpointConflict('World advanced during checkpoint; previous checkpoint retained');
    };
    const store = async (bytes: Uint8Array): Promise<SegmentReference> => {
      alive(); const hash = await this.digest(bytes); this.hash(hash); alive();
      const created = await this.storage.put(`blobs/${hash}`, bytes);
      if (created) result.writtenSegments++; else result.reusedSegments++;
      result.segmentBytes += bytes.byteLength; return { hash, bytes: bytes.byteLength };
    };
    const pack = async (value: unknown, knownLarge = false, depth = 0): Promise<SegmentTree> => {
      alive(); if (depth > 256) throw new RangeError('Checkpoint nesting exceeds depth limit');
      if (!knownLarge) {
        try { return { kind: 'leaf', ref: await store(encodeJsonBounded(value, this.maxSegmentBytes)) }; }
        catch (error) { if (!(error instanceof StorageBudgetExceeded)) throw error; }
      }
      if (typeof value === 'string') {
        const parts: SegmentReference[] = [];
        // Conservative UTF-16 slicing leaves ample room for escaped controls and surrogate halves.
        const length = Math.max(1, Math.floor((this.maxSegmentBytes - 2) / 6));
        for (let at = 0; at < value.length; at += length) parts.push(await store(encodeJsonBounded(value.slice(at, at + length), this.maxSegmentBytes)));
        return { kind: 'string', parts };
      }
      if (Array.isArray(value)) {
        const parts: Extract<SegmentTree, { kind: 'array' }>['parts'] = []; let page: unknown[] = [], bytes = 2;
        const flush = async () => { if (page.length) { parts.push({ kind: 'page', ref: await store(encodeJsonBounded(page, this.maxSegmentBytes)) }); page = []; bytes = 2; } };
        for (const item of value) {
          let length: number;
          try { length = jsonByteLengthBounded(item ?? null, this.maxSegmentBytes - 2); }
          catch (error) {
            if (!(error instanceof StorageBudgetExceeded)) throw error;
            await flush(); parts.push({ kind: 'item', node: await pack(item, true, depth + 1) }); continue;
          }
          if (page.length && (page.length >= this.segmentEntries || bytes + length + 1 > this.maxSegmentBytes)) await flush();
          page.push(item ?? null); bytes += length + (page.length > 1 ? 1 : 0);
        }
        await flush(); return { kind: 'array', parts };
      }
      if (!objectRecord(value)) throw new StorageBudgetExceeded(this.maxSegmentBytes);
      const parts: Extract<SegmentTree, { kind: 'record' }>['parts'] = []; let page: Record<string, unknown> = {}, entries = 0, bytes = 2;
      const flush = async () => { if (entries) { parts.push({ kind: 'page', ref: await store(encodeJsonBounded(page, this.maxSegmentBytes)) }); page = {}; entries = 0; bytes = 2; } };
      for (const key of Object.keys(value)) {
        const field = value[key]; if (field === undefined) continue;
        const keyBytes = jsonByteLengthBounded(key, this.maxSegmentBytes) + 1;
        let length: number;
        try { length = jsonByteLengthBounded(field, Math.max(1, this.maxSegmentBytes - keyBytes - 2)); }
        catch (error) {
          if (!(error instanceof StorageBudgetExceeded)) throw error;
          await flush(); parts.push({ kind: 'field', key, node: await pack(field, false, depth + 1) }); continue;
        }
        if (entries && (entries >= this.segmentEntries || bytes + keyBytes + length + 1 > this.maxSegmentBytes)) await flush();
        putField(page, key, field); entries++; bytes += keyBytes + length + (entries > 1 ? 1 : 0);
      }
      await flush(); return { kind: 'record', parts };
    };
    const root = await pack(snapshot), manifest: CheckpointManifest = { format: 'blackwater-segmented', version: 1, parent: previous ?? null, epoch, root, segmentEntries: this.segmentEntries, maxSegmentBytes: this.maxSegmentBytes };
    alive(); const bytes = encodeJsonBounded(manifest, this.maxManifestBytes), commitId = await this.digest(bytes); this.hash(commitId);
    alive(); await this.storage.put(`manifests/${commitId}`, bytes); alive();
    if (!await this.storage.commit(slot, previous, commitId)) throw new CheckpointConflict();
    result.commitId = commitId; result.manifestBytes = bytes.byteLength; return result;
  }

  /** Loads one explicitly selected consistent epoch, never a mixture of active checkpoints. */
  async load(slot: string, commitId?: string): Promise<SaveSnapshot | undefined> {
    this.slot(slot); const selected = commitId ?? await this.storage.active(slot); if (!selected) return undefined;
    const manifest = await this.manifest(selected), value = await this.unpack(manifest.root, 0);
    validateSave(value);
    if (value.world.time !== manifest.epoch.time || value.world.revision !== manifest.epoch.revision) throw new CheckpointCorruption('Checkpoint epoch differs from reconstructed world');
    return value;
  }
  /** Read one detached subtree from a single captured commit. Record/array pages
   * are checked one at a time; unrelated child subtrees are never hydrated. This
   * verifies selected pages, not every dependency of the entire checkpoint.
   */
  async readPath(slot: string, path: readonly (string | number)[], options: { commitId?: string; signal?: AbortSignal } = {}): Promise<{ commitId: string; epoch: CheckpointManifest['epoch']; value: unknown } | undefined> {
    this.slot(slot);
    if (!Array.isArray(path) || !path.length || path.length > 256 || path.some(key => typeof key !== 'string' && !(Number.isSafeInteger(key) && key >= 0))) throw new RangeError('Invalid selective checkpoint path');
    const alive = () => { if (options.signal?.aborted) throw options.signal.reason ?? new Error('Selective checkpoint read aborted'); };
    alive(); const commitId = options.commitId ?? await this.storage.active(slot); alive(); if (!commitId) return undefined;
    const manifest = await this.manifest(commitId); alive();
    const field = (value: unknown, from: number): unknown => {
      for (let at = from; at < path.length; at++) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, path[at]!)) return undefined;
        value = (value as Record<string | number, unknown>)[path[at]!];
      }
      return value;
    };
    const selected = async (node: SegmentTree, at: number): Promise<unknown> => {
      alive();
      if (at === path.length) { const value = await this.unpack(node, at); alive(); return value; }
      if (node.kind === 'leaf') { const value = await this.readSegment(node.ref); alive(); return field(value, at); }
      if (node.kind === 'string') return undefined;
      const key = path[at]!;
      if (node.kind === 'array') {
        if (typeof key !== 'number') return undefined;
        let offset = 0;
        for (const part of node.parts) {
          if (part.kind === 'item') {
            if (offset++ === key) return selected(part.node, at + 1);
          } else {
            const page = await this.readSegment(part.ref); alive();
            if (!Array.isArray(page)) throw new CheckpointCorruption('Invalid array page');
            if (key < offset + page.length) return field(page[key - offset], at + 1);
            offset += page.length;
          }
        }
        return undefined;
      }
      let found = false, value: unknown, child: SegmentTree | undefined;
      for (const part of node.parts) {
        if (part.kind === 'field') {
          if (part.key !== String(key)) continue;
          if (found) throw new CheckpointCorruption('Duplicate selective checkpoint record key');
          found = true; child = part.node;
        } else {
          const page = await this.readSegment(part.ref); alive();
          if (!objectRecord(page)) throw new CheckpointCorruption('Invalid record page');
          if (!Object.hasOwn(page, key)) continue;
          if (found) throw new CheckpointCorruption('Duplicate selective checkpoint record key');
          found = true; value = page[String(key)];
        }
      }
      return child ? selected(child, at + 1) : field(value, at + 1);
    };
    const value = await selected(manifest.root, 0); alive(); return { commitId, epoch: { ...manifest.epoch }, value };
  }
  async manifest(commitId: string): Promise<CheckpointManifest> {
    this.hash(commitId);
    const bytes = await this.storage.read(`manifests/${commitId}`, this.maxManifestBytes);
    if (!bytes || bytes.byteLength > this.maxManifestBytes || await this.digest(bytes) !== commitId) throw new CheckpointCorruption('Missing or corrupt checkpoint manifest');
    let manifest: CheckpointManifest;
    try { manifest = JSON.parse(textDecoder.decode(bytes)) as CheckpointManifest; } catch { throw new CheckpointCorruption('Invalid manifest JSON'); }
    if (!manifest || manifest.format !== 'blackwater-segmented' || manifest.version !== 1 || !objectRecord(manifest.epoch)
      || !Number.isSafeInteger(manifest.epoch.time) || manifest.epoch.time < 0 || !Number.isSafeInteger(manifest.epoch.revision) || manifest.epoch.revision < 0
      || !Number.isSafeInteger(manifest.maxSegmentBytes) || manifest.maxSegmentBytes > this.maxSegmentBytes || manifest.maxSegmentBytes < 1
      || !Number.isSafeInteger(manifest.segmentEntries) || manifest.segmentEntries < 1) throw new CheckpointCorruption('Invalid checkpoint manifest schema');
    if (manifest.parent !== null) this.hash(manifest.parent);
    this.validateTree(manifest.root, 0); return manifest;
  }
  /** Selective inspection is deliberately separate from active simulation decisions. */
  async readSegment(ref: SegmentReference): Promise<unknown> {
    this.reference(ref); let bytes = this.cache.get(ref.hash);
    if (bytes) { this.cache.delete(ref.hash); this.cache.set(ref.hash, bytes); }
    else {
      bytes = await this.storage.read(`blobs/${ref.hash}`, this.maxSegmentBytes);
      if (!bytes || bytes.byteLength !== ref.bytes || await this.digest(bytes) !== ref.hash) throw new CheckpointCorruption(`Missing or corrupt segment ${ref.hash}`);
      // Another read may have populated this hash while storage/digest awaited.
      // Count each cached buffer once, including simultaneous misses of one page.
      const concurrent = this.cache.get(ref.hash);
      if (concurrent) { bytes = concurrent; this.cache.delete(ref.hash); this.cache.set(ref.hash, bytes); }
      else if (bytes.byteLength <= this.cacheLimitBytes) {
        while (this.cachedBytes + bytes.byteLength > this.cacheLimitBytes) { const key = this.cache.keys().next().value as string; this.cachedBytes -= this.cache.get(key)!.byteLength; this.cache.delete(key); }
        this.cache.set(ref.hash, bytes); this.cachedBytes += bytes.byteLength;
      }
    }
    if (bytes.byteLength !== ref.bytes) throw new CheckpointCorruption('Conflicting cached segment length');
    try { return JSON.parse(textDecoder.decode(bytes)) as unknown; } catch { throw new CheckpointCorruption('Invalid checkpoint segment JSON'); }
  }
  private async unpack(node: SegmentTree, depth: number): Promise<unknown> {
    if (depth > 256) throw new CheckpointCorruption('Checkpoint nesting exceeds depth limit');
    if (node.kind === 'leaf') return this.readSegment(node.ref);
    if (node.kind === 'string') { const parts: string[] = []; for (const ref of node.parts) { const text = await this.readSegment(ref); if (typeof text !== 'string') throw new CheckpointCorruption('Invalid string page'); parts.push(text); } return parts.join(''); }
    if (node.kind === 'array') {
      const result: unknown[] = [];
      for (const part of node.parts) if (part.kind === 'item') result.push(await this.unpack(part.node, depth + 1)); else {
        const page = await this.readSegment(part.ref); if (!Array.isArray(page)) throw new CheckpointCorruption('Invalid array page');
        for (const item of page) result.push(item);
      }
      return result;
    }
    const result: Record<string, unknown> = {};
    const assign = (key: string, value: unknown) => { if (Object.hasOwn(result, key)) throw new CheckpointCorruption('Duplicate checkpoint record key'); putField(result, key, value); };
    for (const part of node.parts) if (part.kind === 'field') assign(part.key, await this.unpack(part.node, depth + 1)); else {
      const page = await this.readSegment(part.ref); if (!objectRecord(page)) throw new CheckpointCorruption('Invalid record page');
      for (const [key, value] of Object.entries(page)) assign(key, value);
    }
    return result;
  }
  private validateTree(node: SegmentTree, depth: number): void {
    if (!objectRecord(node) || depth > 256) throw new CheckpointCorruption('Invalid checkpoint tree');
    if (node.kind === 'leaf') { this.reference(node.ref); return; }
    if (!['string', 'record', 'array'].includes(node.kind) || !Array.isArray(node.parts)) throw new CheckpointCorruption('Invalid checkpoint node');
    if (node.kind === 'string') { for (const ref of node.parts) this.reference(ref); return; }
    for (const part of node.parts) {
      if (!objectRecord(part)) throw new CheckpointCorruption('Invalid checkpoint part');
      if (part.kind === 'page') this.reference(part.ref);
      else if (node.kind === 'record' && part.kind === 'field' && typeof part.key === 'string' || node.kind === 'array' && part.kind === 'item') this.validateTree(part.node as SegmentTree, depth + 1);
      else throw new CheckpointCorruption('Invalid checkpoint part kind');
    }
  }
  private reference(value: unknown): asserts value is SegmentReference {
    if (!objectRecord(value) || typeof value.hash !== 'string' || !hashPattern.test(value.hash) || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > this.maxSegmentBytes) throw new CheckpointCorruption('Invalid segment reference');
  }
  private hash(value: string): void { if (typeof value !== 'string' || !hashPattern.test(value)) throw new CheckpointCorruption('Invalid content hash'); }
  private slot(value: string): void { if (!/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new Error('Invalid checkpoint slot'); }
}
