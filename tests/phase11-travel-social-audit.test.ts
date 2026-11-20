import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, EventBus, findMobilityRoute, freshFoodQuantity, pantryInventoryId, planJourney,
  planRecovery, RandomStreams, StateResolver, WorldScheduler, type WorldCommand, type WorldEventMap,
} from '@blackwater/core';
import { EmploymentEngine, MobilityEngine, Simulation } from '@blackwater/simulation';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { createHouseholdFoodMetrics } from '../packages/simulation/src/food/household-provision';
import { planProvisioning } from '../packages/simulation/src/food/provisioning';
import { createRecoveryContext } from '../packages/simulation/src/recovery/context';
import { AdaptiveRecoveryEngine } from '../packages/simulation/src/recovery/engine';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const actorId = 'npc-00003';
const marketA = 'work-coast-0001';

function fixture(withFallbacks: boolean) {
  const simulation = Simulation.create({ seed: 'phase11-travel-social-audit', population: withFallbacks ? 30 : 12, workload: 'phase11' });
  const snapshot = simulation.snapshot();
  simulation.dispose();
  const { world } = snapshot;
  world.time = 8 * 60;
  const origin = world.buildings[marketA]!.position;
  const [marketB, marketC] = Object.keys(world.life!.markets).filter(id => id !== marketA).sort();
  const alternateIds = withFallbacks ? [marketB!, marketC!] : [];
  // The alternate markets still use ordinary retail, lots and route methods.
  // Place their counters in the resident's observation range for the fixture.
  for (const [index, id] of alternateIds.entries()) {
    world.buildings[id]!.position = { ...origin, y: origin.y + 50 + 10 * index };
    for (const fact of Object.values(world.society!.facts)) {
      if (fact.institutionId === id) fact.regionId = origin.regionId;
    }
  }
  const region = world.regions[origin.regionId]!;
  region.weather.condition = 'clear';
  region.flood = 0;
  region.fire = 0;
  const scheduler = new WorldScheduler(world.time), bus = new EventBus<WorldEventMap>();
  const resolver = new StateResolver(world, bus), rng = RandomStreams.fromSnapshot(snapshot.rng);
  const ctx = { world, scheduler, bus, resolver, rng };
  const budget = new HouseholdBudgetPlanner(world, bus);
  const mobility = new MobilityEngine(ctx);
  const recovery = new AdaptiveRecoveryEngine(ctx, { householdBudget: budget, employment: new EmploymentEngine(ctx) });
  const observed = { admitted: 0, started: 0, completed: 0, cancelled: 0 };
  const movingJourneys = new Set<string>();
  const disposeObserver = bus.on('entity.moved', event => {
    if (event.actorId !== actorId || event.from.regionId === event.to.regionId && event.from.x === event.to.x && event.from.y === event.to.y) return;
    const journey = world.mobility!.journeys[actorId];
    if (!journey || journey.lastProgressAt !== event.at || journey.progressMeters <= 0) return;
    if (!movingJourneys.has(journey.id)) { movingJourneys.add(journey.id); observed.started++; }
    if (journey.status === 'arrived' && journey.arrivedAt === event.at) observed.completed++;
  });
  const disposeStarts = bus.on('world.changed', event => {
    if (!event.actorIds?.includes(actorId)) return;
    if (event.commands.includes('mobility.travel')) observed.admitted++;
    if (event.commands.includes('mobility.cancel')) observed.cancelled++;
  });
  const commit = (commands: WorldCommand[]) => {
    const result = resolver.resolve([{ id: `travel-audit:${world.revision}`, source: 'travel-audit', priority: 100, commands }]);
    expect(result.rejected).toEqual([]);
  };
  const arrivalOrigin = withFallbacks ? { ...origin, x: origin.x - 35 } : origin;
  const getActor = () => world.citizens[actorId]!;
  const pantry = pantryInventoryId(actorId, getActor().homeId);
  const clearFood = (ownerId: string) => Object.keys(world.life!.inventories[ownerId] ?? {})
    .filter(id => (world.life!.goods[id]?.nutrition ?? 0) >= 10)
    .flatMap(goodId => {
      const quantity = freshFoodQuantity(world, ownerId, goodId);
      return quantity > 0 ? [{ type: 'food.transfer' as const, fromId: ownerId, toId: 'world', goodId, quantity }] : [];
    });
  const totals = conservedTotals(world);
  commit([
    { type: 'entity.move', actorId, to: arrivalOrigin, reason: 'Place the hungry resident in the fixture' },
    { type: 'job.assign', actorId, contract: null },
    { type: 'citizen.update', citizenId: actorId, patch: {
      needs: { hunger: 96, energy: 100, safety: 100, social: 100 },
      activity: { kind: 'idle', startedAt: world.time, until: world.time }, nextDecisionAt: world.time, lastUpdateAt: world.time,
    } },
    ...clearFood(actorId), ...clearFood(pantry), ...clearFood(marketA),
  ]);
  for (const id of alternateIds) expect(freshFoodQuantity(world, id, 'bread')).toBeGreaterThan(0);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const provision = () => planProvisioning(world, getActor(), [marketA, ...alternateIds], {
    storm: false, isNight: false, isWorkTime: false, mealThreshold: 70,
    household: { budget, metrics: createHouseholdFoodMetrics(), onPlan() {} },
  });
  const close = () => {
    disposeObserver(); disposeStarts(); recovery.dispose(); mobility.dispose(); budget.dispose();
  };
  const assertValid = () => {
    expect(bus.errors).toEqual([]);
    assertWorldIntegrity(world);
    assertConserved(world, totals);
  };
  return { world, origin, alternateIds, scheduler, mobility, recovery, observed, getActor, commit, advance, provision, assertValid, close, rng };
}

describe('Phase 11 travel counters at the food stockout and social boundary', () => {
  it('keeps six nearby trusted contacts outside the supported food recovery routes without logging a journey', () => {
    const h = fixture(false);
    try {
      const peers = Object.keys(h.world.citizens).filter(id => id !== actorId).sort().slice(0, 6);
      expect(peers).toHaveLength(6);
      const market = h.world.life!.inventories[marketA]!;
      expect(market.bread || 0).toBe(0);
      for (const id of peers) h.commit([
        { type: 'entity.move', actorId: id, to: { ...h.origin, x: h.origin.x + 5 }, reason: 'Place a nearby contact in the fixture' },
        { type: 'food.transfer', fromId: 'world', toId: id, goodId: 'bread', quantity: 1 },
      ]);
      const beforeRelations = createRecoveryContext(h.world, actorId)!;
      h.commit(peers.map(b => ({ type: 'social.relationship', a: actorId, b, affinity: 95, trust: 95 })));
      const contacts = h.world.society!.actors[actorId]!.contacts;
      for (const peer of peers) {
        expect(contacts[peer]!.trust).toBeGreaterThanOrEqual(90);
        expect(freshFoodQuantity(h.world, peer, 'bread')).toBeGreaterThan(0);
        expect(h.world.citizens[peer]!.position.regionId).toBe(h.origin.regionId);
      }
      // Changing only trust/affinity leaves the real ARP option projection identical.
      const context = createRecoveryContext(h.world, actorId)!;
      expect(context).toEqual(beforeRelations);
      const socialCandidates = context.options.filter(option => peers.includes(option.targetId ?? '')).length;
      expect(socialCandidates).toBe(0);

      const failure = h.provision();
      expect(failure).toMatchObject({ kind: 'failure', failure: { trueReason: 'ITEM_UNAVAILABLE' } });
      if (failure?.kind !== 'failure') throw new Error('Missing physical stockout');
      const before = { ...h.world.mobility!.stats };
      h.mobility.install(); h.recovery.install();
      expect(h.recovery.recordFailure(failure.failure)).toBe(true);
      h.advance(1);
      const recovery = h.recovery.actor(actorId)!;
      expect(recovery.lastDecision?.nodes).toBeGreaterThan(0);
      expect(h.world.mobility!.stats).toEqual(before);
      expect(h.observed).toEqual({ admitted: 0, started: 0, completed: 0, cancelled: 0 });
      h.assertValid();
      console.info(JSON.stringify({
        case: 'six-trusted-food-holders', at: h.world.time, actorId, contacts: peers,
        socialCandidatesEvaluated: socialCandidates, contextOptions: context.options.length, arpNodes: recovery.lastDecision!.nodes,
        physicalTripStarts: h.observed.started, legacyTripDelta: h.world.mobility!.stats.journeysStarted - before.journeysStarted,
      }));
    } finally { h.close(); }
  });

  it('starts only the selected backup trip after a real market stockout and two independent route estimates', () => {
    const h = fixture(true);
    try {
      h.mobility.install();
      const intention = h.provision();
      expect(intention).toMatchObject({ kind: 'travel', targetId: marketA });
      const initial = planJourney(h.world, actorId, h.origin, 'shop', marketA);
      expect(initial.ok).toBe(true);
      expect(h.world.mobility!.stats.journeysStarted).toBe(0);
      h.commit(initial.commands);
      h.advance(initial.durationMinutes);
      expect(h.observed).toEqual({ admitted: 1, started: 1, completed: 1, cancelled: 0 });
      expect(h.getActor().position).toEqual(h.origin);

      const failure = h.provision();
      expect(failure).toMatchObject({ kind: 'failure', failure: { perceivedReason: 'ITEM_UNAVAILABLE', perceivedTargetId: marketA } });
      if (failure?.kind !== 'failure') throw new Error('Missing physical stockout on arrival');
      const failedAt = h.world.time;
      const before = { ...h.world.mobility!.stats };
      h.recovery.install();
      expect(h.recovery.recordFailure(failure.failure)).toBe(true);
      const context = createRecoveryContext(h.world, actorId, failure.failure)!;
      const backups = context.options.filter(option => option.kind === 'buy-known' && option.goodId === 'bread'
        && option.requirements?.every(requirement => requirement.satisfied)
        && h.alternateIds.includes(option.targetId!));
      expect(backups).toHaveLength(2);
      const quotes = backups.map(option => findMobilityRoute(h.world, h.getActor().position, h.world.buildings[option.targetId!]!.position, 'person'));
      expect(quotes.every(route => route && route.distanceMeters > 0)).toBe(true);
      const rng = h.rng.snapshot();
      const planned = planRecovery(h.recovery.actor(actorId)!, context, h.world.recovery!.settings);
      const selected = planned.actor.subgoals[0]!.route;
      expect(selected).toMatchObject({ kind: 'buy-known', goodId: 'bread' });
      expect(h.alternateIds).toContain(selected!.targetId);
      expect(planned.stats.nodes).toBeGreaterThan(1);
      expect(h.rng.snapshot()).toEqual(rng);
      expect(h.world.mobility!.stats).toEqual(before);
      expect(h.observed).toEqual({ admitted: 1, started: 1, completed: 1, cancelled: 0 });

      h.advance(1);
      const second = h.world.mobility!.journeys[actorId]!;
      expect(second.destinationId).toBe(selected!.targetId);
      expect(second.status).toBe('in-transit');
      expect(h.scheduler.hasTask(`mobility:person:${actorId}`)).toBe(true);
      expect(h.world.mobility!.stats.journeysStarted - before.journeysStarted).toBe(1);
      expect(h.observed).toEqual({ admitted: 2, started: 1, completed: 1, cancelled: 0 });
      h.advance(second.eta - h.world.time);
      expect(h.observed).toEqual({ admitted: 2, started: 2, completed: 2, cancelled: 0 });
      expect(h.getActor().position).toEqual(h.world.buildings[second.destinationId!]!.position);
      h.assertValid();
      console.info(JSON.stringify({
        case: 'stockout-with-two-physical-market-backups', actorId, initialMarket: marketA, failedAt,
        contextOptions: context.options.length, feasibleBackupMarketOptions: backups.length, arpNodes: planned.stats.nodes,
        independentPathQuotes: quotes.length, selectedMarket: second.destinationId, newTripsStartedByQuotesAndPlan: 0,
        newTripsScheduled: 1, newTripsStarted: 1, newTripsCompleted: 1, newTripsCancelled: 0,
        legacyTripDelta: h.world.mobility!.stats.journeysStarted - before.journeysStarted,
      }));
    } finally { h.close(); }
  });
});
