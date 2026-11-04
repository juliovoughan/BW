import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CheckpointStore, ComputationalCacheSystem, JournalStore, assertWorldIntegrity, serializeSave,
  type ComputationalCacheBudget, type ComputationalCacheIdentity, type SaveSnapshot,
} from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../tools/storage/cache-node';
import { NodeCheckpointStorage, nodeSha256 } from '../tools/storage/node';

const identity: ComputationalCacheIdentity = {
  worldId: 'integration07-independent-canonical-lineage', branchId: 'initial-copy', schemaVersion: 1,
  rulesVersion: 'phase07-integration-v1', configurationHash: 'phase06-8-residents-fixed-config',
};
const preparation = { maxMs: 2000, maxOperations: 96, horizons: 3 as const };

function initialSave(): SaveSnapshot {
  const simulation = createSimulation({ seed: 'phase07-continuity-integration-v1', population: 8, workload: 'phase06' });
  try { return simulation.snapshot(); } finally { simulation.dispose(); }
}
function cacheAt(directory: string, selectedIdentity = identity, budget: Partial<ComputationalCacheBudget> = {}) {
  return new ComputationalCacheSystem(new NodeComputationalCacheStorage(directory), selectedIdentity,
    { hotBytes: 96 * 1024, pendingWriteBytes: 96 * 1024, maxSegmentBytes: 32768, maxEntryBytes: 16384, ...budget }, nodeCacheSha256);
}
function restored(save: SaveSnapshot, cache?: ComputationalCacheSystem, memoryOnly = false) {
  return Simulation.fromSave(save, cache || memoryOnly ? { causal: { cache, horizons: 3, maxOperations: 96,
    maxPreparationMs: 2000, maxResidentBytes: 96 * 1024, persistMinimumCostMs: 0 } } : {});
}
function digest(simulation: Simulation) {
  const save = simulation.snapshot();
  return { hash: createHash('sha256').update(serializeSave(save)).digest('hex'), rng: save.rng, scheduler: save.scheduler,
    knowledge: save.world.society!.actors, memory: Object.fromEntries(Object.values(save.world.citizens).map(citizen => [citizen.id, citizen.memories])) };
}
async function prepareWithoutEffects(simulation: Simulation, times = 1) {
  if (!simulation.causal) return;
  const before = serializeSave(simulation.snapshot());
  for (let index = 0; index < times; index++) await simulation.prepareCausalTurns(preparation);
  expect(serializeSave(simulation.snapshot())).toBe(before);
}
async function confirmedSequence(simulation: Simulation, times = 1) {
  await prepareWithoutEffects(simulation, times); simulation.advance(30, { interruptible: false });
  const marketId = Object.keys(simulation.world.life!.markets)[0]!;
  const price = simulation.world.life!.markets[marketId]!.prices.bread!;
  expect(simulation.resolver.resolve([{ id: 'integration07:price', source: 'test', priority: 50,
    commands: [{ type: 'market.price', buildingId: marketId, goodId: 'bread', priceCents: price + 10 }] }]).rejected).toEqual([]);
  await prepareWithoutEffects(simulation, times); simulation.advance(90, { interruptible: false });
  simulation.environment.startStorm('forest', 60);
  await prepareWithoutEffects(simulation, times); simulation.advance(120, { interruptible: false });
  assertWorldIntegrity(simulation.world); expect(simulation.bus.errors).toEqual([]);
  return digest(simulation);
}

describe('phase07 real runtime canonical continuity with persistent disposable computations', () => {
  it('matches the original scheduler after one or many preparations, disk reopen, complete deletion and corruption', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-integration07-matrix-'));
    const source = initialSave(), reference = restored(source);
    const expected = await confirmedSequence(reference); reference.dispose();
    try {
      for (const mode of ['memory-once', 'memory-repeated', 'turn-only', 'world-only', 'disk', 'reopened', 'deleted', 'corrupted'] as const) {
        const storageDirectory = join(directory, mode);
        let cache = mode.startsWith('memory') ? undefined : cacheAt(storageDirectory, identity,
          mode === 'turn-only' ? { worldDiskBytes: 0 } : mode === 'world-only' ? { turnDiskBytes: 0 } : {});
        let simulation = restored(source, cache, mode.startsWith('memory'));
        try {
          if (cache) {
            await prepareWithoutEffects(simulation);
            await cache.flush();
            const stats = cache.getCacheStats();
            if (mode === 'world-only') expect(stats.diskBytes.turn).toBe(0);
            else expect(stats.diskBytes.turn, `${mode}: Turn Cache was never persisted`).toBeGreaterThan(0);
            if (mode === 'turn-only') expect(stats.diskBytes.world).toBe(0);
            else expect(stats.diskBytes.world, `${mode}: World Cache was never persisted`).toBeGreaterThan(0);
            if (mode === 'reopened' || mode === 'deleted' || mode === 'corrupted') {
              simulation.dispose(); await cache.close();
              const store = new NodeComputationalCacheStorage(storageDirectory);
              if (mode === 'deleted') await rm(store.directory, { recursive: true, force: true });
              if (mode === 'corrupted') {
                for await (const file of store.list('')) await writeFile(join(store.directory, file.key), '{incomplete-cache-segment');
              }
              cache = cacheAt(storageDirectory); simulation = restored(source, cache);
              await prepareWithoutEffects(simulation);
              if (mode === 'reopened') expect(cache.getCacheStats().diskHits).toBeGreaterThan(0);
              if (mode === 'corrupted') expect(cache.getCacheStats().corruptSegments).toBeGreaterThan(0);
            }
          }
          expect(await confirmedSequence(simulation, mode === 'memory-repeated' ? 3 : 1), mode).toEqual(expected);
          expect(simulation.causal!.metrics().preparedOperations).toBeGreaterThan(0);
        } finally { simulation.dispose(); await cache?.close(); }
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 60_000);

  it('keeps checkpoint and journal recovery independent of both caches and cache cleanup', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-integration07-durable-'));
    const source = initialSave();
    const checkpoints = new CheckpointStore(new NodeCheckpointStorage(directory), nodeSha256, { maxSegmentBytes: 32768, cacheBytes: 0 });
    const journal = new JournalStore(checkpoints, nodeSha256, { checkpointEvery: 4 });
    const cache = cacheAt(directory), simulation = restored(source, cache);
    try {
      await simulation.initializeJournal(journal, 'confirmed-world');
      await prepareWithoutEffects(simulation, 2); await cache.flush();
      simulation.advance(120, { interruptible: false });
      await simulation.checkpoint(checkpoints, 'manual-save');
      const committed = await simulation.commitJournal(journal, 'confirmed-world', 'confirmed:120');
      const canonicalAtSave = digest(simulation);
      const manualCommit = await checkpoints.storage.active('manual-save');
      await prepareWithoutEffects(simulation); await cache.flush();
      const cacheDirectory = new NodeComputationalCacheStorage(directory).directory;
      expect((await readdir(cacheDirectory)).sort()).toEqual(['turn', 'world']);
      await cache.clearAllComputationalCaches();
      await rm(cacheDirectory, { recursive: true, force: true });
      expect(await checkpoints.storage.active('manual-save')).toBe(manualCommit);
      expect((await journal.inspect('confirmed-world'))!.headId).toBe(committed.headId);
      const manual = await Simulation.fromCheckpoint(checkpoints, 'manual-save');
      const recovered = await Simulation.fromJournal(journal, 'confirmed-world');
      expect(manual).toBeDefined(); expect(recovered).toBeDefined();
      try {
        expect(digest(manual!)).toEqual(canonicalAtSave); expect(digest(recovered!)).toEqual(canonicalAtSave);
        simulation.advance(120, { interruptible: false });
        manual!.advance(120, { interruptible: false }); recovered!.advance(120, { interruptible: false });
        expect(digest(manual!)).toEqual(digest(simulation)); expect(digest(recovered!)).toEqual(digest(simulation));
        assertWorldIntegrity(recovered!.world);
      } finally { manual?.dispose(); recovered?.dispose(); }
    } finally { simulation.dispose(); await cache.close(); await rm(directory, { recursive: true, force: true }); }
  }, 60_000);

  it('preserves a manual save and its future after cache-only disk files are removed in a different session', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-integration07-portable-'));
    const source = initialSave(), path = join(directory, 'manual-save.json');
    await writeFile(path, serializeSave(source));
    const cache = cacheAt(directory), simulation = restored(source, cache);
    let expected: ReturnType<typeof digest>;
    try { expected = await confirmedSequence(simulation); await cache.flush(); }
    finally { simulation.dispose(); await cache.close(); }
    try {
      await rm(new NodeComputationalCacheStorage(directory).directory, { recursive: true, force: true });
      const unchanged = await readFile(path, 'utf8'); expect(unchanged).toBe(serializeSave(source));
      const restoredWithoutCaches = restored(JSON.parse(unchanged) as SaveSnapshot);
      try { expect(await confirmedSequence(restoredWithoutCaches)).toEqual(expected!); }
      finally { restoredWithoutCaches.dispose(); }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 60_000);

  it('keeps save/load and arbitrarily divided advances equivalent while preparing between boundaries', async () => {
    const source = initialSave(), continuous = restored(source), firstSession = restored(source, undefined, true);
    try {
      continuous.advance(240, { interruptible: false });
      for (const minutes of [7, 23, 30, 60]) { await prepareWithoutEffects(firstSession, 2); firstSession.advance(minutes, { interruptible: false }); }
      const save = firstSession.snapshot(), serializedBefore = serializeSave(save); firstSession.dispose();
      const secondSession = restored(save, undefined, true);
      try {
        for (const minutes of [19, 41, 60]) { await prepareWithoutEffects(secondSession); secondSession.advance(minutes, { interruptible: false }); }
        expect(digest(secondSession)).toEqual(digest(continuous));
        expect(serializeSave(save)).toBe(serializedBefore);
        assertWorldIntegrity(secondSession.world);
      } finally { secondSession.dispose(); }
    } finally { continuous.dispose(); firstSession.dispose(); }
  }, 60_000);

  it('accounts both resident cache layers in Memory Budget and safely reclaims pending computations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-integration07-memory-'));
    const source = initialSave(), cache = cacheAt(directory);
    const simulation = Simulation.fromSave(source, { memoryBudget: { maxBytes: 256 * 1024, maxConcurrent: 1, maxQueued: 4 },
      causal: { cache, horizons: 3, maxResidentBytes: 64 * 1024, persistMinimumCostMs: 0 } });
    try {
      const before = serializeSave(simulation.snapshot());
      await prepareWithoutEffects(simulation);
      expect(cache.cacheBytes).toBeGreaterThan(0); expect(simulation.causal!.cacheBytes).toBeGreaterThan(0);
      expect(simulation.memory.inspect().cacheBytes).toBe(cache.cacheBytes + simulation.causal!.cacheBytes);
      await simulation.memory.run({ id: 'integration07:force-admission-reclaim', estimatedBytes: 256 * 1024 }, () => {
        expect(cache.cacheBytes).toBe(0); expect(simulation.causal!.cacheBytes).toBe(0);
      });
      expect(simulation.memory.inspect().reclaimedBytes).toBeGreaterThan(0);
      expect(simulation.memory.inspect().reservedBytes).toBe(0);
      expect(serializeSave(simulation.snapshot())).toBe(before);
    } finally { simulation.dispose(); await cache.close(); await rm(directory, { recursive: true, force: true }); }
  }, 60_000);
});
