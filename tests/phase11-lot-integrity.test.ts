import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, CheckpointStore, createSave, foodCargoHold, foodLotExpiry, foodShelfLifeMinutes,
  freshFoodQuantity, MemoryCheckpointStorage, pantryInventoryId, parseSave, planShipment, serializeSave,
  WorldScheduler, type FreightOrder, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { externalFreightQuote } from '../packages/simulation/src/transport/economic-logistics';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const MINUTES_PER_DAY = 1440;
const BREAD = 'bread';

function commit(simulation: Simulation, commands: WorldCommand[]) {
  return simulation.resolver.resolve([{ id: `food-lot-audit:${simulation.world.revision}`, source: 'food-lot-audit', priority: 100, commands }]);
}

function apply(simulation: Simulation, ...commands: WorldCommand[]) {
  expect(commit(simulation, commands).rejected).toEqual([]);
}

function counterFixture(population = 10) {
  const simulation = Simulation.create({ seed: 'phase11-lot-audit', population, workload: 'phase11' });
  // The transaction audit advances at known boundaries without other actors buying
  // or producing the fixture supply. The actual resolver and inventories remain active.
  simulation.dispose();
  const { world } = simulation;
  const actor = Object.values(world.citizens)[0]!;
  const market = world.buildings[`work-${actor.position.regionId}-0001`]!;
  actor.position = { ...market.position };
  const life = world.life!, seller = life.inventories[market.id]!, customer = life.inventories[actor.id]!;
  apply(simulation,
    { type: 'goods.adjust', ownerId: market.id, goodId: BREAD, delta: -seller[BREAD]!, reason: 'Isolate lot audit stock' },
    { type: 'goods.adjust', ownerId: market.id, goodId: 'flour', delta: -seller.flour!, reason: 'Isolate lot audit production' },
    { type: 'goods.adjust', ownerId: actor.id, goodId: BREAD, delta: -customer[BREAD]!, reason: 'Isolate lot audit ownership' },
    { type: 'money.transfer', from: 'treasury', to: actor.accountId, amountCents: 50000, reason: 'Fund lot audit sale' });
  return { simulation, world, actor, market, life, start: world.time,
    shelfLife: foodShelfLifeMinutes(world, BREAD)!, price: life.markets[market.id]!.prices[BREAD]! };
}

function buy(fixture: ReturnType<typeof counterFixture>, quantity: number, marketId = fixture.market.id) {
  const { simulation, world, actor } = fixture;
  apply(simulation, { type: 'economic.purchase', actorId: actor.id, businessId: marketId, goodId: BREAD,
    quantity, sequence: world.economics!.businesses[marketId]!.saleSequence });
}

function produce(fixture: ReturnType<typeof counterFixture>, quantity: number) {
  apply(fixture.simulation, { type: 'goods.adjust', ownerId: fixture.market.id, goodId: BREAD, delta: quantity, reason: 'Fixture production output' });
}

describe('Phase 11 physical food lot audit', () => {
  it('keeps 100 old and 50 new breads distinct, then expires exactly the old lot', () => {
    const fixture = counterFixture();
    const { simulation, world, actor, market, life, start, shelfLife, price } = fixture;
    const shelf = life.foodShelfLife!;
    produce(fixture, 100);
    buy(fixture, 100);
    const oldExpiry = start + shelfLife;
    world.time = oldExpiry - MINUTES_PER_DAY;
    const newExpiry = world.time + shelfLife;
    produce(fixture, 50);
    buy(fixture, 50);
    const afterPurchase = structuredClone(shelf.lots[actor.id]![BREAD]);
    expect(life.inventories[actor.id]![BREAD]).toBe(150);
    expect(afterPurchase).toEqual([[oldExpiry, 100, 100 * price], [newExpiry, 50, 50 * price]]);
    expect(shelf.lots[market.id]?.[BREAD]).toBeUndefined();
    assertWorldIntegrity(world);

    world.time = oldExpiry + MINUTES_PER_DAY;
    expect(life.inventories[actor.id]![BREAD]).toBe(150);
    expect(freshFoodQuantity(world, actor.id, BREAD)).toBe(50);
    apply(simulation, { type: 'food.expire', ownerId: actor.id });
    const afterExpiry = structuredClone(shelf.lots[actor.id]![BREAD]);
    expect(afterExpiry).toEqual([[newExpiry, 50, 50 * price]]);
    expect(life.inventories[actor.id]![BREAD]).toBe(50);
    expect(shelf.wasteByActor[actor.id]).toEqual({ units: 100, valueCents: 100 * price });
    assertWorldIntegrity(world);
    console.log(JSON.stringify({ event: '100+50-bread-audit', shelfLife, initialProductionAt: start,
      secondProductionAt: newExpiry - shelfLife, observedAt: world.time,
      afterPurchase, afterExpiry, waste: shelf.wasteByActor[actor.id] }));
  });

  it('migrates a historical Phase 10 aggregate without touching the source and preserves dated Phase 11 lots', () => {
    const simulation = Simulation.create({ seed: 'phase11-lot-migration', population: 10, workload: 'phase10' });
    const legacy = simulation.snapshot();
    assertWorldIntegrity(legacy.world);
    const before = serializeSave(legacy);
    const totalStock = legacy.world.life!.inventories[legacy.world.player.id]![BREAD]!;
    const restored = Simulation.fromSave(legacy, { workload: 'phase11' });
    let dated: Simulation | undefined;
    try {
      const expiry = foodLotExpiry(legacy.world.time, foodShelfLifeMinutes(legacy.world, BREAD)!);
      expect(restored.world.life!.foodShelfLife?.lots[legacy.world.player.id]?.[BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, totalStock]);
      expect(restored.scheduler.hasTask('food:expiry')).toBe(true);
      expect(serializeSave(legacy)).toBe(before);
      restored.advance(45, { interruptible: false });
      const serialized = serializeSave(restored.snapshot());
      dated = Simulation.fromSave(parseSave(serialized), { workload: 'phase11' });
      expect(serializeSave(dated.snapshot())).toBe(serialized);
      assertWorldIntegrity(restored.world);
    } finally { simulation.dispose(); restored.dispose(); dated?.dispose(); }
  });

  it('splits a multi-lot retail sale and consumes the earliest expiry before a newer portion', () => {
    const fixture = counterFixture();
    const { simulation, world, actor, market, life, start, shelfLife, price } = fixture;
    produce(fixture, 2);
    world.time += MINUTES_PER_DAY;
    produce(fixture, 50);
    const expiryA = start + shelfLife, expiryB = world.time + shelfLife;
    const totals = conservedTotals(world);
    buy(fixture, 5);
    const lots = life.foodShelfLife!.lots;
    expect(lots[actor.id]![BREAD]).toEqual([[expiryA, 2, 2 * price], [expiryB, 3, 3 * price]]);
    expect(lots[market.id]![BREAD]).toEqual([[expiryB, 47, 47 * life.goods[BREAD]!.basePriceCents]]);
    apply(simulation, { type: 'economic.consume', actorId: actor.id, goodId: BREAD, quantity: 2 });
    expect(lots[actor.id]![BREAD]).toEqual([[expiryB, 3, 3 * price]]);
    expect(life.foodShelfLife!.consumed).toEqual({ units: 2, ageMinutes: 2 * MINUTES_PER_DAY });
    assertWorldIntegrity(world);
    assertConserved(world, totals);
  });

  it('coalesces equivalent lots and uses one lot for either a single serving or 100 units', () => {
    const fixture = counterFixture();
    const { world, actor, market, life, start, shelfLife, price } = fixture;
    produce(fixture, 60);
    produce(fixture, 40);
    const lots = life.foodShelfLife!.lots;
    expect(lots[market.id]![BREAD]).toEqual([[start + shelfLife, 100, 100 * life.goods[BREAD]!.basePriceCents]]);
    buy(fixture, 1);
    expect(lots[actor.id]![BREAD]).toEqual([[start + shelfLife, 1, price]]);
    buy(fixture, 99);
    expect(lots[actor.id]![BREAD]).toEqual([[start + shelfLife, 100, 100 * price]]);
    assertWorldIntegrity(world);
  });

  it('keeps both expiries, ownership and deterministic continuation through portable and segmented saves', async () => {
    const fixture = counterFixture();
    const { simulation, world, actor, start, shelfLife } = fixture;
    produce(fixture, 2);
    buy(fixture, 2);
    world.time += MINUTES_PER_DAY;
    produce(fixture, 2);
    buy(fixture, 2);
    const home = world.buildings[actor.homeId]!;
    const pantry = pantryInventoryId(actor.id, actor.homeId);
    world.citizens[actor.id]!.position = { ...home.position };
    apply(simulation, { type: 'pantry.store', actorId: actor.id, goodId: BREAD, quantity: 3 });
    // Controlled time jumps precede scheduler bootstrap. All subsequent advances
    // are through the ordinary scheduler in all three continuations.
    const seed = createSave(world, simulation.rng, new WorldScheduler(world.time));
    const direct = Simulation.fromSave(seed);
    const store = new CheckpointStore(new MemoryCheckpointStorage(), undefined, { maxSegmentBytes: 4096 });
    let portable: Simulation | undefined, segmented: Simulation | undefined;
    const hash = (sim: Simulation) => createHash('sha256').update(serializeSave(sim.snapshot())).digest('hex');
    try {
      const before = hash(direct);
      portable = Simulation.fromSave(parseSave(serializeSave(direct.snapshot())));
      await direct.checkpoint(store, 'mixed-lots');
      segmented = await Simulation.fromCheckpoint(store, 'mixed-lots');
      expect(segmented).toBeDefined();
      for (const rehydrated of [portable, segmented!]) {
        expect(hash(rehydrated)).toBe(before);
        expect(rehydrated.world.life!.foodShelfLife!.lots[pantry]![BREAD]!.map(lot => lot.slice(0, 2)))
          .toEqual([[start + shelfLife, 2], [world.time + shelfLife, 1]]);
        expect(rehydrated.world.life!.foodShelfLife!.lots[actor.id]![BREAD]![0]!.slice(0, 2)).toEqual([world.time + shelfLife, 1]);
        expect(rehydrated.world.citizens[actor.id]!.position).toEqual(home.position);
      }
      direct.advance(120, { interruptible: false });
      for (const rehydrated of [portable, segmented!]) {
        rehydrated.advance(120, { interruptible: false });
        expect(hash(rehydrated)).toBe(hash(direct));
        assertWorldIntegrity(rehydrated.world);
      }
    } finally { direct.dispose(); portable?.dispose(); segmented?.dispose(); }
  });

  it('preserves the production date through two days of physical cargo, retail, pantry, and real consumption', () => {
    const fixture = counterFixture(100);
    const { simulation, world, life, market, actor, start, shelfLife } = fixture;
    const destinationId = 'work-town-0001';
    apply(simulation,
      { type: 'goods.adjust', ownerId: destinationId, goodId: BREAD, delta: -life.inventories[destinationId]![BREAD]!, reason: 'Isolate destination lot' },
      { type: 'goods.adjust', ownerId: destinationId, goodId: 'flour', delta: -life.inventories[destinationId]!.flour!, reason: 'Isolate destination production' },
      { type: 'goods.adjust', ownerId: market.id, goodId: 'flour', delta: 1, reason: 'Supply for tested production' });
    const bakery = world.economics!.businesses[market.id]!;
    Object.assign(bakery, { rateMilliBatches: 1000, productionCredit: 0, lastProductionAt: start, rateValidUntil: start + 1,
      inputBudget: 1, productionWorkerIds: [] });
    const totals = conservedTotals(world);
    world.time = start + 1;
    apply(simulation, { type: 'economic.tick', businessId: market.id });
    const expiry = start + shelfLife;
    const lots = life.foodShelfLife!.lots;
    expect(lots[market.id]![BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, 2]);
    const freight = planShipment(world, { fromId: market.id, toId: destinationId, goodId: BREAD, quantity: 2, unitPriceCents: 150 });
    expect(freight.ok, freight.reason).toBe(true);
    const shipment = freight.shipment!;
    apply(simulation, ...freight.commands);
    expect(lots[market.id]?.[BREAD]).toBeUndefined();
    expect(life.foodShelfLife!.holds[foodCargoHold('regional', shipment.id)]![BREAD]).toEqual([[expiry, 2, 300]]);
    const delayedArrival = shipment.eta + 2 * MINUTES_PER_DAY;
    apply(simulation, { type: 'mobility.delay', kind: 'cargo', id: shipment.id, until: delayedArrival });
    world.time = delayedArrival;
    apply(simulation, { type: 'mobility.arrive', kind: 'cargo', id: shipment.id, at: world.time });
    expect(life.foodShelfLife!.holds[foodCargoHold('regional', shipment.id)]).toBeUndefined();
    expect(lots[destinationId]![BREAD]).toEqual([[expiry, 2, 300]]);
    world.citizens[actor.id]!.position = { ...world.buildings[destinationId]!.position };
    buy(fixture, 2, destinationId);
    const home = world.buildings[actor.homeId]!;
    world.citizens[actor.id]!.position = { ...home.position };
    apply(simulation, { type: 'pantry.store', actorId: actor.id, goodId: BREAD, quantity: 2 });
    const pantry = pantryInventoryId(actor.id, home.id);
    expect(lots[pantry]![BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, 2]);
    apply(simulation, { type: 'economic.consume', actorId: actor.id, goodId: BREAD, quantity: 1, pantry: true });
    expect(lots[pantry]![BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, 1]);
    expect(life.foodShelfLife!.consumed).toEqual({ units: 1, ageMinutes: delayedArrival - start });
    assertWorldIntegrity(world);
    assertConserved(world, totals);
  });

  it('keeps the original lot in external paid movements and wastes expired cargo at arrival', () => {
    const fixture = counterFixture(100);
    const { simulation, world, life, market, start, shelfLife } = fixture;
    const state = life.foodShelfLife!, freight = world.transport!;
    produce(fixture, 4);
    apply(simulation, { type: 'money.transfer', from: 'treasury', to: freight.outsideAccountId, amountCents: 10000, reason: 'Fund paid external audit' });
    const totals = conservedTotals(world);
    function dispatch(direction: FreightOrder['direction'], quantity: number): FreightOrder {
      const quote = externalFreightQuote(world, market.id, BREAD, quantity, direction);
      expect(quote.ok, quote.reason).toBe(true);
      const sequence = world.transport!.nextOrderSequence;
      const order: FreightOrder = { id: `freight:${sequence}`, sequence, direction, marketId: market.id, goodId: BREAD,
        quantity, unitPriceCents: quote.unitPriceCents, transportFeeCents: quote.feeCents, placedAt: world.time,
        eta: quote.eta, routeId: quote.routeId!, status: 'in-transit', cargoQuantity: quantity, delayMinutes: 0 };
      apply(simulation, { type: 'transport.order', order });
      return order;
    }
    const expiry = start + shelfLife;
    const outbound = dispatch('export', 2);
    world.time = outbound.eta;
    apply(simulation, { type: 'transport.arrive', orderId: outbound.id, at: world.time });
    expect(state.lots.world![BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, 2]);
    const inbound = dispatch('import', 2);
    const hold = foodCargoHold('external', inbound.id);
    expect(state.holds[hold]![BREAD]?.[0]?.slice(0, 2)).toEqual([expiry, 2]);
    apply(simulation, { type: 'transport.delay', orderId: inbound.id, until: expiry });
    const afterPayment = world.accounts[market.accountId]!.balanceCents;
    world.time = expiry;
    apply(simulation, { type: 'transport.arrive', orderId: inbound.id, at: world.time });
    expect(state.holds[hold]).toBeUndefined();
    expect(world.transport!.orders[inbound.id]).toMatchObject({ cargoQuantity: 0, status: 'delivered' });
    expect(world.transport!.stats.imported).toBe(0);
    expect(state.wasteByGood[BREAD]).toEqual({ units: 2, valueCents: inbound.unitPriceCents * 2 });
    expect(world.accounts[market.accountId]!.balanceCents).toBe(afterPayment);
    expect(freshFoodQuantity(world, market.id, BREAD)).toBe(0);
    assertWorldIntegrity(world);
    assertConserved(world, totals);
  });

  it('withdraws FEFO from the private home pantry and retains each lot’s expiry on the round trip', () => {
    const fixture = counterFixture();
    const { simulation, world, life, actor, start, shelfLife, price } = fixture;
    produce(fixture, 2);
    buy(fixture, 2);
    world.time += MINUTES_PER_DAY;
    produce(fixture, 2);
    buy(fixture, 2);
    const expiryA = start + shelfLife, expiryB = world.time + shelfLife;
    const pantry = pantryInventoryId(actor.id, actor.homeId);
    const home = world.buildings[actor.homeId]!;
    world.citizens[actor.id]!.position = { ...home.position };
    apply(simulation, { type: 'pantry.store', actorId: actor.id, goodId: BREAD, quantity: 4 });
    expect(life.foodShelfLife!.lots[pantry]![BREAD]).toEqual([[expiryA, 2, 2 * price], [expiryB, 2, 2 * price]]);
    const withdraw = { type: 'pantry.withdraw' as const, actorId: actor.id, goodId: BREAD, quantity: 3 };
    world.citizens[actor.id]!.position = { ...home.position, x: home.position.x + 20 };
    expect(commit(simulation, [withdraw]).rejected).toHaveLength(1);
    expect(life.inventories[pantry]![BREAD]).toBe(4);
    world.citizens[actor.id]!.position = { ...home.position };
    apply(simulation, withdraw);
    expect(life.foodShelfLife!.lots[actor.id]![BREAD]).toEqual([[expiryA, 2, 2 * price], [expiryB, 1, price]]);
    expect(life.foodShelfLife!.lots[pantry]![BREAD]).toEqual([[expiryB, 1, price]]);
    apply(simulation, { ...withdraw, quantity: 1 });
    expect(life.foodShelfLife!.lots[actor.id]![BREAD]).toEqual([[expiryA, 2, 2 * price], [expiryB, 2, 2 * price]]);
    expect(life.inventories[pantry]).toBeUndefined();
    expect(life.foodShelfLife!.lots[pantry]).toBeUndefined();
    assertWorldIntegrity(world);
  });

  it('declines regional and external freight quotes on expired stock before cleanup', () => {
    const fixture = counterFixture(100);
    const { simulation, world, market, start, shelfLife, life } = fixture;
    produce(fixture, 8);
    world.time = start + shelfLife;
    expect(life.inventories[market.id]![BREAD]).toBe(8);
    expect(freshFoodQuantity(world, market.id, BREAD)).toBe(0);
    apply(simulation, { type: 'money.transfer', from: 'treasury', to: world.transport!.outsideAccountId, amountCents: 10000, reason: 'Fund freight quote fixture' });
    const destination = 'work-town-0001';
    const order = { fromId: market.id, toId: destination, goodId: BREAD, quantity: 2, unitPriceCents: 100 };
    const regional = planShipment(world, order);
    const exterior = externalFreightQuote(world, market.id, BREAD, 2, 'export');
    console.log(JSON.stringify({ event: 'expired-freight-quote', raw: 8, usable: 0, regional: regional.ok, exterior: exterior.ok,
      rejectedByResolver: regional.ok && commit(simulation, regional.commands).rejected.length === 1 }));
    expect(regional.ok).toBe(false);
    expect(exterior).toMatchObject({ ok: false, availableQuantity: 0 });
  });

  it('validates a dispatch with staged expiry cleanup and holds only the surviving lot', () => {
    const fixture = counterFixture(100);
    const { simulation, world, market, start, shelfLife, life } = fixture;
    produce(fixture, 8);
    world.time = start + MINUTES_PER_DAY;
    produce(fixture, 2);
    const freshExpiry = world.time + shelfLife;
    world.time = start + shelfLife;
    const totals = conservedTotals(world);
    const request = { fromId: market.id, toId: 'work-town-0001', goodId: BREAD, quantity: 2, unitPriceCents: 101 };
    const plan = planShipment(world, request);
    expect(plan.ok).toBe(true);
    const hold = foodCargoHold('regional', plan.shipment!.id);
    apply(simulation, { type: 'food.expire', ownerId: market.id }, ...plan.commands);
    expect(life.inventories[market.id]![BREAD]).toBe(0);
    expect(life.foodShelfLife!.holds[hold]![BREAD]).toEqual([[freshExpiry, 2, 202]]);
    expect(life.foodShelfLife!.wasteByGood[BREAD]?.units).toBe(8);
    assertWorldIntegrity(world);
    assertConserved(world, totals);
  });
});
