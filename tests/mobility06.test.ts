import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, initializeEconomics,
  initializeMobility, initializeIndustry, migrateDevelopment, planJourney, planShipment, regionalCargo, remainingRoadCapacity, serializeSave,
  type SaveSnapshot, type WorldCommand, type WorldEventMap } from '@blackwater/core';
import { createWorld } from '../packages/simulation/src/world';
import { initializeLife } from '../packages/simulation/src/life';
import { initializeEconomicTransport, initializeTransport } from '../packages/simulation/src/transport';
import { MobilityEngine } from '../packages/simulation/src/mobility';
import { Simulation } from '@blackwater/simulation';

function harness(save?: SaveSnapshot) {
  const seed = 'phase06-persistent-regional-mobility', rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams(seed);
  const world = save ? structuredClone(save.world) : createWorld(seed, 40, rng);
  if (!save) { initializeLife(world); migrateDevelopment(world); initializeTransport(world); initializeEconomics(world); initializeEconomicTransport(world); initializeMobility(world); }
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time);
  const bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus), ctx = { world, rng, scheduler, bus, resolver };
  const engine = new MobilityEngine(ctx); engine.install();
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `mobility-test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const snapshot = () => createSave(world, rng, scheduler);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const actor = Object.values(world.citizens).find(c => c.position.regionId === 'coast')!;
  const fromId = 'work-coast-0001', toId = 'work-forest-0001';
  return { ...ctx, engine, actor, fromId, toId, commit, snapshot, advance };
}
function money(h: ReturnType<typeof harness>) { return Object.values(h.world.accounts).reduce((n, a) => n + a.balanceCents, 0); }
function stock(h: ReturnType<typeof harness>, goodId: string) {
  return Object.values(h.world.life!.inventories).reduce((n, i) => n + (i[goodId] ?? 0), 0) + (regionalCargo(h.world)[goodId] ?? 0);
}

describe('phase06 persistent regional mobility through the real resolver and scheduler', () => {
  it('quotes without RNG/state mutation, charges a real fare and owns position/activity until arrival', () => {
    const h = harness(), dest = h.world.buildings[h.toId]!, before = serializeSave(h.snapshot()), total = money(h);
    const plan = planJourney(h.world, h.actor.id, dest.position, 'work', dest.id);
    expect(plan.ok).toBe(true); expect(plan.durationMinutes).toBeGreaterThan(1); expect(plan.journey!.route.feeCents).toBeGreaterThan(0);
    expect(serializeSave(h.snapshot())).toBe(before);
    const funds = h.world.accounts[h.actor.accountId]!.balanceCents, position = { ...h.actor.position };
    expect(h.engine.travel(h.actor.id, dest.position, 'work', dest.id).ok).toBe(true);
    expect(h.world.citizens[h.actor.id]!.position).toEqual(position);
    expect(h.world.accounts[h.actor.accountId]!.balanceCents).toBe(funds - plan.journey!.route.feeCents);
    expect(money(h)).toBe(total);
    const state = serializeSave(h.snapshot());
    expect(h.commit([{ type: 'entity.move', actorId: h.actor.id, to: dest.position, reason: 'mobility arrival' }]).rejected).toHaveLength(1);
    expect(h.commit([{ type: 'citizen.update', citizenId: h.actor.id, patch: { activity: { kind: 'working', startedAt: h.world.time, until: h.world.time + 1, targetId: dest.id } } }]).rejected).toHaveLength(1);
    expect(h.commit([{ type: 'mobility.arrive', kind: 'person', id: h.actor.id, at: h.world.time }]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(state);
    h.advance(plan.durationMinutes - 1); expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('in-transit');
    h.advance(1); expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('arrived');
    expect(h.world.citizens[h.actor.id]!.position).toEqual(dest.position);
    expect(h.world.citizens[h.actor.id]!.activity.kind).toBe('idle'); assertWorldIntegrity(h.world);
  });

  it('reserves finite cargo, pays supplier/transport once and persists delivery across save/load', () => {
    const h = harness(), total = money(h), flour = stock(h, 'flour');
    const request = { fromId: h.fromId, toId: h.toId, goodId: 'flour', quantity: 3, unitPriceCents: 12 };
    const plan = planShipment(h.world, request); expect(plan.ok).toBe(true);
    const source = h.world.life!.inventories[h.fromId]!.flour!, destination = h.world.life!.inventories[h.toId]!.flour!;
    expect(h.engine.ship(request).ok).toBe(true);
    expect(h.world.life!.inventories[h.fromId]!.flour).toBe(source - 3);
    expect(h.world.life!.inventories[h.toId]!.flour).toBe(destination);
    expect(stock(h, 'flour')).toBe(flour); expect(money(h)).toBe(total);
    const resumed = harness(h.snapshot());
    h.advance(plan.durationMinutes); resumed.advance(plan.durationMinutes);
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(h.snapshot()));
    expect(h.world.life!.inventories[h.toId]!.flour).toBe(destination + 3);
    expect(regionalCargo(h.world).flour ?? 0).toBe(0);
    const stable = serializeSave(h.snapshot());
    expect(h.commit([{ type: 'mobility.arrive', kind: 'cargo', id: plan.shipment!.id, at: h.world.time }]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(stable); expect(stock(h, 'flour')).toBe(flour); expect(money(h)).toBe(total); assertWorldIntegrity(h.world);
  });

  it('does not mutate old module references after accepted writes or atomic rollback', () => {
    const h = harness(), previous = h.world.mobility!, encoded = JSON.stringify(previous), dest = h.world.buildings[h.toId]!;
    const plan = planJourney(h.world, h.actor.id, dest.position, 'work', dest.id);
    expect(h.commit([...plan.commands, { type: 'goods.adjust', ownerId: h.fromId, goodId: 'flour', delta: -100000000, reason: 'invalid fixture rollback' }]).rejected).toHaveLength(1);
    expect(h.world.mobility).toBe(previous); expect(JSON.stringify(previous)).toBe(encoded);
    expect(h.engine.travel(h.actor.id, dest.position, 'work', dest.id).ok).toBe(true);
    expect(JSON.stringify(previous)).toBe(encoded);
    const current = h.world.mobility!, currentJson = JSON.stringify(current);
    h.advance(Math.min(15, plan.durationMinutes)); expect(JSON.stringify(current)).toBe(currentJson);
    assertWorldIntegrity(h.world);
  });

  it('reserves destination storage across multiple orders in one atomic proposal', () => {
    const h = harness(); initializeIndustry(h.world);
    const mill = h.world.industry!.facilities['industry:mill']!; mill.storageCapacity = 5;
    const first = planShipment(h.world, { fromId: h.fromId, toId: mill.buildingId, goodId: 'flour', quantity: 3, unitPriceCents: 12 });
    const second = planShipment(h.world, { fromId: h.toId, toId: mill.buildingId, goodId: 'flour', quantity: 3, unitPriceCents: 12 });
    expect(first.ok).toBe(true); expect(second.ok).toBe(true);
    const nextSequence = first.shipment!.sequence + 1;
    const secondShipment = { ...second.shipment!, id: `shipment:${nextSequence}`, sequence: nextSequence };
    const before = serializeSave(h.snapshot());
    const result = h.commit([...first.commands, { type: 'mobility.ship', shipment: secondShipment }]);
    expect(result.rejected).toHaveLength(1); expect(result.rejected[0]!.reason).toMatch(/warehouse capacity/i);
    expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.engine.ship({ fromId: h.fromId, toId: mill.buildingId, goodId: 'flour', quantity: 3, unitPriceCents: 12 }).ok).toBe(true);
    expect(planShipment(h.world, { fromId: h.toId, toId: mill.buildingId, goodId: 'flour', quantity: 3, unitPriceCents: 12 }).ok).toBe(false);
    assertWorldIntegrity(h.world);
  });

  it('resolves a simultaneous stale citizen update against authoritative travel consequences', () => {
    const h = harness(), destination = h.world.buildings[h.toId]!;
    expect(h.engine.travel(h.actor.id, destination.position, 'work', destination.id).ok).toBe(true);
    const previousNeeds = { ...h.world.citizens[h.actor.id]!.needs }, previousAt = h.world.time;
    h.advance(5);
    const resolution = h.resolver.resolve([
      { id: 'confirmed-travel', source: 'mobility', priority: 46, commands: [{ type: 'mobility.progress', actorId: h.actor.id, at: h.world.time }] },
      { id: 'stale-decision', source: 'population', priority: 30, commands: [{ type: 'citizen.update', citizenId: h.actor.id, patch: { needs: previousNeeds, lastUpdateAt: previousAt } }] },
    ]);
    expect(resolution.accepted).toEqual(['confirmed-travel']);
    expect(resolution.rejected).toEqual([{ id: 'stale-decision', reason: expect.stringContaining('Conflicting resource') }]);
    expect(h.world.citizens[h.actor.id]!.lastUpdateAt).toBe(previousAt + 5);
    expect(h.world.citizens[h.actor.id]!.needs.hunger).toBeGreaterThan(previousNeeds.hunger);
    assertWorldIntegrity(h.world);
  });

  it('counts just-arrived goods when reserving new freight in the same atomic proposal', () => {
    const h = harness(); initializeIndustry(h.world);
    const mill = h.world.industry!.facilities['industry:mill']!; mill.storageCapacity = 5;
    expect(h.engine.ship({ fromId: h.fromId, toId: mill.buildingId, goodId: 'flour', quantity: 3, unitPriceCents: 12 }).ok).toBe(true);
    const pending = Object.values(h.world.mobility!.shipments)[0]!;
    // The test submits the due arrival together with another order to the common
    // resolver, exercising a transaction the normal scheduler submits separately.
    h.scheduler.cancel(`mobility:cargo:${pending.id}`); h.advance(pending.eta - h.world.time);
    const sequence = h.world.mobility!.nextSequence;
    const next = { ...pending, id: `shipment:${sequence}`, sequence, placedAt: h.world.time, eta: h.world.time + pending.route.durationMinutes };
    const before = serializeSave(h.snapshot());
    const result = h.commit([{ type: 'mobility.arrive', kind: 'cargo', id: pending.id, at: h.world.time }, { type: 'mobility.ship', shipment: next }]);
    expect(result.rejected).toHaveLength(1); expect(result.rejected[0]!.reason).toMatch(/warehouse capacity/i);
    expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.commit([{ type: 'mobility.arrive', kind: 'cargo', id: pending.id, at: h.world.time }]).rejected).toEqual([]);
    expect(h.world.life!.inventories[mill.buildingId]!.flour).toBe(3); assertWorldIntegrity(h.world);
  });

  it('delays road-blocked journeys and cargo without teleporting, duplicating charges or losing pending tasks', () => {
    const h = harness(), dest = h.world.buildings[h.toId]!, plan = planJourney(h.world, h.actor.id, dest.position, 'work', dest.id);
    expect(h.engine.travel(h.actor.id, dest.position, 'work', dest.id).ok).toBe(true);
    const request = { fromId: h.fromId, toId: h.toId, goodId: 'flour', quantity: 2, unitPriceCents: 12 };
    expect(h.engine.ship(request).ok).toBe(true);
    const shipment = Object.values(h.world.mobility!.shipments)[0]!, beforeFunds = money(h), stockTotal = stock(h, 'flour');
    for (const id of new Set([...plan.journey!.route.linkIds, ...shipment.route.linkIds])) expect(h.engine.closeLink(id, h.world.time + 180).ok).toBe(true);
    h.advance(75); expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('in-transit');
    expect(h.world.citizens[h.actor.id]!.position).toEqual(plan.journey!.origin);
    expect(h.world.mobility!.shipments[shipment.id]!.status).toBe('in-transit');
    const resumed = harness(h.snapshot()); h.advance(180); resumed.advance(90); resumed.advance(90);
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(h.snapshot()));
    expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('arrived');
    expect(h.world.mobility!.shipments[shipment.id]!.status).toBe('delivered');
    expect(money(h)).toBe(beforeFunds); expect(stock(h, 'flour')).toBe(stockTotal); assertWorldIntegrity(h.world);
  });

  it('rejects forged routes, insufficient fares, excess shared capacity and premature cargo atomically', () => {
    const h = harness(), dest = h.world.buildings[h.toId]!, journey = planJourney(h.world, h.actor.id, dest.position, 'work', dest.id).journey!;
    const before = serializeSave(h.snapshot());
    expect(h.commit([{ type: 'mobility.travel', journey: { ...journey, eta: h.world.time + 1 } }]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(before);
    for (const link of Object.values(h.world.mobility!.links)) link.capacityUnits = 1; // finite fixture capacity, no simulation effect manufactured
    expect(h.engine.travel(h.actor.id, dest.position, 'work', dest.id).ok).toBe(true);
    const occupied = journey.route.linkIds[0]!; expect(remainingRoadCapacity(h.world, occupied)).toBe(0);
    const quote = planShipment(h.world, { fromId: h.fromId, toId: h.toId, goodId: 'flour', quantity: 2, unitPriceCents: 12 });
    expect(quote.ok).toBe(false); assertWorldIntegrity(h.world);
    h.advance(journey.route.durationMinutes); expect(remainingRoadCapacity(h.world, occupied)).toBe(1);
    const actor = h.world.citizens[h.actor.id]!, poor = h.world.accounts[actor.accountId]!;
    if (poor.balanceCents) expect(h.commit([{ type: 'money.transfer', from: poor.id, to: 'treasury', amountCents: poor.balanceCents, reason: 'fixture budget exhaustion' }]).rejected).toEqual([]);
    expect(planJourney(h.world, actor.id, journey.origin, 'home').ok).toBe(false);
  });

  it('cancels a dead citizen journey and never schedules normal travel again', () => {
    const h = harness(), dest = h.world.buildings[h.toId]!;
    expect(h.engine.travel(h.actor.id, dest.position, 'work', dest.id).ok).toBe(true);
    expect(h.commit([{ type: 'citizen.die', citizenId: h.actor.id, cause: 'test natural cause' }]).rejected).toEqual([]);
    expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('cancelled');
    expect(h.scheduler.hasTask(`mobility:person:${h.actor.id}`)).toBe(false);
    h.advance(1440); expect(h.world.citizens[h.actor.id]!.alive).toBe(false); expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world);
  });

  it('uses real NPC routines and keeps detailed journey effects equivalent after save/load and chunked advance', () => {
    const continuous = Simulation.create({ workload: 'phase06', seed: 'phase06-mobility-real-runtime', population: 20 });
    continuous.advance(600, { interruptible: false });
    expect(continuous.world.mobility!.stats.journeysStarted).toBeGreaterThan(0);
    const resumed = Simulation.fromSave(continuous.snapshot());
    continuous.advance(360, { interruptible: false }); resumed.advance(120, { interruptible: false }); resumed.advance(240, { interruptible: false });
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(continuous.snapshot()));
    for (const journey of Object.values(continuous.world.mobility!.journeys)) if (journey.status === 'in-transit')
      expect(continuous.world.citizens[journey.actorId]!.activity.kind).toBe('walking');
    expect(continuous.bus.errors).toEqual([]); assertWorldIntegrity(continuous.world); continuous.dispose(); resumed.dispose();
  });

  it('rejects a second player move during a journey without consuming logical time', () => {
    const simulation = Simulation.create({ workload: 'phase06', seed: 'phase06-player-journey-ownership', population: 20 });
    expect(simulation.mobility!.travel(simulation.world.player.id, simulation.world.regions.forest!.center, 'other').ok).toBe(true);
    const before = serializeSave(simulation.snapshot());
    expect(simulation.movePlayer(simulation.world.regions.town!.center).ok).toBe(false);
    expect(serializeSave(simulation.snapshot())).toBe(before);
    simulation.dispose();
  });
});
