import { describe, expect, it } from 'vitest';
import { MemoryCheckpointStorage, assertWorldIntegrity, serializeSave, type CheckpointStorage, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { WarmArchiveStore, applyWarmArchivePlan, assertWarmArchiveIntegrity, type WarmArchivePlan, type WarmArchiveState } from '../packages/core/src/storage/warm-archive';
import { nodeSha256 } from '../tools/storage/node';

const view = (simulation: Simulation): SaveSnapshot => ({ formatVersion: 1, world: simulation.world, rng: simulation.rng.snapshot(), scheduler: simulation.scheduler.snapshot() });
const warm = (simulation: Simulation): WarmArchiveState | undefined => (simulation.world as typeof simulation.world & { warmArchive?: WarmArchiveState }).warmArchive;
function archivedCitizens(seed = 'warm-biographies') {
  const simulation = createSimulation({ population: 12, seed, workload: 'phase05' }), ids = Object.keys(simulation.world.citizens).slice(0, 3);
  for (const [index, id] of ids.entries()) {
    const memories = Array.from({ length: index === 2 ? 1 : 40 }, (_, number) => ({ id: `biography-memory:${number}`, at: simulation.world.time, kind: 'life', summary: index === 2 ? 'brief' : `${number}: 🌊 ação café \\ \" ` + 'Long important autobiographical account. '.repeat(20), importance: 0.8 }));
    const result = simulation.resolver.resolve([{ id: `life-history:${id}`, source: 'warm-verification', priority: 1, commands: [
      { type: 'citizen.update', citizenId: id, patch: { memories } },
      { type: 'citizen.die', citizenId: id, cause: 'Natural causes', ...(index === 1 ? { pendingConsequences: ['inheritance:unsettled-estate'] } : {}) },
    ] }]); expect(result.rejected).toEqual([]);
  }
  return { simulation, ids };
}

describe('safe selective warm archives beyond the financial ledger', () => {
  it('offloads only resolved unpinned biography text, preserves every identity/counter and restores exact canonical order', async () => {
    const { simulation, ids } = archivedCitizens(), full = simulation.snapshot(), before = JSON.stringify(full), memory = new MemoryCheckpointStorage();
    const store = new WarmArchiveStore(memory, nodeSha256, { maxPageBytes: 1024, cacheBytes: 2048 });
    const revision = simulation.world.revision, nextId = simulation.world.nextId, rng = simulation.rng.snapshot(), scheduler = simulation.scheduler.snapshot(); let events = 0;
    const off = simulation.bus.on('world.changed', () => { events++; });
    const previousArchive = simulation.world.archives[ids[0]!]!, previousBiography = previousArchive.biography;
    const plan = await store.prepare(simulation.world); expect(JSON.stringify(simulation.snapshot())).toBe(before);
    expect(plan).toMatchObject({ archivedBiographies: 1, skippedPending: 1, skippedSmall: 1 }); expect(plan.writtenSegments).toBeGreaterThan(1);
    applyWarmArchivePlan(simulation.world, plan); off(); assertWorldIntegrity(simulation.world); assertWarmArchiveIntegrity(simulation.world);
    expect(simulation.world.archives[ids[0]!]!.biography).toEqual([]);
    expect(simulation.world.archives[ids[0]!]!).not.toBe(previousArchive); expect(previousArchive.biography).toBe(previousBiography);
    expect(previousBiography).toEqual(full.world.archives[ids[0]!]!.biography);
    expect(simulation.world.archives[ids[1]!]!).toEqual(full.world.archives[ids[1]!]!);
    expect(simulation.world.archives[ids[2]!]!).toEqual(full.world.archives[ids[2]!]!);
    expect(simulation.world.archives[ids[0]!]!.relationships).toEqual(full.world.archives[ids[0]!]!.relationships);
    expect(simulation.world.revision).toBe(revision); expect(simulation.world.nextId).toBe(nextId); expect(events).toBe(0);
    expect(simulation.rng.snapshot()).toEqual(rng); expect(simulation.scheduler.snapshot()).toEqual(scheduler);
    expect(warm(simulation)!.entries[0]!.segments.every(ref => ref.bytes <= 1024)).toBe(true);
    const biography = await store.biography(simulation.world, ids[0]!); expect(biography).toEqual(full.world.archives[ids[0]!]!.biography);
    biography![0] = 'inspector mutation'; expect(await store.biography(simulation.world, ids[0]!)).toEqual(full.world.archives[ids[0]!]!.biography);
    const detached = await store.hydrateSnapshot(view(simulation)); expect(serializeSave(detached)).toBe(serializeSave(full));
    expect(simulation.world.archives[ids[0]!]!.biography).toEqual([]); expect(store.cacheBytes).toBeLessThanOrEqual(2048);
    const repeated = await store.prepare(simulation.world); expect(repeated.archivedBiographies).toBe(0); applyWarmArchivePlan(simulation.world, repeated); simulation.dispose();
  });
  it('selectively streams one biography with bounded owned buffers and validates copied cold dependencies', async () => {
    const { simulation, ids } = archivedCitizens('warm-stream'), original = [...simulation.world.archives[ids[0]!]!.biography], memory = new MemoryCheckpointStorage();
    const store = new WarmArchiveStore(memory, nodeSha256, { maxPageBytes: 1024, cacheBytes: 1024 }); applyWarmArchivePlan(simulation.world, await store.prepare(simulation.world));
    const chunks: Uint8Array[] = []; for await (const chunk of store.streamBiography(simulation.world, ids[0]!)) { expect(chunk.byteLength).toBeLessThanOrEqual(1024); chunks.push(chunk); }
    expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toEqual(original); chunks[0]![0] = 0;
    expect(await store.biography(simulation.world, ids[0]!)).toEqual(original);
    const target = new MemoryCheckpointStorage(); await store.copyTo(simulation.world, target);
    const moved = new WarmArchiveStore(target, nodeSha256, { maxPageBytes: 1024 }); await moved.validate(simulation.world); expect(await moved.biography(simulation.world, ids[0]!)).toEqual(original);
    expect(await moved.biography(simulation.world, 'missing')).toBeUndefined();
    const concurrent = await Promise.all(Array.from({ length: 12 }, () => store.biography(simulation.world, ids[0]!)));
    expect(concurrent.every(value => JSON.stringify(value) === JSON.stringify(original))).toBe(true); expect(store.cacheBytes).toBeLessThanOrEqual(1024);
    store.clearCache(); expect(store.cacheBytes).toBe(0); simulation.dispose();
  });
  it('leaves all biographies hot after failed writes/readback or cancellation and rejects stale/forged/reused plans', async () => {
    const { simulation } = archivedCitizens('warm-failure'), before = serializeSave(simulation.snapshot()), memory = new MemoryCheckpointStorage();
    const failed: CheckpointStorage = { active: (...args) => memory.active(...args), commit: (...args) => memory.commit(...args), read: (...args) => memory.read(...args), async put() { throw Error('interrupted warm write'); } };
    await expect(new WarmArchiveStore(failed, nodeSha256).prepare(simulation.world)).rejects.toThrow('interrupted'); expect(serializeSave(simulation.snapshot())).toBe(before);
    const vanished = { ...failed, async put() { return true; }, async read() { return undefined; } };
    await expect(new WarmArchiveStore(vanished, nodeSha256).prepare(simulation.world)).rejects.toThrow('recoverable'); expect(serializeSave(simulation.snapshot())).toBe(before);
    const abort = new AbortController(); abort.abort(new Error('cancelled before archiving'));
    await expect(new WarmArchiveStore(memory, nodeSha256).prepare(simulation.world, { signal: abort.signal })).rejects.toThrow('cancelled');
    const store = new WarmArchiveStore(memory, nodeSha256), plan = await store.prepare(simulation.world);
    expect(() => applyWarmArchivePlan(simulation.world, { ...plan } as WarmArchivePlan)).toThrow('not prepared');
    simulation.advance(1, { interruptible: false }); expect(() => applyWarmArchivePlan(simulation.world, plan)).toThrow('stale');
    const fresh = await store.prepare(simulation.world); applyWarmArchivePlan(simulation.world, fresh); expect(() => applyWarmArchivePlan(simulation.world, fresh)).toThrow('already applied'); simulation.dispose();
  });
  it('rejects missing/corrupt content, invalid pin metadata and backwards high-water IDs without mutating input', async () => {
    const { simulation, ids } = archivedCitizens('warm-corruption'), memory = new MemoryCheckpointStorage(), store = new WarmArchiveStore(memory, nodeSha256, { maxPageBytes: 1024 });
    applyWarmArchivePlan(simulation.world, await store.prepare(simulation.world)); const thin = JSON.stringify(view(simulation)), ref = warm(simulation)!.entries[0]!.segments[0]!;
    await expect(new WarmArchiveStore(new MemoryCheckpointStorage(), nodeSha256, { maxPageBytes: 1024 }).validate(simulation.world)).rejects.toThrow('Missing or corrupt');
    const corrupted: CheckpointStorage = { active: (...args) => memory.active(...args), commit: (...args) => memory.commit(...args), put: (...args) => memory.put(...args), async read(key, maximum) { const bytes = await memory.read(key, maximum); if (bytes && key === `blobs/${ref.hash}`) bytes[0] = bytes[0]! ^ 1; return bytes; } };
    await expect(new WarmArchiveStore(corrupted, nodeSha256, { maxPageBytes: 1024 }).hydrateSnapshot(view(simulation))).rejects.toThrow('Missing or corrupt'); expect(JSON.stringify(view(simulation))).toBe(thin);
    const pinned = structuredClone(simulation.world); pinned.archives[ids[0]!]!.pendingConsequences.push('late-estate'); expect(() => assertWarmArchiveIntegrity(pinned)).toThrow('pending consequence');
    const backwards = structuredClone(simulation.world); backwards.nextId = warm(simulation)!.nextIdFloor - 1; expect(() => assertWarmArchiveIntegrity(backwards)).toThrow('high-water');
    const duplicate = structuredClone(simulation.world) as typeof simulation.world & { warmArchive: WarmArchiveState }; duplicate.warmArchive.entries.push(duplicate.warmArchive.entries[0]!); expect(() => assertWarmArchiveIntegrity(duplicate)).toThrow('Duplicate'); simulation.dispose();
  });
  it('produces the same future consequences as a fully hot save under the real scheduler and brains', async () => {
    const { simulation } = archivedCitizens('warm-continuity'), control = Simulation.fromSave(simulation.snapshot()), store = new WarmArchiveStore(new MemoryCheckpointStorage(), nodeSha256);
    applyWarmArchivePlan(simulation.world, await store.prepare(simulation.world));
    simulation.advance(1440, { interruptible: false }); control.advance(1440, { interruptible: false });
    const full = await store.hydrateSnapshot(view(simulation)); expect(serializeSave(full)).toBe(serializeSave(control.snapshot()));
    const resumed = Simulation.fromSave(full); resumed.advance(600, { interruptible: false }); control.advance(600, { interruptible: false });
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(control.snapshot())); expect(simulation.bus.errors).toEqual([]);
    simulation.dispose(); control.dispose(); resumed.dispose();
  });
});
