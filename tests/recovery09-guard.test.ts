import { describe, expect, it } from 'vitest';
import { mayRetryRecoveryAction, serializeSave, type RecoveryActor, type WorldCommand } from '@blackwater/core';
import { createRecoveryContext } from '../packages/simulation/src/recovery/context';
import { createRecoveryScenario } from '../tools/benchmark/phase09-scenarios';
import { assertConserved } from '../tools/benchmark/phase05-common';

function fixture() {
  const value = createRecoveryScenario();
  value.simulation.advance(20, { interruptible: false });
  expect(value.simulation.recovery.actor(value.focalId)?.failures.at(-1)?.reason).toBe('INSUFFICIENT_FUNDS');
  return value;
}
function commit(value: ReturnType<typeof fixture>, commands: WorldCommand[]) {
  const result = value.simulation.resolver.resolve([{ id: `private-guard:${value.simulation.world.revision}`, source: 'private-guard-controlled', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}
function compare(value: ReturnType<typeof fixture>, staged?: RecoveryActor) {
  const { simulation, focalId } = value, actor = staged ?? simulation.recovery.actor(focalId)!;
  const before = serializeSave(simulation.snapshot());
  const context = createRecoveryContext(simulation.world, focalId, undefined, {
    rememberedOptions: actor.subgoals.flatMap(goal => goal.route ? [goal.route] : []),
    maxOptions: simulation.world.recovery!.settings.maxOptions,
  });
  const expected = !context || mayRetryRecoveryAction(actor, context, 'eat');
  const actual = simulation.recovery.mayAttemptMeal(focalId, actor);
  expect(actual).toBe(expected);
  expect(serializeSave(simulation.snapshot())).toBe(before);
  assertConserved(simulation.world, value.initialTotals);
  return actual;
}

describe('Phase09 meal guard uses the same private prerequisites as full perception', () => {
  it('denies a real cashless failed meal without changing any canonical state', () => {
    const value = fixture();
    try { expect(compare(value)).toBe(false); }
    finally { value.simulation.dispose(); }
  });

  it('allows actual finite owned food even while the citizen still has zero cash', () => {
    const value = fixture();
    try {
      const { world } = value.simulation;
      expect(world.life!.inventories.world!.bread).toBeGreaterThan(0);
      commit(value, [{ type: 'goods.adjust', ownerId: 'world', goodId: 'bread', delta: -1, reason: 'Controlled finite initial food reallocation' },
        { type: 'goods.adjust', ownerId: value.focalId, goodId: 'bread', delta: 1, reason: 'The exact existing unit is now personally owned' }]);
      expect(compare(value)).toBe(true);
      expect(world.life!.inventories[value.focalId]!.bread).toBe(1);
      expect(world.accounts[world.citizens[value.focalId]!.accountId]!.balanceCents).toBe(0);
    } finally { value.simulation.dispose(); }
  });

  it('preserves a zero-price false belief rather than consulting the positive real price to forbid the intention', () => {
    const value = fixture();
    try {
      const { simulation, focalId, marketId } = value, actor = simulation.recovery.actor(focalId)!;
      expect(simulation.world.life!.markets[marketId]!.prices.bread).toBeGreaterThan(0);
      actor.subgoals = [{ id: 'remembered-free-promotion', horizon: 'immediate', purpose: 'food', status: 'ready',
        reason: 'An unconfirmed remembered claim, not a statement of real stock or price.', createdAt: simulation.world.time,
        updatedAt: simulation.world.time, retryAt: simulation.world.time,
        route: { id: 'believed-free-promotion', kind: 'buy-known', targetId: marketId, goodId: 'bread', knownPriceCents: 0,
          estimatedMinutes: 20, confidence: .6, risk: .1, observedAt: simulation.world.time, source: 'belief' } }];
      expect(compare(value, actor)).toBe(true);
      actor.subgoals = []; actor.failures[actor.failures.length - 1]!.requiredCents = 0;
      compare(value, actor);
    } finally { value.simulation.dispose(); }
  });

  it('reconsiders against real own funds once an accounted transfer makes a meal affordable', () => {
    const value = fixture();
    try {
      const citizen = value.simulation.world.citizens[value.focalId]!;
      commit(value, [{ type: 'money.transfer', from: 'treasury', to: citizen.accountId, amountCents: 1000,
        reason: 'The represented creditor returns existing finite funds in this controlled scenario.' }]);
      expect(compare(value)).toBe(true);
    } finally { value.simulation.dispose(); }
  });

  it('preserves the clock guard and the no-matching-memory case in their original order', () => {
    const value = fixture();
    try {
      const actor = value.simulation.recovery.actor(value.focalId)!;
      actor.updatedAt = value.simulation.world.time + 1;
      expect(compare(value, actor)).toBe(false);
      for (const memory of actor.failures) memory.action = 'travel';
      if (actor.objective) actor.objective.action = 'travel';
      expect(compare(value, actor)).toBe(true);
    } finally { value.simulation.dispose(); }
  });
});
