import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CheckpointStore, MemoryCheckpointStorage, assertWorldIntegrity, initializeFoodShelfLife, isInTransit, pantryInventoryId,
  parseSave, serializeSave, type PersonJourney, type Position, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';
import { nodeSha256 } from '../tools/storage/node';

const resident = 'npc-00003';
const shop = 'work-coast-0001';
const employer = 'work-coast-0002';
const evening = 18 * 60 + 30;
const next = (simulation: Simulation, minutes: number) => simulation.advance(minutes, { interruptible: false });
const hash = (simulation: Simulation) => createHash('sha256').update(serializeSave(simulation.snapshot())).digest('hex');

function commit(simulation: Simulation, commands: WorldCommand[]) {
  const { rejected } = simulation.resolver.resolve([{
    id: `phase11-fixture:${simulation.world.revision}`, source: 'phase11-initial-conditions', priority: 100, commands,
  }]);
  expect(rejected).toEqual([]);
}

function moveFood(from: string, to: string, goodId: string, quantity: number): WorldCommand[] {
  return [
    { type: 'goods.adjust', ownerId: from, goodId, delta: -quantity, reason: 'Redistribute finite stock at the initial boundary' },
    { type: 'goods.adjust', ownerId: to, goodId, delta: quantity, reason: 'Receive finite stock at the initial boundary' },
  ];
}

function setCash(world: WorldState, cents: number): WorldCommand[] {
  const id = world.citizens[resident]!.accountId;
  const difference = cents - world.accounts[id]!.balanceCents;
  if (!difference) return [];
  return [{ type: 'money.transfer', from: difference < 0 ? id : 'treasury', to: difference < 0 ? 'treasury' : id,
    amountCents: Math.abs(difference), reason: 'Fixture starts with funds already allocated' }];
}

/** Prepare a shared Phase 10 save with authentic ownership and timing. The
 * actor begins at the counter, home, or on a known local commute. */
function oldWorld(options: { at: number; hunger: number; place: 'counter' | 'home' | 'commute'; bakeCrackers?: boolean }) {
  const simulation = Simulation.create({ workload: 'phase09', seed: 'phase11-integration', population: options.place === 'commute' ? 160 : 10 });
  try {
    const { world } = simulation;
    if (options.bakeCrackers) expect(simulation.economy.business({ type: 'economic.product', businessId: shop, productId: 'cracker' }).ok).toBe(true);
    next(simulation, options.at - world.time);
    const before = conservedTotals(world);
    const citizen = world.citizens[resident]!;
    const home = world.buildings[citizen.homeId]!.position;
    const market = world.buildings[shop]!.position;
    expect(home.regionId).toBe(market.regionId);
    let origin: Position = options.place === 'counter' ? market : home;
    if (options.place === 'commute') {
      const office = world.buildings[employer]!.position;
      expect(office.regionId).toBe(market.regionId);
      // Approx. 108m on each leg. The shop lies on the physical route.
      origin = { ...market, x: market.x * 2 - office.x, y: market.y * 2 - office.y };
    }
    if (isInTransit(world, resident)) commit(simulation, [{ type: 'mobility.cancel', actorId: resident, at: world.time }]);
    const job = options.place === 'commute'
      ? { actorId: resident, workplaceId: employer, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 }
      : null;
    const region = world.regions[origin.regionId]!;
    const food = Object.entries(world.life!.inventories[resident] ?? {})
      .flatMap(([good, quantity]) => quantity > 0 && world.life!.goods[good]!.nutrition >= 10 ? moveFood(resident, 'world', good, quantity) : []);
    commit(simulation, [
      { type: 'job.assign', actorId: resident, contract: job },
      { type: 'entity.move', actorId: resident, to: origin, reason: 'Resident starts at the scenario location' },
      { type: 'entity.move', actorId: world.player.id, to: { ...origin, x: origin.x + 1200 }, reason: 'Use normal cohort decisions' },
      { type: 'region.update', regionId: region.id, patch: { flood: 0, fire: 0, weather: { ...region.weather, condition: 'clear', stormUntil: 0 } } },
      { type: 'citizen.update', citizenId: resident, patch: {
        needs: { hunger: options.hunger, energy: 100, social: 100, safety: 100 }, lastUpdateAt: world.time,
        activity: { kind: 'idle', startedAt: world.time, until: world.time + 1 }, nextDecisionAt: world.time + 1,
      } },
      ...food,
    ]);
    assertConserved(world, before);
    return Simulation.fromSave(simulation.snapshot(), { workload: 'phase10' });
  } finally { simulation.dispose(); }
}

function traceFoodAndTravel(simulation: Simulation) {
  const { world } = simulation;
  const account = world.citizens[resident]!.accountId;
  const purchases: { at: number; cents: number }[] = [];
  const meals: number[] = [];
  const departures: PersonJourney[] = [];
  const arrivals: PersonJourney[] = [];
  let cursor = world.transactions.length;
  const dispose = simulation.bus.on('world.changed', event => {
    for (; cursor < world.transactions.length; cursor++) {
      const payment = world.transactions[cursor]!;
      if (payment.from === account && payment.reason.startsWith('Purchase:')) purchases.push({ at: payment.at, cents: payment.amountCents });
    }
    if (!event.actorIds?.includes(resident)) return;
    if (event.commands.includes('economic.consume')) meals.push(event.at);
    const journey = world.mobility!.journeys[resident];
    if (!journey) return;
    if (event.commands.includes('mobility.travel')) departures.push(structuredClone(journey));
    if (event.commands.includes('mobility.arrive')) arrivals.push(structuredClone(journey));
  });
  return { purchases, meals, departures, arrivals, dispose };
}

function valid(simulation: Simulation, totals: ReturnType<typeof conservedTotals>) {
  expect(simulation.bus.errors).toEqual([]);
  assertWorldIntegrity(simulation.world);
  assertConserved(simulation.world, totals);
}

describe('Phase 11 household provisioning in the scheduled city', () => {
  it('fills only the imminent food gap while the counter asks a premium price', () => {
    const old = oldWorld({ at: evening, hunger: 65, place: 'counter' });
    const engines: Simulation[] = [];
    try {
      commit(old, setCash(old.world, 5000));
      const initial = old.snapshot();
      const quantities: number[] = [];
      for (const price of [200, 371]) {
        const engine = Simulation.fromSave(initial, { workload: 'phase11' });
        engines.push(engine);
        commit(engine, [{ type: 'market.price', buildingId: shop, goodId: 'bread', priceCents: price }]);
        const stock = engine.world.life!.inventories[shop]!.bread!;
        expect(stock).toBeGreaterThanOrEqual(3);
        const money = conservedTotals(engine.world);
        const trace = traceFoodAndTravel(engine);
        try {
          next(engine, 12);
          expect(trace.purchases).toHaveLength(1);
          const plan = engine.world.citizens[resident]!.householdFood!;
          expect(trace.purchases[0]!.cents).toBe(plan.purchasedUnits! * price);
          quantities.push(plan.purchasedUnits!);
          valid(engine, money);
        } finally { trace.dispose(); }
      }
      expect(quantities).toEqual([3, 1]);
    } finally { engines.forEach(engine => engine.dispose()); old.dispose(); }
  });

  it('buys a serving with disposable cash and preserves the real near-term bill and lease', () => {
    const old = oldWorld({ at: evening, hunger: 65, place: 'counter' });
    const { world } = old;
    const actor = world.citizens[resident]!;
    const rent = world.property!.leases[`lease:${actor.homeId}:${actor.id}`]!;
    expect(rent.status).toBe('active');
    expect(rent.nextDueAt).toBeLessThanOrEqual(world.time + 1440);
    const bill = 650;
    const essentials = bill + rent.rentCents + rent.arrearsCents;
    const disposable = 260;
    commit(old, [
      { type: 'expense.update', expense: { id: `bill:${resident}`, actorId: resident, payeeAccountId: 'treasury',
        amountCents: bill, periodMinutes: 30 * 1440, nextDueAt: world.time + 60, arrearsCents: 0 } },
      ...setCash(world, essentials + disposable),
      { type: 'market.price', buildingId: shop, goodId: 'bread', priceCents: 200 },
    ]);
    const before = conservedTotals(world);
    const save = old.snapshot();
    const input = serializeSave(save);
    const funded = Simulation.fromSave(save, { workload: 'phase11' });
    const committedCash = Simulation.fromSave(save, { workload: 'phase11' });
    const paid = traceFoodAndTravel(funded);
    const blocked = traceFoodAndTravel(committedCash);
    try {
      expect(funded.world.life!.markets[shop]).toMatchObject({ opensAt: 420, closesAt: 1260 });
      expect(serializeSave(save)).toBe(input);
      expect(hash(old)).toBe(createHash('sha256').update(input).digest('hex'));
      expect(old.world.life!.foodShelfLife).toBeUndefined();
      expect(funded.world.life!.foodShelfLife).toBeDefined();
      expect(funded.world.life!.inventories).toEqual(world.life!.inventories);
      commit(committedCash, setCash(committedCash.world, essentials));
      next(funded, 12);
      next(committedCash, 12);
      expect(paid.purchases).toEqual([{ at: expect.any(Number), cents: 200 }]);
      expect(funded.world.accounts[actor.accountId]!.balanceCents).toBe(essentials + disposable - 200);
      expect(funded.world.citizens[resident]!.householdFood).toMatchObject({
        essentialReserveCents: essentials, strategy: 'DAILY',
      });
      expect(blocked.purchases).toHaveLength(0);
      expect(committedCash.world.accounts[actor.accountId]!.balanceCents).toBe(essentials);
      expect(committedCash.recovery.actor(resident)?.failures).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'eat', level: 5, reason: 'INSUFFICIENT_FUNDS' }),
      ]));
      valid(funded, before); valid(committedCash, before);
    } finally { paid.dispose(); blocked.dispose(); old.dispose(); funded.dispose(); committedCash.dispose(); }
  });

  it('migrates both carried and pantry food and eats the earlier expiry at home', () => {
    const old = oldWorld({ at: evening, hunger: 94, place: 'home', bakeCrackers: true });
    const { world } = old;
    const pantry = pantryInventoryId(resident, world.citizens[resident]!.homeId);
    commit(old, [
      ...moveFood(shop, resident, 'bread', 1),
      { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 1 },
      ...moveFood(shop, resident, 'cracker', 1),
    ]);
    const before = conservedTotals(world);
    const save = old.snapshot();
    const portable = serializeSave(save);
    const upgraded = Simulation.fromSave(parseSave(portable), { workload: 'phase11' });
    const legacy = Simulation.fromSave(parseSave(portable));
    const trace = traceFoodAndTravel(upgraded);
    try {
      expect(serializeSave(legacy.snapshot())).toBe(portable);
      expect(upgraded.world.life!.inventories).toEqual(save.world.life!.inventories);
      const inventory = upgraded.world.life!.inventories;
      next(upgraded, 23);
      expect(inventory[pantry]?.bread ?? 0).toBe(0);
      expect((inventory[pantry]?.cracker ?? 0) + (inventory[resident]?.cracker ?? 0)).toBe(1);
      expect(upgraded.world.citizens[resident]!.needs.hunger).toBeLessThan(65);
      expect(trace.meals).toHaveLength(1);
      expect(trace.purchases).toHaveLength(0);
      expect(trace.departures).toHaveLength(0);
      valid(upgraded, before);
    } finally { trace.dispose(); old.dispose(); legacy.dispose(); upgraded.dispose(); }
  });

  it('finishes the meal already selected at home before starting a preventive visit', () => {
    const old = oldWorld({ at: evening, hunger: 80, place: 'home' });
    const citizen = old.world.citizens[resident]!;
    const pantry = pantryInventoryId(resident, citizen.homeId);
    commit(old, [
      ...moveFood(shop, resident, 'bread', 1),
      { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 1 },
    ]);
    const before = conservedTotals(old.world);
    const simulation = Simulation.fromSave(old.snapshot(), { workload: 'phase11' });
    const trace = traceFoodAndTravel(simulation);
    try {
      next(simulation, 1);
      expect(simulation.world.citizens[resident]!.activity.kind).toBe('eating');
      next(simulation, 20);
      expect(trace.meals).toEqual([evening + 21]);
      expect(trace.departures.every(journey => journey.startedAt >= trace.meals[0]!)).toBe(true);
      expect(simulation.world.life!.inventories[pantry]?.bread ?? 0).toBe(0);
      valid(simulation, before);
    } finally { trace.dispose(); old.dispose(); simulation.dispose(); }
  });

  it('still visits the market if its own bread cannot last through the meal', () => {
    const expiry = 3 * 1440 + 19 * 60;
    const old = oldWorld({ at: expiry - 10, hunger: 95, place: 'home' });
    const pantry = pantryInventoryId(resident, old.world.citizens[resident]!.homeId);
    commit(old, [
      ...moveFood(shop, resident, 'bread', 1),
      { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 1 },
    ]);
    const totals = conservedTotals(old.world);
    const save = old.snapshot();
    save.world.simulationConfig!.workload = 'phase11';
    initializeFoodShelfLife(save.world);
    save.world.life!.foodShelfLife!.lots[pantry]!.bread![0]![0] = expiry;
    const simulation = Simulation.fromSave(save);
    const trace = traceFoodAndTravel(simulation);
    try {
      next(simulation, 1);
      expect(simulation.world.life!.inventories[pantry]?.bread).toBe(1);
      expect(trace.departures).toHaveLength(1);
      expect(trace.departures[0]).toMatchObject({ purpose: 'shop', destinationId: shop });
      expect(trace.meals).toEqual([]);
      valid(simulation, totals);
    } finally { trace.dispose(); old.dispose(); simulation.dispose(); }
  });

  it('accounts for an aged serving as waste when expiry coincides with the meal completion', () => {
    const expiry = 3 * 1440 + 21 * 60;
    const old = oldWorld({ at: expiry - 20, hunger: 94, place: 'home' });
    const { world } = old;
    const pantry = pantryInventoryId(resident, world.citizens[resident]!.homeId);
    commit(old, [
      ...moveFood(shop, resident, 'bread', 1),
      { type: 'pantry.store', actorId: resident, goodId: 'bread', quantity: 1 },
      { type: 'citizen.update', citizenId: resident, patch: {
        activity: { kind: 'eating', startedAt: world.time, until: expiry }, nextDecisionAt: expiry,
      } },
    ]);
    const before = conservedTotals(world);
    const save = old.snapshot();
    // Start from an older lot in an otherwise ordinary save. Its time is a
    // real production bucket and the scheduler is built normally at restore.
    save.world.simulationConfig!.workload = 'phase11';
    initializeFoodShelfLife(save.world);
    save.world.life!.foodShelfLife!.lots[pantry]!.bread![0]![0] = expiry;
    const simulation = Simulation.fromSave(save);
    const trace = traceFoodAndTravel(simulation);
    try {
      next(simulation, 19);
      expect(simulation.world.life!.inventories[pantry]!.bread).toBe(1);
      expect(simulation.world.citizens[resident]!.activity.until).toBe(expiry);
      next(simulation, 1);
      expect(simulation.world.time).toBe(expiry);
      expect(simulation.world.life!.inventories[pantry]?.bread ?? 0).toBe(0);
      expect(simulation.world.life!.foodShelfLife!.wasteByActor[resident]).toMatchObject({ units: 1 });
      expect(simulation.world.citizens[resident]!.needs.hunger).toBeGreaterThanOrEqual(94);
      expect(trace.meals).toEqual([]);
      valid(simulation, before);
    } finally { trace.dispose(); old.dispose(); simulation.dispose(); }
  });

  it('resumes a real shop stop with one sale and arrives at work after both legs', async () => {
    const old = oldWorld({ at: 479, hunger: 65, place: 'commute' });
    const before = conservedTotals(old.world);
    const direct = Simulation.fromSave(old.snapshot(), { workload: 'phase11' });
    let json: Simulation | undefined, restored: Simulation | undefined, afterSale: Simulation | undefined;
    const recorded = traceFoodAndTravel(direct);
    try {
      next(direct, 1);
      const first = direct.world.mobility!.journeys[resident]!;
      expect(first).toMatchObject({ destinationId: shop, purpose: 'shop', status: 'in-transit',
        foodStop: { destinationId: employer, purpose: 'work' } });
      expect(first.route.distanceMeters).toBeGreaterThan(0);
      expect(direct.world.citizens[resident]!.position).toEqual(first.origin);
      expect(recorded.purchases).toHaveLength(0);
      const checkpoint = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await direct.checkpoint(checkpoint, 'before-stop');
      json = Simulation.fromSave(parseSave(serializeSave(direct.snapshot())));
      restored = (await Simulation.fromCheckpoint(checkpoint, 'before-stop'))!;
      expect(hash(json)).toBe(hash(direct));
      expect(hash(restored)).toBe(hash(direct));

      const duration = 12;
      const toShop = first.eta - direct.world.time;
      next(direct, toShop);
      expect(direct.world.mobility!.journeys[resident]).toMatchObject({ status: 'arrived', foodStop: first.foodStop });
      expect(recorded.purchases).toHaveLength(1);
      expect(direct.world.citizens[resident]!.householdFood).toMatchObject({ strategy: expect.any(String), lastPurchaseAt: first.eta });
      afterSale = Simulation.fromSave(parseSave(serializeSave(direct.snapshot())));
      expect(hash(afterSale)).toBe(hash(direct));
      const alreadyPaid = traceFoodAndTravel(afterSale);
      try {
        next(afterSale, duration - toShop);
        expect(alreadyPaid.purchases).toHaveLength(0);
      } finally { alreadyPaid.dispose(); }

      next(json, duration);
      next(direct, duration - toShop);
      for (const minutes of [1, 2, 1, 8]) next(restored, minutes);
      expect(recorded.departures.map(journey => journey.destinationId)).toEqual([shop, employer]);
      expect(recorded.arrivals.map(journey => journey.destinationId)).toEqual([shop, employer]);
      expect(recorded.purchases).toHaveLength(1);
      const payment = recorded.purchases[0]!;
      expect(payment.cents).toBeGreaterThan(0);
      expect(payment.at).toBeGreaterThanOrEqual(recorded.arrivals[0]!.arrivedAt!);
      expect(payment.at).toBeLessThan(recorded.departures[1]!.startedAt);
      expect(recorded.arrivals[1]!.arrivedAt!).toBeGreaterThan(recorded.departures[1]!.startedAt);
      expect(direct.world.citizens[resident]!.position).toEqual(direct.world.buildings[employer]!.position);
      expect(direct.world.citizens[resident]!.activity).toMatchObject({ kind: 'working', targetId: employer });
      expect(hash(json)).toBe(hash(direct));
      expect(hash(restored)).toBe(hash(direct));
      expect(hash(afterSale)).toBe(hash(direct));
      for (const simulation of [direct, json, restored, afterSale]) valid(simulation, before);
    } finally { recorded.dispose(); direct.dispose(); old.dispose(); json?.dispose(); restored?.dispose(); afterSale?.dispose(); }
  });
});
