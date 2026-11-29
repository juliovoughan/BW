import assert from 'node:assert/strict';
import { assertWorldIntegrity, freshFoodQuantity, MAX_ACTION_QUEUE, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const actorId = 'npc-00003', marketId = 'work-coast-0001';
const sim = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
const { world } = sim;
const actor = () => world.citizens[actorId]!;
const queue = () => actor().actionQueue?.intents ?? [];
const balance = () => world.accounts[actor().accountId]!.balanceCents;
const owned = () => freshFoodQuantity(world, actorId, 'bread');
const commit = (commands: WorldCommand[]) => {
  const result = sim.resolver.resolve([{ id: `retention-probe:${world.revision}`, source: 'audit', priority: 100, commands }]);
  assert.deepEqual(result.rejected, []);
};
const minute = () => sim.advance(1, { interruptible: false });

try {
  const startingBread = owned();
  commit([
    { type: 'entity.move', actorId, to: { ...world.buildings[marketId]!.position }, reason: 'Retention audit at counter' },
    { type: 'citizen.update', citizenId: actorId, patch: { nextDecisionAt: 540 } },
    ...(startingBread ? [{ type: 'food.transfer' as const, fromId: actorId, toId: 'world', goodId: 'bread', quantity: startingBread }] : []),
  ]);
  const goalId = 'queue-retention-provision';
  assert(sim.autonomy!.assignGoal(actorId, 'provision', { id: goalId, targetId: marketId, priority: 100 }).ok);
  const goal = () => world.autonomy!.actors[actorId]!.goals[goalId]!;
  const cashBeforePurchase = balance();
  const park = (index: number) => sim.actions!.request({
    actorId, type: 'rest', purpose: `retention-fill:${index}`, source: 'system',
    priorityTier: 4, utilityScore: 1, earliestStart: world.time + 180,
  });
  function applyPressure() {
    const purchased = queue().find(intent => intent.type === 'buy-food' && intent.state === 'completed');
    if (!purchased) return;
    assert.equal(goal().status, 'active');
    assert.equal(goal().plan[0]!.referenceId, purchased.id);
    assert.equal(owned(), 3);
    const cashAfterPurchase = balance();
    assert(cashAfterPurchase < cashBeforePurchase);
    unsubscribe();
    for (let i = queue().length; i < MAX_ACTION_QUEUE; i++) assert.equal(park(i).outcome, 'created');
    assert.equal(queue().length, MAX_ACTION_QUEUE);
    assert(queue().some(intent => intent.id === purchased.id));
    const additional = park(MAX_ACTION_QUEUE);
    const afterAdmission = {
      at: world.time, size: queue().length, outcome: additional.outcome,
      retained: queue().some(intent => intent.id === purchased.id),
      goalReference: goal().plan[0]!.referenceId, goalStatus: goal().status, foodOwned: owned(),
    };
    assert.equal(afterAdmission.outcome, 'created');
    assert.equal(afterAdmission.retained, false);
    assert.equal(afterAdmission.goalReference, purchased.id);
    return { purchase: { at: purchased.finishedAt, intent: purchased.id, foodOwnedAfter: 3, cashBeforePurchase, cashAfterPurchase }, afterAdmission };
  }
  let trace: ReturnType<typeof applyPressure>;
  const unsubscribe = sim.bus.on('world.changed', event => {
    if (event.actorIds?.includes(actorId) && event.commands.includes('action.queue')) trace = applyPressure();
  });
  for (let i = 0; i < 60 && goal().status !== 'completed'; i++) minute();
  unsubscribe();
  assert(trace);
  assert.equal(goal().status, 'completed');
  assert.equal(balance(), trace.purchase.cashAfterPurchase);
  assert.equal(owned(), 3);
  assertWorldIntegrity(world);
  assert.deepEqual(sim.bus.errors, []);
  console.log(JSON.stringify({
    workload: 'phase13', seed: 'personal-goal-action-levels', actorId, marketId, goalId,
    ...trace,
    afterGoal: { at: world.time, status: 'completed', cash: balance(), foodOwned: owned() },
  }, null, 2));
} finally { sim.dispose(); }
