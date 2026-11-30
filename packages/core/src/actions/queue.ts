import { compareActionPriority } from '../action-priority';
import type { WorldState } from '../model';
import {
  MAX_ACTION_QUEUE, MAX_RETAINED_ACTION_RESULTS,
  type ActionDependency, type ActionIntent, type ActionQueue, type ActionRequest, type ActionTransition,
} from './model';

export function createActionQueue(): ActionQueue {
  return { version: 1, nextSequence: 1, intents: [] };
}

export function actionTerminal(intent: ActionIntent): boolean {
  return ['completed', 'failed', 'cancelled', 'superseded'].includes(intent.state);
}

function* currentGoalReferences(world: Pick<WorldState, 'autonomy'>, actorId: string): Iterable<string> {
  for (const goal of Object.values(world.autonomy?.actors[actorId]?.goals ?? {})) {
    const action = goal.plan[goal.step];
    if ((goal.status === 'active' || goal.status === 'suspended') && action?.referenceId) yield action.referenceId;
  }
}

/** Retain results still observed this tick, followed by any result that a live
 * action or personal goal needs. The sequence survives to prevent ID reuse. */
export function pruneActionHistory(world: Pick<WorldState, 'time' | 'autonomy'>, actorId: string, queue: ActionQueue): ActionQueue {
  if (!queue.intents.some(actionTerminal)) return queue;
  const retained = new Set<string>();
  const retain = (id: string): void => {
    if (retained.has(id)) return;
    const intent = queue.intents.find(row => row.id === id);
    if (!intent) return;
    retained.add(id);
    if (intent.parentIntentId) retain(intent.parentIntentId);
    for (const dependency of intent.dependsOn ?? []) retain(dependency);
  };
  for (const id of currentGoalReferences(world, actorId)) retain(id);
  const blockedMarkets = queue.intents.some(intent => intent.type === 'buy-food' && !actionTerminal(intent));
  for (const intent of queue.intents) {
    if (!actionTerminal(intent) || intent.finishedAt === world.time
      || blockedMarkets && intent.type === 'buy-food' && intent.state === 'superseded') retain(intent.id);
  }
  return retained.size === queue.intents.length ? queue : { ...queue, intents: queue.intents.filter(intent => retained.has(intent.id)) };
}

function matchesIntent(intent: ActionIntent, request: ActionRequest): boolean {
  if (intent.actorId !== request.actorId || intent.type !== request.type || intent.targetId !== request.targetId
    || intent.parentIntentId !== request.parentIntentId || intent.affordanceId !== request.affordanceId
    || intent.purpose !== request.purpose) return false;

  // A generic restock request and a concrete offer from another planner can
  // both fulfil the same need. Two separately requested goods remain distinct.
  if (intent.goodId !== request.goodId && !(intent.type === 'buy-food' && (!intent.goodId || !request.goodId))) return false;
  const destination = request.destination;
  return destination === undefined ? intent.destination === undefined : intent.destination?.regionId === destination.regionId
    && intent.destination.x === destination.x && intent.destination.y === destination.y;
}

type AdmissionWorld = Pick<WorldState, 'autonomy' | 'simulationConfig'>;

function makeRoomFor(queue: ActionQueue, request: ActionRequest, world?: AdmissionWorld):
  ({ intents: ActionIntent[] } & Pick<ActionRequestResult, 'superseded' | 'retainedResultId'>) | undefined {
  const referenced = new Set(queue.intents.flatMap(intent => [...(intent.dependsOn ?? []), ...(intent.parentIntentId ? [intent.parentIntentId] : [])]));
  for (const id of request.dependsOn ?? []) referenced.add(id);
  if (request.parentIntentId) referenced.add(request.parentIntentId);
  const terminal = queue.intents.find(intent => actionTerminal(intent) && !referenced.has(intent.id));
  const goalReferences = world?.simulationConfig?.workload === 'phase13' && (terminal || queue.intents.length > MAX_ACTION_QUEUE)
    ? new Set(currentGoalReferences(world, request.actorId)) : undefined;
  // Keep the original admission order until it would evict a goal's result.
  // After overflow, acknowledged rows can reclaim ordinary slots again.
  const retainedResultId = terminal && goalReferences?.has(terminal.id) ? terminal.id : undefined;
  const preserveResults = goalReferences && (queue.intents.length > MAX_ACTION_QUEUE || retainedResultId !== undefined);
  const retention = retainedResultId === undefined ? {} : { retainedResultId };
  let intents = queue.intents;
  if (preserveResults) {
    const retained = new Set(intents.filter(intent => actionTerminal(intent) && goalReferences.has(intent.id)));
    let occupied = intents.length - retained.size;
    const removed = new Set<ActionIntent>();
    for (const intent of intents) {
      if (removed.size && occupied < MAX_ACTION_QUEUE) break;
      if (actionTerminal(intent) && !retained.has(intent) && !referenced.has(intent.id)) {
        removed.add(intent);
        occupied--;
      }
    }
    if (removed.size) intents = intents.filter(intent => !removed.has(intent));
    if (occupied < MAX_ACTION_QUEUE && intents.length < MAX_ACTION_QUEUE + MAX_RETAINED_ACTION_RESULTS) return { intents, ...retention };
    if (occupied !== MAX_ACTION_QUEUE) return undefined;
  } else {
    if (intents.length > MAX_ACTION_QUEUE) return undefined;
    if (terminal) return { intents: intents.filter(intent => intent !== terminal) };
  }
  // An overdue optional plan should not consume the last queue slot when a
  // vital action needs it. Keep active work and connected plans intact.
  let replaceable: ActionIntent | undefined;
  if (request.priorityTier === 5) for (const intent of intents) {
    if (intent.priorityTier >= request.priorityTier || intent.state === 'active' || actionTerminal(intent) || intent.parentIntentId || referenced.has(intent.id)) continue;
    if (!replaceable || compareIntents(intent, replaceable) > 0) replaceable = intent;
  }
  return replaceable ? { intents: intents.filter(intent => intent !== replaceable), superseded: replaceable, ...retention } : undefined;
}

export interface ActionRequestResult {
  queue: ActionQueue;
  intent?: ActionIntent;
  outcome: 'created' | 'deduplicated' | 'full';
  superseded?: ActionIntent;
  /** Terminal goal result the legacy capacity path would have evicted. */
  retainedResultId?: string;
}

export function requestAction(existing: ActionQueue | undefined, request: ActionRequest, now: number, world?: AdmissionWorld): ActionRequestResult {
  const queue = existing ?? createActionQueue();
  const current = queue.intents.find(intent => !actionTerminal(intent) && matchesIntent(intent, request));
  if (current) {
    const priority = compareActionPriority({ level: request.priorityTier, priority: request.utilityScore },
      { level: current.priorityTier, priority: current.utilityScore });
    if (priority >= 0) return { queue, intent: current, outcome: 'deduplicated' };
    const upgraded = { ...current, priorityTier: request.priorityTier, utilityScore: request.utilityScore };
    return { queue: replace(queue, upgraded), intent: upgraded, outcome: 'deduplicated' };
  }
  const space = queue.intents.length >= MAX_ACTION_QUEUE ? makeRoomFor(queue, request, world) : { intents: queue.intents };
  if (!space || queue.nextSequence >= Number.MAX_SAFE_INTEGER) return { queue, outcome: 'full' };
  const { intents, superseded, retainedResultId } = space;
  const intent: ActionIntent = {
    ...structuredClone(request), id: `${request.actorId}:intent:${queue.nextSequence}`, state: 'planned',
    createdAt: now, attempts: 0, interruptPolicy: request.interruptPolicy ?? 'safe',
  };
  return { queue: { ...queue, nextSequence: queue.nextSequence + 1, intents: [...intents, intent] }, intent, outcome: 'created',
    ...(superseded ? { superseded: { ...superseded, state: 'superseded', finishedAt: now, suspension: undefined } } : {}),
    ...(retainedResultId === undefined ? {} : { retainedResultId }) };
}

export function actionEligible(queue: ActionQueue, intent: ActionIntent, now: number): boolean {
  if (intent.state !== 'planned' && intent.state !== 'suspended' || (intent.earliestStart ?? 0) > now
    || (intent.deadline ?? Infinity) < now || (intent.suspension?.retryAt ?? 0) > now) return false;
  if (intent.parentIntentId && !queue.intents.some(other => other.id === intent.parentIntentId && !actionTerminal(other))) return false;
  if (queue.intents.some(child => child.parentIntentId === intent.id && !actionTerminal(child))) return false;
  return (intent.dependsOn ?? []).every(id => queue.intents.some(other => other.id === id && other.state === 'completed'));
}

function compareIntents(a: ActionIntent, b: ActionIntent): number {
  return compareActionPriority({ level: a.priorityTier, priority: a.utilityScore }, { level: b.priorityTier, priority: b.utilityScore })
    || a.createdAt - b.createdAt || Number(a.id.slice(a.id.lastIndexOf(':') + 1)) - Number(b.id.slice(b.id.lastIndexOf(':') + 1));
}

export function selectAction(queue: ActionQueue, now: number): ActionIntent | undefined {
  let selected: ActionIntent | undefined;
  for (const intent of queue.intents) {
    if (actionEligible(queue, intent, now) && (!selected || compareIntents(intent, selected) < 0)) selected = intent;
  }
  return selected;
}

export function canInterruptAction(active: ActionIntent, challenger: ActionIntent, safePoint = false): boolean {
  if (active.state !== 'active' || actionTerminal(challenger) || challenger.priorityTier <= active.priorityTier) return false;
  return active.interruptPolicy === 'immediate' || active.interruptPolicy === 'safe' && safePoint;
}

function replace(queue: ActionQueue, replacement: ActionIntent): ActionQueue {
  return { ...queue, intents: queue.intents.map(intent => intent.id === replacement.id ? replacement : intent) };
}

export function transitionAction(queue: ActionQueue, id: string, change: ActionTransition, now: number): ActionQueue {
  const current = queue.intents.find(intent => intent.id === id);
  if (!current || actionTerminal(current) || (change.state === 'active' && queue.intents.some(intent => intent.id !== id && intent.state === 'active'))) return queue;
  if ((change.state === 'active' || change.state === 'completed') && current.state !== 'active' && !actionEligible(queue, current, now)) return queue;

  const next = { ...current, state: change.state, attempts: current.attempts + Number(change.attempted ?? (change.state === 'active' && current.state !== 'active')) };
  delete next.suspension;
  if (change.state === 'suspended') next.suspension = structuredClone(change.suspension);
  if (change.state === 'planned' && change.earliestStart !== undefined) next.earliestStart = change.earliestStart;
  if (change.state === 'active') {
    if (current.state !== 'active') next.startedAt = now;
    if (change.endsAt !== undefined) next.endsAt = change.endsAt;
  } else {
    delete next.startedAt;
    delete next.endsAt;
  }
  if (actionTerminal(next)) next.finishedAt = now;
  return replace(queue, next);
}

/** Retire expired work and dependent work that can no longer complete, in at
 * most one pass per entry even if entries were submitted in reverse order. */
export function actionNeedsExpiry(queue: ActionQueue, intent: ActionIntent, now: number): boolean {
  return !actionTerminal(intent) && intent.state !== 'active' && (
    (intent.deadline ?? Infinity) < now
    || !!intent.parentIntentId && queue.intents.some(parent => parent.id === intent.parentIntentId && actionTerminal(parent))
    || (intent.dependsOn ?? []).some(id => queue.intents.some(other => other.id === id && actionTerminal(other) && other.state !== 'completed'))
  );
}

export function expireActions(queue: ActionQueue, now: number): ActionQueue {
  let next = queue;
  for (;;) {
    const stale = next.intents.find(intent => actionNeedsExpiry(next, intent, now));
    if (!stale) return next;
    next = transitionAction(next, stale.id, { state: 'cancelled' }, now);
  }
}

/** A wake carries actor-observed evidence. Different targets, products and
 * signal kinds leave the queue unchanged, even when delivered together. */
export function wakeActions(queue: ActionQueue, dependency: ActionDependency, now: number): ActionQueue {
  let next = queue;
  for (const intent of queue.intents) {
    if (intent.state === 'suspended' && (intent.deadline ?? Infinity) >= now
      && intent.suspension?.dependencies?.some(waiting => waiting.kind === dependency.kind && waiting.targetId === dependency.targetId
        && (waiting.goodId === undefined || waiting.goodId === dependency.goodId))) {
      next = transitionAction(next, intent.id, { state: 'planned' }, now);
    }
  }
  return next;
}
