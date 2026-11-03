import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { CheckpointStore, ColdHistoryStore, JournalStore, MemoryBudgetExceeded, MemoryCheckpointStorage, WarmArchiveStore, serializeSave, type CheckpointStorage } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { nodeSha256, writePortableFile } from '../tools/storage/node';

function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function blockingStorage() {
  const memory = new MemoryCheckpointStorage(), hold = gate(); let started = false;
  const storage: CheckpointStorage = { active: (...args) => memory.active(...args), read: (...args) => memory.read(...args), commit: (...args) => memory.commit(...args),
    async put(...args) { if (!started) { started = true; await hold.promise; } return memory.put(...args); } };
  return { memory, storage, hold, started: () => started };
}
function prepareArchives(s: Simulation) {
  const actors = Object.values(s.world.citizens), id = actors[2]!.id;
  const result = s.resolver.resolve([{ id: 'memory-runtime-fixture', source: 'verification', priority: 1, commands: [
    { type: 'money.transfer', from: actors[0]!.accountId, to: actors[1]!.accountId, amountCents: 5, reason: 'Persistent finite-account transfer' },
    { type: 'citizen.update', citizenId: id, patch: { memories: Array.from({ length: 20 }, (_, index) => ({ id: `runtime-memory:${index}`, at: s.world.time, kind: 'life', summary: `${index}: ` + 'A coastal biography 🌊. '.repeat(8), importance: .9 })) } },
    { type: 'citizen.die', citizenId: id, cause: 'Natural causes' },
  ] }]); expect(result.rejected).toEqual([]); return id;
}

describe('operational runtime memory budgets and complete persistence', () => {
  it('queues concurrent checkpoints before pausing the world, preserves rollback and admits them one at a time', async () => {
    const s = createSimulation({ population: 5, seed: 'runtime-budget-queue', workload: 'phase05' });
    const original = serializeSave(s.snapshot()), blocked = blockingStorage(), checkpoints = new CheckpointStore(blocked.storage, nodeSha256, { maxSegmentBytes: 2048 });
    const first = s.checkpoint(checkpoints, 'first'); await vi.waitFor(() => expect(blocked.started()).toBe(true));
    const second = s.checkpoint(checkpoints, 'second');
    expect(s.memory.inspect()).toMatchObject({ active: 1, queued: 1, peakActive: 1 });
    expect(() => s.advance(1)).toThrow('paused'); expect(() => s.snapshot()).toThrow('paused');
    expect(() => s.resolver.resolve([{ id: 'forbidden-while-persisting', source: 'test', priority: 1, commands: [{ type: 'flag.set', flag: 'must-not-commit', value: true }] }])).toThrow('paused');
    const metrics = s.memory.inspect(), rng = s.rng.snapshot(); expect(s.memory.inspect()).toEqual(metrics); expect(s.rng.snapshot()).toEqual(rng);
    blocked.hold.release(); await Promise.all([first, second]);
    expect(s.memory.inspect()).toMatchObject({ active: 0, queued: 0, reservedBytes: 0, peakActive: 1, completed: 2 });
    expect(serializeSave(s.snapshot())).toBe(original); expect(s.world.narrative.flags['must-not-commit']).toBeUndefined();
    const loadedFirst = await Simulation.fromCheckpoint(checkpoints, 'first'), loadedSecond = await Simulation.fromCheckpoint(checkpoints, 'second');
    expect(serializeSave(loadedFirst!.snapshot())).toBe(original); expect(serializeSave(loadedSecond!.snapshot())).toBe(original);
    s.dispose(); loadedFirst!.dispose(); loadedSecond!.dispose();
  });
  it('rejects oversized admission without writing and cancels queued work without disturbing the active checkpoint', async () => {
    const limited = createSimulation({ population: 4, seed: 'runtime-budget-refuse', workload: 'phase05', memoryBudget: { maxBytes: 1024, maxConcurrent: 1 } });
    const original = serializeSave(limited.snapshot()), untouched = new MemoryCheckpointStorage(), checkpoints = new CheckpointStore(untouched, nodeSha256);
    await expect(limited.checkpoint(checkpoints, 'oversized')).rejects.toBeInstanceOf(MemoryBudgetExceeded);
    expect(untouched.blobCount).toBe(0); expect(serializeSave(limited.snapshot())).toBe(original); expect(limited.memory.inspect()).toMatchObject({ active: 0, rejected: 1 }); limited.dispose();
    const s = createSimulation({ population: 4, seed: 'runtime-budget-cancel', workload: 'phase05' }), blocked = blockingStorage(), store = new CheckpointStore(blocked.storage, nodeSha256);
    const first = s.checkpoint(store, 'active'); await vi.waitFor(() => expect(blocked.started()).toBe(true));
    const controller = new AbortController(), waiting = s.checkpoint(store, 'cancelled', { signal: controller.signal });
    expect(s.memory.inspect().queued).toBe(1); controller.abort(new Error('queued checkpoint cancelled'));
    await expect(waiting).rejects.toThrow('queued checkpoint cancelled'); expect(s.memory.inspect()).toMatchObject({ active: 1, queued: 0, cancelled: 1 });
    blocked.hold.release(); await first; expect(await blocked.memory.active('cancelled')).toBeUndefined(); expect(await blocked.memory.active('active')).toBeDefined(); s.dispose();
  });
  it('rejects persistence requested inside event delivery and releases failed sink reservations', async () => {
    const s = createSimulation({ population: 4, seed: 'runtime-boundary-refuse', workload: 'phase05' }), memory = new MemoryCheckpointStorage(), store = new CheckpointStore(memory, nodeSha256);
    let nested!: Promise<unknown>;
    const off = s.bus.on('world.changed', () => { nested = s.checkpoint(store, 'nested'); });
    const result = s.resolver.resolve([{ id: 'trigger-event', source: 'test', priority: 1, commands: [{ type: 'flag.set', flag: 'trigger', value: true }] }]); off(); expect(result.rejected).toEqual([]);
    await expect(nested).rejects.toThrow('completed simulation/event boundary'); expect(memory.blobCount).toBe(0);
    const before = serializeSave(s.snapshot()), failed = new Error('real sink write failed');
    await expect(s.exportSave({ write() { throw failed; } })).rejects.toBe(failed);
    expect(s.memory.inspect()).toMatchObject({ active: 0, queued: 0, reservedBytes: 0, failedOperations: 1 }); expect(serializeSave(s.snapshot())).toBe(before);
    const at = s.world.time; s.advance(1, { interruptible: false }); expect(s.world.time).toBe(at + 1); s.dispose();
  });
  it('persists warm and cold dependencies through checkpoint, journal, portable export and further autonomous time', async () => {
    const s = createSimulation({ population: 8, seed: 'runtime-warm-cold-roundtrip', workload: 'phase05' }); prepareArchives(s); s.advance(60, { interruptible: false });
    const full = s.snapshot(), control = Simulation.fromSave(full), storage = new MemoryCheckpointStorage();
    await s.useHistoryStore(new ColdHistoryStore(storage, nodeSha256, { maxPageBytes: 2048, pageEntries: 3 }));
    await s.useWarmArchiveStore(new WarmArchiveStore(storage, nodeSha256, { maxPageBytes: 2048, maxValueBytes: 65536 }));
    expect((await s.archiveHistory({ keepRecent: 0 })).archivedTransactions).toBeGreaterThan(0);
    expect((await s.archiveWarmData()).archivedBiographies).toBe(1); expect(() => s.snapshot()).toThrow('snapshotAsync');
    const detachedStorage = new MemoryCheckpointStorage(), checkpoints = new CheckpointStore(detachedStorage, nodeSha256, { maxSegmentBytes: 4096 });
    await s.checkpoint(checkpoints, 'tiered'); const restored = (await Simulation.fromCheckpoint(checkpoints, 'tiered'))!;
    expect(restored.warmArchive).toBeDefined(); expect(restored.history).toBeDefined(); expect(serializeSave(await restored.snapshotAsync())).toBe(serializeSave(full));
    const journal = new JournalStore(checkpoints, nodeSha256); await s.initializeJournal(journal, 'tiered-journal'); s.advance(120, { interruptible: false });
    await s.commitJournal(journal, 'tiered-journal', '120-real-minutes'); const replayed = (await Simulation.fromJournal(journal, 'tiered-journal'))!;
    control.advance(120, { interruptible: false }); restored.advance(120, { interruptible: false });
    for (const sim of [s, restored, replayed]) expect(serializeSave(await sim.snapshotAsync())).toBe(serializeSave(control.snapshot()));
    const output: Uint8Array[] = []; const stats = await replayed.exportSave({ write(chunk) { output.push(chunk.slice()); } }, { chunkBytes: 509 });
    expect(Buffer.concat(output).toString('utf8')).toBe(serializeSave(control.snapshot())); expect(output.every(chunk => chunk.byteLength <= 509)).toBe(true); expect(stats.bytes).toBe(Buffer.concat(output).byteLength);
    for (const sim of [s, restored, replayed, control]) { expect(sim.bus.errors).toEqual([]); sim.dispose(); }
  });
  it('reclaims real registered archive caches when a complete portable stream needs the temporary byte budget', async () => {
    const s = createSimulation({ population: 4, seed: 'runtime-cache-reclaim', workload: 'phase05', memoryBudget: { maxBytes: 131072 } });
    const id = prepareArchives(s), full = s.snapshot(), storage = new MemoryCheckpointStorage();
    const history = new ColdHistoryStore(storage, nodeSha256, { maxPageBytes: 1024, pageEntries: 1, cacheBytes: 2048 });
    const warm = new WarmArchiveStore(storage, nodeSha256, { maxPageBytes: 1024, maxValueBytes: 8192, cacheBytes: 4096 });
    await s.useHistoryStore(history); await s.useWarmArchiveStore(warm); await s.archiveHistory({ keepRecent: 0 }); await s.archiveWarmData();
    await history.page(s.world); await warm.biography(s.world, id);
    expect(s.memory.inspect().cacheBytes).toBe(history.cacheBytes + warm.cacheBytes); expect(s.memory.inspect().cacheBytes).toBeGreaterThan(0);
    const chunks: Uint8Array[] = []; await s.exportSave({ write(chunk) { chunks.push(chunk.slice()); } }, { chunkBytes: 16384 });
    expect(s.memory.inspect().reclaimCalls).toBeGreaterThan(0); expect(s.memory.inspect().reclaimedBytes).toBeGreaterThan(0); expect(s.memory.inspect().peakReservedBytes).toBe(131072);
    expect(Buffer.concat(chunks).toString('utf8')).toBe(serializeSave(full)); expect(s.memory.inspect().active).toBe(0); s.dispose();
  });
  it('atomically writes portable Node files and keeps the prior file on export failure or cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-runtime-portable-')), destination = join(directory, 'save.json');
    const s = createSimulation({ population: 4, seed: 'runtime-portable-file', workload: 'phase05' });
    try {
      await writeFile(destination, 'prior known good save');
      await expect(writePortableFile(destination, async sink => { await sink.write(new TextEncoder().encode('{"partial":')); throw new Error('device interrupted'); })).rejects.toThrow('device interrupted');
      expect(await readFile(destination, 'utf8')).toBe('prior known good save'); expect(await readdir(directory)).toEqual(['save.json']);
      const controller = new AbortController();
      await expect(writePortableFile(destination, sink => s.exportSave({ async write(chunk) { await sink.write(chunk); controller.abort(new Error('file export cancelled')); } }, { signal: controller.signal }), { signal: controller.signal })).rejects.toThrow('file export cancelled');
      expect(await readFile(destination, 'utf8')).toBe('prior known good save'); expect(await readdir(directory)).toEqual(['save.json']);
      const stats = await writePortableFile(destination, sink => s.exportSave(sink));
      expect(await readFile(destination, 'utf8')).toBe(serializeSave(s.snapshot())); expect(stats.bytes).toBe(Buffer.byteLength(await readFile(destination, 'utf8'))); expect(await readdir(directory)).toEqual(['save.json']);
    } finally { s.dispose(); await rm(directory, { recursive: true, force: true }); }
  });
});
