import { describe, expect, it } from 'vitest';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, incomingShipments,
  type WorldCommand, type WorldEventMap,
} from '@blackwater/core';
import { EconomyEngine, IndustryEngine, MobilityEngine, Simulation, TransportEngine, FoodSupplyChainDiagnostics } from '@blackwater/simulation';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

/** A finite, explicit initial scenario. The real economy, industry, cargo and
 * resolver execute unchanged; unrelated population decisions are not installed.
 * Endowments below are fixture inputs, never a runtime replenishment rule.
 */
function foodFixture(options: { externalFlour?: number; externalMaterial?: number; localFlour?: number; retailBread?: number; labor?: boolean; material?: number; demand?: number; spareOven?: number; nonFoodEmployment?: boolean } = {}) {
  const original = Simulation.create({ seed: 'phase07-food-contracts', population: 12, workload: 'phase06' });
  const snapshot = original.snapshot(); original.dispose(); const world = snapshot.world;
  world.time = 480;
  const businessId = Object.keys(world.economics!.businesses).sort()[0]!, building = world.buildings[businessId]!, business = world.economics!.businesses[businessId]!;
  for (const region of Object.values(world.regions)) { region.weather.condition = 'clear'; region.weather.stormUntil = 0; region.flood = 0; region.fire = 0; }
  for (const premises of Object.values(world.buildings)) premises.employees = [];
  world.life!.jobs = {};
  const citizens = Object.values(world.citizens).sort((a, b) => a.id < b.id ? -1 : 1);
  for (const citizen of citizens) {
    delete citizen.workplaceId; citizen.occupation = 'unemployed'; citizen.lastUpdateAt = 480; citizen.nextDecisionAt = 480;
    citizen.activity = { kind: 'idle', startedAt: 480, until: 480 }; citizen.needs = { hunger: 90, energy: 100, social: 80, safety: 100 };
    world.life!.inventories[citizen.id] = { bread: 0, cracker: 0, water: 1 };
  }
  building.jobs = Math.max(2, building.jobs);
  if (options.labor !== false) for (const citizen of citizens.slice(0, 2)) {
    citizen.workplaceId = businessId; citizen.occupation = 'comércio'; citizen.position = { ...building.position };
    citizen.activity = { kind: 'working', startedAt: 480, until: 960, targetId: businessId };
    building.employees.push(citizen.id);
    world.life!.jobs[citizen.id] = { actorId: citizen.id, workplaceId: businessId, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' };
  }
  if (options.nonFoodEmployment) {
    const forestry = world.buildings['industry:forestry']!; forestry.jobs = citizens.length;
    for (const citizen of citizens) {
      citizen.workplaceId = forestry.id; citizen.occupation = 'serviços locais'; forestry.employees.push(citizen.id);
      world.life!.jobs[citizen.id] = { actorId: citizen.id, workplaceId: forestry.id, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' };
    }
  }
  // The visitor's physical location gives access to this shop, not remote truth.
  const visitor = citizens[2]!; visitor.position = { ...building.position };
  for (const other of Object.values(world.economics!.businesses)) {
    Object.assign(other, { lastProductionAt: 480, lastReviewAt: 480, lastPriceAt: 480, rateValidUntil: 480,
      nextDecisionAt: 1920, inputTarget: 0, desiredFoodPerDay: 0, effectiveDemand: 0, potentialFoodPerDay: 384,
      productionWorkerIds: [], rateMilliBatches: 0, inputBudget: 0 });
    world.life!.inventories[other.id] = { ...world.life!.inventories[other.id], flour: 0, bread: 0, cracker: 0, oven: 0, 'building-material': 0 };
    if (other.id !== businessId) { other.status = 'closed'; other.closedAt = 480; }
  }
  world.economics!.settings.enableEntry = false;
  Object.assign(business, { inputTarget: 100, desiredFoodPerDay: options.demand ?? 200, effectiveDemand: options.demand ?? 200, expectedPriceCents: 250 });
  world.life!.markets[businessId]!.prices.bread = 250;
  world.life!.inventories[businessId]!.bread = options.retailBread ?? 0;
  world.life!.inventories[businessId]!.oven = options.spareOven ?? 0;
  world.life!.inventories.world!.flour = options.externalFlour ?? 1000;
  world.life!.inventories.world!.bread = 0;
  world.life!.inventories.world!.cracker = 0;
  if (options.externalMaterial !== undefined) world.life!.inventories.world!['building-material'] = options.externalMaterial;
  for (const facility of Object.values(world.industry!.facilities)) {
    const stock = world.life!.inventories[facility.buildingId]!;
    for (const good of ['standing-grain', 'wheat', 'flour']) if (stock[good] !== undefined) stock[good] = 0;
  }
  world.life!.inventories['industry:materials']!['building-material'] = options.material ?? 0;
  world.life!.inventories['industry:mill']!.flour = options.localFlour ?? 0;
  const bus = new EventBus<WorldEventMap>(), scheduler = new WorldScheduler(world.time), rng = RandomStreams.fromSnapshot(snapshot.rng), resolver = new StateResolver(world, bus);
  const context = { world, bus, scheduler, rng, resolver }, economy = new EconomyEngine(context), mobility = new MobilityEngine(context),
    industry = new IndustryEngine(context), transport = new TransportEngine(context);
  mobility.install(); economy.install(); industry.install(); transport.install();
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: `food07:${world.revision}`, source: 'food07-fixture', priority: 100, commands }]);
  const initial = conservedTotals(world);
  return { world, businessId, building, visitor, economy, industry, transport, mobility, scheduler, rng, resolve, advance, initial,
    dispose() { economy.dispose(); industry.dispose(); transport.dispose(); mobility.dispose(); },
    assert() { assertConserved(world, initial); assertWorldIntegrity(world); expect(bus.errors).toEqual([]); } };
}

describe('Phase07 food supply and consumption contracts', () => {
  it('A: recovers funded food production through finite paid imports despite an installed local industry', () => {
    const h = foodFixture();
    try {
      h.advance(180);
      expect(Object.values(h.world.transport!.orders).some(order => order.marketId === h.businessId && order.goodId === 'flour' && order.status === 'delivered')).toBe(true);
      expect(h.world.life!.inventories.world!.flour).toBeLessThan(1000);
      expect(h.world.accounts[h.world.transport!.outsideAccountId]!.balanceCents).toBeGreaterThan(0);
      expect(h.world.economics!.businesses[h.businessId]!.totalProduced).toBeGreaterThan(0);
      expect(h.economy.buy(h.visitor.id, h.businessId, 'bread', 1).ok).toBe(true);
      const hunger = h.visitor.needs.hunger;
      expect(h.economy.consume(h.visitor.id, 'bread').ok).toBe(true);
      expect(h.world.citizens[h.visitor.id]!.needs.hunger).toBe(hunger - h.world.life!.goods.bread!.nutrition);
      h.assert();
    } finally { h.dispose(); }
  });

  it('B: real resource exhaustion leaves hunger unresolved and creates no food or free purchasing power', () => {
    const h = foodFixture({ externalFlour: 0 });
    try {
      h.advance(180);
      expect(h.world.economics!.businesses[h.businessId]!.totalProduced).toBe(0);
      expect(h.economy.buy(h.visitor.id, h.businessId, 'bread', 1).ok).toBe(false);
      expect(h.economy.consume(h.visitor.id, 'bread').ok).toBe(false);
      expect(h.world.citizens[h.visitor.id]!.needs.hunger).toBe(90);
      expect(h.world.transport!.stats.imported).toBe(0); h.assert();
    } finally { h.dispose(); }
  });

  it('C: paid food cargo remains in transit when its real route is blocked', () => {
    const h = foodFixture();
    try {
      const route = h.world.transport!.routes[`route:outside:${h.building.position.regionId}`]!;
      expect(h.transport.closeRoute(route.id, h.world.time + 300).ok).toBe(true);
      expect(h.transport.import(h.businessId, 'flour', 20).ok).toBe(true);
      h.advance(180);
      expect(Object.values(h.world.transport!.orders).find(order => order.goodId === 'flour')?.status).toBe('in-transit');
      expect(h.world.economics!.businesses[h.businessId]!.totalProduced).toBe(0);
      expect(h.world.transport!.stats.delays).toBeGreaterThan(0); h.assert();
    } finally { h.dispose(); }
  });

  it('D: visible food does not cure hunger if the customer cannot pay', () => {
    const h = foodFixture({ retailBread: 20 });
    try {
      const account = h.world.accounts[h.visitor.accountId]!;
      expect(h.resolve([{ type: 'money.transfer', from: account.id, to: 'treasury', amountCents: account.balanceCents, reason: 'Initial creditor claim leaves this customer without purchasing power' }]).rejected).toEqual([]);
      const price = h.world.life!.markets[h.businessId]!.prices.bread!, stock = h.world.life!.inventories[h.businessId]!.bread;
      expect(price).toBeGreaterThan(0); expect(h.economy.buy(h.visitor.id, h.businessId, 'bread', 1).ok).toBe(false);
      expect(h.world.life!.inventories[h.businessId]!.bread).toBe(stock); expect(h.visitor.needs.hunger).toBe(90); h.assert();
    } finally { h.dispose(); }
  });

  it('E: assigning every available adult to non-food work does not count their contracts as food labor', () => {
    const h = foodFixture({ labor: false, nonFoodEmployment: true });
    try {
      h.advance(180);
      expect(h.world.life!.inventories[h.businessId]!.flour).toBeGreaterThan(0);
      expect(h.world.economics!.businesses[h.businessId]!.totalProduced).toBe(0);
      expect(h.world.buildings[h.businessId]!.employees).toEqual([]);
      expect(h.economy.buy(h.visitor.id, h.businessId, 'bread', 1).ok).toBe(false); h.assert();
    } finally { h.dispose(); }
  });

  it('F: an acquired meal is consumed once at its scheduled boundary and observer reads do not change the future', () => {
    const original = Simulation.create({ seed: 'phase07-purchase-meal', population: 12, workload: 'phase06' });
    original.advance(90, { interruptible: false });
    const save = original.snapshot(); original.dispose();
    const diner = Object.values(save.world.citizens).find(citizen => save.world.mobility!.journeys[citizen.id]?.status !== 'in-transit' && !save.world.life!.activeActions[citizen.id])!;
    expect(diner).toBeDefined();
    const marketId = Object.keys(save.world.life!.markets).sort()[0]!, market = save.world.buildings[marketId]!;
    diner.position = { ...market.position }; diner.needs.hunger = 95; diner.needs.energy = 90;
    diner.activity = { kind: 'eating', startedAt: save.world.time, until: save.world.time + 20 }; diner.nextDecisionAt = save.world.time + 20;
    save.world.life!.inventories[diner.id] = { bread: 0, water: 1 };
    if ((save.world.life!.inventories[marketId]?.bread ?? 0) < 1) {
      const donorId = Object.keys(save.world.life!.inventories).find(id => id !== diner.id && (save.world.life!.inventories[id]?.bread ?? 0) > 0)!;
      expect(donorId).toBeTruthy(); save.world.life!.inventories[donorId]!.bread!--;
      save.world.life!.inventories[marketId]!.bread = 1;
    }
    for (const task of save.scheduler.tasks) if (task.kind === 'population.cohort' && Array.isArray(task.payload) && task.payload.includes(diner.id)) task.dueAt = save.world.time;
    const observed = Simulation.fromSave(save), control = Simulation.fromSave(save), diagnostics = new FoodSupplyChainDiagnostics(observed.world, observed.bus);
    try {
      const initial = conservedTotals(observed.world), before = observed.world.life!.stats.consumed;
      expect(observed.economy.buy(diner.id, marketId, 'bread', 1).ok).toBe(true);
      expect(control.economy.buy(diner.id, marketId, 'bread', 1).ok).toBe(true);
      expect(observed.world.citizens[diner.id]!.needs.hunger).toBe(95);
      expect(observed.world.life!.inventories[diner.id]!.bread).toBe(1);
      observed.advance(19, { interruptible: false }); control.advance(19, { interruptible: false });
      expect(observed.world.life!.inventories[diner.id]!.bread).toBe(1);
      diagnostics.sample(); diagnostics.sample();
      observed.advance(1, { interruptible: false }); control.advance(1, { interruptible: false });
      expect(observed.world.life!.inventories[diner.id]!.bread).toBe(0);
      expect(observed.world.life!.stats.consumed - before).toBeGreaterThanOrEqual(1);
      expect(observed.world.citizens[diner.id]!.needs.hunger).toBeLessThan(70);
      expect(observed.snapshot()).toEqual(control.snapshot()); assertConserved(observed.world, initial);
      assertWorldIntegrity(observed.world);
    } finally { diagnostics.dispose(); observed.dispose(); control.dispose(); }
  });

  it('procures finite local construction material before a bakery expansion project exists', () => {
    const h = foodFixture({ material: 20, externalMaterial: 0, demand: 1000, spareOven: 1 });
    try {
      const total = conservedTotals(h.world);
      h.advance(1);
      expect(h.world.economics!.businesses[h.businessId]!.project).toBeUndefined();
      expect(incomingShipments(h.world, h.businessId, 'building-material')).toBe(h.world.economics!.settings.materialsPerOven);
      const shipments = Object.values(h.world.mobility!.shipments).filter(shipment => shipment.toId === h.businessId && shipment.goodId === 'building-material');
      expect(shipments).toHaveLength(1); expect(shipments[0]!.unitPriceCents).toBeGreaterThan(0);
      h.advance(90);
      expect(h.world.life!.inventories[h.businessId]!['building-material']).toBe(h.world.economics!.settings.materialsPerOven);
      expect(h.economy.business({ type: 'economic.invest', businessId: h.businessId, ovens: 1 }).ok).toBe(true);
      expect(h.world.economics!.businesses[h.businessId]!.project?.status).toBe('building');
      assertConserved(h.world, total); assertWorldIntegrity(h.world);
    } finally { h.dispose(); }
  });

  it('counts paid local cargo before ordering the same flour target from the exterior', () => {
    const h = foodFixture({ localFlour: 100 });
    try {
      expect(h.industry.procure(h.businessId, 'flour', 100).ok).toBe(true);
      expect(incomingShipments(h.world, h.businessId, 'flour')).toBe(100);
      h.advance(0); // The normal exterior reorder task is due at this boundary.
      expect(Object.values(h.world.transport!.orders).some(order => order.marketId === h.businessId && order.goodId === 'flour')).toBe(false);
      expect(h.world.life!.inventories.world!.flour).toBe(1000);
      h.assert();
    } finally { h.dispose(); }
  });

  it('counts paid exterior cargo before local procurement and industry demand forecasting', () => {
    const h = foodFixture({ localFlour: 100 });
    try {
      expect(h.transport.import(h.businessId, 'flour', 100).ok).toBe(true);
      const shipments = h.world.mobility!.stats.shipmentsStarted;
      expect(h.industry.procure(h.businessId, 'flour', 100).ok).toBe(true);
      expect(h.world.mobility!.stats.shipmentsStarted).toBe(shipments);
      expect(h.industry.command({ type: 'industry.review', facilityId: 'industry:mill' }).ok).toBe(true);
      expect(h.world.industry!.facilities['industry:mill']!.observedDemand).toBe(0);
      expect(h.world.life!.inventories['industry:mill']!.flour).toBe(100); h.assert();
    } finally { h.dispose(); }
  });

  it('observes a zero-minute acquisition latency when a timed meal purchases and consumes atomically', () => {
    const original = Simulation.create({ seed: 'phase07-purchase-meal', population: 12, workload: 'phase06' });
    original.advance(90, { interruptible: false }); const save = original.snapshot(); original.dispose();
    const diner = Object.values(save.world.citizens).find(citizen => save.world.mobility!.journeys[citizen.id]?.status !== 'in-transit' && !save.world.life!.activeActions[citizen.id])!;
    const marketId = Object.keys(save.world.life!.markets).sort()[0]!, market = save.world.buildings[marketId]!;
    diner.position = { ...market.position }; diner.needs.hunger = 95; diner.needs.energy = 90;
    diner.activity = { kind: 'eating', startedAt: save.world.time, until: save.world.time + 20 }; diner.nextDecisionAt = save.world.time + 20;
    save.world.life!.inventories[diner.id] = { bread: 0, water: 1 };
    expect(save.world.life!.inventories[marketId]!.bread).toBeGreaterThan(0);
    for (const task of save.scheduler.tasks) if (task.kind === 'population.cohort' && Array.isArray(task.payload) && task.payload.includes(diner.id)) task.dueAt = save.world.time;
    const sim = Simulation.fromSave(save), observer = new FoodSupplyChainDiagnostics(sim.world, sim.bus), initial = conservedTotals(sim.world);
    try {
      sim.advance(20, { interruptible: false });
      expect(sim.world.life!.inventories[diner.id]!.bread).toBe(0);
      expect(sim.world.citizens[diner.id]!.needs.hunger).toBeLessThan(70);
      expect(observer.counters().foodPurchases).toBeGreaterThan(0);
      expect(observer.counters().observedAcquisitionToReductionSamples).toBeGreaterThan(0);
      expect(observer.counters().maximumObservedAcquisitionToReductionMinutes).toBe(0);
      assertConserved(sim.world, initial); assertWorldIntegrity(sim.world);
    } finally { observer.dispose(); sim.dispose(); }
  });
});
