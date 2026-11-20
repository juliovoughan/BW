import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, findMobilityRoute, isInTransit, planJourney, serializeSave,
  type Market, type Position, type WorldCommand,
} from '@blackwater/core';
import { Simulation, createRecoveryContext } from '@blackwater/simulation';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { createHouseholdFoodMetrics } from '../packages/simulation/src/food/household-provision';
import { planOwnedMeal } from '../packages/simulation/src/food/meals';
import { planProvisioning } from '../packages/simulation/src/food/provisioning';

const evidence: Record<string, unknown> = {};
const seed = 'phase11-travel-counter-audit';

function fixture(location: 'market' | 'home' | 'street' = 'street') {
  const sim = Simulation.create({ population: 40, workload: 'phase11', seed });
  const { world, scheduler } = sim;
  const actorId = Object.values(world.citizens).find(citizen => citizen.position.regionId === 'coast')!.id;
  const actor = () => world.citizens[actorId]!;
  const shop = world.buildings['work-coast-0001']!;
  const home = world.buildings[actor().homeId]!;
  const origin = location === 'home' ? home.position : location === 'market' ? shop.position : { ...shop.position, x: shop.position.x - 20 };
  const submit = (commands: WorldCommand[]) => sim.resolver.resolve([{
    id: `travel-audit:${world.revision}`, source: 'travel-audit', priority: 100, commands,
  }]);
  const commit = (commands: WorldCommand[]) => expect(submit(commands).rejected).toEqual([]);
  const carried = Object.entries(world.life!.inventories[actorId] ?? {}).filter(([id, quantity]) =>
    quantity > 0 && world.life!.goods[id]!.nutrition >= 10);
  commit([
    { type: 'entity.move', actorId, to: origin, reason: 'Travel audit initial location' },
    ...Object.values(world.regions).map(region => ({
      type: 'region.update' as const, regionId: region.id,
      patch: { flood: 0, fire: 0, weather: { ...region.weather, condition: 'clear' as const, stormUntil: 0 } },
    })),
    { type: 'citizen.update', citizenId: actorId, patch: {
      needs: { ...actor().needs, hunger: 94 }, lastUpdateAt: world.time,
      activity: { kind: 'idle', startedAt: world.time, until: world.time },
    } },
    ...carried.map(([goodId, quantity]) => ({ type: 'food.transfer' as const, fromId: actorId, toId: shop.id, goodId, quantity })),
  ]);
  // The real scheduler executes only the trip being measured. Fixture actions
  // choose when to query provisioning instead of running unrelated city tasks.
  // Stop population wake handlers from recreating cancelled cohorts on arrival.
  sim.population.dispose();
  for (const task of scheduler.pending) scheduler.cancel(task.id);
  const snapshot = () => serializeSave(sim.snapshot());
  const travelTask = () => scheduler.getTask(`mobility:person:${actorId}`);
  const metrics = { optionsEvaluated: 0, routesEvaluated: 0, tripsPlanned: 0, tripsScheduled: 0,
    routeReplans: 0, discardedBeforeCommit: 0, tripsCancelledBeforeStart: 0, tripsCancelledAfterStart: 0 };
  const originStats = { ...world.mobility!.stats };
  const moved = new Set<string>();
  const timeline: { at: number; stage: string; id?: string; target?: string }[] = [];
  const note = (stage: string, id?: string, target?: string) => timeline.push({ at: world.time, stage, id, target });
  const subscriptions = [
    sim.bus.on('entity.moved', event => {
      if (event.actorId !== actorId || (event.from.regionId === event.to.regionId && event.from.x === event.to.x && event.from.y === event.to.y)) return;
      const journey = world.mobility!.journeys[actorId];
      if (!journey || journey.status === 'cancelled' || journey.startedAt >= event.at || moved.has(journey.id)) return;
      moved.add(journey.id);
      note('first-positive-movement', journey.id, journey.destinationId);
    }),
    sim.bus.on('world.changed', event => {
      const journey = world.mobility!.journeys[actorId];
      if (!journey || !event.actorIds?.includes(actorId)) return;
      if (event.commands.includes('mobility.travel') && journey.status === 'in-transit' && journey.startedAt === event.at) {
        expect(travelTask()).toBeDefined();
        metrics.tripsScheduled++;
        note('accepted-and-scheduled', journey.id, journey.destinationId);
      }
      if (event.commands.includes('mobility.cancel') && journey.status === 'cancelled') {
        if (moved.has(journey.id)) metrics.tripsCancelledAfterStart++;
        else metrics.tripsCancelledBeforeStart++;
        note('cancelled', journey.id, journey.destinationId);
      }
      if (event.commands.includes('mobility.arrive') && journey.status === 'arrived') note('arrived', journey.id, journey.destinationId);
      if (event.commands.includes('mobility.delay') && journey.status === 'in-transit') note('delayed-same-journey', journey.id, journey.destinationId);
    }),
  ];
  const budget = new HouseholdBudgetPlanner(world);
  const provision = (markets: readonly Market[] = [world.life!.markets[shop.id]!], positionOverrides: Record<string, Position> = {}) => {
    const candidates = new Set(markets.map(market => market.buildingId));
    const buildings = { ...world.buildings };
    for (const market of markets) {
      const id = market.buildingId;
      if (positionOverrides[id]) buildings[id] = { ...shop, id, position: positionOverrides[id] };
    }
    const read = new Set<string>();
    const view = { ...world, buildings, life: { ...world.life!, markets: new Proxy(Object.fromEntries(markets.map(m => [m.buildingId, m])), {
      get(target, key, receiver) {
        if (typeof key === 'string' && candidates.has(key) && !read.has(key)) {
          read.add(key);
          note('market-considered', undefined, key);
        }
        return Reflect.get(target, key, receiver);
      },
    }) } };
    const decision = planProvisioning(view, actor(), [...candidates], {
      storm: false, isNight: false, isWorkTime: false, mealThreshold: 62,
      household: { budget, metrics: createHouseholdFoodMetrics(), onPlan: () => {} },
    });
    metrics.optionsEvaluated += read.size;
    if (decision?.kind === 'travel') note('market-selected', undefined, decision.targetId);
    return decision;
  };
  const quoteRoute = (target: Position) => {
    metrics.routesEvaluated++;
    return findMobilityRoute(world, actor().position, target, 'person');
  };
  const planTrip = (target: Position, targetId?: string) => {
    // Pre-flight pathfinding inside planJourney happens only after the
    // in-transit check. The resolver validates the selected route again.
    if (!isInTransit(world, actorId)) metrics.routesEvaluated++;
    const planned = planJourney(world, actorId, target, 'shop', targetId);
    if (planned.ok) {
      metrics.tripsPlanned++;
      note('selected-journey-planned', planned.journey!.id, targetId);
    }
    return planned;
  };
  const advance = (minutes: number) => sim.advance(minutes, { interruptible: false });
  const summary = () => ({
    ...metrics,
    reportedTripsStarted: world.mobility!.stats.journeysStarted - originStats.journeysStarted,
    physicalTripsStarted: moved.size,
    tripsCompleted: world.mobility!.stats.journeysArrived - originStats.journeysArrived,
    tripsCancelled: world.mobility!.stats.journeysCancelled - originStats.journeysCancelled,
    delayCount: world.mobility!.stats.delays - originStats.delays,
  });
  const record = (scenario: string, extras?: object) => {
    expect(sim.bus.errors).toEqual([]);
    assertWorldIntegrity(world);
    evidence[scenario] = { counts: summary(), timeline, ...extras };
  };
  const dispose = () => { subscriptions.forEach(off => off()); budget.dispose(); sim.dispose(); };
  return { sim, world, shop, actor, actorId, commit, submit, travelTask, provision, quoteRoute, planTrip, snapshot, advance, metrics, summary, record, dispose };
}

afterAll(() => {
  const output = process.env.BLACKWATER_TRAVEL_CONTROL_EVIDENCE;
  if (!output) return;
  writeFileSync(output, JSON.stringify({
    seed, workload: 'phase11', node: process.version,
    observation: 'Positive canonical position changes from scheduled mobility progress/arrival, counted once per journey. A short route may have its first movement and terminal event on the same tick.',
    routeScope: 'Explicit findMobilityRoute probes and preflight path queries by planTrip after the in-transit guard. Includes neither resolver revalidation nor ordinary planner distance estimates.',
    cases: evidence,
  }, null, 2) + '\n');
});

describe('Phase 11 travel counter through the real planner, resolver and scheduler', () => {
  it('can inspect eight markets and quote each route while only the selected trip counts', () => {
    const h = fixture();
    try {
      const before = h.snapshot();
      const market = h.world.life!.markets[h.shop.id]!;
      const others = Array.from({ length: 7 }, (_, index) => ({ ...market, buildingId: `market-audit-${index}` }));
      const positions = Object.fromEntries(others.map((entry, index) =>
        [entry.buildingId, { ...h.shop.position, x: h.shop.position.x + index + 5, y: h.shop.position.y + 14 }]));
      expect(h.provision([market, ...others], positions)).toMatchObject({ kind: 'travel', targetId: h.shop.id });
      for (const endpoint of [h.shop.position, ...Object.values(positions)]) expect(h.quoteRoute(endpoint)?.distanceMeters).toBeGreaterThan(0);
      const planned = h.planTrip(h.shop.position, h.shop.id);
      expect(planned.ok).toBe(true);
      expect(h.snapshot()).toBe(before);
      h.commit(planned.commands);
      expect(h.summary()).toMatchObject({ optionsEvaluated: 8, routesEvaluated: 9, tripsPlanned: 1, tripsScheduled: 1, reportedTripsStarted: 1, physicalTripsStarted: 0 });
      expect(h.actor().activity.kind).toBe('walking');
      h.advance(planned.durationMinutes);
      expect(h.summary()).toMatchObject({ reportedTripsStarted: 1, physicalTripsStarted: 1, tripsCompleted: 1, tripsCancelled: 0 });
      h.record('eight-market-options-one-trip');
    } finally { h.dispose(); }
  });

  it('evaluates a market but consumes from the pantry without starting a journey', () => {
    const h = fixture('home');
    try {
      h.commit([
        { type: 'food.transfer', fromId: h.shop.id, toId: h.actorId, goodId: 'bread', quantity: 1 },
        { type: 'pantry.store', actorId: h.actorId, goodId: 'bread', quantity: 1 },
      ]);
      const meal = planOwnedMeal(h.world, h.actor());
      expect(meal.fed).toBe(true);
      expect(meal.commands).toEqual([expect.objectContaining({ pantry: true })]);
      h.provision();
      const before = h.world.life!.stats.consumed;
      h.commit(meal.commands);
      expect(h.world.life!.stats.consumed - before).toBe(1);
      expect(h.summary()).toMatchObject({ tripsPlanned: 0, tripsScheduled: 0, physicalTripsStarted: 0, reportedTripsStarted: 0 });
      h.record('pantry-with-external-option', { mealsConsumed: 1 });
    } finally { h.dispose(); }
  });

  it('discarding a plan before submitting it leaves neither a start nor a cancellation', () => {
    const h = fixture();
    try {
      expect(h.provision()).toMatchObject({ kind: 'travel' });
      expect(h.planTrip(h.shop.position, h.shop.id).ok).toBe(true);
      h.metrics.discardedBeforeCommit++;
      h.commit([{ type: 'citizen.update', citizenId: h.actorId, patch: { needs: { ...h.actor().needs, hunger: 0 } } }]);
      expect(h.provision()).toBeUndefined();
      expect(h.travelTask()).toBeUndefined();
      expect(h.summary()).toMatchObject({ tripsPlanned: 1, discardedBeforeCommit: 1, tripsScheduled: 0, reportedTripsStarted: 0, physicalTripsStarted: 0, tripsCancelled: 0 });
      h.record('discarded-before-resolver');
    } finally { h.dispose(); }
  });

  it('retains one reported start when an accepted journey is cancelled before movement', () => {
    const h = fixture();
    try {
      expect(h.provision()).toMatchObject({ kind: 'travel' });
      const plan = h.planTrip(h.shop.position, h.shop.id);
      expect(plan.ok).toBe(true);
      const savedOrigin = { ...h.actor().position };
      h.commit(plan.commands);
      expect(h.actor().position).toEqual(savedOrigin);
      const cancelledAt = h.world.time;
      h.commit([{ type: 'mobility.cancel', actorId: h.actorId, at: cancelledAt }]);
      h.advance(plan.durationMinutes);
      expect(h.actor().position).toEqual(savedOrigin);
      expect(h.world.mobility!.journeys[h.actorId]).toMatchObject({ status: 'cancelled', startedAt: cancelledAt, cancelledAt, progressMeters: 0 });
      expect(h.summary()).toMatchObject({ tripsPlanned: 1, tripsScheduled: 1, reportedTripsStarted: 1, physicalTripsStarted: 0, tripsCompleted: 0, tripsCancelled: 1, tripsCancelledBeforeStart: 1 });
      h.record('resolver-accepted-then-cancelled-before-motion');
    } finally { h.dispose(); }
  });

  it('cannot substitute a second route while moving and delays the existing leg on blockage', () => {
    const h = fixture();
    try {
      const { world, sim } = h;
      const target = world.buildings['work-forest-0001']!;
      const alternate = world.buildings['work-town-0001']!;
      const first = h.planTrip(alternate.position, alternate.id);
      const selected = h.planTrip(target.position, target.id);
      expect(first.ok && selected.ok).toBe(true);
      h.metrics.routeReplans++;
      h.metrics.discardedBeforeCommit++;
      h.commit(selected.commands);
      const initial = selected.journey!;
      expect(initial.route.linkIds).not.toHaveLength(0);
      expect(selected.durationMinutes).toBeGreaterThan(world.mobility!.settings.progressMinutes);
      h.advance(world.mobility!.settings.progressMinutes);
      expect(h.summary().physicalTripsStarted).toBe(1);
      expect(h.planTrip(alternate.position, alternate.id)).toMatchObject({ ok: false, reason: 'Actor is already travelling or using an object' });
      const closureEndsAt = world.time + world.mobility!.settings.closureRetryMinutes;
      expect(sim.mobility?.closeLink(initial.route.linkIds[0]!, closureEndsAt).ok).toBe(true);
      h.advance(0);
      const delayed = world.mobility!.journeys[h.actorId]!;
      expect(delayed).toMatchObject({ id: initial.id, route: initial.route, status: 'in-transit' });
      expect(delayed.eta).toBeGreaterThan(initial.eta);
      h.advance(delayed.eta - world.time);
      expect(h.summary()).toMatchObject({ tripsPlanned: 2, routeReplans: 1, discardedBeforeCommit: 1, tripsScheduled: 1, reportedTripsStarted: 1, physicalTripsStarted: 1, delayCount: 1, tripsCompleted: 1 });
      h.record('pre-commit-replacement-and-in-flight-delay', { automaticRouteReplans: 0, originalArrivalAt: initial.eta, delayedArrivalAt: delayed.eta });
    } finally { h.dispose(); }
  });

  it('counts a new physical leg only after cancelling a moving leg and submitting a different destination', () => {
    const h = fixture();
    try {
      const { world } = h;
      const firstMarket = world.buildings['work-forest-0001']!;
      const nextMarket = world.buildings['work-town-0001']!;
      const first = h.planTrip(firstMarket.position, firstMarket.id);
      expect(first.ok).toBe(true);
      h.commit(first.commands);
      h.advance(world.mobility!.settings.progressMinutes);
      expect(h.summary()).toMatchObject({ reportedTripsStarted: 1, physicalTripsStarted: 1, tripsCompleted: 0 });
      expect(h.planTrip(nextMarket.position, nextMarket.id)).toMatchObject({ ok: false });
      const interruption = { ...h.actor().position };
      h.commit([{ type: 'mobility.cancel', actorId: h.actorId, at: world.time }]);
      const next = h.planTrip(nextMarket.position, nextMarket.id);
      expect(next.journey).toMatchObject({ origin: interruption, destinationId: nextMarket.id });
      expect(next.journey!.id).not.toBe(first.journey!.id);
      h.commit(next.commands);
      expect(h.summary()).toMatchObject({ reportedTripsStarted: 2, physicalTripsStarted: 1 });
      h.advance(next.durationMinutes);
      expect(h.summary()).toMatchObject({ tripsPlanned: 2, tripsScheduled: 2, reportedTripsStarted: 2, physicalTripsStarted: 2, tripsCompleted: 1,
        tripsCancelled: 1, tripsCancelledBeforeStart: 0, tripsCancelledAfterStart: 1, routeReplans: 0 });
      h.record('explicit-cancel-and-replacement-after-movement', { destinationChanges: 1, automaticRouteReplans: 0 });
    } finally { h.dispose(); }
  });

  it('stock failure at the real shop and subsequent candidate enumeration add no second trip', () => {
    const h = fixture();
    try {
      expect(h.provision()).toMatchObject({ kind: 'travel' });
      const plan = h.planTrip(h.shop.position, h.shop.id);
      expect(plan.ok).toBe(true);
      h.commit(plan.commands);
      h.advance(plan.durationMinutes);
      const { world } = h;
      const stock = Object.entries(world.life!.inventories[h.shop.id] ?? {}).filter(([id, quantity]) =>
        quantity > 0 && world.life!.goods[id]!.nutrition >= 10);
      const destination = world.buildings['work-forest-0001']!;
      h.commit(stock.map(([goodId, quantity]) => ({ type: 'food.transfer', fromId: h.shop.id, toId: destination.id, goodId, quantity })));
      const failure = h.provision();
      expect(failure).toMatchObject({ kind: 'failure', failure: { trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE' } });
      if (failure?.kind !== 'failure') throw new Error('Missing stock failure');
      const before = h.summary();
      const alternatives = createRecoveryContext(world, h.actorId, failure.failure)!.options;
      expect(alternatives).toContainEqual(expect.objectContaining({ kind: 'buy-known', targetId: h.shop.id, requirements: expect.arrayContaining([
        expect.objectContaining({ key: `observed-stock:${h.shop.id}:bread`, satisfied: false }),
      ]) }));
      expect(h.sim.recovery.recordFailure(failure.failure)).toBe(true);
      expect(h.quoteRoute(destination.position)?.distanceMeters).toBeGreaterThan(0);
      const recoveryTask = h.sim.scheduler.pending.find(task => task.kind === 'recovery.cohort');
      expect(recoveryTask).toBeDefined();
      h.advance(recoveryTask!.dueAt - world.time);
      const recoveryDecision = h.sim.recovery.actor(h.actorId)?.lastDecision;
      expect(recoveryDecision).toMatchObject({ outcome: 'waiting' });
      expect(recoveryDecision!.nodes).toBeGreaterThan(1);
      expect(h.summary()).toMatchObject({ reportedTripsStarted: before.reportedTripsStarted, physicalTripsStarted: before.physicalTripsStarted,
        tripsPlanned: before.tripsPlanned, routesEvaluated: before.routesEvaluated + 1, tripsCompleted: 1 });
      h.record('stock-failure-follow-up-evaluation', {
        followUpOptions: alternatives.map(({ kind, targetId, goodId }) => ({ kind, targetId, goodId })),
        recoveryDecision, newTripsPlanned: 0, newTripsStarted: 0, followUpRouteProbes: 1,
      });
    } finally { h.dispose(); }
  });

  it('counts a zero-length accepted leg although the scheduler never changes position', () => {
    const h = fixture('market');
    try {
      const plan = h.planTrip(h.shop.position, h.shop.id);
      expect(plan.journey?.route.distanceMeters).toBe(0);
      h.commit(plan.commands);
      h.advance(plan.durationMinutes);
      expect(h.summary()).toMatchObject({ tripsPlanned: 1, tripsScheduled: 1, reportedTripsStarted: 1, physicalTripsStarted: 0, tripsCompleted: 1 });
      h.record('zero-distance-direct-mobility-order');
    } finally { h.dispose(); }
  });
});
