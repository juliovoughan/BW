import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, CheckpointStore, freshFoodQuantity, MemoryCheckpointStorage, pruneActionHistory, requestAction,
  serializeSave, transitionAction, type ActionQueue, type ActionRequest, type WorldCommand } from '@blackwater/core';
import { ActionPlanCache, planScheduledActions, scheduledActionInputs, scheduledActionKey, Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';

const BUYER = 'npc-00003', MARKET = 'work-coast-0001';

function commit(sim: Simulation, commands: WorldCommand[]) {
  const result = sim.resolver.resolve([{ id: `phase13-test:${sim.world.revision}`, source: 'test', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}

function step(sim: Simulation, minutes = 1) {
  sim.advance(minutes, { interruptible: false });
}

describe('Phase 13 canonical action boundary', () => {
  it('keeps the schedule in the save while rebuilding the speculative work window without consuming RNG', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase13-schedule-boundary', actionPlanningLimit: 5 });
    try {
      const id = BUYER, actor = sim.world.citizens[id]!;
      commit(sim, [{ type: 'job.assign', actorId: id, contract: { actorId: id, workplaceId: MARKET,
        wageCentsPerMinute: 25, startMinute: 810, endMinute: 1170, experience: 0, roleId: 'entry-service' } }]);
      const input = scheduledActionInputs(sim.world, actor, 5)!;
      const plan = planScheduledActions(input), key = scheduledActionKey(input);
      expect(plan).toHaveLength(5);
      expect(plan[0]!.earliestStart).toBeGreaterThan(sim.world.time);
      expect(sim.actionPlans!.write(id, key, plan)).toBe(true);
      const canonical = serializeSave(sim.snapshot()), rng = sim.rng.snapshot();
      sim.actionPlans!.clearCache();
      expect(sim.actionPlans!.read(id, key)).toBeUndefined();
      expect(planScheduledActions(scheduledActionInputs(sim.world, actor, 5)!)).toEqual(plan);
      expect(serializeSave(sim.snapshot())).toBe(canonical);
      expect(sim.rng.snapshot()).toEqual(rng);
      expect(sim.world.life!.jobs[id]!.startMinute).toBe(810);
      expect(sim.world.simulationConfig!.actionPlanningLimit).toBeUndefined();
      expect(sim.actions!.inspect(id)?.intents.some(row => row.createdAt < row.earliestStart! && row.type === 'work')).not.toBe(true);
    } finally { sim.dispose(); }
  });

  it('preserves an active BUY approach on checkpoint reset, pays once and reuses its existing journey', async () => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase13-order-boundary', recovery: false });
    let cold: Simulation | undefined;
    try {
      const actor = sim.world.citizens[BUYER]!, shop = sim.world.buildings[MARKET]!.position;
      const bread = freshFoodQuantity(sim.world, BUYER, 'bread');
      commit(sim, [
        { type: 'entity.move', actorId: BUYER, to: { ...shop, x: shop.x + 150 }, reason: 'Controlled approach fixture' },
        { type: 'citizen.update', citizenId: BUYER, patch: { nextDecisionAt: sim.world.time + 40, needs: { ...actor.needs, hunger: 45 } } },
        ...(bread > 0 ? [{ type: 'food.transfer' as const, fromId: BUYER, toId: 'world', goodId: 'bread', quantity: bread }] : []),
      ]);
      const before = sim.world.accounts[actor.accountId]!.balanceCents;
      const request = sim.actions!.request({ actorId: BUYER, targetId: MARKET, type: 'buy-food', priorityTier: 5,
        goodId: 'bread', quantity: 1, source: 'personal-goal', utilityScore: 250 });
      expect(request.outcome).toBe('created');
      for (let minute = 0; !sim.world.mobility?.journeys[BUYER] && minute < 10; minute++) step(sim);
      const journey = sim.world.mobility!.journeys[BUYER]!;
      expect(journey.status).toBe('in-transit');
      expect(sim.actions!.inspect(BUYER)!.intents).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: request.intentId, type: 'buy-food', state: 'planned' }),
        expect.objectContaining({ type: 'travel', state: 'active', parentIntentId: request.intentId }),
      ]));
      const store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await sim.checkpoint(store, 'active');
      sim.actionPlans!.clearCache();
      cold = await Simulation.fromCheckpoint(store, 'active', { actionPlanCache: new ActionPlanCache({ maxBytes: 0 }) });
      expect(cold!.world.mobility!.journeys[BUYER]).toEqual(journey);
      for (let minute = 0; sim.world.citizens[BUYER]!.householdFood?.lastPurchaseAt === undefined && minute < 12; minute++) {
        step(sim); step(cold!);
      }
      const result = sim.world.citizens[BUYER]!.householdFood!;
      expect(result.purchasedUnits).toBe(1);
      if (result.spentCents === undefined) throw new Error('The committed purchase is missing its debit.');
      expect(sim.world.accounts[actor.accountId]!.balanceCents).toBe(before - result.spentCents);
      expect(sim.world.mobility!.journeys[BUYER]).toMatchObject({ id: journey.id, status: 'arrived' });
      expect(serializeSave(cold!.snapshot())).toBe(serializeSave(sim.snapshot()));
      assertWorldIntegrity(sim.world);
    } finally { cold?.dispose(); sim.dispose(); }
  });

  it('retains a live prerequisite receipt while pruning unrelated previous results', () => {
    const work: ActionRequest = { actorId: BUYER, type: 'work', targetId: MARKET, source: 'routine', priorityTier: 4, utilityScore: 1 };
    const first = requestAction(undefined, work, 420);
    let queue: ActionQueue = transitionAction(first.queue, first.intent!.id, { state: 'completed' }, 421);
    const old = requestAction(queue, { ...work, type: 'eat' }, 421);
    queue = transitionAction(old.queue, old.intent!.id, { state: 'completed' }, 422);
    const pending = requestAction(queue, { ...work, type: 'rest', dependsOn: [first.intent!.id] }, 423);
    const pruned = pruneActionHistory({ time: 423 }, BUYER, pending.queue);
    expect(pruned.nextSequence).toBe(pending.queue.nextSequence);
    expect(pruned.intents.map(row => row.id)).toEqual([first.intent!.id, pending.intent!.id]);
    expect(pending.queue.intents).toHaveLength(3);
  });

  it('rejects a structurally valid cached deadline that contradicts the current employment contract', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase13-planner-tests' });
    let cold: Simulation | undefined;
    try {
      const actor = sim.world.citizens[BUYER]!, now = sim.world.time;
      commit(sim, [
        { type: 'job.assign', actorId: BUYER, contract: { actorId: BUYER, workplaceId: MARKET,
          wageCentsPerMinute: 25, startMinute: 390, endMinute: 1020, experience: 0, roleId: 'entry-service' } },
        { type: 'entity.move', actorId: BUYER, to: sim.world.buildings[MARKET]!.position, reason: 'Same workplace' },
        { type: 'citizen.update', citizenId: BUYER, patch: { nextDecisionAt: now, needs: { ...actor.needs, hunger: 30, energy: 95 } } },
      ]);
      cold = Simulation.fromSave(sim.snapshot());
      const inputs = scheduledActionInputs(sim.world, sim.world.citizens[BUYER]!, 3)!;
      const [first, ...remaining] = planScheduledActions(inputs);
      expect(sim.actionPlans!.write(BUYER, scheduledActionKey(inputs), [{ ...first!, deadline: now + 1 }, ...remaining])).toBe(true);
      step(sim, 20); step(cold, 20);
      expect(sim.actionPlans!.metrics().invalidations).toBeGreaterThan(0);
      expect(serializeSave(sim.snapshot())).toBe(serializeSave(cold.snapshot()));
    } finally { cold?.dispose(); sim.dispose(); }
  });

  it('persists a player travel order independently of the action plan cache', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase13-player-order' });
    let restored: Simulation | undefined;
    try {
      const actor = sim.world.player, origin = { ...actor.position };
      const order = sim.commitPlayerJourney({ ...origin, x: origin.x + 150 });
      expect(order.ok, order.reason).toBe(true);
      const journey = sim.world.mobility!.journeys[actor.id]!;
      expect(journey.status).toBe('in-transit');
      expect(actor.position).toEqual(origin);
      const save = sim.snapshot(); sim.actionPlans!.clearCache();
      restored = Simulation.fromSave(save);
      step(sim, order.durationMinutes!); step(restored, order.durationMinutes!);
      expect(sim.world.mobility!.journeys[actor.id]).toMatchObject({ id: journey.id, status: 'arrived' });
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
    } finally { restored?.dispose(); sim.dispose(); }
  });
});
