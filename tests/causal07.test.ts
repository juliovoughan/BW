import { describe, expect, it } from 'vitest';
import { CausalTurnScheduler, createSimulation, Simulation } from '@blackwater/simulation';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity,
  createSave, initializeEconomics, initializeMobility, initializeSociety, migrateDevelopment,
  planJourney, serializeSave, type FactClaim, type SaveSnapshot, type WorldCommand, type WorldEventMap,
} from '@blackwater/core';
import { fixtureWorld } from '../packages/core/src/test-fixture';
import { initializeLife } from '../packages/simulation/src/life';
import { EconomyEngine, planPurchase } from '../packages/simulation/src/economy';
import { SocialEngine } from '../packages/simulation/src/society';
import { MobilityEngine } from '../packages/simulation/src/mobility';
import { initializeTransport } from '../packages/simulation/src/transport';

/**
 * The same concrete resolver, scheduler and subsystem engines used by Simulation.
 * No background encounter/production engine is installed: each test controls the
 * available information channel and physical resource independently.
 */
function harness(save?: SaveSnapshot) {
  const world = save ? structuredClone(save.world) : fixtureWorld();
  if (!save) {
    world.regions.forest = { ...structuredClone(world.regions.coast!), id: 'forest', name: 'Forest', biome: 'forest', center: { x: 5000, y: 5000, regionId: 'forest' } };
    initializeLife(world); migrateDevelopment(world); initializeSociety(world); initializeTransport(world); initializeEconomics(world); initializeMobility(world);
    world.society!.settings.distortionChance = 0;
    world.life!.markets.shop!.opensAt = 0; world.life!.markets.shop!.closesAt = 1439;
    world.life!.inventories.shop!.bread = 1;
    world.life!.inventories.alice!.bread = 0; world.life!.inventories.bob!.bread = 0;
  }
  const rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams(world.seed);
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time);
  const bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus), context = { world, rng, scheduler, bus, resolver };
  const economy = new EconomyEngine(context), social = new SocialEngine(context), mobility = new MobilityEngine(context); mobility.install();
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `causal07:${world.revision}`, source: 'causal-integration', priority: 100, commands }]);
  const move = (actorId: string, regionId: 'coast' | 'forest', x = regionId === 'coast' ? 50 : 5000, y = regionId === 'coast' ? 10 : 5000) => {
    expect(commit([{ type: 'entity.move', actorId, to: { x, y, regionId }, reason: 'Controlled scenario location' }]).rejected).toEqual([]);
  };
  const observe = (id: string, witnessId: string, label: string) => {
    const witness = witnessId === world.player.id ? world.player : world.citizens[witnessId]!;
    expect(commit([{ type: 'social.fact', fact: { id, at: world.time, regionId: witness.position.regionId, entityIds: [witnessId], claim: { type: 'incident', subjectId: witnessId, label }, origin: 'observation', importance: 1, disclosure: 'public', transmissions: 0 }, witnessIds: [witnessId] }]).rejected).toEqual([]);
  };
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const snapshot = () => createSave(world, rng, scheduler);
  const money = () => Object.values(world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
  return { ...context, economy, social, mobility, commit, move, observe, advance, snapshot, money };
}

describe('phase07 causal boundaries through real physical transactions and information channels', () => {
  it('keeps a distant bread intention and old information after the player buys the final unit', () => {
    const h = harness(); h.move('bob', 'coast');
    h.observe('bread-was-observed', 'bob', 'The bakery had one bread when I visited.');
    h.move('bob', 'forest');
    expect(h.commit([{ type: 'citizen.update', citizenId: 'bob', patch: { goals: [{ id: 'get-bread', kind: 'eat', targetId: 'shop', priority: 85 }] } }]).rejected).toEqual([]);
    const intention = structuredClone(h.world.citizens.bob!.goals), knowledge = structuredClone(h.world.society!.actors.bob!), rng = h.rng.snapshot(), total = h.money();
    expect(h.economy.buy('player', 'shop', 'bread', 1).ok).toBe(true);
    expect(h.world.life!.inventories.shop!.bread).toBe(0);
    expect(h.world.citizens.bob!.goals).toEqual(intention);
    expect(h.world.society!.actors.bob!).toEqual(knowledge);
    expect(h.rng.snapshot()).toEqual(rng); expect(h.money()).toBe(total);
    // Only the physical attempt after arriving checks current stock; intention
    // persistence never grants permission to create a second bread.
    h.move('bob', 'coast');
    const beforeGoods = structuredClone(h.world.life!.inventories), beforeMoney = h.money();
    expect(h.economy.buy('bob', 'shop', 'bread', 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/stock/i) });
    expect(h.world.life!.inventories).toEqual(beforeGoods); expect(h.money()).toBe(beforeMoney);
    assertWorldIntegrity(h.world); h.mobility.dispose();
  });

  it('delivers scarcity information at an actual scheduled encounter and never before its channel executes', () => {
    const h = harness(); h.move('alice', 'coast'); h.move('bob', 'coast');
    expect(h.economy.buy('player', 'shop', 'bread', 1).ok).toBe(true);
    h.observe('seller-stockout', 'alice', 'The last bread has been sold.');
    expect(h.world.society!.actors.bob!.knowledge['seller-stockout']).toBeUndefined();
    const startsAt = h.world.time, deliveryAt = startsAt + 30;
    h.scheduler.register('test.actual-conversation', () => { expect(h.social.encounter('alice', 'bob').ok).toBe(true); });
    h.scheduler.schedule({ id: 'supplier-meeting', kind: 'test.actual-conversation', dueAt: deliveryAt, priority: 100, payload: null });
    h.advance(29);
    expect(h.world.society!.actors.bob!.knowledge['seller-stockout']).toBeUndefined();
    h.advance(1);
    const received = h.world.society!.actors.bob!.knowledge['seller-stockout']!;
    expect(received.learnedAt).toBe(deliveryAt); expect(received.source).toEqual({ kind: 'person', id: 'alice' });
    expect(received.hops).toBe(1); expect(h.world.society!.facts['seller-stockout']!.transmissions).toBe(1);
    // Save/load preserves when and how information was actually acquired.
    const restored = harness(h.snapshot());
    expect(restored.world.society!.actors.bob!).toEqual(h.world.society!.actors.bob!);
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(h.snapshot()));
    assertWorldIntegrity(h.world); h.mobility.dispose(); restored.mobility.dispose();
  });

  it('rejects a physically obsolete route without correcting an absent traveller belief or erasing its goal', () => {
    const h = harness(); h.move('bob', 'coast');
    h.observe('route-was-open', 'bob', 'The coast to forest road was accessible.');
    const destination = h.world.regions.forest!.center;
    expect(h.commit([{ type: 'citizen.update', citizenId: 'bob', patch: { goals: [{ id: 'visit-forest', kind: 'explore', priority: 70 }] } }]).rejected).toEqual([]);
    const prepared = planJourney(h.world, 'bob', destination, 'other'); expect(prepared.ok).toBe(true);
    const knowledge = structuredClone(h.world.society!.actors.bob!), goals = structuredClone(h.world.citizens.bob!.goals);
    const closed = prepared.journey!.route.linkIds[0]!;
    expect(h.mobility.closeLink(closed, h.world.time + 180).ok).toBe(true);
    const before = serializeSave(h.snapshot());
    expect(h.commit(prepared.commands).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.world.mobility!.journeys.bob).toBeUndefined();
    expect(h.world.society!.actors.bob!).toEqual(knowledge); expect(h.world.citizens.bob!.goals).toEqual(goals);
    expect(h.money()).toBeGreaterThan(0); assertWorldIntegrity(h.world); h.mobility.dispose();
  });

  it('retains a legitimately distorted belief separately from objective truth across preparation, inspection and save/load', async () => {
    const h = harness(); h.move('alice', 'coast'); h.move('bob', 'coast');
    h.observe('stock-rumor', 'alice', 'The bakery has bread.');
    const incorrect: FactClaim = { type: 'incident', subjectId: 'alice', label: 'The bakery has no bread.' };
    expect(h.commit([{ type: 'social.encounter', sequence: h.world.society!.nextEncounterSequence, a: 'alice', b: 'bob', kind: 'conversation', reason: 'A nearby source shared a distorted stock report.', transmissions: [{ from: 'alice', to: 'bob', factId: 'stock-rumor', claim: incorrect, confidence: .5, distorted: true }] }]).rejected).toEqual([]);
    expect(h.world.life!.inventories.shop!.bread).toBe(1);
    expect(h.world.society!.facts['stock-rumor']!.claim).toMatchObject({ label: 'The bakery has bread.' });
    expect(h.world.society!.actors.bob!.beliefs['stock-rumor']!.claim).toEqual(incorrect);
    h.scheduler.register('causal.predictable-boundary', () => undefined);
    h.scheduler.schedule({ id: 'causal:current-boundary', kind: 'causal.predictable-boundary', dueAt: h.world.time });
    const causal = new CausalTurnScheduler(h, { horizons: 3, maxOperations: 48, persistMinimumCostMs: 0 });
    const before = serializeSave(h.snapshot());
    await causal.prepare({ maxMs: 2000, maxOperations: 48 });
    await causal.prepare({ maxMs: 2000, maxOperations: 48 });
    h.social.inspect('bob');
    expect(serializeSave(h.snapshot())).toBe(before);
    const restored = harness(h.snapshot());
    expect(restored.world.society!.actors.bob!.beliefs['stock-rumor']!.claim).toEqual(incorrect);
    expect(restored.world.society!.facts['stock-rumor']!.claim).not.toEqual(incorrect);
    assertWorldIntegrity(restored.world); causal.dispose(); h.mobility.dispose(); restored.mobility.dispose();
  });

  it('allows two stale purchase intentions but confirms only one sale, with no automatic remote information', () => {
    const h = harness(); h.move('alice', 'coast'); h.move('bob', 'coast');
    h.observe('last-bread', 'alice', 'One bread remains in the bakery.');
    expect(h.social.encounter('alice', 'bob').ok).toBe(true);
    const a = planPurchase(h.world, 'alice', 'shop', 'bread', 1), b = planPurchase(h.world, 'bob', 'shop', 'bread', 1);
    expect(a.ok && b.ok).toBe(true);
    const knowledgeBefore = structuredClone(h.world.society!.actors.bob!), moneyBefore = h.money();
    const outcome = h.resolver.resolve([
      { id: 'buyer-alice', source: 'economy', priority: 50, commands: a.commands },
      { id: 'buyer-bob', source: 'economy', priority: 50, commands: b.commands },
    ]);
    expect(outcome.accepted).toHaveLength(1); expect(outcome.rejected).toHaveLength(1);
    expect(h.world.life!.inventories.shop!.bread).toBe(0);
    expect((h.world.life!.inventories.alice!.bread ?? 0) + (h.world.life!.inventories.bob!.bread ?? 0)).toBe(1);
    expect(h.money()).toBe(moneyBefore); expect(h.world.life!.stats.trades).toBe(1);
    expect(h.world.society!.actors.bob!).toEqual(knowledgeBefore);
    expect(h.economy.buy('bob', 'shop', 'bread', 1).ok).toBe(false);
    const observationId = `stockout:bob:shop:bread:${h.world.time}`;
    expect(h.world.society!.actors.bob!.knowledge[observationId]?.source).toEqual({ kind: 'witness', id: 'bob' });
    expect(h.world.society!.actors.alice!.knowledge[observationId]).toBeUndefined();
    // The failed local attempt is the earliest legitimate opportunity to learn
    // about scarcity. Prior objective inventory changes did not send knowledge.
    assertWorldIntegrity(h.world); h.mobility.dispose();
  });

  it('does not change distant beliefs, needs, goals, decision time or RNG when an unrelated regional price changes', () => {
    const h = harness(); h.move('bob', 'forest');
    h.observe('remote-experience', 'bob', 'I plan to visit the coast shop later.');
    expect(h.commit([{ type: 'citizen.update', citizenId: 'bob', patch: { goals: [{ id: 'buy-later', kind: 'eat', targetId: 'shop', priority: 80 }], nextDecisionAt: h.world.time + 120 } }]).rejected).toEqual([]);
    const physical = structuredClone(h.world.citizens.bob!), social = structuredClone(h.world.society!.actors.bob!), rng = h.rng.snapshot(), beforeAt = h.world.time;
    expect(h.commit([{ type: 'market.price', buildingId: 'shop', goodId: 'bread', priceCents: 250 }]).rejected).toEqual([]);
    expect(h.world.citizens.bob!).toEqual(physical); expect(h.world.society!.actors.bob!).toEqual(social);
    expect(h.world.time).toBe(beforeAt); expect(h.rng.snapshot()).toEqual(rng);
    assertWorldIntegrity(h.world); h.mobility.dispose();
  });
});


describe('phase07 causal observations in the full Simulation runtime', () => {
  it('does not broadcast a sold-out shop during preparation, then learns from a real failed local purchase exactly once', async () => {
    const seed = createSimulation({ seed: 'phase07-runtime-stockout-observation', workload: 'phase06', population: 8 });
    const save = seed.snapshot(); seed.dispose();
    const marketId = Object.keys(save.world.life!.markets)[0]!, market = save.world.buildings[marketId]!;
    const actorId = Object.keys(save.world.citizens).at(-1)!, actor = save.world.citizens[actorId]!;
    save.world.life!.inventories[marketId]!.bread = 1;
    save.world.player.position = { ...market.position };
    actor.position = { ...save.world.regions.forest!.center };
    const sim = Simulation.fromSave(save, { causal: { horizons: 3, maxOperations: 96, persistMinimumCostMs: 0 } });
    expect(sim.autonomy!.assignGoal(actorId, 'provision', { targetId: marketId }).ok).toBe(true);
    const cognitive = structuredClone(sim.world.society!.actors[actorId]!), objective = structuredClone(sim.world.autonomy!.actors[actorId]!);
    const beforeSalePreparation = serializeSave(sim.snapshot());
    await sim.prepareCausalTurns({ horizons: 3, maxOperations: 96, maxMs: 2000 });
    expect(serializeSave(sim.snapshot())).toBe(beforeSalePreparation);
    expect(sim.economy.buy(sim.world.player.id, marketId, 'bread', 1).ok).toBe(true);
    expect(sim.world.life!.inventories[marketId]!.bread).toBe(0);
    expect(sim.world.society!.actors[actorId]!).toEqual(cognitive);
    expect(sim.world.autonomy!.actors[actorId]!).toEqual(objective);
    const afterSaleBeforePhysicalDiscovery = serializeSave(sim.snapshot());
    await sim.prepareCausalTurns({ horizons: 3, maxOperations: 96, maxMs: 2000 });
    await sim.prepareCausalTurns({ horizons: 3, maxOperations: 96, maxMs: 2000 });
    expect(serializeSave(sim.snapshot())).toBe(afterSaleBeforePhysicalDiscovery);
    expect(sim.world.society!.actors[actorId]!).toEqual(cognitive);
    expect(sim.world.autonomy!.actors[actorId]!).toEqual(objective);
    expect(sim.economy.buy(actorId, marketId, 'bread', 1).ok).toBe(false);
    expect(sim.world.society!.actors[actorId]!).toEqual(cognitive);
    const moved = sim.resolver.resolve([{ id: 'buyer-arrived-for-controlled-observation', source: 'test', priority: 100, commands: [{ type: 'entity.move', actorId, to: { ...market.position }, reason: 'Controlled test initial arrival at market' }] }]);
    expect(moved.rejected).toEqual([]);
    expect(sim.economy.buy(actorId, marketId, 'bread', 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/stock/i) });
    const factId = `stockout:${actorId}:${marketId}:bread:${sim.world.time}`;
    const information = sim.world.society!.actors[actorId]!.knowledge[factId]!;
    expect(information.source).toEqual({ kind: 'witness', id: actorId });
    expect(information.learnedAt).toBe(sim.world.time);
    expect(sim.world.society!.facts[factId]!.claim).toMatchObject({ type: 'incident', label: `market-stockout:${marketId}:bread` });
    expect(sim.world.society!.actors[sim.world.player.id]!.knowledge[factId]).toBeUndefined();
    expect(sim.world.life!.inventories[marketId]!.bread).toBe(0);
    const afterObservation = serializeSave(sim.snapshot());
    expect(sim.economy.buy(actorId, marketId, 'bread', 1).ok).toBe(false);
    expect(serializeSave(sim.snapshot())).toBe(afterObservation);
    const restored = Simulation.fromSave(sim.snapshot());
    expect(restored.world.society!.actors[actorId]!.knowledge[factId]).toEqual(information);
    expect(restored.world.autonomy!.actors[actorId]!.goals).toEqual(sim.world.autonomy!.actors[actorId]!.goals);
    assertWorldIntegrity(sim.world); assertWorldIntegrity(restored.world); sim.dispose(); restored.dispose();
  });
});
