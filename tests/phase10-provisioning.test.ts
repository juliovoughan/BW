import { describe, expect, it } from 'vitest';
import { pantryInventoryId, planJourney } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planProvisioning, type ProvisioningContext } from '../packages/simulation/src/food/provisioning';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const daytime: ProvisioningContext = { storm: false, isNight: false, isWorkTime: false, mealThreshold: 72 };

function fixture() {
  // A controlled initial state for the pure planner and transaction resolver.
  // The integration suite exercises live departure and arrival scheduling.
  const sim = Simulation.create({ population: 10, seed: 'phase10-provisioning', workload: 'phase10' });
  const { world } = sim, life = world.life!;
  const citizen = Object.values(world.citizens)[0]!;
  const home = world.buildings[citizen.homeId]!;
  const marketId = `work-${home.position.regionId}-0001`;
  const shop = world.buildings[marketId]!, market = life.markets[marketId]!;
  world.time = 18 * 60 + 30;
  world.accounts[citizen.accountId]!.balanceCents = 4000;
  citizen.needs.hunger = 58;
  citizen.position = { ...shop.position };
  citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time };
  life.inventories[citizen.id] = {};
  market.opensAt = 420;
  market.closesAt = 1260;
  market.prices.bread = 100;
  life.inventories[marketId]!.bread = 2;
  life.inventories[marketId]!.cracker = 0;
  return { sim, world, life, citizen, home, shop, market, marketId };
}

describe('phase10 provisioning decisions', () => {
  it('forecasts after closing, travels to the public shop and buys finite stock in one atomic sale', () => {
    const { sim, world, life, citizen, shop, marketId } = fixture();
    try {
      // Long shift after reopening makes the reserve span the overnight gap
      // and work commitment. Current hunger alone would not initiate a meal.
      life.jobs[citizen.id]!.startMinute = 420;
      life.jobs[citizen.id]!.endMinute = 1260;
      citizen.needs.hunger = 70;
      citizen.position = { ...shop.position, x: shop.position.x + 200 };
      const departure = planProvisioning(world, citizen, [marketId], daytime);
      expect(departure).toMatchObject({ kind: 'travel', targetId: marketId, forecast: { risk: 'critical' } });
      citizen.position = { ...shop.position };
      const decision = planProvisioning(world, citizen, [marketId], daytime);
      expect(decision?.kind).toBe('purchase');
      if (decision?.kind !== 'purchase') throw new Error('Purchase expected');
      const { quantity } = decision;
      expect(decision.forecast.reserveTarget).toBe(3);
      expect(quantity).toBe(2);
      const before = conservedTotals(world);
      const money = world.accounts[citizen.accountId]!.balanceCents;
      expect(sim.resolver.resolve([{ id: 'purchase', source: 'test', priority: 0, commands: decision.commands }]).accepted).toEqual(['purchase']);
      expect(life.inventories[citizen.id]?.bread).toBe(quantity);
      expect(world.accounts[citizen.accountId]!.balanceCents).toBe(money - 100 * quantity);
      expect(citizen.needs.hunger).toBe(70); // A purchase is not a meal.
      assertConserved(world, before);
    } finally { sim.dispose(); }
  });

  it('emits a level-five funding failure in an open provision window before hunger is critical and obeys backoff', () => {
    const { sim, world, citizen, shop, marketId } = fixture();
    try {
      world.accounts[citizen.accountId]!.balanceCents = 0;
      citizen.position = { ...shop.position, x: shop.position.x + 200 };
      expect(planProvisioning(world, citizen, [marketId], daytime)).toMatchObject({
        kind: 'failure', failure: { action: 'eat', level: 5, observableByActor: true, perceivedReason: 'INSUFFICIENT_FUNDS' },
      });
      expect(planProvisioning(world, citizen, [marketId], { ...daytime, canAttempt: () => false })).toBeUndefined();
    } finally { sim.dispose(); }
  });

  it('lets a confirmed shop arrival finish across a shift boundary without starting a new trip', () => {
    const { sim, world, life, citizen, shop, marketId } = fixture();
    try {
      const job = life.jobs[citizen.id]!;
      job.startMinute = 480; job.endMinute = 1080;
      world.time = 479;
      citizen.position = { ...shop.position, x: shop.position.x + 160 };
      const route = planJourney(world, citizen.id, shop.position, 'shop', marketId).journey;
      expect(route?.eta).toBe(481);
      if (!route) throw new Error('Expected local route');
      world.time = route.eta;
      citizen.position = { ...shop.position };
      citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time };
      const workTime = { ...daytime, isWorkTime: true };
      expect(planProvisioning(world, citizen, [marketId], workTime)).toBeUndefined();
      world.mobility!.journeys[citizen.id] = {
        ...route, lastProgressAt: route.eta, progressMeters: route.route.distanceMeters,
        status: 'arrived', arrivedAt: route.eta,
      };
      expect(planProvisioning(world, citizen, [marketId], workTime)).toMatchObject({ kind: 'purchase' });
      world.time++;
      expect(planProvisioning(world, citizen, [marketId], workTime)).toBeUndefined();
    } finally { sim.dispose(); }
  });

  it('does not discover an unknown remote replacement for the public store', () => {
    const { sim, world, life, citizen, market, shop, marketId } = fixture();
    try {
      const alternativeId = 'distant-private-shop';
      world.buildings[alternativeId] = { ...shop, id: alternativeId, position: { ...shop.position, x: shop.position.x + 200 } };
      life.markets[alternativeId] = { ...market, buildingId: alternativeId };
      market.closesAt = 1080;
      citizen.position = { ...shop.position, x: shop.position.x - 200 };
      expect(planProvisioning(world, citizen, [marketId, alternativeId], daytime)).toBeUndefined();
      citizen.position.x = shop.position.x + 160;
      expect(planProvisioning(world, citizen, [marketId, alternativeId], daytime)).toMatchObject({
        kind: 'travel', targetId: alternativeId,
      });
    } finally { sim.dispose(); }
  });

  it('stores only accessible carried food and accounts for a just-completed carried meal', () => {
    const { sim, world, life, citizen, home, shop, marketId } = fixture();
    try {
      life.inventories[citizen.id] = { bread: 1, cracker: 2 };
      expect(planProvisioning(world, citizen, [marketId], daytime)).toBeUndefined(); // The three servings already cover the gap.
      citizen.position = { ...home.position };
      const decision = planProvisioning(world, citizen, [marketId], {
        ...daytime, storm: true, plannedConsumption: { goodId: 'bread' },
      });
      expect(decision).toEqual({
        kind: 'store', quantity: 2,
        commands: [{ type: 'pantry.store', actorId: citizen.id, goodId: 'cracker', quantity: 2 }],
      });
      const before = conservedTotals(world);
      if (decision?.kind !== 'store') throw new Error('Storage expected');
      expect(sim.resolver.resolve([{ id: 'store', source: 'test', priority: 0, commands: decision.commands }]).accepted).toEqual(['store']);
      expect(life.inventories[pantryInventoryId(citizen.id, home.id)]?.cracker).toBe(2);
      assertConserved(world, before);
      citizen.position = { ...shop.position };
      expect(planProvisioning(world, citizen, [marketId], { ...daytime, storm: true })).toBeUndefined();
    } finally { sim.dispose(); }
  });
});
