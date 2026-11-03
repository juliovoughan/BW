import { describe, expect, it } from 'vitest';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave,
  initializeEconomics, initializeIndustry, initializeMobility, initializeSociety, migrateDevelopment,
  type IndustryFacility, type SaveSnapshot, type WorldCommand, type WorldEventMap,
} from '@blackwater/core';
import { createWorld } from '../packages/simulation/src/world';
import { initializeLife } from '../packages/simulation/src/life';
import { initializeEconomicTransport, initializeTransport } from '../packages/simulation/src/transport';
import { IndustryEngine } from '../packages/simulation/src/industry';
import { MobilityEngine } from '../packages/simulation/src/mobility';
import { ObjectEngine } from '../packages/simulation/src/objects';
import { conservedTotals } from '../tools/benchmark/phase05-common';

/** Real clocks, resolver, industrial rates, objects and cargo; unrelated engines
 * are not installed so each tested invalidation has one attributable cause. */
function harness(save?: SaveSnapshot) {
  const seed = 'industry-selective-invalidation-v1', rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams(seed);
  const world = save ? structuredClone(save.world) : createWorld(seed, 30, rng);
  if (!save) { initializeLife(world); migrateDevelopment(world); initializeSociety(world); initializeTransport(world);
    initializeEconomics(world); initializeEconomicTransport(world); initializeMobility(world); initializeIndustry(world); }
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time), bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus);
  const ctx = { world, rng, scheduler, bus, resolver }, industry = new IndustryEngine(ctx), mobility = new MobilityEngine(ctx), objects = new ObjectEngine(ctx);
  industry.install(); mobility.install(); objects.install();
  const commit = (commands: WorldCommand[], source = 'invalidation-test') => resolver.resolve([{ id: `${source}:${world.revision}`, source, priority: 100, commands }]);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const facilities = () => world.industry!.facilities;
  const dispose = () => { industry.dispose(); mobility.dispose(); objects.dispose(); };
  return { ...ctx, industry, mobility, objects, commit, advance, facilities, dispose };
}
function transfer(from: string, to: string, goodId: string, quantity: number): WorldCommand[] {
  return [ { type: 'goods.adjust', ownerId: from, goodId, delta: -quantity, reason: 'Finite test transfer' },
    { type: 'goods.adjust', ownerId: to, goodId, delta: quantity, reason: 'Finite test transfer' } ];
}
function workingFarm() {
  const h = harness(); h.advance(60);
  const farm = h.facilities()['industry:farm']!, building = h.world.buildings[farm.buildingId]!, actorId = building.employees[0]!;
  expect(actorId).toBeDefined();
  expect(h.commit([
    { type: 'entity.move', actorId, to: building.position, reason: 'Initial worker at premises' },
    { type: 'citizen.update', citizenId: actorId, patch: { activity: { kind: 'working', targetId: building.id, startedAt: h.world.time, until: h.world.time + 120 }, nextDecisionAt: h.world.time + 120, lastUpdateAt: h.world.time } },
  ]).rejected).toEqual([]);
  h.advance(35);
  expect(h.world.life!.inventories[farm.buildingId]!.wheat).toBeGreaterThan(0);
  return { ...h, actorId, farmId: farm.id };
}
function touched(before: Record<string, IndustryFacility>, after: Record<string, IndustryFacility>): string[] {
  return Object.keys(after).filter(id => before[id] !== after[id]).sort();
}

describe('selective industrial context invalidation', () => {
  it('does not execute unrelated facilities when an NPC prepares and consumes a real meal', () => {
    const h = harness(), citizen = Object.values(h.world.citizens)[0]!, fridge = h.world.life!.objects[`object:${citizen.homeId}:fridge`]!;
    expect(h.commit([{ type: 'entity.move', actorId: citizen.id, to: fridge.position, reason: 'Initial meal position' }]).rejected).toEqual([]);
    const before = h.facilities(), totals = conservedTotals(h.world), count = h.world.industry!.stats.productionUpdates;
    expect(h.objects.use(citizen.id, fridge.id, 'eat').ok).toBe(true);
    expect(touched(before, h.facilities())).toEqual([]);
    expect(h.world.industry!.stats.productionUpdates).toBe(count);
    const mealAt = h.world.life!.activeActions[citizen.id]!.endsAt;
    const industrialTicks: number[] = [];
    const off = h.bus.on('world.changed', event => { if (event.commands.includes('industry.tick')) industrialTicks.push(event.at); });
    h.advance(mealAt - h.world.time);
    expect(h.world.life!.activeActions[citizen.id]).toBeUndefined(); expect(h.world.life!.stats.consumed).toBe(1);
    expect(industrialTicks.filter(at => at === mealAt)).toEqual([]);
    expect(conservedTotals(h.world)).toEqual(totals); expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world);
    off(); h.dispose();
  });

  it('invalidates the actual supplier on its own B2B dispatch and the actual customer on cargo arrival', () => {
    const h = workingFarm(), totals = conservedTotals(h.world), before = h.facilities();
    const stock = h.world.life!.inventories['industry:mill']!.wheat ?? 0;
    expect(h.industry.procure('industry:mill', 'wheat', stock + 1).ok).toBe(true);
    expect(touched(before, h.facilities())).toEqual(['industry:farm']);
    const shipment = Object.values(h.world.mobility!.shipments).find(s => s.toId === 'industry:mill' && s.status === 'in-transit')!;
    expect(shipment).toBeDefined();
    const dispatched = h.facilities(); h.advance(shipment.eta - h.world.time);
    expect(touched(dispatched, h.facilities())).toEqual(['industry:mill']);
    expect(h.world.mobility!.shipments[shipment.id]!.status).toBe('delivered');
    expect(conservedTotals(h.world)).toEqual(totals); expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world); h.dispose();
  });

  it('settles a former productive worker after death removes the current employee link', () => {
    const h = workingFarm(), before = h.facilities();
    expect(before[h.farmId]!.productionWorkerIds).toContain(h.actorId);
    expect(h.commit([{ type: 'citizen.die', citizenId: h.actorId, cause: 'Test incident', pendingConsequences: ['estate'] }]).rejected).toEqual([]);
    expect(h.world.buildings[h.farmId]!.employees).not.toContain(h.actorId);
    expect(touched(before, h.facilities())).toEqual([h.farmId]);
    expect(h.facilities()[h.farmId]!.productionWorkerIds).not.toContain(h.actorId);
    expect(h.facilities()[h.farmId]!.rateMilliBatches).toBe(0);
    expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world); h.dispose();
  });

  it('does not hide a queued external stock change behind an earlier own industry event', () => {
    const h = workingFarm(), totals = conservedTotals(h.world), mill = h.facilities()['industry:mill']!;
    let forwarded = false;
    const off = h.bus.on('world.changed', event => {
      if (event.source !== 'outer-transfer' || forwarded) return;
      forwarded = true;
      // Industry's reaction to the first transaction is already queued. This
      // later listener transfers the same finite unit before that queued event
      // is delivered; its new customer must still receive invalidation.
      expect(h.commit(transfer(h.world.player.id, mill.buildingId, 'wheat', 1), 'queued-transfer').rejected).toEqual([]);
    });
    expect(h.commit(transfer(h.farmId, h.world.player.id, 'wheat', 1), 'outer-transfer').rejected).toEqual([]);
    expect(forwarded).toBe(true); expect(h.facilities()[mill.id]).not.toBe(mill);
    expect(h.facilities()[mill.id]!.inputBudget).toBeGreaterThan(0);
    expect(conservedTotals(h.world)).toEqual(totals); expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world);
    off(); h.dispose();
  });

  it('rebuilds invalidation hints after loading without changing future state or RNG', () => {
    const h = workingFarm(), loaded = harness(createSave(h.world, h.rng, h.scheduler));
    const actor = Object.values(h.world.citizens).find(c => !Object.values(h.facilities()).some(f => h.world.buildings[f.buildingId]!.employees.includes(c.id)))!;
    const before = h.world.industry!.stats.productionUpdates, commands = transfer(actor.id, h.world.player.id, 'bread', 1);
    expect(h.commit(commands).rejected).toEqual([]); expect(loaded.commit(commands).rejected).toEqual([]);
    expect(h.world.industry!.stats.productionUpdates).toBe(before); expect(loaded.world.industry!.stats.productionUpdates).toBe(before);
    h.advance(30); loaded.advance(30);
    expect(createSave(loaded.world, loaded.rng, loaded.scheduler)).toEqual(createSave(h.world, h.rng, h.scheduler));
    expect(loaded.bus.errors).toEqual([]); expect(h.bus.errors).toEqual([]); h.dispose(); loaded.dispose();
  });
});
