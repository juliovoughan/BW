import { describe, expect, it } from 'vitest';
import {
  MAX_ACTION_QUEUE, MAX_RETAINED_ACTION_RESULTS, actionTerminal, createActionQueue, pruneActionHistory,
  requestAction, transitionAction, validateActionQueue, type ActionRequest, type PersonalGoal, type WorldState,
} from '@blackwater/core';

describe('Phase 14.3 retained-result capacity', () => {
  it('bounds repeated admission, acknowledgement and pruning without reusing IDs', () => {
    const actorId = 'capacity-resident';
    const goals: Record<string, PersonalGoal> = {};
    const world: Pick<WorldState, 'time' | 'autonomy' | 'simulationConfig' | 'regions'> = {
      time: 420,
      simulationConfig: { version: 1, workload: 'phase13' },
      regions: {},
      autonomy: {
        version: 1,
        actors: { [actorId]: { actorId, goals, nextAt: 420, updates: 0, events: 0, brainTransitions: 0 } },
        stats: { decisions: 0, completed: 0, failed: 0, actions: 0 },
      },
    };
    const request = (type: ActionRequest['type'], purpose: string, priorityTier: ActionRequest['priorityTier'] = 2): ActionRequest => ({
      actorId, type, purpose, priorityTier, utilityScore: 1, source: 'system',
    });
    let queue = createActionQueue();
    const admittedIds = new Set<string>();
    const admit = (input: ActionRequest) => {
      const result = requestAction(queue, input, world.time, world);
      expect(result.outcome).toBe('created');
      const id = result.intent!.id;
      expect(admittedIds.has(id)).toBe(false);
      admittedIds.add(id);
      queue = result.queue;
      validateActionQueue(queue, actorId, world);
      return { id, superseded: result.superseded };
    };

    const cycles = 24;
    for (let cycle = 0; cycle < cycles; cycle++) {
      const receipts = new Set<string>();
      for (let i = 0; i < MAX_RETAINED_ACTION_RESULTS; i++) {
        const { id } = admit(request('buy-food', `purchase-${i}`));
        receipts.add(id);
        queue = transitionAction(queue, id, { state: 'completed' }, world.time);
        const goalId = `provision-${i}`;
        goals[goalId] = {
          id: goalId, kind: 'provision', status: 'active', priority: 50, utility: 0,
          createdAt: world.time, updatedAt: world.time, requirements: [],
          plan: [{ id: `${goalId}-step`, kind: 'buy-food', referenceId: id, status: 'running', estimatedMinutes: 1, startedAt: world.time }],
          step: 0, progress: 0, reason: 'Waiting for the purchase result.', reevaluateOn: [],
        };
      }
      world.time++;
      expect(pruneActionHistory(world, actorId, queue)).toBe(queue);
      for (let i = 0; i < MAX_ACTION_QUEUE; i++) admit(request('rest', `routine-${i}`));
      expect(queue.intents).toHaveLength(MAX_ACTION_QUEUE + MAX_RETAINED_ACTION_RESULTS);
      expect(requestAction(queue, request('rest', 'one-too-many'), world.time, world)).toEqual({ outcome: 'full', queue });
      expect(admit(request('shelter', 'urgent', 5)).superseded).toMatchObject({ type: 'rest', state: 'superseded' });
      expect(queue.intents.filter(intent => !actionTerminal(intent))).toHaveLength(MAX_ACTION_QUEUE);
      expect(new Set(queue.intents.filter(actionTerminal).map(intent => intent.id))).toEqual(receipts);

      for (const goal of Object.values(goals)) {
        goal.status = 'completed';
        goal.step = 1;
        goal.progress = 1;
        goal.completedAt = world.time;
        goal.plan[0]!.status = 'completed';
        goal.plan[0]!.completedAt = world.time;
      }
      queue = pruneActionHistory(world, actorId, queue);
      expect(queue.intents).toHaveLength(MAX_ACTION_QUEUE);
      for (const intent of queue.intents) queue = transitionAction(queue, intent.id, { state: 'completed' }, world.time);
      world.time++;
      queue = pruneActionHistory(world, actorId, queue);
      expect(queue.intents).toEqual([]);
      expect(queue.nextSequence).toBe(admittedIds.size + 1);
    }
    expect(admittedIds.size).toBe(cycles * (MAX_ACTION_QUEUE + MAX_RETAINED_ACTION_RESULTS + 1));
  });
});
