import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, planJourney, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { Phase08Observer } from '../tools/audit/phase08-observer';
import { createRecoveryScenario, observeRecoveryCitizen } from '../tools/benchmark/phase09-scenarios';
import { assertConserved } from '../tools/benchmark/phase05-common';

function commit(simulation: Simulation, commands: WorldCommand[]) {
  const result = simulation.resolver.resolve([{ id: `observer09:${simulation.world.revision}`, source: 'observer09-initial-conditions', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}

describe('Phase09 focal meal observation under nested confirmed notifications', () => {
  it('keeps purchase consumer metadata restricted to real actors and correctly attributes the meal through FIFO recovery notifications', () => {
    const fixture = createRecoveryScenario(), original = fixture.simulation;
    const save = original.snapshot(); original.dispose();
    for (const link of Object.values(save.world.mobility!.links)) link.closedUntil = save.world.time + 1000;
    const simulation = Simulation.fromSave(save), id = fixture.focalId, marketId = fixture.marketId;
    const observer = observeRecoveryCitizen(simulation, id), frozenAudit = new Phase08Observer(simulation, { sampleSize: 2 });
    const notifications: string[] = [];
    let confirmedConsumptions = 0;
    let consumptionActorIds: string[] = [];
    const off = simulation.bus.on('world.changed', event => {
      if (!event.actorIds?.includes(id)) return;
      if (simulation.world.time === save.world.time + 20) notifications.push(`${event.source}:${event.commands.join(',')}`);
      if (event.source === 'population' && event.commands.includes('economic.consume')) { confirmedConsumptions++; consumptionActorIds = [...event.actorIds ?? []]; }
    });
    try {
      const actor = simulation.world.citizens[id]!, stock = simulation.world.life!.inventories[marketId]!.bread!;
      const price = simulation.world.life!.markets[marketId]!.prices.bread!;
      // These are accounted initial allocations, not recovery benefits. Keep
      // the merchant's existing last unit and return the rest to the exterior.
      commit(simulation, [
        { type: 'money.transfer', from: 'treasury', to: actor.accountId, amountCents: price * 2, reason: 'Controlled return of the citizen savings allocated to the creditor during fixture setup' },
        { type: 'goods.adjust', ownerId: marketId, goodId: 'bread', delta: 1 - stock, reason: 'Controlled finite initial local supply' },
        { type: 'goods.adjust', ownerId: 'world', goodId: 'bread', delta: stock - 1, reason: 'Existing finished goods retained outside local retail' },
      ]);
      const route = planJourney(simulation.world, id, simulation.world.buildings[fixture.vacancyId]!.position, 'work', fixture.vacancyId);
      expect(route).toMatchObject({ ok: false, reason: 'No accessible route' });
      simulation.recovery.recordFailure({ id: 'observed-independent-travel-failure', actorId: id, at: simulation.world.time,
        action: 'travel', level: 4, priority: 'HIGH', trueReason: 'ROUTE_BLOCKED', perceivedReason: 'ROUTE_BLOCKED',
        observableByActor: true, perceivedTargetId: fixture.vacancyId });
      simulation.advance(20, { interruptible: false });
      expect(confirmedConsumptions).toBe(1);
      expect(observer.read()).toMatchObject({ completedMealAttempts: 1, successfulMeals: 1, failedMealAttempts: 0, interruptedMeals: 0 });
      const populationIndex = notifications.findIndex(value => value.startsWith('population:') && value.includes('economic.consume'));
      const recoveryIndex = notifications.findIndex(value => value.startsWith('recovery:'));
      expect(populationIndex).toBeGreaterThanOrEqual(0); expect(recoveryIndex).toBeGreaterThan(populationIndex);
      expect(consumptionActorIds).toContain(id);
      expect(simulation.world.citizens[id]!.needs.hunger).toBeLessThan(70);
      expect(simulation.recovery.actor(id)!.objective!.action).toBe('travel');
      const diagnostic = frozenAudit.sampleHour();
      console.log(JSON.stringify({ diagnostic: 'FROZEN_PHASE08_ATTRIBUTION_WITH_MERCHANT_METADATA', confirmedConsumptions, consumptionActorIds,
        focal: observer.read(), frozen: { attributed: diagnostic.interval.attributedRoutineConsumeNotifications,
          failed: diagnostic.interval.failedRoutineAttempts, ambiguous: diagnostic.cumulative.ambiguousConsumeNotifications,
          consumedFoodUnits: diagnostic.interval.consumedFoodUnits }, notifications }));
      expect(consumptionActorIds.every(actorId => actorId === simulation.world.player.id || Object.hasOwn(simulation.world.citizens, actorId))).toBe(true);
      expect(consumptionActorIds).not.toContain(marketId);
      expect(diagnostic.interval.attributedRoutineConsumeNotifications).toBe(confirmedConsumptions);
      expect(diagnostic.interval.failedRoutineAttempts).toBe(0);
      expect(diagnostic.cumulative.ambiguousConsumeNotifications).toBe(0);
      const before = serializeSave(simulation.snapshot()), rng = simulation.rng.snapshot();
      observer.read(); observer.read();
      expect(serializeSave(simulation.snapshot())).toBe(before); expect(simulation.rng.snapshot()).toEqual(rng);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { off(); frozenAudit.dispose(); observer.dispose(); simulation.dispose(); }
  });

  it('counts a genuinely unaffordable completed meal once through later cognitive notifications', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), simulation = fixture.simulation, id = fixture.focalId;
    const observer = observeRecoveryCitizen(simulation, id);
    try {
      simulation.advance(21, { interruptible: false });
      expect(observer.read()).toMatchObject({ completedMealAttempts: 1, successfulMeals: 0, failedMealAttempts: 1 });
      const actor = simulation.world.citizens[id]!;
      commit(simulation, [{ type: 'social.fact', fact: { id: 'observed-after-failed-meal', at: simulation.world.time,
        regionId: actor.position.regionId, entityIds: [actor.id], claim: { type: 'incident', subjectId: actor.id, label: 'A legitimate nearby observation after the failed meal' },
        origin: 'observation', importance: .5, disclosure: 'private', transmissions: 0 }, witnessIds: [actor.id] }]);
      expect(observer.read()).toMatchObject({ completedMealAttempts: 1, successfulMeals: 0, failedMealAttempts: 1 });
      expect(simulation.world.accounts[actor.accountId]!.balanceCents).toBe(0);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { observer.dispose(); simulation.dispose(); }
  });
});
