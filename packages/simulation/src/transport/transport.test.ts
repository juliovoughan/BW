import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, migrateDevelopment, parseSave, serializeSave, type SaveSnapshot, type WorldCommand } from '@blackwater/core';
import { createWorld } from '../world';
import { initializeLife } from '../life';
import { EconomyEngine } from '../economy';
import { initializeTransport, inTransitGoods, TransportEngine } from './index';

function harness(save?: SaveSnapshot, autoReorder = false) {
  const rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams('freight-functional');
  const world = save ? structuredClone(save.world) : createWorld('freight-functional', 6, rng);
  if (!save) { initializeLife(world); migrateDevelopment(world); initializeTransport(world); }
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time);
  const bus = new EventBus(), resolver = new StateResolver(world, bus), context = { world, rng, scheduler, bus, resolver };
  const engine = new TransportEngine(context, { automaticReorder: autoReorder }); engine.install();
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const snapshot = () => createSave(world, rng, scheduler);
  const marketId = Object.keys(world.life!.markets).sort()[0]!;
  const money = () => Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0);
  const goods = (id: string) => Object.values(world.life!.inventories).reduce((n, inventory) => n + (inventory[id] ?? 0), 0) + (inTransitGoods(world)[id] ?? 0);
  return { ...context, engine, advance, commit, snapshot, marketId, money, goods };
}

describe('persistent real freight and external counterpart', () => {
  it('reserves finite supplier goods and payments at dispatch, delivers only after travel and resumes once from a JSON save', () => {
    const h = harness(), beforeMoney = h.money(), beforeFlour = h.goods('flour');
    const local = h.world.life!.inventories[h.marketId]!.flour!;
    expect(h.engine.import(h.marketId, 'flour', 4)).toEqual({ ok: true });
    const order = Object.values(h.world.transport!.orders)[0]!;
    expect(h.world.life!.inventories[h.marketId]!.flour).toBe(local);
    expect(inTransitGoods(h.world).flour).toBe(4); expect(h.goods('flour')).toBe(beforeFlour); expect(h.money()).toBe(beforeMoney);
    h.advance(order.eta - h.world.time - 1);
    expect(h.world.life!.inventories[h.marketId]!.flour).toBe(local);
    const restored = harness(parseSave(serializeSave(h.snapshot())));
    h.advance(1); restored.advance(1);
    expect(h.world.life!.inventories[h.marketId]!.flour).toBe(local + 4);
    expect(h.world.transport!.orders[order.id]!.status).toBe('delivered');
    expect(inTransitGoods(h.world).flour).toBe(0); expect(h.goods('flour')).toBe(beforeFlour); expect(h.money()).toBe(beforeMoney);
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(h.snapshot()));
    const duplicate = h.commit([{ type: 'transport.arrive', orderId: order.id, at: h.world.time }]);
    expect(duplicate.rejected).toHaveLength(1); expect(h.goods('flour')).toBe(beforeFlour);
    assertWorldIntegrity(h.world);
  });
  it('delays freight for an actual environmental road interruption while keeping its cargo and delivery task', () => {
    const h = harness(); expect(h.engine.import(h.marketId, 'flour', 3).ok).toBe(true);
    const order = Object.values(h.world.transport!.orders)[0]!, route = h.world.transport!.routes[order.routeId]!;
    const region = h.world.regions[route.regionIds[0]!]!;
    h.commit([{ type: 'region.update', regionId: region.id, patch: { weather: { ...region.weather, condition: 'storm', stormUntil: order.eta + 120 } } }]);
    const total = h.goods('flour'); h.advance(order.eta - h.world.time);
    expect(h.world.transport!.orders[order.id]!.status).toBe('in-transit'); expect(h.world.transport!.stats.delays).toBe(1);
    expect(h.world.transport!.orders[order.id]!.eta).toBe(order.eta + 60);
    expect(inTransitGoods(h.world).flour).toBe(3); expect(h.goods('flour')).toBe(total);
    const restored = harness(parseSave(serializeSave(h.snapshot())));
    for (const candidate of [h, restored]) {
      candidate.commit([{ type: 'region.update', regionId: region.id, patch: { weather: { ...region.weather, condition: 'clear', stormUntil: 0 } } }]);
      candidate.advance(60);
      expect(candidate.world.transport!.orders[order.id]!.status).toBe('delivered'); expect(candidate.goods('flour')).toBe(total);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(h.snapshot()));
  });
  it('exports against finite external demand and previously earned outside funds without creating cash or goods', () => {
    const h = harness(), money = h.money(), flour = h.goods('flour'), bread = h.goods('bread');
    expect(h.engine.import(h.marketId, 'flour', 32).ok).toBe(true);
    h.advance(200);
    const beforeDemand = h.world.transport!.externalDemand.bread!;
    expect(h.engine.export(h.marketId, 'bread', 2).ok).toBe(true);
    const exportOrder = Object.values(h.world.transport!.orders).find(order => order.direction === 'export')!;
    expect(h.world.transport!.externalDemand.bread).toBe(beforeDemand - 2);
    h.advance(exportOrder.eta - h.world.time);
    expect(h.world.transport!.stats.exported).toBe(2);
    expect(h.money()).toBe(money); expect(h.goods('bread')).toBe(bread); expect(h.goods('flour')).toBe(flour);
    assertWorldIntegrity(h.world);
  });
  it('rejects unsupported or unfunded orders atomically, including an isolated cargo command', () => {
    const h = harness(), before = serializeSave(h.snapshot());
    expect(h.engine.import(h.marketId, 'not-a-good', 3).ok).toBe(false);
    expect(h.engine.import(h.marketId, 'flour', 10000).ok).toBe(false);
    expect(h.engine.export(h.marketId, 'bread', 1).ok).toBe(false);
    expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.engine.import(h.marketId, 'flour', 1).ok).toBe(true);
    const order = structuredClone(Object.values(h.world.transport!.orders)[0]!);
    order.id = 'freight:2'; order.sequence = 2; order.quantity = 10000; order.cargoQuantity = 10000;
    const committed = serializeSave(h.snapshot());
    expect(h.commit([{ type: 'transport.order', order }]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(committed);
  });
  it('automatically reorders depleted bakery flour and lets the real recipe engine react after delivery', () => {
    const h = harness(undefined, true), economy = new EconomyEngine(h); economy.install();
    const inventory = h.world.life!.inventories[h.marketId]!;
    h.commit([{ type: 'goods.adjust', ownerId: h.marketId, goodId: 'flour', delta: -inventory.flour!, reason: 'existing stock used before demonstration' },
      { type: 'goods.adjust', ownerId: h.marketId, goodId: 'bread', delta: -inventory.bread!, reason: 'existing stock consumed before demonstration' }]);
    const initialMoney = h.money(), equivalent = () => h.goods('bread') + h.goods('flour') * 2 + h.world.life!.stats.consumed;
    const initialEquivalent = equivalent();
    h.advance(30);
    expect(Object.values(h.world.transport!.orders).some(order => order.marketId === h.marketId && order.goodId === 'flour')).toBe(true);
    expect(h.world.life!.inventories[h.marketId]!.flour).toBe(0);
    h.advance(600);
    expect(h.world.transport!.stats.imported).toBeGreaterThan(0); expect(h.world.life!.stats.produced).toBeGreaterThan(0);
    expect(h.money()).toBe(initialMoney); expect(equivalent()).toBe(initialEquivalent);
    expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world);
  });
});
