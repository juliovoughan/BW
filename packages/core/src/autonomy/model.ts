import type { Tick } from '../model';

export type PersonalGoalKind = 'career' | 'learn-service' | 'maintain-contact' | 'provision';
export type PersonalGoalStatus = 'active' | 'suspended' | 'completed' | 'cancelled' | 'failed';
export type PlannedActionKind = 'visit-workplace' | 'seek-advice' | 'apply-entry' | 'practice-service' | 'apply-qualified' | 'meet-contact' | 'buy-food';
export interface GoalRequirement { kind: 'skill' | 'employment' | 'contact' | 'inventory'; id: string; minimum: number }
export interface PlannedAction { id: string; kind: PlannedActionKind; targetId?: string; estimatedMinutes: number; status: 'pending' | 'running' | 'completed'; startedAt?: Tick; completedAt?: Tick; referenceId?: string }
export interface PersonalGoal {
  id: string; kind: PersonalGoalKind; status: PersonalGoalStatus; priority: number; utility: number;
  createdAt: Tick; updatedAt: Tick; targetId?: string; requirements: GoalRequirement[]; plan: PlannedAction[];
  step: number; progress: number; reason: string; failureReason?: string; expiresAt?: Tick;
  retryAt?: Tick; completedAt?: Tick; suspendedAt?: Tick; reevaluateOn: ('needs' | 'job' | 'skill' | 'social' | 'environment' | 'arrival')[];
}
export interface AutonomyDecision { at: Tick; goalId: string; action?: PlannedActionKind; utility: number; reason: string; outcome: string }
export interface ActorAutonomy {
  actorId: string; goals: Record<string, PersonalGoal>; activeGoalId?: string; nextAt: Tick;
  lastDecision?: AutonomyDecision; updates: number; events: number; brainTransitions: number; lastBrain?: 'individual' | 'batch' | 'simple';
}
export interface AutonomyState { version: 1; actors: Record<string, ActorAutonomy>; stats: { decisions: number; completed: number; failed: number; actions: number } }
export type AutonomyCommand =
  | { type: 'autonomy.actor'; actor: ActorAutonomy }
  | { type: 'autonomy.stats'; key: keyof AutonomyState['stats']; delta: number };
