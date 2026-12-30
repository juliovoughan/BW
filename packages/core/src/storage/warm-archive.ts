import type { CitizenArchive, WorldState } from '../model';
import type { SaveSnapshot } from '../persistence';
import { jsonByteLength } from '../memory/json-size';
import { jsonChunks } from './stream';
import { CheckpointConflict, CheckpointCorruption, webSha256, type CheckpointStorage, type ContentDigest, type SegmentReference } from './types';

/** Only completed descriptive history is offloaded; the dead citizen's identity,
 * relationships, dates and every pending consequence remain in canonical state.
 */
export interface WarmBiographyEntry { kind: 'biography'; entityId: string; entries: number; bytes: number; segments: SegmentReference[] }
export interface WarmArchiveState { version: 1; nextIdFloor: number; maxPageBytes: number; entries: WarmBiographyEntry[] }
export interface WarmArchiveOptions { maxPageBytes?: number; maxValueBytes?: number; cacheBytes?: number }
export interface WarmArchiveSelection { beforeAt?: number; minBytes?: number; signal?: AbortSignal }
export interface WarmArchiveResult { archivedBiographies: number; totalArchivedBiographies: number; writtenSegments: number; segmentBytes: number; skippedPending: number; skippedSmall: number }
export interface WarmArchivePlan extends WarmArchiveResult { readonly epoch: Readonly<{ time: number; revision: number; nextId: number }> }
type WarmWorld = WorldState & { warmArchive?: WarmArchiveState };
interface Selection { id: string; archive: CitizenArchive; biography: string[]; length: number }
interface Prepared { world: WarmWorld; oldState: WarmArchiveState | undefined; selected: Selection[]; nextState: WarmArchiveState | undefined }
const plans = new WeakMap<WarmArchivePlan, Prepared>();
const hashPattern = /^[a-f0-9]{64}$/;
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function need(value: unknown, message: string): asserts value { if (!value) throw new CheckpointCorruption(message); }
function checkAbort(signal?: AbortSignal): void { if (signal?.aborted) throw signal.reason ?? new DOMException('Warm archive aborted', 'AbortError'); }
function selectionUnchanged(world: WarmWorld, value: Selection): boolean {
  return world.archives[value.id] === value.archive && value.archive.biography === value.biography && value.biography.length === value.length && value.archive.pendingConsequences.length === 0;
}
export function assertWarmArchiveIntegrity(world: WarmWorld): void {
  const state = world.warmArchive; if (!state) return;
  need(state.version === 1 && natural(state.nextIdFloor) && world.nextId >= state.nextIdFloor, 'Warm archive version/identifier high-water mark invalid');
  need(Number.isSafeInteger(state.maxPageBytes) && state.maxPageBytes >= 1024 && state.maxPageBytes <= 16 * 1024 * 1024, 'Invalid warm archive page budget');
  need(Array.isArray(state.entries), 'Missing warm archive entries');
  const seen = new Set<string>();
  for (const entry of state.entries) {
    need(entry && entry.kind === 'biography' && typeof entry.entityId === 'string' && !!entry.entityId && !seen.has(entry.entityId), 'Duplicate/invalid warm biography identity'); seen.add(entry.entityId);
    const archive = world.archives[entry.entityId];
    need(archive && Array.isArray(archive.biography) && archive.biography.length === 0 && Array.isArray(archive.pendingConsequences) && !archive.pendingConsequences.length, 'Warm biography must refer to an unmodified archive with no pending consequence');
    need(natural(entry.entries) && entry.entries > 0 && natural(entry.bytes) && entry.bytes > 0 && Array.isArray(entry.segments) && entry.segments.length > 0, 'Invalid warm biography shape/size');
    let bytes = 0;
    for (const ref of entry.segments) {
      need(ref && hashPattern.test(ref.hash) && natural(ref.bytes) && ref.bytes > 0 && ref.bytes <= state.maxPageBytes, 'Invalid warm biography segment'); bytes += ref.bytes;
    }
    need(Number.isSafeInteger(bytes) && bytes === entry.bytes, 'Warm biography segment sizes differ');
  }
}

/** A private capability authorizes only a representation change after all bytes
 * were written and verified. No rule, logical clock, ID, RNG or event changes.
 */
export function applyWarmArchivePlan(world: WarmWorld, plan: WarmArchivePlan): WarmArchiveResult {
  const prepared = plans.get(plan);
  if (!prepared || prepared.world !== world || prepared.oldState !== world.warmArchive || world.time !== plan.epoch.time || world.revision !== plan.epoch.revision
    || world.nextId !== plan.epoch.nextId || !prepared.selected.every(value => selectionUnchanged(world, value))) throw new CheckpointConflict('Warm archive plan is stale, already applied, or not prepared by its store');
  if (prepared.selected.length) {
    for (const selected of prepared.selected) world.archives[selected.id] = { ...selected.archive, biography: [] };
    world.warmArchive = prepared.nextState;
  }
  plans.delete(plan);
  return { archivedBiographies: plan.archivedBiographies, totalArchivedBiographies: plan.totalArchivedBiographies, writtenSegments: plan.writtenSegments,
    segmentBytes: plan.segmentBytes, skippedPending: plan.skippedPending, skippedSmall: plan.skippedSmall };
}

/** Selective, bounded-page access to immutable descriptive biographies.
 * It deliberately does not evict knowledge, goals, receipts or unresolved events.
 */
export class WarmArchiveStore {
  readonly maxPageBytes: number; readonly maxValueBytes: number; readonly cacheLimitBytes: number;
  private readonly cache = new Map<string, Uint8Array>(); private cachedBytes = 0;
  constructor(readonly storage: CheckpointStorage, private readonly digest: ContentDigest = webSha256, options: WarmArchiveOptions = {}) {
    this.maxPageBytes = options.maxPageBytes ?? 262144; this.maxValueBytes = options.maxValueBytes ?? 64 * 1024 * 1024; this.cacheLimitBytes = options.cacheBytes ?? 0;
    if (!Number.isSafeInteger(this.maxPageBytes) || this.maxPageBytes < 1024 || this.maxPageBytes > 16 * 1024 * 1024) throw new RangeError('Invalid warm archive page budget');
    if (!natural(this.maxValueBytes) || this.maxValueBytes < this.maxPageBytes || !natural(this.cacheLimitBytes)) throw new RangeError('Invalid warm archive hydration/cache budget');
  }
  get cacheBytes(): number { return this.cachedBytes; }
  clearCache(): void { this.cache.clear(); this.cachedBytes = 0; }
  async prepare(world: WarmWorld, options: WarmArchiveSelection = {}): Promise<WarmArchivePlan> {
    const beforeAt = options.beforeAt ?? world.time, minBytes = options.minBytes ?? 1024;
    if (!natural(beforeAt) || !natural(minBytes)) throw new RangeError('Invalid warm archive cutoff');
    checkAbort(options.signal); await this.validate(world, options.signal); checkAbort(options.signal);
    const oldState = world.warmArchive, epoch = Object.freeze({ time: world.time, revision: world.revision, nextId: world.nextId });
    const selected: Selection[] = [], entries = [...(oldState?.entries ?? [])], already = new Set(entries.map(entry => entry.entityId));
    let writtenSegments = 0, segmentBytes = 0, skippedPending = 0, skippedSmall = 0;
    const unchanged = () => {
      checkAbort(options.signal);
      if (oldState !== world.warmArchive || world.time !== epoch.time || world.revision !== epoch.revision || world.nextId !== epoch.nextId || !selected.every(value => selectionUnchanged(world, value))) throw new CheckpointConflict('World changed while preparing warm archive');
    };
    for (const [id, archive] of Object.entries(world.archives)) {
      if (already.has(id) || archive.diedAt > beforeAt || !archive.biography.length) continue;
      if (archive.pendingConsequences.length) { skippedPending++; continue; }
      const bytes = jsonByteLength(archive.biography);
      if (bytes < minBytes) { skippedSmall++; continue; }
      if (bytes > this.maxValueBytes) throw new RangeError('Biography exceeds the configured selective hydration budget');
      const value: Selection = { id, archive, biography: archive.biography, length: archive.biography.length }; selected.push(value);
      const refs: SegmentReference[] = [];
      for (const chunk of jsonChunks(value.biography, { chunkBytes: this.maxPageBytes })) {
        unchanged(); const hash = await this.digest(chunk); need(hashPattern.test(hash), 'Invalid warm archive digest'); unchanged();
        if (await this.storage.put(`blobs/${hash}`, chunk)) writtenSegments++;
        const stored = await this.storage.read(`blobs/${hash}`, this.maxPageBytes);
        need(stored && stored.byteLength === chunk.byteLength && await this.digest(stored) === hash, 'Warm archive write was not recoverable'); unchanged();
        refs.push({ hash, bytes: chunk.byteLength }); segmentBytes += chunk.byteLength;
      }
      entries.push({ kind: 'biography', entityId: id, entries: value.length, bytes, segments: refs });
    }
    unchanged();
    const nextState: WarmArchiveState | undefined = selected.length ? { version: 1, nextIdFloor: world.nextId, maxPageBytes: Math.max(oldState?.maxPageBytes ?? 0, this.maxPageBytes), entries } : oldState;
    const plan: WarmArchivePlan = Object.freeze({ epoch, archivedBiographies: selected.length, totalArchivedBiographies: entries.length, writtenSegments, segmentBytes, skippedPending, skippedSmall });
    plans.set(plan, { world, oldState, selected, nextState }); return plan;
  }
  /** Validate every dependency before activating a checkpoint. Only one selected
   * biography is parsed at a time; no complete world/history is reconstructed.
   */
  async validate(world: WarmWorld, signal?: AbortSignal): Promise<void> {
    assertWarmArchiveIntegrity(world);
    for (const entry of world.warmArchive?.entries ?? []) { checkAbort(signal); await this.value(entry, signal); }
    checkAbort(signal);
  }
  async biography(world: WarmWorld, entityId: string, signal?: AbortSignal): Promise<string[] | undefined> {
    checkAbort(signal); assertWarmArchiveIntegrity(world);
    const archive = world.archives[entityId]; if (!archive) return undefined;
    const entry = world.warmArchive?.entries.find(candidate => candidate.entityId === entityId);
    return entry ? this.value(entry, signal) : [...archive.biography];
  }
  /** Encoded JSON for just this field, so portable export can substitute it
   * directly into an enclosing stream without hydrating the whole snapshot.
   */
  async *streamBiography(world: WarmWorld, entityId: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    checkAbort(signal); assertWarmArchiveIntegrity(world);
    const archive = world.archives[entityId]; if (!archive) throw new RangeError('Unknown citizen archive');
    const entry = world.warmArchive?.entries.find(candidate => candidate.entityId === entityId);
    if (!entry) { for (const chunk of jsonChunks(archive.biography, { chunkBytes: this.maxPageBytes })) { checkAbort(signal); yield chunk; } return; }
    for (const ref of entry.segments) { checkAbort(signal); yield await this.bytes(ref); }
  }
  async hydrateSnapshot(snapshot: SaveSnapshot, signal?: AbortSignal): Promise<SaveSnapshot> {
    return this.hydrateOwnedSnapshot(structuredClone(snapshot), signal);
  }
  /** The caller owns this detached snapshot; this method never touches live state.
   * Used after another archive adapter has already cloned the save once.
   */
  async hydrateOwnedSnapshot(snapshot: SaveSnapshot, signal?: AbortSignal): Promise<SaveSnapshot> {
    const world: WarmWorld = snapshot.world; assertWarmArchiveIntegrity(world);
    // Read before assigning any value, so a bad last page never leaves a partly
    // hydrated snapshot that could be mistaken for a complete portable save.
    const values: { archive: CitizenArchive; biography: string[] }[] = [];
    for (const entry of world.warmArchive?.entries ?? []) { checkAbort(signal); values.push({ archive: world.archives[entry.entityId]!, biography: await this.value(entry, signal) }); }
    checkAbort(signal); for (const value of values) value.archive.biography = value.biography;
    delete world.warmArchive; return snapshot;
  }
  async copyTo(world: WarmWorld, target: CheckpointStorage, signal?: AbortSignal): Promise<void> {
    assertWarmArchiveIntegrity(world);
    for (const entry of world.warmArchive?.entries ?? []) for (const ref of entry.segments) {
      // Publication check: durable storage, never the cache, even when the target is the source.
      checkAbort(signal); const bytes = await this.durableBytes(ref); if (target === this.storage) continue;
      await target.put(`blobs/${ref.hash}`, new Uint8Array(bytes));
      const stored = await target.read(`blobs/${ref.hash}`, this.maxPageBytes);
      need(stored && stored.byteLength === ref.bytes && await this.digest(stored) === ref.hash, 'Copied warm archive dependency is not recoverable');
    }
    checkAbort(signal);
  }
  private async value(entry: WarmBiographyEntry, signal?: AbortSignal): Promise<string[]> {
    need(entry.bytes <= this.maxValueBytes, 'Warm biography exceeds configured selective hydration budget');
    const decoder = new TextDecoder('utf-8', { fatal: true }); let text = '';
    try {
      for (const ref of entry.segments) { checkAbort(signal); text += decoder.decode(await this.bytes(ref), { stream: true }); }
      text += decoder.decode();
    } catch (error) { checkAbort(signal); if (error instanceof CheckpointCorruption) throw error; throw new CheckpointCorruption('Invalid warm biography encoding'); }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new CheckpointCorruption('Invalid warm biography JSON'); }
    need(Array.isArray(value) && value.length === entry.entries && value.every(item => typeof item === 'string'), 'Warm biography content does not match its schema/count');
    return value as string[];
  }
  private async durableBytes(ref: SegmentReference): Promise<Uint8Array> {
    need(hashPattern.test(ref.hash) && natural(ref.bytes) && ref.bytes > 0 && ref.bytes <= this.maxPageBytes, 'Warm segment exceeds configured read budget');
    const bytes = await this.storage.read(`blobs/${ref.hash}`, this.maxPageBytes);
    need(bytes && bytes.byteLength === ref.bytes && await this.digest(bytes) === ref.hash, 'Missing or corrupt warm archive segment');
    return bytes;
  }
  private async bytes(ref: SegmentReference): Promise<Uint8Array> {
    need(hashPattern.test(ref.hash) && natural(ref.bytes) && ref.bytes > 0 && ref.bytes <= this.maxPageBytes, 'Warm segment exceeds configured read budget');
    let bytes = this.cache.get(ref.hash);
    if (bytes) { this.cache.delete(ref.hash); this.cache.set(ref.hash, bytes); }
    else {
      bytes = await this.durableBytes(ref);
      if (bytes.byteLength <= this.cacheLimitBytes) {
        const existing = this.cache.get(ref.hash);
        if (existing) { this.cache.delete(ref.hash); this.cache.set(ref.hash, existing); bytes = existing; }
        else {
          while (this.cachedBytes + bytes.byteLength > this.cacheLimitBytes) { const oldest = this.cache.keys().next().value!; this.cachedBytes -= this.cache.get(oldest)!.byteLength; this.cache.delete(oldest); }
          this.cache.set(ref.hash, bytes); this.cachedBytes += bytes.byteLength;
        }
      }
    }
    need(bytes.byteLength === ref.bytes, 'Warm cached segment size differs');
    // A streaming consumer can mutate yielded bytes; never expose cache ownership.
    return bytes.slice();
  }
}
