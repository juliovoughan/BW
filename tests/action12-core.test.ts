import { describe, expect, it } from 'vitest';
import {
  MAX_ACTION_QUEUE, EventBus, StateResolver, canInterruptAction, createActionQueue, expireActions,
  requestAction, selectAction, transitionAction, validateActionQueue, wakeActions,
  type ActionQueue, type ActionRequest, type WorldEventMap,
} from '@blackwater/core';
import { fixtureWorld } from '../packages/core/src/test-fixture';

const request = (type: ActionRequest['type'], overrides: Partial<ActionRequest> = {}): ActionRequest => ({
  actorId: 'alice', type, source: 'routine', priorityTier: 4, utilityScore: 40, ...overrides,
});
const at = 420;
const context = () => {
  const world = fixtureWorld();
  world.simulationConfig = { version: 1, workload: 'phase12' };
  return world;
};

describe('Phase12 action queue model', () => {
  it('leaves suspended high-priority work dormant, then wakes on a matching market and product', () => {
    const { queue, intent } = requestAction(undefined, request('buy-food', { priorityTier: 5, targetId: 'shop', goodId: 'bread' }), at);
    const next = requestAction(queue, request('socialize', { priorityTier: 2, utilityScore: 150, targetId: 'bob' }), at);
    const deferred = transitionAction(next.queue, intent!.id, { state: 'suspended', attempted: true,
      suspension: { reason: 'ITEM_UNAVAILABLE', retryAt: 780, dependencies: [{ kind: 'market-stock', targetId: 'shop', goodId: 'bread' }] } }, at);

    expect(selectAction(deferred, at)?.id).toBe(next.intent?.id);
    expect(transitionAction(deferred, intent!.id, { state: 'active' }, at)).toBe(deferred);
    expect(transitionAction(deferred, intent!.id, { state: 'completed' }, at)).toBe(deferred);
    expect(wakeActions(deferred, { kind: 'target', targetId: 'bob' }, at)).toBe(deferred);
    expect(wakeActions(deferred, { kind: 'market-stock', targetId: 'elsewhere', goodId: 'bread' }, at)).toBe(deferred);
    expect(wakeActions(deferred, { kind: 'market-stock', targetId: 'shop', goodId: 'water' }, at)).toBe(deferred);
    const awakened = wakeActions(deferred, { kind: 'market-stock', targetId: 'shop', goodId: 'bread' }, at);
    expect(selectAction(awakened, at)).toMatchObject({ id: intent!.id, state: 'planned', attempts: 1 });
    expect(selectAction(deferred, 780)?.id).toBe(intent!.id);
    expect(() => validateActionQueue(JSON.parse(JSON.stringify(deferred)), 'alice', context())).not.toThrow();
  });

  it('deduplicates requests across origins and upgrades urgency without discarding the suspension', () => {
    const first = requestAction(undefined, request('buy-food', { source: 'pns', targetId: 'shop' }), at);
    const deferred = transitionAction(first.queue, first.intent!.id, { state: 'suspended',
      suspension: { reason: 'ITEM_UNAVAILABLE', retryAt: 650 } }, at);
    const second = requestAction(deferred, request('buy-food', { source: 'arp', targetId: 'shop', goodId: 'bread', priorityTier: 5 }), at);
    const third = requestAction(second.queue, request('buy-food', { source: 'personal-goal', targetId: 'shop', goodId: 'bread' }), at);

    expect(second.outcome).toBe('deduplicated'); expect(third.outcome).toBe('deduplicated');
    expect(third.queue.intents).toHaveLength(1);
    expect(third.intent).toMatchObject({ id: first.intent!.id, priorityTier: 5, state: 'suspended', suspension: { retryAt: 650 } });
    expect(selectAction(third.queue, at)).toBeUndefined();
  });

  it('preserves dependency ordering, lets the active child finish, and retires a failed continuation', () => {
    const buy = requestAction(undefined, request('buy-food', { priorityTier: 5, targetId: 'shop' }), at);
    const travel = requestAction(buy.queue, request('travel', { priorityTier: 5, targetId: 'shop', parentIntentId: buy.intent!.id }), at);
    const eat = requestAction(travel.queue, request('eat', { priorityTier: 5, dependsOn: [buy.intent!.id] }), at);
    expect(selectAction(eat.queue, at)?.id).toBe(travel.intent!.id);
    const moving = transitionAction(eat.queue, travel.intent!.id, { state: 'active', endsAt: at + 6 }, at);
    expect(selectAction(moving, at)).toBeUndefined();
    const arrived = transitionAction(moving, travel.intent!.id, { state: 'completed' }, at + 6);
    expect(selectAction(arrived, at + 6)?.id).toBe(buy.intent!.id);
    const paid = transitionAction(arrived, buy.intent!.id, { state: 'completed', attempted: true }, at + 6);
    expect(selectAction(paid, at + 6)?.id).toBe(eat.intent!.id);
    expect(transitionAction(paid, buy.intent!.id, { state: 'active' }, at + 7)).toBe(paid);

    const failed = transitionAction(arrived, buy.intent!.id, { state: 'failed', attempted: true }, at + 6);
    expect(expireActions(failed, at + 6).intents.find(item => item.id === eat.intent!.id)?.state).toBe('cancelled');
  });

  it('orders by level before utility and preserves active atomic work against a vital challenger', () => {
    const chat = requestAction(undefined, request('socialize', { priorityTier: 2, utilityScore: 500, interruptPolicy: 'safe' }), at);
    const emergency = requestAction(chat.queue, request('shelter', { priorityTier: 5, utilityScore: 5 }), at);
    expect(selectAction(emergency.queue, at)?.id).toBe(emergency.intent!.id);
    const active = transitionAction(emergency.queue, chat.intent!.id, { state: 'active', endsAt: 450 }, at).intents[0]!;
    expect(canInterruptAction(active, emergency.intent!)).toBe(false);
    expect(canInterruptAction(active, emergency.intent!, true)).toBe(true);
    expect(canInterruptAction({ ...active, interruptPolicy: 'none' }, emergency.intent!, true)).toBe(false);
    expect(canInterruptAction({ ...active, interruptPolicy: 'immediate' }, emergency.intent!)).toBe(true);
  });

  it('bounds queue size and makes room for a vital request while preserving a referenced prerequisite', () => {
    let queue = createActionQueue();
    const first = requestAction(queue, request('socialize', { priorityTier: 2, targetId: 'prerequisite' }), at);
    queue = transitionAction(first.queue, first.intent!.id, { state: 'completed' }, at);
    queue = requestAction(queue, request('work', { dependsOn: [first.intent!.id], targetId: 'shop' }), at).queue;
    for (let index = queue.intents.length; index < MAX_ACTION_QUEUE; index++) {
      queue = requestAction(queue, request('socialize', { priorityTier: 2, utilityScore: index, targetId: `contact:${index}` }), at).queue;
    }
    expect(requestAction(queue, request('work', { targetId: 'another-job' }), at).outcome).toBe('full');
    const vital = requestAction(queue, request('shelter', { priorityTier: 5, targetId: 'home' }), at);
    expect(vital.queue.intents).toHaveLength(MAX_ACTION_QUEUE);
    expect(vital.superseded).toMatchObject({ state: 'superseded', targetId: 'contact:2' });
    expect(vital.queue.intents.some(item => item.id === first.intent!.id)).toBe(true);
    expect(() => validateActionQueue(vital.queue, 'alice', context())).not.toThrow();
  });

  it('rejects cyclic plans and rolls money and queue writes back atomically', () => {
    const world = context(), bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus);
    const acceptedActorIds: string[][] = [];
    bus.on('world.changed', event => { if (event.commands.includes('action.queue')) acceptedActorIds.push(event.actorIds ?? []); });
    const initial = requestAction(undefined, request('buy-food', { targetId: 'shop' }), at);
    const next = requestAction(initial.queue, request('travel', { parentIntentId: initial.intent!.id, targetId: 'shop' }), at);
    const cyclic: ActionQueue = { ...next.queue, intents: [next.queue.intents[0]!, { ...next.intent!, dependsOn: [initial.intent!.id] }] };
    expect(() => validateActionQueue(cyclic, 'alice', world)).toThrow(/circular/);
    const before = structuredClone(world);
    expect(resolver.resolve([{ id: 'cyclic', source: 'test', priority: 10, commands: [
      { type: 'money.transfer', from: 'account:alice', to: 'account:bob', amountCents: 1, reason: 'test rollback' },
      { type: 'action.queue', actorId: 'alice', queue: cyclic },
    ] }]).rejected).toHaveLength(1);
    expect(world).toEqual(before);
    const result = resolver.resolve([{ id: 'commit-first', source: 'test', priority: 10, commands: [{ type: 'action.queue', actorId: 'alice', queue: initial.queue }] }]);
    expect(result.accepted).toEqual(['commit-first']);
    expect(world.citizens.alice?.actionQueue).toEqual(initial.queue);
    expect(acceptedActorIds).toHaveLength(1);
    expect(resolver.resolve([{ id: 'death', source: 'test', priority: 10, commands: [{ type: 'citizen.die', citizenId: 'alice', cause: 'test' }] }]).accepted).toEqual(['death']);
    expect(world.citizens.alice?.actionQueue).toBeUndefined();
  });
});
