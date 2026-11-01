import { describe, expect, it } from 'vitest';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, initializeEconomics,
  migrateDevelopment, parseSave, remainingFreightCapacity, serializeSave, type FreightOrder, type SaveSnapshot, type WorldCommand,
} from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { createWorld } from '../packages/simulation/src/world';
import { initializeLife } from '../packages/simulation/src/life';
import { externalFreightQuote, initializeEconomicTransport, initializeTransport, inTransitGoods, TransportEngine } from '../packages/simulation/src/transport';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

function harness(save?: SaveSnapshot) {
  const seed = 'phase05-finite-logistics', rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams(seed);
  const world = save ? structuredClone(save.world) : createWorld(seed, 40, rng);
  if (!save) { initializeLife(world); migrateDevelopment(world); initializeTransport(world); initializeEconomics(world); initializeEconomicTransport(world); }
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time);
  const bus = new EventBus(), resolver = new StateResolver(world, bus), context = { world, rng, scheduler, bus, resolver };
  const engine = new TransportEngine(context, { automaticReorder: false }); engine.install();
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `logistics-test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const snapshot = () => createSave(world, rng, scheduler);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const marketId = Object.keys(world.life!.markets).find(id => world.buildings[id]!.position.regionId === 'coast')!;
  return { ...context, engine, commit, snapshot, advance, marketId };
}

describe('phase05 economic freight through the existing transport runtime', () => {
  it('quotes without mutation, shares finite route capacity across goods and rejects raw over-capacity or underpriced cargo atomically', () => {
    const h = harness(), before = serializeSave(h.snapshot()), initial = conservedTotals(h.world);
    const route = h.world.transport!.routes['route:outside:coast']!, capacity = remainingFreightCapacity(h.world, route.id);
    const firstQuantity = Math.floor(capacity / 2) + 1;
    const quote = externalFreightQuote(h.world, h.marketId, 'flour', firstQuantity);
    expect(quote.ok).toBe(true); expect(quote.feeCents).toBeGreaterThan(0);
    expect(quote.landedUnitCents).toBeGreaterThan(quote.unitPriceCents);
    expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.engine.import(h.marketId, 'flour', firstQuantity).ok).toBe(true);
    const remaining = remainingFreightCapacity(h.world, route.id), committed = serializeSave(h.snapshot());
    expect(remaining).toBe(capacity - firstQuantity);
    expect(h.engine.import(h.marketId, 'water', remaining + 1).ok).toBe(false);
    const template = Object.values(h.world.transport!.orders)[0]!;
    const waterQuote = externalFreightQuote(h.world, h.marketId, 'water', remaining + 1);
    const forged: FreightOrder = { ...template, id: 'freight:2', sequence: 2, goodId: 'water', quantity: remaining + 1,
      cargoQuantity: remaining + 1, unitPriceCents: waterQuote.unitPriceCents, transportFeeCents: waterQuote.feeCents };
    expect(h.commit([{ type: 'transport.order', order: forged }]).rejected).toHaveLength(1);
    forged.quantity = 1; forged.cargoQuantity = 1; forged.transportFeeCents = 0;
    expect(h.commit([{ type: 'transport.order', order: forged }]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(committed); assertConserved(h.world, initial);
    const restored = harness(parseSave(serializeSave(h.snapshot())));
    for (const candidate of [h, restored]) {
      candidate.advance(template.eta - candidate.world.time);
      expect(remainingFreightCapacity(candidate.world, route.id)).toBe(capacity);
      expect(candidate.engine.import(candidate.marketId, 'water', capacity).ok).toBe(true);
      assertConserved(candidate.world, initial); assertWorldIntegrity(candidate.world);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(h.snapshot()));
  });

  it('keeps dispatched prices locked while new prices affect later orders, including price and order in one transaction', () => {
    const h = harness(), initial = conservedTotals(h.world), state = h.world.transport!;
    const quantity = 8, quote = externalFreightQuote(h.world, h.marketId, 'flour', quantity), newPrice = quote.unitPriceCents + 7;
    const order: FreightOrder = { id: 'freight:1', sequence: 1, direction: 'import', marketId: h.marketId, goodId: 'flour', quantity,
      unitPriceCents: newPrice, transportFeeCents: quote.feeCents, placedAt: h.world.time, eta: quote.eta,
      routeId: quote.routeId!, status: 'in-transit', cargoQuantity: quantity, delayMinutes: 0 };
    expect(h.commit([{ type: 'transport.external-prices', prices: { ...state.externalMarket!.prices, flour: newPrice }, at: h.world.time }, { type: 'transport.order', order }]).rejected).toEqual([]);
    // A manually submitted canonical order is installed by the real transport engine on restoration.
    const restored = harness(parseSave(serializeSave(h.snapshot())));
    const laterPrices = { ...restored.world.transport!.externalMarket!.prices, flour: newPrice + 9 };
    expect(restored.commit([{ type: 'transport.external-prices', prices: laterPrices, at: restored.world.time }]).rejected).toEqual([]);
    const paidBalance = restored.world.accounts[restored.world.buildings[restored.marketId]!.accountId]!.balanceCents;
    restored.advance(order.eta - restored.world.time);
    expect(restored.world.transport!.orders[order.id]!.unitPriceCents).toBe(newPrice);
    expect(restored.world.accounts[restored.world.buildings[restored.marketId]!.accountId]!.balanceCents).toBe(paidBalance);
    expect(externalFreightQuote(restored.world, restored.marketId, 'flour', 1).unitPriceCents).toBe(newPrice + 9);
    expect(restored.engine.import(restored.marketId, 'flour', 1).ok).toBe(true);
    assertConserved(restored.world, initial); assertWorldIntegrity(restored.world);
  });

  it('does not mutate shared order, route or supplier records when committing or rolling back copy-on-write drafts', () => {
    const h = harness(); expect(h.engine.import(h.marketId, 'flour', 4).ok).toBe(true);
    const previous = h.world.transport!, previousJson = JSON.stringify(previous), order = Object.values(previous.orders)[0]!, route = previous.routes[order.routeId]!;
    expect(h.commit([{ type: 'transport.delay', orderId: order.id, until: order.eta + 60 },
      { type: 'transport.route', route: { ...route, closedUntil: h.world.time + 30 } },
      { type: 'transport.external-prices', prices: { ...previous.externalMarket!.prices, flour: 57 }, at: h.world.time }]).rejected).toEqual([]);
    expect(JSON.stringify(previous)).toBe(previousJson); expect(h.world.transport!.orders[order.id]!.eta).toBe(order.eta + 60);
    expect(h.world.transport!.routes[route.id]!.closedUntil).toBe(h.world.time + 30);
    expect(h.world.transport!.externalMarket!.prices.flour).toBe(57);
    const stable = serializeSave(h.snapshot()), current = h.world.transport!;
    expect(h.commit([{ type: 'transport.delay', orderId: order.id, until: order.eta + 120 },
      { type: 'transport.route', route: { ...route, closedUntil: h.world.time + 90 } },
      { type: 'transport.external-prices', prices: { ...current.externalMarket!.prices, flour: -1 }, at: h.world.time }]).rejected).toHaveLength(1);
    expect(h.world.transport).toBe(current); expect(serializeSave(h.snapshot())).toBe(stable);
    expect(JSON.stringify(previous)).toBe(previousJson); assertWorldIntegrity(h.world);
  });

  it('preserves money and finite goods in both directions and deducts external demand exactly once', () => {
    const h = harness(), initial = conservedTotals(h.world);
    expect(h.engine.import(h.marketId, 'flour', 80).ok).toBe(true); h.advance(200);
    const beforeDemand = h.world.transport!.externalDemand.bread!, beforeOutsideBread = h.world.life!.inventories.world!.bread!;
    const quote = externalFreightQuote(h.world, h.marketId, 'bread', 3, 'export');
    expect(quote.ok).toBe(true); expect(h.engine.export(h.marketId, 'bread', 3).ok).toBe(true);
    const order = Object.values(h.world.transport!.orders).find(o => o.direction === 'export')!;
    expect(h.world.transport!.externalDemand.bread).toBe(beforeDemand - 3); expect(inTransitGoods(h.world).bread).toBe(3);
    const resumed = harness(parseSave(serializeSave(h.snapshot()))); resumed.advance(order.eta - resumed.world.time);
    expect(resumed.world.life!.inventories.world!.bread).toBe(beforeOutsideBread + 3);
    const stable = serializeSave(resumed.snapshot());
    expect(resumed.commit([{ type: 'transport.arrive', orderId: order.id, at: resumed.world.time }]).rejected).toHaveLength(1);
    expect(serializeSave(resumed.snapshot())).toBe(stable); assertConserved(resumed.world, initial);
  });

  it('delays real automatic supply during a storm, retains cargo through load, then feeds actual production without administrative recovery', () => {
    const generated = createSimulation({ seed: 'phase05-storm-supply', population: 80, workload: 'phase05' }), fixture = generated.snapshot(); generated.dispose();
    const marketId = Object.keys(fixture.world.life!.markets).find(id => fixture.world.buildings[id]!.position.regionId === 'coast')!;
    // Initial shortage scenario; no stock, cash or production is added during the recovery.
    fixture.world.life!.inventories[marketId]!.bread = 0; fixture.world.life!.inventories[marketId]!.flour = 0;
    const s = Simulation.fromSave(fixture), initial = conservedTotals(s.world);
    s.advance(30, { interruptible: false });
    const order = Object.values(s.world.transport!.orders).find(o => o.marketId === marketId && o.goodId === 'flour')!;
    expect(order).toBeDefined(); expect(order.quantity).toBeGreaterThan(32);
    s.environment.startStorm('coast', 240);
    s.advance(order.eta - s.world.time, { interruptible: false });
    expect(s.world.transport!.orders[order.id]!.status).toBe('in-transit');
    expect(s.world.transport!.orders[order.id]!.delayMinutes).toBeGreaterThan(0);
    expect(inTransitGoods(s.world).flour).toBeGreaterThanOrEqual(order.quantity);
    const resumed = Simulation.fromSave(s.snapshot());
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(s.snapshot()));
    for (const runtime of [s, resumed]) {
      runtime.advance(1440 * 3, { interruptible: false });
      expect(runtime.world.transport!.orders[order.id]!.status).toBe('delivered');
      expect(runtime.world.economics!.businesses[marketId]!.totalProduced).toBeGreaterThan(0);
      expect(runtime.world.transport!.stats.imported).toBeGreaterThan(0);
      expect(runtime.bus.errors).toEqual([]); assertConserved(runtime.world, initial); assertWorldIntegrity(runtime.world);
    }
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(s.snapshot())); s.dispose(); resumed.dispose();
  });
});
