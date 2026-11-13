import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ComputationalCacheSystem, MemoryComputationalCacheStorage, assertWorldIntegrity, serializeSave,
  type ComputationalCacheIdentity, type SaveSnapshot,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { nodeCacheSha256 } from '../tools/storage/cache-node';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';
import { createRecoveryScenario } from '../tools/benchmark/phase09-scenarios';

const preparation = { horizons: 3 as const, maxOperations: 128, maxMs: 2000 };

function pendingRecovery() {
  const fixture = createRecoveryScenario({ population: 10, scenario: 'cash-zero' });
  try {
    fixture.simulation.advance(21, { interruptible: false });
    const actor = fixture.simulation.recovery.actor(fixture.focalId);
    expect(actor?.objective?.action).toBe('eat');
    expect(actor?.failures.some(failure => failure.reason === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(actor?.subgoals.some(goal => goal.purpose === 'food' && (goal.status === 'blocked' || goal.status === 'waiting'))).toBe(true);
    expect(actor?.subgoals.some(goal => goal.purpose === 'income')).toBe(true);
    return { source: fixture.simulation.snapshot(), focalId: fixture.focalId };
  } finally { fixture.simulation.dispose(); }
}

function identityFor(source: SaveSnapshot): ComputationalCacheIdentity {
  const sourceHash = createHash('sha256').update(serializeSave(source)).digest('hex');
  return { worldId: `phase09-active-recovery:${sourceHash}`, branchId: 'same-explicit-pending-save', schemaVersion: 1,
    rulesVersion: 'phase09-active-recovery-da2b19c', configurationHash: sourceHash };
}
function cacheFor(storage: MemoryComputationalCacheStorage, identity: ComputationalCacheIdentity) {
  // The backing adapter survives cache instances. These tests exercise the
  // persisted segment protocol, while existing Node/IndexedDB tests cover the
  // operating-system adapters themselves.
  return new ComputationalCacheSystem(storage, identity, {
    hotBytes: 96 * 1024, pendingWriteBytes: 96 * 1024, maxSegmentBytes: 32768, maxEntryBytes: 16384,
  }, nodeCacheSha256);
}
function restored(source: SaveSnapshot, cache?: ComputationalCacheSystem, memoryOnly = false) {
  return Simulation.fromSave(source, cache || memoryOnly ? { causal: { cache, horizons: 3, maxOperations: 128,
    maxPreparationMs: 2000, maxResidentBytes: 96 * 1024, persistMinimumCostMs: 0 } } : {});
}
async function prepareFrozen(simulation: Simulation, repetitions = 1) {
  const before = serializeSave(simulation.snapshot()), rng = simulation.rng.snapshot();
  const { time, revision } = simulation.world;
  for (let index = 0; index < repetitions; index++) await simulation.prepareCausalTurns(preparation);
  expect(simulation.world.time).toBe(time); expect(simulation.world.revision).toBe(revision);
  expect(simulation.rng.snapshot()).toEqual(rng);
  expect(serializeSave(simulation.snapshot())).toBe(before);
}
async function advancePrepared(simulation: Simulation, minutes: number, repetitions = 1) {
  for (let elapsed = 0; elapsed < minutes;) {
    await prepareFrozen(simulation, repetitions);
    const step = Math.min(30, minutes - elapsed);
    simulation.advance(step, { interruptible: false }); elapsed += step;
  }
}

describe('Phase09 active recovery remains independent of CTS and disposable computational caches', () => {
  it('matches conventional recovery after one or repeated preparations, persisted segments, reopen and deletion', async () => {
    const { source, focalId } = pendingRecovery(), serializedSource = serializeSave(source);
    const totals = conservedTotals(source.world), identity = identityFor(source);
    const conventional = restored(source);
    let expected: string;
    try {
      conventional.advance(360, { interruptible: false });
      expected = serializeSave(conventional.snapshot());
      expect(conventional.world.recovery!.stats.preventedRetries).toBeGreaterThan(0);
      assertConserved(conventional.world, totals); assertWorldIntegrity(conventional.world);
      expect(conventional.bus.errors).toEqual([]);
    } finally { conventional.dispose(); }

    for (const mode of ['memory-once', 'memory-repeated', 'persisted', 'reopened', 'deleted'] as const) {
      const backing = new MemoryComputationalCacheStorage();
      let cache = mode.startsWith('memory') ? undefined : cacheFor(backing, identity);
      let simulation = restored(source, cache, mode.startsWith('memory'));
      try {
        expect(simulation.recovery.actor(focalId)).toEqual(source.world.recovery!.actors[focalId]);
        const repetitions = mode === 'memory-repeated' ? 3 : 1;
        await advancePrepared(simulation, 60, repetitions);
        if (cache && (mode === 'reopened' || mode === 'deleted')) {
          await prepareFrozen(simulation, 2); await cache.flush();
          const partial = simulation.snapshot(), savedPartial = serializeSave(partial);
          simulation.dispose(); await cache.close();
          cache = cacheFor(backing, identity);
          if (mode === 'deleted') {
            await cache.clearAllComputationalCaches({ allIdentities: true });
            expect((await cache.validateCache()).checkedEntries).toBe(0);
          }
          simulation = restored(partial, cache);
          expect(serializeSave(simulation.snapshot())).toBe(savedPartial);
          await prepareFrozen(simulation);
          if (mode === 'reopened') expect(cache.getCacheStats().diskHits).toBeGreaterThan(0);
        }
        await advancePrepared(simulation, 300, repetitions); await cache?.flush();
        expect(serializeSave(simulation.snapshot()), mode).toBe(expected!);
        expect(serializeSave(source)).toBe(serializedSource);
        expect(simulation.causal!.metrics().preparedOperations).toBeGreaterThan(0);
        if (cache) {
          expect(cache.getCacheStats().diskBytes.turn, `${mode}: no Turn Cache segment was written`).toBeGreaterThan(0);
          expect(cache.getCacheStats().diskBytes.world, `${mode}: no World Cache segment was written`).toBeGreaterThan(0);
        }
        assertConserved(simulation.world, totals); assertWorldIntegrity(simulation.world);
        expect(simulation.bus.errors).toEqual([]);
      } finally { simulation.dispose(); await cache?.close(); }
    }
  }, 30_000);
});
