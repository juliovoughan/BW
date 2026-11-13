import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, planRecovery, recordRecoveryFailure, type ActionFailure, type RecoveryContext, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { mealFailure } from '../packages/simulation/src/recovery/failures';
import { createRecoveryScenario } from '../tools/benchmark/phase09-scenarios';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

function commit(simulation: Simulation, commands: WorldCommand[]) {
  const result = simulation.resolver.resolve([{ id: `backoff09:${simulation.world.revision}`, source: 'backoff09-controlled-initial-conditions', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}
function context(at: number): RecoveryContext {
  return { at, actorId: 'bob', regionId: 'coast', needs: { hunger: 95, energy: 100, social: 80 },
    cashCents: 0, ownedFood: [], employment: { employed: false },
    personality: { sociability: 50, diligence: 50, courage: 50, curiosity: 50 },
    options: [], signals: { knowledge: 'known', route: 'present', environment: 'clear' } };
}
function failure(at: number): ActionFailure {
  return { id: `failure:${at}`, actorId: 'bob', at, action: 'eat', level: 5, priority: 'CRITICAL',
    trueReason: 'INSUFFICIENT_FUNDS', perceivedReason: 'INSUFFICIENT_FUNDS', observableByActor: true };
}

describe('Phase09 consecutive backoff and unknown failure regressions', () => {
  it('starts a new consecutive-failure chain after the earlier food objective was resolved', () => {
    const first = planRecovery(recordRecoveryFailure(undefined, failure(420), context(420))!.actor, context(420)).actor;
    // The runtime closes these subgoals only after actual successful consumption.
    for (const goal of first.subgoals) goal.status = 'completed';
    const next = recordRecoveryFailure(first, failure(1860), context(1860))!.actor;
    expect(next.failures).toHaveLength(2); // Retain history; reset only the streak.
    expect(next.failures.at(-1)!.repetitions).toBe(1);
    expect(next.failures.at(-1)!.retryAt - 1860).toBe(first.failures[0]!.retryAt - 420);
  });

  it('resets backoff after a real paid meal, while retaining both actual failed attempts', () => {
    const fixture = createRecoveryScenario(), simulation = fixture.simulation, id = fixture.focalId;
    try {
      const market = simulation.world.buildings[fixture.marketId]!;
      for (const employee of [...market.employees]) expect(simulation.employment.quit(employee).ok).toBe(true);
      simulation.advance(120, { interruptible: false });
      const resolved = simulation.recovery.actor(id)!;
      expect(simulation.world.transactions.some(transaction => transaction.to === simulation.world.citizens[id]!.accountId && transaction.reason.startsWith('Wage:'))).toBe(true);
      expect(simulation.world.life!.stats.consumed).toBeGreaterThan(0);
      expect(resolved.objective?.action).toBe('eat');
      expect(resolved.subgoals.every(goal => goal.status === 'completed' || goal.status === 'abandoned')).toBe(true);
      const prior = resolved.failures.find(memory => memory.action === 'eat' && memory.reason === 'INSUFFICIENT_FUNDS')!;
      expect(simulation.employment.quit(id).ok).toBe(true);
      const actor = simulation.world.citizens[id]!, cash = simulation.world.accounts[actor.accountId]!.balanceCents;
      const commands: WorldCommand[] = cash ? [{ type: 'money.transfer', from: actor.accountId, to: 'treasury', amountCents: cash, reason: 'Existing creditor collects the newly earned finite cash in this controlled recurrence.' }] : [];
      expect(Object.entries(simulation.world.life!.inventories[id]!).filter(([good, count]) => count > 0 && simulation.world.life!.goods[good]!.nutrition >= 10)).toEqual([]);
      commands.push({ type: 'citizen.update', citizenId: id, patch: { needs: { ...actor.needs, hunger: 95, energy: 100 },
        activity: { kind: 'eating', startedAt: simulation.world.time, until: simulation.world.time + 20 },
        nextDecisionAt: simulation.world.time + 20, lastUpdateAt: simulation.world.time } });
      commit(simulation, commands);
      simulation.advance(20, { interruptible: false });
      const repeated = simulation.recovery.actor(id)!.failures.at(-1)!;
      expect(repeated.reason).toBe('INSUFFICIENT_FUNDS'); expect(repeated.action).toBe('eat');
      console.log(JSON.stringify({ diagnostic: 'backoff-after-real-success', old: prior, next: repeated, resolvedSubgoals: resolved.subgoals }));
      expect(repeated.repetitions).toBe(1);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });

  it('keeps an unobserved closed-shop cause unknown instead of inferring structural absence of a provider', () => {
    const original = Simulation.create({ seed: 'phase09-unobserved-closed-provider', population: 10, workload: 'phase09' });
    original.advance(850, { interruptible: false }); // 21:10, after the real retail closing time.
    const save = original.snapshot(); original.dispose();
    const actor = Object.values(save.world.citizens).find(citizen => citizen.origin === 'procedural' && save.world.mobility!.journeys[citizen.id]?.status !== 'in-transit' && !save.world.life!.activeActions[citizen.id])!;
    const market = Object.values(save.world.buildings).find(building => !!save.world.life!.markets[building.id] && building.position.regionId === actor.position.regionId)!;
    actor.position = { x: market.position.x + 400, y: market.position.y + 400, regionId: market.position.regionId };
    actor.needs = { hunger: 95, energy: 100, social: 100, safety: 100 };
    actor.activity = { kind: 'eating', startedAt: save.world.time, until: save.world.time + 20 };
    actor.lastUpdateAt = save.world.time; actor.nextDecisionAt = save.world.time + 20;
    const simulation = Simulation.fromSave(save), initial = conservedTotals(simulation.world);
    try {
      const allocation: WorldCommand[] = [];
      for (const [good, count] of Object.entries(simulation.world.life!.inventories[actor.id]!)) if (count > 0 && simulation.world.life!.goods[good]!.nutrition >= 10) allocation.push(
        { type: 'goods.adjust', ownerId: actor.id, goodId: good, delta: -count, reason: 'Controlled initial pantry allocation' },
        { type: 'goods.adjust', ownerId: 'world', goodId: good, delta: count, reason: 'Existing finite goods remain held by the represented exterior' });
      commit(simulation, allocation);
      expect(simulation.world.accounts[actor.accountId]!.balanceCents).toBeGreaterThan(0);
      expect(simulation.world.life!.markets[market.id]!.closesAt).toBeLessThanOrEqual(save.world.time);
      simulation.advance(20, { interruptible: false });
      const current = simulation.world.citizens[actor.id]!, diagnostic = mealFailure(simulation.world, { ...current, activity: actor.activity }, current.needs.hunger, false, [market.id]);
      const memory = simulation.recovery.actor(actor.id)!.failures.find(item => item.action === 'eat')!;
      console.log(JSON.stringify({ diagnostic: 'unobserved-closed-provider', failure: diagnostic, memory }));
      expect(diagnostic.trueReason).toBe('SHOP_CLOSED');
      expect(diagnostic.perceivedTargetId).toBeUndefined();
      expect(diagnostic.perceivedReason).toBe('UNKNOWN_FAILURE');
      expect(memory.retryClass).toBe('TRANSIENT');
      assertConserved(simulation.world, initial); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });
});
