import type { WorldState } from '../model';
import { finite, invariant, tick, validatePosition } from '../validation';
import {
  ACTION_DEPENDENCY_KINDS, ACTION_INTERRUPT_POLICIES, ACTION_SOURCES, ACTION_STATES,
  ACTION_SUSPENSION_REASONS, ACTION_TYPES, MAX_ACTION_DEPENDENCIES, MAX_ACTION_QUEUE, MAX_RETAINED_ACTION_RESULTS,
  hasActionFoundation, type ActionIntent, type ActionQueue,
} from './model';
import { actionTerminal } from './queue';

const QUEUE_FIELDS = new Set(['version', 'nextSequence', 'intents']);
const INTENT_FIELDS = new Set([
  'id', 'actorId', 'type', 'source', 'priorityTier', 'utilityScore', 'targetId', 'destination', 'goodId',
  'quantity', 'purpose', 'affordanceId', 'earliestStart', 'deadline', 'expectedDuration', 'interruptPolicy',
  'dependsOn', 'parentIntentId', 'state', 'createdAt', 'attempts', 'startedAt', 'endsAt', 'finishedAt', 'suspension',
]);
const SUSPENSION_FIELDS = new Set(['reason', 'retryAt', 'dependencies', 'requiredCents', 'evidenceAfter']);
const DEPENDENCY_FIELDS = new Set(['kind', 'targetId', 'goodId']);
const POSITION_FIELDS = new Set(['x', 'y', 'regionId']);
const MAX_PARENT_DEPTH = 4;

function shape(value: unknown, allowed: Set<string>, label: string): void {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `Invalid ${label}`);
  invariant(Object.keys(value).every(key => allowed.has(key)), `Unknown field in ${label}`);
}

function actionId(value: unknown, label: string): asserts value is string {
  invariant(typeof value === 'string' && value.trim().length > 0 && value.length <= 256
    && value !== '__proto__' && value !== 'constructor' && value !== 'prototype', `Invalid ${label}`);
}

function validateIntent(intent: ActionIntent, actorId: string, sequence: number, world: Pick<WorldState, 'regions' | 'time'>): void {
  shape(intent, INTENT_FIELDS, 'action intent');
  actionId(intent.id, 'intent ID');
  const prefix = `${actorId}:intent:`, index = Number(intent.id.slice(prefix.length));
  invariant(intent.id === `${prefix}${index}` && Number.isSafeInteger(index) && index > 0 && index < sequence,
    'Action intent ID is not a queue sequence');
  invariant(intent.actorId === actorId, 'Action intent belongs to another actor');
  invariant(ACTION_TYPES.includes(intent.type) && ACTION_SOURCES.includes(intent.source) && ACTION_STATES.includes(intent.state)
    && ACTION_INTERRUPT_POLICIES.includes(intent.interruptPolicy), 'Invalid action intent classification');
  invariant(Number.isInteger(intent.priorityTier) && intent.priorityTier >= 1 && intent.priorityTier <= 5, 'Invalid action priority tier');
  finite(intent.utilityScore, 'intent utility');
  for (const value of [intent.targetId, intent.goodId, intent.purpose, intent.affordanceId, intent.parentIntentId]) {
    if (value !== undefined) actionId(value, 'intent reference');
  }
  if (intent.destination !== undefined) {
    shape(intent.destination, POSITION_FIELDS, 'action destination');
    validatePosition(intent.destination, world);
  }
  if (intent.quantity !== undefined) invariant(Number.isSafeInteger(intent.quantity) && intent.quantity >= 1 && intent.quantity <= 1000, 'Invalid intent quantity');
  tick(intent.createdAt, 'intent creation');
  tick(intent.attempts, 'intent attempts');
  invariant(intent.createdAt <= world.time, 'Intent created in future');
  for (const value of [intent.earliestStart, intent.deadline, intent.expectedDuration, intent.startedAt, intent.endsAt, intent.finishedAt]) {
    if (value !== undefined) tick(value, 'intent time');
  }
  invariant(intent.deadline === undefined || intent.deadline >= (intent.earliestStart ?? intent.createdAt), 'Intent deadline precedes availability');
  if (intent.state === 'active') {
    invariant(intent.startedAt !== undefined && intent.startedAt >= intent.createdAt && intent.startedAt <= world.time,
      'An active intent requires a valid start');
    invariant(intent.endsAt === undefined || intent.endsAt >= intent.startedAt, 'Intent ends before it starts');
  } else invariant(intent.startedAt === undefined && intent.endsAt === undefined, 'Only active intent can carry execution timestamps');
  if (actionTerminal(intent)) invariant(intent.finishedAt !== undefined && intent.finishedAt >= intent.createdAt && intent.finishedAt <= world.time,
    'Terminal intent requires a valid finish');
  else invariant(intent.finishedAt === undefined, 'Unfinished intent cannot carry a completion timestamp');
  if (intent.dependsOn !== undefined) {
    invariant(Array.isArray(intent.dependsOn) && intent.dependsOn.length <= MAX_ACTION_DEPENDENCIES
      && new Set(intent.dependsOn).size === intent.dependsOn.length, 'Invalid intent prerequisites');
    for (const id of intent.dependsOn) actionId(id, 'prerequisite ID');
  }
  if (intent.state !== 'suspended') {
    invariant(intent.suspension === undefined, 'Only suspended intent can carry a suspension');
    return;
  }
  const suspension = intent.suspension;
  shape(suspension, SUSPENSION_FIELDS, 'action suspension');
  invariant(suspension && ACTION_SUSPENSION_REASONS.includes(suspension.reason), 'Invalid suspension reason');
  tick(suspension.retryAt, 'suspension retry');
  invariant(suspension.retryAt >= intent.createdAt, 'Retry precedes intent creation');
  if (suspension.evidenceAfter !== undefined) {
    tick(suspension.evidenceAfter, 'suspension evidence threshold');
    invariant(suspension.evidenceAfter <= world.time, 'Suspension evidence threshold is in the future');
  }
  if (suspension.requiredCents !== undefined) invariant(suspension.reason === 'INSUFFICIENT_FUNDS'
    && Number.isSafeInteger(suspension.requiredCents) && suspension.requiredCents > 0, 'Invalid action funds requirement');
  if (suspension.dependencies === undefined) return;
  invariant(Array.isArray(suspension.dependencies) && suspension.dependencies.length <= MAX_ACTION_DEPENDENCIES, 'Invalid suspension dependencies');
  const seen = new Set<string>();
  for (const dependency of suspension.dependencies) {
    shape(dependency, DEPENDENCY_FIELDS, 'action dependency');
    invariant(ACTION_DEPENDENCY_KINDS.includes(dependency.kind), 'Unknown action dependency kind');
    actionId(dependency.targetId, 'dependency target');
    if (dependency.goodId !== undefined) actionId(dependency.goodId, 'dependency product');
    const key = JSON.stringify([dependency.kind, dependency.targetId, dependency.goodId]);
    invariant(!seen.has(key), 'Duplicate action dependency');
    seen.add(key);
  }
}

export function validateActionQueue(queue: ActionQueue, actorId: string, world: Pick<WorldState, 'simulationConfig' | 'regions' | 'time'>): void {
  invariant(hasActionFoundation(world.simulationConfig?.workload), 'Action queue requires an action foundation workload');
  shape(queue, QUEUE_FIELDS, 'action queue');
  const limit = MAX_ACTION_QUEUE + (world.simulationConfig?.workload === 'phase13' ? MAX_RETAINED_ACTION_RESULTS : 0);
  invariant(queue.version === 1 && Number.isSafeInteger(queue.nextSequence) && queue.nextSequence > 0
    && Array.isArray(queue.intents) && queue.intents.length <= limit, 'Invalid or oversized action queue');
  const rows = new Map<string, ActionIntent>();
  const children = new Map<string, string[]>();
  let active = 0, live = 0;
  for (const intent of queue.intents) {
    validateIntent(intent, actorId, queue.nextSequence, world);
    invariant(!rows.has(intent.id), 'Duplicate action intent ID');
    rows.set(intent.id, intent);
    if (!actionTerminal(intent)) live++;
    if (intent.state === 'active') active++;
    if (intent.parentIntentId && !actionTerminal(intent)) {
      const siblings = children.get(intent.parentIntentId) ?? [];
      siblings.push(intent.id);
      invariant(siblings.length <= MAX_ACTION_DEPENDENCIES, 'Too many live children for one intent');
      children.set(intent.parentIntentId, siblings);
    }
  }
  invariant(active <= 1, 'Only one action can be active per actor');
  invariant(live <= MAX_ACTION_QUEUE, 'Too many live actions in one queue');
  for (const intent of queue.intents) {
    let parent = intent.parentIntentId;
    let depth = 0;
    while (parent) {
      invariant(rows.has(parent) && parent !== intent.id && ++depth <= MAX_PARENT_DEPTH, 'Invalid or cyclic action ancestry');
      parent = rows.get(parent)!.parentIntentId;
    }
  }
  const visiting = new Set<string>(), checked = new Set<string>();
  const visit = (id: string): void => {
    if (checked.has(id)) return;
    const intent = rows.get(id);
    invariant(intent && !visiting.has(id), 'Missing or circular action prerequisite');
    visiting.add(id);
    for (const dependency of intent.dependsOn ?? []) visit(dependency);
    for (const child of children.get(id) ?? []) visit(child);
    visiting.delete(id);
    checked.add(id);
  };
  for (const id of rows.keys()) visit(id);
}
