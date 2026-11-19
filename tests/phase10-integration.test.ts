import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CheckpointStore, MemoryCheckpointStorage, assertWorldIntegrity, isInTransit,
  pantryInventoryId, parseSave, serializeSave, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';
import { nodeSha256 } from '../tools/storage/node';

const seed = 'phase10-integration';
const resident = 'npc-00003';
const shop = 'work-coast-0001';
const evening = 18 * 60 + 30;
const advance = (simulation: Simulation, minutes: number) => simulation.advance(minutes, { interruptible: false });
const hash = (simulation: Simulation) => createHash('sha256').update(serializeSave(simulation.snapshot())).digest('hex');

function commit(simulation: Simulation, commands: WorldCommand[]) {
  const result = simulation.resolver.resolve([{
    id: `food10-fixture:${simulation.world.revision}`, source: 'food10-initial-conditions', priority: 100, commands,
  }]);
  expect(result.rejected).toEqual([]);
}

function removeCarriedFood(world: WorldState, actorId: string): WorldCommand[] {
  const life = world.life!;
  const commands: WorldCommand[] = [];
  for (const [goodId, quantity] of Object.entries(life.inventories[actorId]!)) {
    if (quantity > 0 && life.goods[goodId]!.nutrition >= 10) commands.push(
      { type: 'goods.adjust', ownerId: actorId, goodId, delta: -quantity, reason: 'Initial food held by the exterior' },
      { type: 'goods.adjust', ownerId: 'world', goodId, delta: quantity, reason: 'Retained initial food' },
    );
  }
  return commands;
}

/** Build a shared baseline by letting the real city reach the fixture's time.
 * Place the focal resident at a safe home, and redistribute existing resources.
 * The time, store schedule, food production, needs rates and subsequent actions
 * use the ordinary simulation in all runs.
 */
function prepare(at = evening, options: { hunger?: number; cashless?: boolean; storm?: boolean } = {}) {
  const simulation = Simulation.create({ workload: 'phase09', seed, population: 10 });
  const { world } = simulation;
  advance(simulation, at - world.time);
  const citizen = world.citizens[resident]!, life = world.life!, home = world.buildings[citizen.homeId]!;
  const before = conservedTotals(world);
  if (life.jobs[resident]) expect(simulation.employment.quit(resident).ok).toBe(true);
  expect(isInTransit(world, resident)).toBe(false);
  const region = world.regions[home.position.regionId]!, weather = region.weather;
  const commands: WorldCommand[] = [
    { type: 'entity.move', actorId: citizen.id, to: { ...home.position }, reason: 'Initial food fixture at the resident home' },
    { type: 'entity.move', actorId: world.player.id, to: { ...home.position, x: home.position.x + 1200 }, reason: 'Use the batch brain in this scenario' },
    { type: 'region.update', regionId: region.id, patch: { flood: 0, fire: 0, weather: {
      ...weather, condition: options.storm ? 'storm' : 'clear', stormUntil: options.storm ? at + 120 : 0,
    } } },
    { type: 'citizen.update', citizenId: citizen.id, patch: {
      needs: { hunger: options.hunger ?? 58, energy: 100, social: 100, safety: 100 }, lastUpdateAt: at,
      activity: { kind: 'idle', startedAt: at, until: at + 1 }, nextDecisionAt: at + 1,
    } },
  ];
  // Keep all previously supplied food physical, but remove the focal starting reserve.
  commands.push(...removeCarriedFood(world, resident));
  if (options.cashless) {
    const balance = world.accounts[citizen.accountId]!.balanceCents;
    if (balance) commands.push({
      type: 'money.transfer', from: citizen.accountId, to: 'treasury', amountCents: balance, reason: 'Initial creditor claims savings',
    });
  }
  commit(simulation, commands);
  assertConserved(world, before);
  expect(life.markets[shop]).toMatchObject({ opensAt: 420, closesAt: 1260 });
  const save = simulation.snapshot();
  simulation.dispose();
  return { save, before, homeId: home.id };
}

function verify(simulation: Simulation, before: ReturnType<typeof conservedTotals>) {
  assertWorldIntegrity(simulation.world);
  assertConserved(simulation.world, before);
  expect(simulation.bus.errors).toEqual([]);
}

function observeFood(simulation: Simulation) {
  const { world } = simulation;
  const account = world.citizens[resident]!.accountId;
  const purchases: { at: number; hunger: number; cents: number; amountOwned: number }[] = [];
  const meals: number[] = [];
  const trips: string[] = [];
  let transactionIndex = world.transactions.length;
  const off = simulation.bus.on('world.changed', event => {
    for (; transactionIndex < world.transactions.length; transactionIndex++) {
      const transaction = world.transactions[transactionIndex]!;
      if (transaction.from !== account || !transaction.reason.startsWith('Purchase:')) continue;
      const amountOwned = Object.entries(world.life!.inventories[resident]!)
        .reduce((total, [good, quantity]) => total + (world.life!.goods[good]!.nutrition >= 10 ? quantity : 0), 0);
      purchases.push({ at: event.at, hunger: world.citizens[resident]!.needs.hunger, cents: transaction.amountCents, amountOwned });
    }
    if (!event.actorIds?.includes(resident)) return;
    if (event.commands.includes('economic.consume')) meals.push(event.at);
    if (event.commands.includes('mobility.travel')) trips.push(world.mobility!.journeys[resident]!.destinationId ?? '');
  });
  return { purchases, meals, trips, dispose: off };
}

describe('Phase10 predictive household food in the complete urban simulation', () => {
  it('changes a moderate evening need into a paid trip and advance purchase, then consumes owned food with the shop closed', () => {
    const fixture = prepare();
    const old = Simulation.fromSave(fixture.save);
    const next = Simulation.fromSave(fixture.save, { workload: 'phase10' });
    const baseline = observeFood(old), predictive = observeFood(next);
    try {
      advance(old, 150); advance(next, 150); // Stop at the unchanged 21:00 closure.
      expect(old.world.citizens[resident]!.brain).toBe('batch');
      expect(baseline.purchases).toEqual([]);
      expect(predictive.trips).toContain(shop);
      const purchase = predictive.purchases[0]!;
      expect(purchase.at).toBeLessThan(1260);
      expect(purchase.hunger).toBeLessThan(72);
      expect(purchase.cents).toBeGreaterThan(0);
      expect(purchase.amountOwned).toBeGreaterThan(0);
      expect(predictive.meals.every(at => at > purchase.at)).toBe(true);

      // The purchased serving is carried on a normal home journey and stored
      // when the resident gets home to sleep. The wake-up at 06:30 leaves
      // time for a meal before the public 07:00 opening.
      advance(old, 180); advance(next, 180);
      const pantry = pantryInventoryId(resident, fixture.homeId);
      expect(predictive.trips).toContain(fixture.homeId);
      expect(next.world.life!.inventories[pantry]!.bread).toBe(1);
      expect(next.world.life!.inventories[resident]!.bread).toBe(0);
      expect(next.world.citizens[resident]!.activity.kind).toBe('sleeping');
      expect(predictive.meals).toEqual([]);

      advance(old, 419); advance(next, 419);
      const afterClosing = predictive.meals.find(at => at >= 1260 && at < 1860);
      expect(afterClosing).toBeDefined();
      expect(next.world.life!.inventories[pantry]?.bread ?? 0).toBe(0);
      expect(baseline.meals).toEqual([]);
      expect(predictive.purchases.every(transaction => transaction.at < 1260)).toBe(true);
      expect(next.world.citizens[resident]!.needs.hunger).toBeLessThan(old.world.citizens[resident]!.needs.hunger);
      expect(next.world.life!.markets[shop]!.closesAt).toBe(1260);
      expect(next.foodMetrics().immediateMeals).toBe(0);
      verify(old, fixture.before); verify(next, fixture.before);
    } finally { baseline.dispose(); predictive.dispose(); old.dispose(); next.dispose(); }
  });

  it('takes a real domestic meal during a storm with the shop closed, without buying or triggering ARP for that meal', () => {
    const { save, before, homeId } = prepare(21 * 60 + 15, { hunger: 94, storm: true });
    const next = Simulation.fromSave(save, { workload: 'phase10' });
    const trace = observeFood(next), key = pantryInventoryId(resident, homeId);
    try {
      commit(next, [
        { type: 'goods.adjust', ownerId: shop, goodId: 'bread', delta: -2, reason: 'Fixture transfer of two real units' },
        { type: 'goods.adjust', ownerId: resident, goodId: 'bread', delta: 2, reason: 'Fixture food already owned' },
        { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 2 },
      ]);
      expect(next.world.life!.inventories[key]!.bread).toBe(2);
      const initial = next.world.citizens[resident]!.needs.hunger;
      advance(next, 25);
      expect(next.world.regions.coast!.weather.condition).toBe('storm');
      expect(next.world.life!.inventories[key]!.bread).toBe(1);
      expect(next.world.citizens[resident]!.needs.hunger).toBeLessThan(initial - 30);
      expect(trace.purchases).toEqual([]);
      expect(trace.trips).toEqual([]);
      expect(trace.meals).toHaveLength(1);
      expect(next.recovery.actor(resident)?.failures ?? []).toEqual([]);
      verify(next, before);
    } finally { trace.dispose(); next.dispose(); }
  });

  it('makes an actual cash constraint enter ARP before hunger is critical, with no free resources', () => {
    const { save, before } = prepare(evening, { cashless: true });
    const next = Simulation.fromSave(save, { workload: 'phase10' });
    const trace = observeFood(next);
    try {
      advance(next, 8);
      const citizen = next.world.citizens[resident]!;
      expect(citizen.needs.hunger).toBeLessThan(90);
      expect(next.world.accounts[citizen.accountId]!.balanceCents).toBe(0);
      expect(next.recovery.actor(resident)?.failures).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'eat', level: 5, reason: 'INSUFFICIENT_FUNDS' }),
      ]));
      expect(trace.purchases).toEqual([]);
      expect(trace.meals).toEqual([]);
      verify(next, before);
    } finally { trace.dispose(); next.dispose(); }
  });

  it('finishes a paid-for meal before replanning recovery at the same scheduler tick', () => {
    const { save, before } = prepare(evening, { hunger: 94, cashless: true });
    const next = Simulation.fromSave(save, { workload: 'phase10' });
    const trace = observeFood(next);
    try {
      const at = next.world.time;
      expect(next.recovery.recordFailure({ id: 'food10:prior-failed-meal', at, actorId: resident,
        action: 'eat', level: 5, priority: 'CRITICAL', trueReason: 'INSUFFICIENT_FUNDS',
        perceivedReason: 'INSUFFICIENT_FUNDS', observableByActor: true })).toBe(true);
      commit(next, [
        { type: 'goods.adjust', ownerId: shop, goodId: 'bread', delta: -1, reason: 'Transfer one existing serving to the resident' },
        { type: 'goods.adjust', ownerId: resident, goodId: 'bread', delta: 1, reason: 'Resident now owns a serving' },
      ]);
      advance(next, 1);
      const citizen = next.world.citizens[resident]!;
      expect(citizen.activity).toMatchObject({ kind: 'eating', startedAt: at + 1, until: at + 21 });
      expect(next.recovery.actor(resident)?.nextAt).toBe(at + 21);
      advance(next, 20);
      expect(trace.meals).toEqual([at + 21]);
      expect(next.world.life!.inventories[resident]!.bread).toBe(0);
      expect(next.world.citizens[resident]!.needs.hunger).toBeLessThan(65);
      expect(next.recovery.actor(resident)?.subgoals.every(goal => goal.status === 'completed' || goal.status === 'abandoned')).toBe(true);
      verify(next, before);
    } finally { trace.dispose(); next.dispose(); }
  });

  it('upgrades a Phase09 save without inventing stock and resumes a stocked pantry and pending ARP exactly', async () => {
    const { save, before, homeId } = prepare();
    const original = serializeSave(save);
    const old = Simulation.fromSave(parseSave(original));
    const direct = Simulation.fromSave(save, { workload: 'phase10' });
    let json: Simulation | undefined, recovered: Simulation | undefined;
    try {
      expect(serializeSave(old.snapshot())).toBe(original);
      expect(serializeSave(save)).toBe(original);
      expect(direct.world.simulationConfig!.workload).toBe('phase10');
      expect(direct.world.life!.inventories).toEqual(save.world.life!.inventories);
      expect(Object.hasOwn(direct.world.life!.inventories, pantryInventoryId(resident, homeId))).toBe(false);
      const { world } = direct;
      // A co-tenant in the same house cannot use the stocked resident's
      // food. Their unfunded forecast triggers an independent ARP objective.
      const neighbour = world.citizens['npc-00002']!;
      expect(neighbour.homeId).toBe(homeId);
      if (world.life!.jobs[neighbour.id]) expect(direct.employment.quit(neighbour.id).ok).toBe(true);
      const cash = world.accounts[neighbour.accountId]!.balanceCents;
      commit(direct, [
        { type: 'goods.adjust', ownerId: shop, goodId: 'bread', delta: -2, reason: 'Start scenario with two already-acquired units' },
        { type: 'goods.adjust', ownerId: resident, goodId: 'bread', delta: 2, reason: 'Carry two real units' },
        { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 1 },
        ...removeCarriedFood(world, neighbour.id),
        ...(cash > 0 ? [{
          type: 'money.transfer' as const, from: neighbour.accountId, to: 'treasury', amountCents: cash, reason: 'Initial creditor claims savings',
        }] : []),
        { type: 'entity.move', actorId: neighbour.id, to: { ...world.buildings[homeId]!.position }, reason: 'Initial co-tenant placement at home' },
        { type: 'citizen.update', citizenId: neighbour.id, patch: {
          needs: { hunger: 58, energy: 100, social: 100, safety: 100 }, lastUpdateAt: world.time,
          activity: { kind: 'idle', startedAt: world.time, until: world.time + 1 }, nextDecisionAt: world.time + 1,
        } },
      ]);
      advance(direct, 4);
      expect(world.life!.inventories[pantryInventoryId(resident, homeId)]!.bread).toBeGreaterThan(0);
      const pending = direct.recovery.actor(neighbour.id)!;
      expect(pending.failures[0]?.reason).toBe('INSUFFICIENT_FUNDS');
      expect(pending.nextAt).toBeGreaterThan(world.time);
      expect(direct.scheduler.pending.some(task => task.kind === 'recovery.cohort' && task.dueAt > world.time)).toBe(true);
      const boundary = hash(direct);
      const store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await direct.checkpoint(store, 'evening');
      json = Simulation.fromSave(parseSave(serializeSave(direct.snapshot())));
      recovered = (await Simulation.fromCheckpoint(store, 'evening'))!;
      expect(hash(json)).toBe(boundary);
      expect(hash(recovered)).toBe(boundary);
      advance(direct, 800);
      for (const minutes of [147, 56, 216, 381]) {
        advance(json, minutes); advance(recovered, minutes);
      }
      expect(hash(json)).toBe(hash(direct));
      expect(hash(recovered)).toBe(hash(direct));
      verify(direct, before); verify(json, before); verify(recovered, before);
    } finally { old.dispose(); direct.dispose(); json?.dispose(); recovered?.dispose(); }
  });
});
