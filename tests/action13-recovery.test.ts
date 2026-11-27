import { describe, expect, it } from 'vitest';
import { createActionQueue, freshFoodQuantity, serializeSave, type ActionFailure, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planFoodPurchase } from '../packages/simulation/src/actions/buy-food';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';

const actorId = 'npc-00003';
const marketId = 'work-coast-0001';

function fixture(workload: 'phase12' | 'phase13') {
  const simulation = Simulation.create({ workload, seed: 'personal-goal-action-levels', population: 10 });
  const { world } = simulation;
  const budget = new HouseholdBudgetPlanner(world, simulation.bus);
  const commit = (commands: WorldCommand[], source = 'test') => simulation.resolver.resolve([
    { id: `phase13-arp-test:${world.revision}`, source, priority: 100, commands },
  ]);
  const failure = (id: string): ActionFailure => ({ id, actorId, at: world.time, action: 'eat', level: 4, priority: 'HIGH',
    perceivedReason: 'ITEM_UNAVAILABLE', trueReason: 'ITEM_UNAVAILABLE', perceivedTargetId: marketId, observableByActor: true });
  return { simulation, world, budget, commit, failure, dispose() { budget.dispose(); simulation.dispose(); } };
}

function emptyCounter({ world, commit }: ReturnType<typeof fixture>): number {
  const marketStock = freshFoodQuantity(world, marketId, 'bread');
  const owned = freshFoodQuantity(world, actorId, 'bread');
  expect(marketStock).toBeGreaterThan(0);
  const setup: WorldCommand[] = [{ type: 'entity.move', actorId, to: world.buildings[marketId]!.position, reason: 'Stand at the actual counter' },
    { type: 'food.transfer', fromId: marketId, toId: 'world', goodId: 'bread', quantity: marketStock }];
  if (owned) setup.push({ type: 'food.transfer', fromId: actorId, toId: 'world', goodId: 'bread', quantity: owned });
  expect(commit(setup).rejected).toEqual([]);
  return marketStock;
}

describe('ARP confirmations and telemetry', () => {
  it('quotes the canonical retry without changing state and reports it only after acceptance', () => {
    const run = fixture('phase12');
    try {
      const { simulation, world, commit, failure } = run;
      const diagnostic = simulation.recovery.observeDiagnostics();
      const before = serializeSave(simulation.snapshot());
      const first = simulation.recovery.prepareFailure(failure('first-unavailable'));
      expect(first.retryAt).toBe(world.time + world.recovery!.settings.alternativeBackoffMinutes);
      expect(serializeSave(simulation.snapshot())).toBe(before);

      const impossible: WorldCommand = { type: 'money.transfer', from: 'treasury', to: 'treasury', amountCents: -1, reason: 'Reject the staged attempt' };
      expect(commit([...first.commands, impossible]).rejected).toHaveLength(1);
      expect(serializeSave(simulation.snapshot())).toBe(before);
      expect(diagnostic.snapshot().byReason).toEqual({});

      expect(commit(first.commands).rejected).toEqual([]);
      first.onCommitted?.();
      first.onCommitted?.();
      expect(simulation.recovery.prepareFailure(failure('first-unavailable'))).toEqual({ commands: [] });
      const second = simulation.recovery.prepareFailure(failure('repeat-unavailable'));
      expect(second.retryAt).toBe(world.time + world.recovery!.settings.alternativeBackoffMinutes * 2);
      expect(commit(second.commands).rejected).toEqual([]);
      second.onCommitted?.();
      expect(world.recovery!.stats).toMatchObject({ failures: 2, repeated: 1 });
      expect(diagnostic.snapshot().byReason.ITEM_UNAVAILABLE).toMatchObject({ failures: 2, repeatedFailures: 1, affectedActors: 1, decisionCpuMs: null });
      diagnostic.close();
    } finally { run.dispose(); }
  });

  it('wakes a food objective from a real Phase13 paid purchase with no terminal intent', () => {
    const run = fixture('phase13');
    try {
      const { simulation, world, budget, commit, failure } = run;
      const marketStock = emptyCounter(run);
      const quote = () => planFoodPurchase(world, world.citizens[actorId]!, marketId, budget, { goodId: 'bread', quantity: 1, needsMealNow: true });
      expect(quote()).toMatchObject({ reason: 'ITEM_UNAVAILABLE' });
      expect(simulation.recovery.recordFailure(failure('observed-unavailable'))).toBe(true);
      const recovery = simulation.recovery.actor(actorId)!;
      recovery.nextAt = world.time + 120;
      const queueCommand: WorldCommand = { type: 'action.queue', actorId, queue: createActionQueue() };
      expect(commit([{ type: 'recovery.actor', actor: recovery }]).rejected).toEqual([]);
      expect(commit([queueCommand], 'action-foundation').rejected).toEqual([]);
      expect(simulation.recovery.actor(actorId)?.nextAt).toBe(recovery.nextAt);

      expect(commit([{ type: 'food.transfer', fromId: 'world', toId: marketId, goodId: 'bread', quantity: marketStock }]).rejected).toEqual([]);
      const sale = quote();
      if (!sale.ok) throw new Error(sale.reason);
      expect(commit([...sale.commands, queueCommand], 'action-foundation').rejected).toEqual([]);
      expect(simulation.recovery.actor(actorId)?.nextAt).toBe(world.time);
      expect(world.recovery!.stats.completed).toBe(0);
      expect(world.citizens[actorId]?.actionQueue?.intents ?? []).toEqual([]);
    } finally { run.dispose(); }
  });

  it('uses the same canonical retry for an Action Foundation stockout and preserves it through cache deletion', () => {
    const run = fixture('phase13');
    try {
      const { simulation, world, failure } = run;
      emptyCounter(run);
      // A replacement queue item will start from zero attempts while the actor
      // already knows the problem persists at this seller.
      for (let i = 0; i < 3; i++) expect(simulation.recovery.recordFailure(failure(`initial-supply-observation:${i}`))).toBe(true);
      const diagnostic = simulation.recovery.observeDiagnostics();
      const buyer = world.citizens[actorId]!;
      const balance = world.accounts[buyer.accountId]!.balanceCents;
      const { intentId } = simulation.actions!.request({ actorId, type: 'buy-food', targetId: marketId, goodId: 'bread', quantity: 1,
        priorityTier: 5, utilityScore: 120, source: 'personal-goal' });
      expect(intentId).toBeDefined();
      const intent = () => world.citizens[actorId]!.actionQueue?.intents.find(candidate => candidate.id === intentId);
      for (let minute = 0; minute < 5 && intent()?.state !== 'suspended'; minute++) simulation.advance(1, { interruptible: false });
      const memory = simulation.recovery.actor(actorId)?.failures.at(-1);
      expect(memory).toMatchObject({ reason: 'ITEM_UNAVAILABLE', repetitions: 4 });
      expect(intent()?.suspension?.retryAt).toBe(memory?.retryAt);
      expect(intent()?.suspension?.retryAt).toBeGreaterThan(world.time + 30);
      expect(world.accounts[buyer.accountId]!.balanceCents).toBe(balance);
      expect(freshFoodQuantity(world, actorId, 'bread')).toBe(0);
      expect(diagnostic.snapshot().byReason.ITEM_UNAVAILABLE).toMatchObject({ failures: 1, repeatedFailures: 1, affectedActors: 1 });

      const before = serializeSave(simulation.snapshot());
      simulation.actionPlans!.clearCache();
      expect(serializeSave(simulation.snapshot())).toBe(before);
      expect(simulation.recovery.actor(actorId)?.failures.at(-1)).toEqual(memory);
      expect(diagnostic.snapshot().byReason.ITEM_UNAVAILABLE?.failures).toBe(1);
      diagnostic.close();
    } finally { run.dispose(); }
  });
});
