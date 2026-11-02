import { describe, it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { serializeSave, assertWorldIntegrity, type SaveSnapshot } from '@blackwater/core';
import { CheckpointStore } from '../packages/core/src/storage/checkpoint';
import { JournalStore } from '../packages/core/src/storage/journal';
import { CheckpointConflict, CheckpointCorruption, type CheckpointStorage } from '../packages/core/src/storage/types';
import { NodeCheckpointStorage, nodeSha256 } from '../tools/storage/node';

class InspectableStorage implements CheckpointStorage {
  readonly blobs = new Map<string, Uint8Array>();
  readonly slots = new Map<string, string>();
  async read(key: string, max = Infinity) { const bytes = this.blobs.get(key); if (bytes && bytes.length > max) throw new Error('Read budget exceeded'); return bytes?.slice(); }
  async put(key: string, bytes: Uint8Array) {
    const previous = this.blobs.get(key);
    if (previous) { if (previous.length !== bytes.length || previous.some((v, i) => v !== bytes[i])) throw new Error('Immutable blob differs'); return false; }
    this.blobs.set(key, bytes.slice()); return true;
  }
  async active(slot: string) { return this.slots.get(slot); }
  async commit(slot: string, expected: string | undefined, next: string) { if (this.slots.get(slot) !== expected) return false; this.slots.set(slot, next); return true; }
}
function journal(storage: CheckpointStorage, options: { checkpointEvery?: number; receiptEntries?: number; maxRecordBytes?: number } = {}) {
  return new JournalStore(new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 4096, segmentEntries: 8, cacheBytes: 0 }), nodeSha256, options);
}
const json = (storage: InspectableStorage, id: string) => JSON.parse(new TextDecoder().decode(storage.blobs.get(`blobs/${id}`)!)) as Record<string, unknown>;
const hash = async (value: unknown) => { const bytes = new TextEncoder().encode(JSON.stringify(value)); return { id: await nodeSha256(bytes), bytes }; };

describe('confirmed state journal and exact replay receipts', () => {
  it('recovers complete engine state from deltas, then preserves future consequences without retaining another live world', async () => {
    const city = createSimulation({ population: 12, workload: 'phase05', seed: 'state-journal-continuity' }), storage = new InspectableStorage(), store = journal(storage);
    await store.initialize('main', city.snapshot());
    for (const minutes of [60, 80, 100]) { city.advance(minutes, { interruptible: false }); await store.append('main', `advance:${city.world.time}`, city.snapshot()); }
    const inspection = (await store.inspect('main'))!; expect(inspection.sequence).toBe(3); expect(inspection.replayRecords).toBe(3);
    const loaded = (await store.load('main'))!; expect(serializeSave(loaded)).toBe(serializeSave(city.snapshot()));
    const restored = Simulation.fromSave(loaded); city.advance(500, { interruptible: false }); restored.advance(500, { interruptible: false });
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(city.snapshot())); assertWorldIntegrity(restored.world); expect(restored.bus.errors).toEqual([]);
    city.dispose(); restored.dispose();
  });

  it('replays actual metadata patches even if the derived latest checkpoint manifest has disappeared', async () => {
    const city = createSimulation({ population: 6, workload: 'phase05' }), storage = new InspectableStorage(), store = journal(storage);
    await store.initialize('main', city.snapshot()); city.advance(180, { interruptible: false });
    const next = city.snapshot(), saved = await store.append('main', 'confirmed-batch', next), delta = json(storage, saved.recordId!);
    expect(delta.format).toBe('blackwater-state-delta'); expect((delta.patches as unknown[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(delta)).not.toContain(city.world.citizens['npc-00001']!.name);
    storage.blobs.delete(`manifests/${saved.stateId}`);
    expect(serializeSave((await store.load('main'))!)).toBe(serializeSave(next));
    expect(storage.blobs.has(`manifests/${saved.stateId}`)).toBe(true); city.dispose();
  });

  it('keeps old transaction IDs exact through automatic and manual consolidation, including receipt-trie splitting', async () => {
    const city = createSimulation({ population: 2, workload: 'phase05', seed: 'journal-receipts' }), storage = new InspectableStorage(), store = journal(storage, { checkpointEvery: 3, receiptEntries: 2 });
    await store.initialize('main', city.snapshot()); let original: SaveSnapshot | undefined;
    for (let i = 1; i <= 9; i++) { city.advance(10, { interruptible: false }); const save = city.snapshot(); if (i === 1) original = save; await store.append('main', `batch:${i}`, save); }
    expect((await store.inspect('main'))!.replayRecords).toBe(0); expect((await store.inspect('main'))!.sequence).toBe(9);
    city.advance(5, { interruptible: false }); await store.append('main', 'before-manual-consolidation', city.snapshot());
    expect((await store.consolidate('main')).replayRecords).toBe(0);
    const before = await store.inspect('main'), duplicate = await store.append('main', 'batch:1', original!, { expectedHead: '0'.repeat(64) });
    expect(duplicate.duplicate).toBe(true); expect(duplicate.sequence).toBe(1); expect(await store.inspect('main')).toEqual(before);
    await expect(store.append('main', 'batch:1', city.snapshot())).rejects.toBeInstanceOf(CheckpointConflict);
    expect(serializeSave((await store.load('main'))!)).toBe(serializeSave(city.snapshot())); city.dispose();
  });

  it('serializes concurrent writers and treats a concurrent retry of the same transaction as one commit', async () => {
    const city = createSimulation({ population: 3, workload: 'phase05' }), storage = new InspectableStorage(), a = journal(storage), b = journal(storage);
    await a.initialize('main', city.snapshot()); city.advance(40, { interruptible: false }); const next = city.snapshot();
    const results = await Promise.all([a.append('main', 'retry-shared', next), b.append('main', 'retry-shared', next)]);
    expect(results.filter(result => result.duplicate)).toHaveLength(1); expect((await a.inspect('main'))!.sequence).toBe(1);
    const stale = (await a.inspect('main'))!.headId; city.advance(5, { interruptible: false }); await a.append('main', 'winner', city.snapshot());
    await expect(b.append('main', 'stale-writer', city.snapshot(), { expectedHead: stale })).rejects.toBeInstanceOf(CheckpointConflict);
    expect((await a.inspect('main'))!.sequence).toBe(2); city.dispose();
  });

  it.each(['before-write', 'during-state', 'before-delta', 'before-receipt', 'before-head', 'before-activation', 'after-activation'] as const)('retains a consistent durable epoch after failure %s', async point => {
    const city = createSimulation({ population: 3, workload: 'phase05' }), storage = new InspectableStorage(), initialStore = journal(storage);
    const initial = city.snapshot(); await initialStore.initialize('main', initial); city.advance(60, { interruptible: false }); const next = city.snapshot(); let puts = 0;
    const faulty: CheckpointStorage = {
      read: (...args) => storage.read(...args), active: (...args) => storage.active(...args),
      async put(key, bytes) {
        puts++; const value = JSON.parse(new TextDecoder().decode(bytes)) as { format?: string };
        if (point === 'before-write' || point === 'during-state' && puts === 3 || point === 'before-delta' && value?.format === 'blackwater-state-delta'
          || point === 'before-receipt' && value?.format === 'blackwater-journal-receipts' || point === 'before-head' && value?.format === 'blackwater-journal-head') throw Error('simulated journal interruption');
        return storage.put(key, bytes);
      },
      async commit(slot, expected, id) { if (point === 'before-activation') throw Error('simulated journal interruption'); const result = await storage.commit(slot, expected, id); if (point === 'after-activation') throw Error('simulated journal interruption'); return result; },
    };
    await expect(journal(faulty).append('main', 'retried-transaction', next)).rejects.toThrow('simulated journal interruption');
    expect(serializeSave((await initialStore.load('main'))!)).toBe(serializeSave(point === 'after-activation' ? next : initial));
    const retried = await initialStore.append('main', 'retried-transaction', next); expect(retried.duplicate).toBe(point === 'after-activation');
    expect((await initialStore.inspect('main'))!.sequence).toBe(1); expect(serializeSave((await initialStore.load('main'))!)).toBe(serializeSave(next)); city.dispose();
  });

  it('rejects corrupt records, gaps with valid checksums, missing predecessors and incompatible source worlds', async () => {
    const city = createSimulation({ population: 3, workload: 'phase05' }), storage = new InspectableStorage(), store = journal(storage);
    await store.initialize('main', city.snapshot()); city.advance(10, { interruptible: false }); const committed = await store.append('main', 'first', city.snapshot());
    const bytes = storage.blobs.get(`blobs/${committed.recordId}`)!, original = bytes.slice(); bytes[0] = bytes[0]! ^ 1;
    await expect(store.load('main')).rejects.toBeInstanceOf(CheckpointCorruption); storage.blobs.set(`blobs/${committed.recordId}`, original);
    const bad = json(storage, committed.recordId!); bad.sequence = 9; const badRecord = await hash(bad); await storage.put(`blobs/${badRecord.id}`, badRecord.bytes);
    const head = json(storage, committed.headId); head.tail = badRecord.id; const badHead = await hash(head); await storage.put(`blobs/${badHead.id}`, badHead.bytes);
    const pointer = [...storage.slots.keys()][0]!; await storage.commit(pointer, committed.headId, badHead.id);
    await expect(store.load('main')).rejects.toThrow('sequence gap');
    storage.slots.set(pointer, committed.headId); storage.blobs.delete(`blobs/${committed.recordId}`);
    await expect(store.load('main')).rejects.toBeInstanceOf(CheckpointCorruption);
    storage.blobs.set(`blobs/${committed.recordId}`, original);
    const foreign = createSimulation({ seed: 'another-world', population: 3, workload: 'phase05' });
    await expect(store.append('main', 'wrong-world', foreign.snapshot())).rejects.toBeInstanceOf(CheckpointConflict);
    foreign.dispose(); city.dispose();
  });

  it('detects mutated source epochs and controlled record budgets without activating incomplete data', async () => {
    const city = createSimulation({ population: 3, workload: 'phase05' }), storage = new InspectableStorage(), store = journal(storage);
    const initial = city.snapshot(); await store.initialize('main', initial); let changed = false;
    const drifting: CheckpointStorage = { read: (...args) => storage.read(...args), active: (...args) => storage.active(...args), commit: (...args) => storage.commit(...args), async put(key, bytes) { const result = await storage.put(key, bytes); if (!changed) { changed = true; city.advance(1, { interruptible: false }); } return result; } };
    const live = { formatVersion: 1 as const, world: city.world, rng: city.rng.snapshot(), scheduler: city.scheduler.snapshot() };
    await expect(journal(drifting).append('main', 'drifted', live)).rejects.toThrow('advanced'); expect(serializeSave((await store.load('main'))!)).toBe(serializeSave(initial));
    city.advance(120, { interruptible: false }); await expect(journal(storage, { maxRecordBytes: 1024 }).append('main', 'oversized', city.snapshot())).rejects.toThrow('budget');
    expect(serializeSave((await store.load('main'))!)).toBe(serializeSave(initial)); const abort = new AbortController(); abort.abort(Error('requested journal abort'));
    await expect(store.append('main', 'cancelled', city.snapshot(), { signal: abort.signal })).rejects.toThrow('abort'); expect((await store.inspect('main'))!.sequence).toBe(0); city.dispose();
  });

  it('uses the real filesystem adapter for journal pages, records and atomic pointers', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-journal-')), city = createSimulation({ population: 3, workload: 'phase05' });
    try {
      const store = journal(new NodeCheckpointStorage(directory)); await store.initialize('main', city.snapshot()); city.advance(50, { interruptible: false }); await store.append('main', 'real-disk', city.snapshot());
      const restored = Simulation.fromSave((await journal(new NodeCheckpointStorage(directory)).load('main'))!); city.advance(75, { interruptible: false }); restored.advance(75, { interruptible: false });
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(city.snapshot())); restored.dispose();
    } finally { city.dispose(); await rm(directory, { recursive: true, force: true }); }
  });
});
