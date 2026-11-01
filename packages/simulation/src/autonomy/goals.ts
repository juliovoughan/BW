import type { ActorAutonomy, PersonalGoal, PersonalGoalKind, PlannedAction, WorldState } from '@blackwater/core';

export interface GoalOptions { id?: string; priority?: number; targetId?: string; expiresAt?: number }
export function personalGoal(actorId: string, kind: PersonalGoalKind, at: number, ordinal: number, options: GoalOptions = {}): PersonalGoal {
  const id = options.id ?? `${actorId}:${kind}:${at}:${ordinal}`;
  const actions: PlannedAction['kind'][] = kind === 'career' ? ['visit-workplace', 'seek-advice', 'practice-service', 'apply-qualified']
    : kind === 'learn-service' ? ['visit-workplace', 'seek-advice', 'practice-service']
    : kind === 'maintain-contact' ? ['meet-contact'] : ['buy-food'];
  return {
    id, kind, status: 'active', priority: options.priority ?? (kind === 'provision' ? 75 : kind === 'career' ? 60 : 50), utility: 0,
    createdAt: at, updatedAt: at, ...(options.targetId ? { targetId: options.targetId } : {}),
    requirements: kind === 'career' ? [{ kind: 'skill', id: 'service', minimum: 2 }, { kind: 'employment', id: 'qualified-service', minimum: 1 }]
      : kind === 'learn-service' ? [{ kind: 'skill', id: 'service', minimum: 2 }]
      : kind === 'maintain-contact' ? [{ kind: 'contact', id: options.targetId ?? 'known-contact', minimum: 1 }]
      : [{ kind: 'inventory', id: 'bread', minimum: 3 }],
    plan: actions.map((kind, index) => ({ id: `${id}:step:${index}`, kind, status: 'pending', estimatedMinutes: kind === 'practice-service' ? 120 : kind === 'visit-workplace' ? 20 : 5 })),
    step: 0, progress: 0, reason: 'Personal objective awaits assessment.', ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
    reevaluateOn: ['needs', 'job', 'skill', 'social', 'environment', 'arrival'],
  };
}
export function emptyActorAutonomy(world: WorldState, actorId: string): ActorAutonomy {
  const citizen = world.citizens[actorId];
  return { actorId, goals: {}, nextAt: world.time, updates: 0, events: 0, brainTransitions: 0, ...(citizen ? { lastBrain: citizen.brain } : {}) };
}
/** Explicit bootstrap for an optional v1 component; existing goals are never regenerated on load. */
export function initializeAutonomy(world: WorldState, options: { seedGoals?: boolean } = {}): void {
  if (world.autonomy !== undefined) { if (world.autonomy.version !== 1) throw new Error('Unsupported autonomy version.'); return; }
  world.autonomy = { version: 1, actors: {}, stats: { decisions: 0, completed: 0, failed: 0, actions: 0 } };
  if (options.seedGoals === false) return;
  for (const citizen of Object.values(world.citizens)) {
    // A sparse initial ambition cohort; all citizens can receive the same goals through the API.
    if (!citizen.alive || citizen.age >= 65 || world.life?.jobs[citizen.id] || citizen.personality.diligence < 55 || bucketFor(citizen.id, 3) !== 0) continue;
    const actor = emptyActorAutonomy(world, citizen.id), goal = personalGoal(citizen.id, 'career', world.time, 0);
    actor.goals[goal.id] = goal; world.autonomy.actors[citizen.id] = actor;
  }
}
export function bucketFor(id: string, size = 32): number { let value = 2166136261; for (let i = 0; i < id.length; i++) value = Math.imul(value ^ id.charCodeAt(i), 16777619); return (value >>> 0) % size; }
