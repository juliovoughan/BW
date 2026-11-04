import { describe, expect, it, vi } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, ComputationalCacheSystem, MemoryComputationalCacheStorage,
  assertWorldIntegrity, createSave, getEffectivePersonality, getSkillLevel, type BrainTier, type WorldEventMap } from '@blackwater/core';
import { CausalTurnScheduler, PopulationEngine, Simulation } from '@blackwater/simulation';
import { IndividualBrain, regionalContext, type SharedContext } from '../packages/simulation/src/population/brains';
import { shelterContext } from '../packages/simulation/src/population/shelter-context';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

/** A controlled real PopulationEngine run: fixed weather, finite original pantry,
 * and no unrelated producers/encounters. Only initial scenario fields are set.
 */
function shelteredPopulation(tier: BrainTier, energy = 80, cache?: ComputationalCacheSystem) {
  const original = Simulation.create({ seed: 'phase07-cts-storm-owned-pantry', population: 1, workload: 'phase06' });
  const saved = original.snapshot(); original.dispose(); const world = saved.world;
  const citizen = Object.values(world.citizens)[0]!, home = world.buildings[citizen.homeId]!;
  const contract = world.life!.jobs[citizen.id];
  if (contract) world.buildings[contract.workplaceId]!.employees = world.buildings[contract.workplaceId]!.employees.filter(id => id !== citizen.id);
  delete world.life!.jobs[citizen.id]; delete citizen.workplaceId; citizen.occupation = 'unemployed'; citizen.goals = citizen.goals.filter(goal => goal.kind !== 'work');
  citizen.origin = tier === 'individual' ? 'manual' : 'procedural'; citizen.brain = tier;
  citizen.position = { ...home.position }; citizen.needs = { hunger: 95, energy, social: 75, safety: 90 };
  citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time }; citizen.lastUpdateAt = world.time; citizen.nextDecisionAt = world.time;
  world.player.position = { ...home.position, x: home.position.x + (tier === 'individual' ? 100 : tier === 'batch' ? 1000 : 3000) };
  const region = world.regions[home.position.regionId]!; region.flood = 0; region.fire = 0; region.weather.condition = 'storm';
  expect(world.life!.inventories[citizen.id]!.bread).toBeGreaterThanOrEqual(2); assertWorldIntegrity(world);
  const bus = new EventBus<WorldEventMap>(), rng = RandomStreams.fromSnapshot(saved.rng), scheduler = new WorldScheduler(world.time), resolver = new StateResolver(world, bus);
  const causal = cache && new CausalTurnScheduler({ world, scheduler }, { cache, horizons: 3, maxOperations: 256, maxPreparationMs: 2000, persistMinimumCostMs: 0 });
  const engine = new PopulationEngine({ world, bus, rng, scheduler, resolver }, { causal }); engine.install();
  const snapshot = () => createSave(world, rng, scheduler), initialTotals = conservedTotals(world), initialConsumed = world.life!.stats.consumed;
  const context = () => {
    const actor = world.citizens[citizen.id]!, development = world.life!.development!.actors[actor.id]!;
    return { ...regionalContext(world, world.regions[actor.position.regionId]!, [actor]), ...shelterContext(world, actor),
      isWorkTime: false, serviceLevel: getSkillLevel(development.skills.service, world.time), communicationLevel: getSkillLevel(development.skills.communication, world.time),
      selfReliable: world.life!.development!.reputations[actor.position.regionId]?.[actor.id]?.reliable?.active ?? false };
  };
  const decisionActor = () => { const actor = world.citizens[citizen.id]!; return { ...actor, personality: getEffectivePersonality(world, actor.id) }; };
  return { world, citizen, home, scheduler, resolver, causal, rng, context, decisionActor, snapshot,
    consumed: () => world.life!.stats.consumed - initialConsumed,
    advance(minutes: number) { scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } }); assertConserved(world, initialTotals); assertWorldIntegrity(world); expect(bus.errors).toEqual([]); },
    dispose() { causal?.dispose(); engine.dispose(); } };
}

async function runSheltered(tier: BrainTier, energy: number, cache?: ComputationalCacheSystem) {
  const h = shelteredPopulation(tier, energy, cache);
  try {
    for (let elapsed = 0; elapsed < 120; elapsed += 20) {
      if (h.causal) {
        const before = h.snapshot(); await h.causal.prepare(); expect(h.snapshot()).toEqual(before);
      }
      h.advance(20);
    }
    await cache?.flush();
    return { save: h.snapshot(), consumed: h.consumed(), actor: structuredClone(h.world.citizens[h.citizen.id]!) };
  } finally { h.dispose(); }
}

function cacheFor(storage: MemoryComputationalCacheStorage) {
  return new ComputationalCacheSystem(storage, { worldId: 'storm-pantry-scenario', branchId: 'same-explicit-initial-state', schemaVersion: 1,
    rulesVersion: 'brain-shelter-v2', configurationHash: 'finite-original-pantry' });
}

describe('Phase07 causal preparation respects safe shelter and private pantry observations', () => {
  it.each(['individual', 'batch', 'simple'] as const)('keeps %s meals conservative and identical with CTS off, cached and reopened', async tier => {
    const expected = await runSheltered(tier, 80);
    expect(expected.consumed).toBeGreaterThan(0); expect(expected.actor.needs.hunger).toBeLessThan(95);
    const storage = new MemoryComputationalCacheStorage(), firstCache = cacheFor(storage);
    const cached = await runSheltered(tier, 80, firstCache); expect(cached.save).toEqual(expected.save); await firstCache.close();
    const reopened = cacheFor(storage), replay = await runSheltered(tier, 80, reopened);
    expect(replay.save).toEqual(expected.save); expect(reopened.getCacheStats().diskHits).toBeGreaterThan(0);
    await reopened.clearAllComputationalCaches(); await reopened.close();
    const emptyCache = cacheFor(storage); expect((await runSheltered(tier, 80, emptyCache)).save).toEqual(expected.save); await emptyCache.close();
  });

  it.each(['individual', 'batch', 'simple'] as const)('preserves %s recovery from exhaustion inside shelter with CTS enabled', async tier => {
    const expected = await runSheltered(tier, 20), cache = cacheFor(new MemoryComputationalCacheStorage());
    const prepared = await runSheltered(tier, 20, cache);
    expect(prepared.actor.needs.energy).toBeGreaterThan(20); expect(prepared.save).toEqual(expected.save); await cache.close();
  });

  it('invalidates a prepared meal when the actor no longer owns food without learning remote shop stock', async () => {
    const storage = new MemoryComputationalCacheStorage(), cache = cacheFor(storage), h = shelteredPopulation('individual', 80, cache);
    try {
      const privateKnowledge = structuredClone(h.world.society!.actors[h.citizen.id]!), rng = h.rng.snapshot();
      await h.causal!.prepare();
      const brain = new IndividualBrain(), diner = h.decisionActor(), initially = h.context(), compute = vi.fn((context: SharedContext) => brain.decide(diner, context));
      expect(h.causal!.decide(diner, 'individual', initially, compute).kind).toBe('eat'); expect(compute).not.toHaveBeenCalled();
      const bread = h.world.life!.inventories[h.citizen.id]!.bread!;
      const transfer = h.resolver.resolve([{ id: 'pantry-constraint-change', source: 'controlled-scenario', priority: 100, commands: [
        { type: 'goods.adjust', ownerId: h.citizen.id, goodId: 'bread', delta: -bread, reason: 'Food transferred out of the private pantry' },
        { type: 'goods.adjust', ownerId: 'world', goodId: 'bread', delta: bread, reason: 'Same finite food transferred into external ownership' },
      ] }]); expect(transfer.rejected).toEqual([]);
      const now = h.context(); expect(now).toMatchObject({ shelteredAtHome: true, hasOwnedMeal: false });
      const replan = vi.fn((context: SharedContext) => brain.decide(h.decisionActor(), context));
      expect(h.causal!.decide(h.decisionActor(), 'individual', now, replan).kind).toBe('shelter'); expect(replan).toHaveBeenCalledOnce();
      expect(h.causal!.metrics().invalidatedIntentions).toBeGreaterThan(0);
      expect(h.world.society!.actors[h.citizen.id]!).toEqual(privateKnowledge); expect(h.rng.snapshot()).toEqual(rng);
      // Existing retail goods cannot be consumed by a citizen who remains inside
      // shelter without owning a meal; the ordinary planner must not shop remotely.
      h.advance(120); expect(h.consumed()).toBe(0); expect(h.world.citizens[h.citizen.id]!.needs.hunger).toBeGreaterThanOrEqual(95);
    } finally { h.dispose(); await cache.close(); }
  });

  it('uses v2 turn operation identities so old prepared decision records remain incompatible', async () => {
    const written: string[] = [], h = shelteredPopulation('individual', 80, cacheFor(new MemoryComputationalCacheStorage()));
    const real = h.causal!;
    // Observe only disposable requests; no canonical method or brain is replaced.
    const cache = cacheFor(new MemoryComputationalCacheStorage()), put = cache.put.bind(cache);
    cache.put = async (namespace, request, value, options) => { written.push(request.operationId); return put(namespace, request, value, options); };
    const observing = new CausalTurnScheduler({ world: h.world, scheduler: h.scheduler }, { cache, maxOperations: 256, maxPreparationMs: 2000, persistMinimumCostMs: 0 });
    try {
      const before = h.snapshot(); await observing.prepare(); expect(h.snapshot()).toEqual(before);
      expect(written.some(id => id.startsWith('brain-intention:v2:'))).toBe(true);
      expect(written.some(id => id.startsWith('brain-intention:v1:'))).toBe(false); real.clearCache();
    } finally { observing.dispose(); h.dispose(); await cache.close(); }
  });
});
