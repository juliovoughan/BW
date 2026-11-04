import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, type Activity, type BrainTier, type WorldEventMap } from '@blackwater/core';
import { PopulationEngine, Simulation } from '@blackwater/simulation';
import { shelterContext } from '../packages/simulation/src/population/shelter-context';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

function fixture(options: { tier?: BrainTier; manual?: boolean; energy?: number; bread?: number; outside?: boolean; flood?: number; fire?: number; initialActivity?: Activity['kind']; legacy?: boolean } = {}) {
  const original = Simulation.create({ seed: 'phase07-hazard-owned-meal-v1', population: 1, workload: options.legacy ? 'phase05' : 'phase06' });
  const saved = original.snapshot(); original.dispose(); const world = saved.world, citizen = Object.values(world.citizens)[0]!, id = citizen.id;
  const home = world.buildings[citizen.homeId]!, contract = world.life!.jobs[id], tier = options.tier ?? 'individual';
  if (contract) world.buildings[contract.workplaceId]!.employees = world.buildings[contract.workplaceId]!.employees.filter(actorId => actorId !== id);
  delete world.life!.jobs[id]; delete citizen.workplaceId; citizen.occupation = 'unemployed'; citizen.goals = citizen.goals.filter(goal => goal.kind !== 'work');
  citizen.origin = options.manual ? 'manual' : 'procedural'; citizen.brain = tier;
  citizen.position = { ...home.position, x: home.position.x + (options.outside ? 100 : 0) };
  citizen.needs = { hunger: 95, energy: options.energy ?? 80, social: 75, safety: 80 };
  citizen.activity = { kind: options.initialActivity ?? 'idle', startedAt: world.time, until: world.time + (options.initialActivity ? 20 : 0), ...(options.initialActivity ? { targetId: home.id } : {}) };
  citizen.lastUpdateAt = world.time; citizen.nextDecisionAt = world.time;
  world.player.position = { ...home.position, x: home.position.x + (tier === 'individual' ? 100 : tier === 'batch' ? 1000 : 3000) };
  const region = world.regions[home.position.regionId]!; region.weather.condition = 'storm'; region.flood = options.flood ?? 0; region.fire = options.fire ?? 0;
  // Transfer any removed fixture bread to the existing finite outside pantry.
  // No resource is created and no runtime replenishment policy is installed.
  const bread = world.life!.inventories[id]!.bread ?? 0, desiredBread = options.bread ?? bread;
  expect(desiredBread).toBeLessThanOrEqual(bread);
  world.life!.inventories[id]!.bread = desiredBread;
  world.life!.inventories.world!.bread = (world.life!.inventories.world!.bread ?? 0) + bread - desiredBread;
  assertWorldIntegrity(world);
  const initial = conservedTotals(world), bus = new EventBus<WorldEventMap>(), rng = RandomStreams.fromSnapshot(saved.rng), scheduler = new WorldScheduler(world.time), resolver = new StateResolver(world, bus);
  const engine = new PopulationEngine({ world, bus, rng, scheduler, resolver }); engine.install();
  return { world, id, home, scheduler, engine, rng, initial,
    actor: () => world.citizens[id]!,
    advance(minutes: number) { scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } }); assertConserved(world, initial); assertWorldIntegrity(world); expect(bus.errors).toEqual([]); },
    dispose: () => engine.dispose() };
}

const brains: { tier: BrainTier; manual: boolean }[] = [{ tier: 'individual', manual: true }, { tier: 'individual', manual: false }, { tier: 'batch', manual: false }, { tier: 'simple', manual: false }];
describe('Phase07 basic needs inside an existing safe storm shelter', () => {
  it.each(brains)('allows actual owned food consumption for $tier, manual=$manual', options => {
    const h = fixture(options);
    try {
      const bread = h.world.life!.inventories[h.id]!.bread!, rng = h.rng.snapshot();
      expect(shelterContext(h.world, h.actor())).toEqual({ shelteredAtHome: true, hasOwnedMeal: true });
      h.advance(120);
      expect(h.world.life!.stats.consumed).toBeGreaterThan(0);
      expect(h.world.life!.stats.consumed).toBe(bread - h.world.life!.inventories[h.id]!.bread!);
      expect(h.actor().needs.hunger).toBeLessThan(70);
      expect(h.actor().needs.safety).toBeGreaterThanOrEqual(80);
      expect(h.actor().position).toEqual(h.home.position);
      expect(h.actor().brain).toBe(options.tier); expect(h.rng.snapshot()).toEqual(rng);
    } finally { h.dispose(); }
  });

  it.each(brains)('allows real sleep while sheltered for $tier, manual=$manual', options => {
    const h = fixture({ ...options, energy: 10 });
    try { h.advance(120); expect(h.actor().needs.energy).toBeGreaterThan(20); expect(h.actor().position).toEqual(h.home.position); }
    finally { h.dispose(); }
  });

  it.each(brains)('cannot create or remotely purchase a sheltered meal without owned food for $tier', options => {
    const h = fixture({ ...options, bread: 0 });
    try {
      const trades = h.world.life!.stats.trades; h.advance(120);
      expect(h.world.life!.stats.consumed).toBe(0); expect(h.world.life!.stats.trades).toBe(trades);
      expect(h.world.life!.inventories[h.id]!.bread).toBe(0); expect(h.actor().needs.hunger).toBe(100);
      expect(h.actor().position).toEqual(h.home.position); expect(h.actor().activity.kind).toBe('sheltering');
    } finally { h.dispose(); }
  });

  it('finishes an indoor eating action through storm updates without interrupting its resources', () => {
    const h = fixture({ initialActivity: 'eating', manual: true });
    try {
      h.advance(19); expect(h.world.life!.stats.consumed).toBe(0); expect(h.actor().activity.kind).toBe('eating');
      h.advance(1); expect(h.world.life!.stats.consumed).toBe(1); expect(h.actor().needs.hunger).toBeLessThan(70);
    } finally { h.dispose(); }
  });

  it('does not turn a pending indoor meal into a remote market purchase if its pantry is empty', () => {
    const h = fixture({ initialActivity: 'eating', bread: 0, manual: true });
    try {
      expect(Object.values(h.world.life!.markets).some(market => (h.world.life!.inventories[market.buildingId]?.bread ?? 0) > 0)).toBe(true);
      h.advance(20); expect(h.world.life!.stats.consumed).toBe(0); expect(h.world.life!.stats.trades).toBe(0);
      expect(h.actor().needs.hunger).toBeGreaterThanOrEqual(95);
    } finally { h.dispose(); }
  });

  it('does not plan a second sheltered meal from the last item already consumed in the same transaction', () => {
    const h = fixture({ manual: true, bread: 1 });
    try {
      h.advance(20);
      expect(h.world.life!.stats.consumed).toBe(1);
      expect(h.world.life!.inventories[h.id]!.bread).toBe(0);
      expect(h.actor().needs.hunger).toBeGreaterThan(55);
      expect(h.actor().activity.kind).toBe('sheltering');
      h.advance(40);
      expect(h.world.life!.stats.consumed).toBe(1);
      expect(h.world.life!.stats.trades).toBe(0);
    } finally { h.dispose(); }
  });

  it.each([{ outside: true }, { flood: .6 }, { fire: .25 }])('keeps the original hazard response when the roof is not physically safe: %j', options => {
    const h = fixture(options);
    try {
      expect(shelterContext(h.world, h.actor()).shelteredAtHome).toBe(false);
      h.advance(0);
      if (options.outside) {
        // The real mobility layer refuses the storm-blocked approach. The
        // existing bounded retry must not be mistaken for an indoor action.
        expect(h.actor().activity.kind).toBe('idle');
        expect(h.actor().position.x).toBe(h.home.position.x + 100);
        expect(h.actor().nextDecisionAt).toBeGreaterThan(h.world.time);
        expect(h.world.mobility!.journeys[h.id]?.status).not.toBe('in-transit');
      } else expect(h.actor().activity.kind).toBe('sheltering');
      expect(h.world.life!.stats.consumed).toBe(0);
    } finally { h.dispose(); }
  });

  it('retains the earlier workload rules until the mobility-based shelter contract is enabled', () => {
    const h = fixture({ legacy: true });
    try {
      expect(shelterContext(h.world, h.actor())).toEqual({ shelteredAtHome: false, hasOwnedMeal: false });
      h.advance(120); expect(h.world.life!.stats.consumed).toBe(0); expect(h.actor().needs.hunger).toBe(100);
    } finally { h.dispose(); }
  });
});
