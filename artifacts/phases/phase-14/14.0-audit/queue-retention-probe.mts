import { MAX_ACTION_QUEUE, pruneActionHistory, requestAction, transitionAction,
  type ActionRequest, type ActorAutonomy } from '@blackwater/core';

const actorId = 'audit-resident';
const request: ActionRequest = {
  actorId, type: 'socialize', source: 'personal-goal', targetId: 'audit-contact',
  priorityTier: 2, utilityScore: 1,
};
const first = requestAction(undefined, request, 1);
if (!first.intent) throw new Error('Fixture could not admit the first request');
const referenceId = first.intent.id;
let queue = transitionAction(first.queue, referenceId, { state: 'completed' }, 2);
for (let index = 1; index < MAX_ACTION_QUEUE; index++) {
  queue = requestAction(queue, { ...request, purpose: `pending:${index}` }, 2).queue;
}

const actor: ActorAutonomy = {
  actorId, nextAt: 3, updates: 0, events: 0, brainTransitions: 0,
  goals: {
    contact: {
      id: 'contact', kind: 'maintain-contact', status: 'active', priority: 2, utility: 1,
      createdAt: 1, updatedAt: 2, requirements: [], step: 0, progress: 0,
      reason: 'Retention probe', reevaluateOn: ['social'],
      plan: [{ id: 'step-1', kind: 'meet-contact', estimatedMinutes: 1, status: 'running', referenceId }],
    },
  },
};
const world = { time: 3, autonomy: {
  version: 1 as const, actors: { [actorId]: actor }, stats: { decisions: 0, completed: 0, failed: 0, actions: 0 },
} };

const pruned = pruneActionHistory(world, actorId, queue);
const added = requestAction(pruned, { ...request, purpose: 'another-request' }, world.time);
console.log(JSON.stringify({
  referenceId, before: queue.intents.length, retainedInPrune: pruned.intents.some(row => row.id === referenceId),
  outcome: added.outcome, after: added.queue.intents.length, stillHasResult: added.queue.intents.some(row => row.id === referenceId),
}, null, 2));
