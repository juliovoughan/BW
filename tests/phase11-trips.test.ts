import { describe, expect, it } from 'vitest';
import { assertMobilityIntegrity, planJourney, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { pendingFoodTripStop, planFoodTripStop, resumeFoodTripStop } from '../packages/simulation/src/food/trips';

function fixture() {
  const simulation = Simulation.create({ population: 300, seed: 'phase11-trips', workload: 'phase11' });
  const world = simulation.world;
  world.time = 480;
  const citizen = Object.values(world.citizens).find(actor => {
    const job = world.life!.jobs[actor.id];
    return job && job.workplaceId !== `work-${actor.position.regionId}-0001` && world.buildings[job.workplaceId]!.position.regionId === actor.position.regionId;
  })!;
  const job = world.life!.jobs[citizen.id]!;
  const home = world.buildings[citizen.homeId]!;
  const shop = world.buildings[`work-${home.position.regionId}-0001`]!;
  const market = world.life!.markets[shop.id]!;
  const work = world.buildings[job.workplaceId]!;
  const offset = (x: number, y = 0) => ({ ...shop.position, x: shop.position.x + x, y: shop.position.y + y });
  citizen.position = offset(-160);
  citizen.needs.hunger = 50;
  citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time };
  job.startMinute = 480;
  job.endMinute = 1020;
  work.position = offset(160);
  home.position = offset(160);
  market.opensAt = 420;
  market.closesAt = 1260;
  const commit = (id: string, commands: WorldCommand[]) => simulation.resolver.resolve([{ id, source: 'test', priority: 0, commands }]);
  return { simulation, world, citizen, job, home, shop, market, work, offset, commit };
}

describe('phase11 household shopping stops', () => {
  it('keeps a physical shop stop on the work route and resumes its final destination once', () => {
    const { simulation, world, citizen, shop, work, commit } = fixture();
    try {
      const origin = { ...citizen.position };
      const trip = planFoodTripStop(world, citizen, { buildingId: work.id, purpose: 'work' }, shop.id)!;
      expect(trip).toMatchObject({ extraMeters: 0, extraMinutes: 1, stop: { destinationId: work.id, latestArrivalAt: 489 } });
      expect(trip.firstLeg.journey).toMatchObject({ purpose: 'shop', destinationId: shop.id, eta: 482, foodStop: trip.stop });
      expect(commit('first-leg', trip.firstLeg.commands).accepted).toEqual(['first-leg']);
      expect(citizen.position).toEqual(origin);
      expect(pendingFoodTripStop(world, citizen)).toBeUndefined();
      world.time = 481;
      expect(commit('early-arrival', [{ type: 'mobility.arrive', kind: 'person', id: citizen.id, at: world.time }]).rejected).toHaveLength(1);
      world.time = 482;
      expect(commit('shop-arrival', [{ type: 'mobility.arrive', kind: 'person', id: citizen.id, at: world.time }]).accepted).toEqual(['shop-arrival']);
      expect(world.citizens[citizen.id]!.position).toEqual(shop.position);
      expect(pendingFoodTripStop(world, world.citizens[citizen.id]!)).toEqual(trip.stop);
      expect(resumeFoodTripStop(world, world.citizens[citizen.id]!, trip.stop)).toBeUndefined();

      world.time = 483;
      const onward = resumeFoodTripStop(world, world.citizens[citizen.id]!, trip.stop)!;
      expect(onward.journey).toMatchObject({ purpose: 'work', destinationId: work.id, origin: shop.position, eta: 485 });
      expect(commit('onward', onward.commands).accepted).toEqual(['onward']);
      expect(world.citizens[citizen.id]!.position).toEqual(shop.position);
      expect(pendingFoodTripStop(world, world.citizens[citizen.id]!)).toBeUndefined();
      expect(resumeFoodTripStop(world, world.citizens[citizen.id]!, trip.stop)).toBeUndefined();
      world.time = 485;
      expect(commit('work-arrival', [{ type: 'mobility.arrive', kind: 'person', id: citizen.id, at: world.time }]).accepted).toEqual(['work-arrival']);
      expect(world.citizens[citizen.id]!.position).toEqual(work.position);
      expect(world.mobility!.stats).toMatchObject({ journeysStarted: 2, journeysArrived: 2 });
      assertMobilityIntegrity(world);
    } finally { simulation.dispose(); }
  });

  it('quotes the advertised opening at the actual arrival minute in both directions of a routine', () => {
    const { simulation, world, citizen, market, shop, home } = fixture();
    try {
      market.opensAt = 482;
      const destination = { buildingId: home.id, purpose: 'home' as const };
      expect(planFoodTripStop(world, citizen, destination, shop.id)?.stop.destinationId).toBe(home.id);
      market.closesAt = 482;
      market.opensAt = 420;
      expect(planFoodTripStop(world, citizen, destination, shop.id)).toBeUndefined();
    } finally { simulation.dispose(); }
  });

  it('rejects a long detour, a missed deadline, a completed routine and a shop that is unknown remotely', () => {
    const { simulation, world, citizen, shop, home, work, offset } = fixture();
    try {
      const homeTrip = { buildingId: home.id, purpose: 'home' as const };
      home.position = offset(-160, 120);
      expect(planFoodTripStop(world, citizen, homeTrip, shop.id)).toBeUndefined();
      home.position = offset(160);
      expect(planFoodTripStop(world, citizen, { ...homeTrip, latestArrivalAt: 484 }, shop.id)).toBeUndefined();
      home.position = { ...citizen.position };
      expect(planFoodTripStop(world, citizen, homeTrip, shop.id)).toBeUndefined();

      world.buildings['unknown-market'] = { ...shop, id: 'unknown-market' };
      world.life!.markets['unknown-market'] = { ...world.life!.markets[shop.id]!, buildingId: 'unknown-market' };
      expect(planFoodTripStop(world, citizen, { buildingId: work.id, purpose: 'work' }, 'unknown-market')).toBeUndefined();
    } finally { simulation.dispose(); }
  });

  it('leaves a critically hungry resident free to depart for the market directly', () => {
    const { simulation, world, citizen, shop, work } = fixture();
    try {
      citizen.needs.hunger = 94;
      expect(planFoodTripStop(world, citizen, { buildingId: work.id, purpose: 'work' }, shop.id)).toBeUndefined();
      expect(planJourney(world, citizen.id, shop.position, 'shop', shop.id)).toMatchObject({ ok: true, durationMinutes: 2 });
    } finally { simulation.dispose(); }
  });

  it('requires funds for the onward route before attaching a fee-bearing return-home stop', () => {
    const { simulation, world, citizen, home, shop, offset } = fixture();
    try {
      citizen.position = offset(-40);
      home.position = { ...world.regions.town!.center };
      const destination = { buildingId: home.id, purpose: 'home' as const };
      const rich = planFoodTripStop(world, citizen, destination, shop.id);
      expect(rich?.firstLeg.journey.route.feeCents).toBe(0);
      expect(planJourney(world, citizen.id, home.position, 'home', home.id).journey?.route.feeCents).toBeGreaterThan(0);
      world.accounts[citizen.accountId]!.balanceCents = 0;
      expect(planFoodTripStop(world, citizen, destination, shop.id)).toBeUndefined();
    } finally { simulation.dispose(); }
  });

  it('rejects a forged early deadline and drops the stop when the actual employer changes', () => {
    const { simulation, world, citizen, job, shop, work, commit } = fixture();
    try {
      const trip = planFoodTripStop(world, citizen, { buildingId: work.id, purpose: 'work' }, shop.id)!;
      const forged = { ...trip.firstLeg.journey, foodStop: { ...trip.stop, latestArrivalAt: world.time + 1 } };
      expect(commit('forged-stop', [{ type: 'mobility.travel', journey: forged }]).rejected).toHaveLength(1);
      expect(world.mobility!.journeys[citizen.id]).toBeUndefined();
      expect(commit('real-stop', trip.firstLeg.commands).accepted).toEqual(['real-stop']);
      world.time = trip.firstLeg.journey.eta;
      expect(commit('arrive', [{ type: 'mobility.arrive', kind: 'person', id: citizen.id, at: world.time }]).accepted).toEqual(['arrive']);
      job.workplaceId = shop.id;
      expect(pendingFoodTripStop(world, world.citizens[citizen.id]!)).toBeUndefined();
    } finally { simulation.dispose(); }
  });
});
