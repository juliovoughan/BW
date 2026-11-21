import type { WorldState } from '../model';
import { isRecoveryActionLevel } from '../action-priority';
import type { RecoveryActor, RecoveryFailureMemory, RecoveryOption, RecoverySettings, RecoveryState } from './model';
import { FAILURE_REASONS, RECOVERY_LIMITS } from './model';
import { integer, lifeId } from '../life-validation';
import { invariant, range, tick } from '../validation';

const actions = ['eat', 'rest', 'shelter', 'travel', 'income'];
const routes = ['consume-owned', 'buy-known', 'seek-known-job', 'wait-payment', 'wait-provider', 'wait-route', 'wait-safe', 'rest', 'wait'];
const blockers = ['money', 'employment', 'unpaid-work', 'supply', 'opening-hours', 'route', 'safety', 'access', 'capacity', 'unknown'];
function object(value: unknown, label: string): asserts value is Record<string, unknown> {
  invariant(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be a record`);
}
function text(value: unknown, label: string, max = 512): asserts value is string { invariant(typeof value === 'string' && value.length <= max, `Invalid ${label}`); }
function id(value: unknown, label: string): asserts value is string { lifeId(value, label); text(value, label, 256); }
function past(value: unknown, world: WorldState, label: string): asserts value is number { tick(value, label); invariant(value <= world.time, `${label} is in future`); }
export function validateRecoverySettings(settings: RecoverySettings): void {
  object(settings, 'Recovery settings'); invariant(typeof settings.enabled === 'boolean', 'Invalid recovery enabled flag');
  for (const [key, maximum] of [['maxFailures', RECOVERY_LIMITS.failures], ['maxSubgoals', RECOVERY_LIMITS.subgoals], ['maxReceipts', RECOVERY_LIMITS.receipts], ['maxOptions', RECOVERY_LIMITS.options], ['maxNodes', RECOVERY_LIMITS.nodes], ['maxDepth', RECOVERY_LIMITS.depth]] as const) { integer(settings[key], `recovery ${key}`, 1); invariant(settings[key] <= maximum, `Recovery ${key} exceeds hard limit`); }
  for (const key of ['immediateMinutes', 'maxLogicalMinutes', 'transientBackoffMinutes', 'alternativeBackoffMinutes', 'structuralBackoffMinutes', 'maxBackoffMinutes', 'memoryMinutes'] as const) { integer(settings[key], `recovery ${key}`, 1); invariant(settings[key] <= 525600, `Recovery ${key} too large`); }
  invariant(settings.immediateMinutes <= settings.maxLogicalMinutes, 'Recovery immediate horizon exceeds logical budget');
}
function validateOption(option: RecoveryOption, world: WorldState): void {
  object(option, 'Recovery route'); id(option.id, 'recovery route'); invariant(routes.includes(option.kind), 'Unknown recovery route');
  for (const key of ['targetId', 'goodId', 'roleId'] as const) if (option[key] !== undefined) id(option[key], `recovery route ${key}`);
  if (option.knownPriceCents !== undefined) integer(option.knownPriceCents, 'known recovery price');
  integer(option.estimatedMinutes, 'recovery route duration'); range(option.confidence, 0, 1, 'recovery route confidence'); range(option.risk, 0, 100, 'recovery route risk');
  past(option.observedAt, world, 'recovery route observation'); invariant(['self', 'observation', 'knowledge', 'belief', 'routine'].includes(option.source), 'Unknown recovery route source');
  invariant(option.requirements === undefined, 'Persistent recovery route cannot retain search graph');
}
function validateMemory(memory: RecoveryFailureMemory, world: WorldState, updatedAt: number): void {
  object(memory, 'Recovery failure memory'); id(memory.id, 'recovery failure');
  past(memory.at, world, 'recovery failure time'); invariant(memory.at <= updatedAt, 'Failure newer than recovery actor');
  invariant(actions.includes(memory.action) && isRecoveryActionLevel(memory.level) && ['CRITICAL', 'HIGH'].includes(memory.priority) && FAILURE_REASONS.includes(memory.reason), 'Invalid recovery failure');
  invariant(['TRANSIENT', 'ALTERNATIVE_AVAILABLE', 'STRUCTURAL'].includes(memory.retryClass) && blockers.includes(memory.blocker), 'Invalid recovery classification');
  integer(memory.repetitions, 'recovery repetitions', 1); tick(memory.retryAt, 'recovery retry'); invariant(memory.retryAt > memory.at, 'Recovery backoff must advance time');
  for (const key of ['targetId', 'sourceGoalId'] as const) if (memory[key] !== undefined) id(memory[key], `failure ${key}`);
  if (memory.requiredCents !== undefined) integer(memory.requiredCents, 'recovery required funds');
  if (memory.condition !== undefined) invariant(typeof memory.condition === 'string' && /^[a-f0-9]{16}$/.test(memory.condition), 'Invalid recovery failure condition');
}
export function validateRecoveryActor(actor: RecoveryActor, world: WorldState): void {
  object(actor, 'Recovery actor'); id(actor.actorId, 'recovery actor');
  invariant(actor.actorId === world.player.id || Object.hasOwn(world.citizens, actor.actorId) || Object.hasOwn(world.archives, actor.actorId), 'Unknown recovery actor');
  past(actor.createdAt, world, 'recovery creation'); past(actor.updatedAt, world, 'recovery update'); invariant(actor.createdAt <= actor.updatedAt, 'Recovery clock regressed');
  tick(actor.nextAt, 'next recovery'); integer(actor.updates, 'recovery updates');
  if (actor.objective !== undefined) validateMemory(actor.objective, world, actor.updatedAt);
  invariant(Array.isArray(actor.failures) && actor.failures.length <= RECOVERY_LIMITS.failures, 'Recovery failure memory exceeds bound');
  const failureIds = new Set<string>();
  for (const memory of actor.failures) {
    validateMemory(memory, world, actor.updatedAt); invariant(!failureIds.has(memory.id), 'Duplicate recovery failure'); failureIds.add(memory.id);
  }
  invariant(Array.isArray(actor.subgoals) && actor.subgoals.length <= RECOVERY_LIMITS.subgoals, 'Recovery subgoals exceed bound');
  const goalIds = new Set<string>();
  for (const goal of actor.subgoals) {
    object(goal, 'Recovery subgoal'); id(goal.id, 'recovery subgoal'); invariant(!goalIds.has(goal.id), 'Duplicate recovery subgoal'); goalIds.add(goal.id);
    invariant(['immediate', 'medium', 'long'].includes(goal.horizon) && ['food', 'income', 'rest', 'safety', 'travel'].includes(goal.purpose) && ['ready', 'waiting', 'blocked', 'completed', 'abandoned'].includes(goal.status), 'Invalid recovery subgoal');
    text(goal.reason, 'recovery subgoal reason'); past(goal.createdAt, world, 'recovery goal creation'); past(goal.updatedAt, world, 'recovery goal update'); invariant(goal.createdAt <= goal.updatedAt, 'Recovery goal clock regressed'); tick(goal.retryAt, 'recovery goal retry');
    if (goal.sourceGoalId !== undefined) id(goal.sourceGoalId, 'recovery source goal'); if (goal.route !== undefined) validateOption(goal.route, world);
    invariant(goal.status !== 'ready' || goal.route !== undefined, 'Ready recovery goal lacks route');
  }
  invariant(Array.isArray(actor.recentFailureIds) && actor.recentFailureIds.length <= RECOVERY_LIMITS.receipts && new Set(actor.recentFailureIds).size === actor.recentFailureIds.length, 'Recovery receipts exceed bound or duplicate');
  actor.recentFailureIds.forEach(value => id(value, 'recovery receipt'));
  object(actor.fingerprint, 'Recovery fingerprint'); integer(actor.fingerprint.cashCents, 'recovery fingerprint money'); id(actor.fingerprint.regionId, 'recovery fingerprint region');
  for (const key of ['food', 'employment', 'knowledge', 'route', 'environment'] as const) text(actor.fingerprint[key], `recovery fingerprint ${key}`, key === 'food' ? 8192 : 2048);
  if (actor.lastDecision !== undefined) {
    const decision = actor.lastDecision; object(decision, 'Recovery decision'); past(decision.at, world, 'recovery decision time'); id(decision.failureId, 'recovery decision failure');
    invariant(['ready', 'waiting', 'blocked', 'budget'].includes(decision.outcome), 'Invalid recovery decision outcome'); if (decision.routeId !== undefined) id(decision.routeId, 'recovery decision route'); text(decision.reason, 'recovery decision reason');
    integer(decision.nodes, 'recovery search nodes'); integer(decision.depth, 'recovery search depth'); integer(decision.cycles, 'recovery cycles'); invariant(decision.nodes <= RECOVERY_LIMITS.nodes && decision.depth <= RECOVERY_LIMITS.depth, 'Recovery search exceeded hard budget');
  }
}
export function assertRecoveryIntegrity(world: WorldState): void {
  const state = (world as WorldState & { recovery?: RecoveryState }).recovery; if (state === undefined) return;
  object(state, 'Recovery state'); invariant(state.version === 1, 'Unsupported recovery version'); past(state.initializedAt, world, 'recovery initialization'); validateRecoverySettings(state.settings);
  object(state.actors, 'Recovery actors');
  for (const [actorId, actor] of Object.entries(state.actors)) { id(actorId, 'recovery key'); invariant(actorId === actor.actorId, 'Recovery actor key mismatch'); validateRecoveryActor(actor, world); invariant(actor.failures.length <= state.settings.maxFailures && actor.subgoals.length <= state.settings.maxSubgoals && actor.recentFailureIds.length <= state.settings.maxReceipts, 'Recovery actor exceeds configured budget'); }
  object(state.stats, 'Recovery stats'); for (const key of ['failures', 'plans', 'ready', 'blocked', 'cycles', 'budgetStops', 'nodes', 'repeated', 'preventedRetries', 'reactivated', 'completed'] as const) integer(state.stats[key], `recovery ${key}`);
}
