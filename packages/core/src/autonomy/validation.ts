import type { ActorAutonomy, PersonalGoal } from './model';
import type { WorldState } from '../model';
import { integer, knownActor, lifeId } from '../life-validation';
import { invariant, range, tick } from '../validation';

const kinds = ['career', 'learn-service', 'maintain-contact', 'provision'];
const statuses = ['active', 'suspended', 'completed', 'cancelled', 'failed'];
const actions = ['visit-workplace', 'seek-advice', 'apply-entry', 'practice-service', 'apply-qualified', 'meet-contact', 'buy-food'];
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be a record`);
  for (const key of Object.keys(value)) lifeId(key, `${label} key`);
}
export function validatePersonalGoal(goal: PersonalGoal, world: WorldState): void {
  invariant(goal && typeof goal === 'object', 'Personal goal missing'); lifeId(goal.id, 'personal goal');
  invariant(kinds.includes(goal.kind) && statuses.includes(goal.status), 'Unknown personal goal kind/status');
  range(goal.priority, 0, 100, 'goal priority'); range(goal.utility, 0, 1000, 'goal utility');
  tick(goal.createdAt, 'goal creation'); tick(goal.updatedAt, 'goal update'); invariant(goal.createdAt <= goal.updatedAt && goal.updatedAt <= world.time, 'Invalid goal clock');
  if (goal.targetId !== undefined) lifeId(goal.targetId, 'goal target');
  invariant(Array.isArray(goal.requirements) && goal.requirements.length <= 8, 'Invalid goal requirements');
  for (const requirement of goal.requirements) {
    invariant(['skill', 'employment', 'contact', 'inventory'].includes(requirement.kind), 'Unknown goal requirement');
    lifeId(requirement.id, 'goal requirement'); range(requirement.minimum, 0, 10000, 'goal requirement minimum');
  }
  invariant(Array.isArray(goal.plan) && goal.plan.length <= 4, 'Plans must contain at most four actions');
  const ids = new Set<string>();
  for (const action of goal.plan) {
    lifeId(action.id, 'planned action'); invariant(!ids.has(action.id), 'Duplicate planned action'); ids.add(action.id);
    invariant(actions.includes(action.kind) && ['pending', 'running', 'completed'].includes(action.status), 'Invalid planned action');
    integer(action.estimatedMinutes, 'action estimate');
    for (const key of ['startedAt', 'completedAt'] as const) if (action[key] !== undefined) { tick(action[key], `planned ${key}`); invariant(action[key]! <= world.time, 'Planned action timestamp in future'); }
    invariant(action.completedAt === undefined || action.startedAt !== undefined && action.startedAt <= action.completedAt, 'Invalid planned completion');
    invariant(action.status !== 'completed' || action.completedAt !== undefined, 'Completed planned action lacks completion time');
    if (action.targetId !== undefined) lifeId(action.targetId, 'planned target');
    if (action.referenceId !== undefined) lifeId(action.referenceId, 'planned reference');
  }
  integer(goal.step, 'plan cursor'); invariant(goal.step <= goal.plan.length, 'Plan cursor outside plan');
  range(goal.progress, 0, 1, 'goal progress'); invariant(typeof goal.reason === 'string' && goal.reason.length > 0, 'Goal reason missing');
  for (const key of ['expiresAt', 'retryAt', 'completedAt', 'suspendedAt'] as const) if (goal[key] !== undefined) tick(goal[key], `goal ${key}`);
  invariant(goal.completedAt === undefined || goal.completedAt <= world.time, 'Goal completion in future');
  invariant(goal.suspendedAt === undefined || goal.suspendedAt <= world.time, 'Goal suspension in future');
  invariant(goal.status !== 'completed' || goal.completedAt !== undefined && goal.progress === 1, 'Completed goal is incomplete');
  invariant(goal.failureReason === undefined || typeof goal.failureReason === 'string', 'Invalid goal failure reason');
  invariant(Array.isArray(goal.reevaluateOn) && goal.reevaluateOn.every(event => ['needs', 'job', 'skill', 'social', 'environment', 'arrival'].includes(event)), 'Invalid goal invalidation criteria');
}
export function validateActorAutonomy(actor: ActorAutonomy, world: WorldState): void {
  invariant(actor && typeof actor === 'object', 'Actor autonomy missing'); knownActor(world, actor.actorId);
  record(actor.goals, 'actor goals'); invariant(Object.keys(actor.goals).length <= 8, 'At most eight persistent personal goals per actor');
  for (const [id, goal] of Object.entries(actor.goals)) { invariant(id === goal.id, 'Goal key mismatch'); validatePersonalGoal(goal, world); }
  if (actor.activeGoalId !== undefined) invariant(actor.goals[actor.activeGoalId]?.status === 'active', 'Selected goal is not active');
  tick(actor.nextAt, 'autonomy deadline'); integer(actor.updates, 'autonomy updates'); integer(actor.events, 'autonomy events'); integer(actor.brainTransitions, 'autonomy transitions');
  invariant(actor.lastBrain === undefined || ['individual', 'batch', 'simple'].includes(actor.lastBrain), 'Invalid autonomy brain');
  if (actor.lastDecision !== undefined) {
    const decision = actor.lastDecision; tick(decision.at, 'decision time'); invariant(decision.at <= world.time && Object.hasOwn(actor.goals, decision.goalId), 'Invalid decision reference');
    range(decision.utility, 0, 1000, 'decision utility'); invariant(typeof decision.reason === 'string' && typeof decision.outcome === 'string', 'Invalid decision explanation');
    invariant(decision.action === undefined || actions.includes(decision.action), 'Invalid decision action');
  }
}
export function assertAutonomyIntegrity(world: WorldState): void {
  const state = world.autonomy; if (state === undefined) return;
  invariant(state.version === 1, 'Unsupported autonomy version'); record(state.actors, 'autonomy actors'); record(state.stats, 'autonomy stats');
  for (const [id, actor] of Object.entries(state.actors)) { invariant(id === actor.actorId, 'Autonomy actor key mismatch'); validateActorAutonomy(actor, world); }
  for (const key of ['decisions', 'completed', 'failed', 'actions'] as const) integer(state.stats[key], `autonomy ${key}`);
}
