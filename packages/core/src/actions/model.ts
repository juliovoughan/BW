import type { ActionLevel } from '../action-priority';
import type { Position, Tick, WorldState } from '../model';
import { FAILURE_REASONS } from '../recovery/model';

export const MAX_ACTION_QUEUE = 8;
/** At most one retained result for each of the eight persistent personal goals. */
export const MAX_RETAINED_ACTION_RESULTS = 8;
export const MAX_ACTION_DEPENDENCIES = 4;
export const ACTION_TYPES = ['buy-food', 'eat', 'travel', 'work', 'rest', 'shelter', 'socialize', 'use-object', 'inspect-job', 'apply-job', 'quit-job', 'seek-advice', 'meet', 'store-food'] as const;
export const ACTION_SOURCES = ['routine', 'personal-goal', 'arp', 'pns', 'hbp', 'fps', 'utility-ai', 'social', 'employment', 'player', 'system'] as const;
export const ACTION_STATES = ['planned', 'active', 'suspended', 'completed', 'failed', 'cancelled', 'superseded'] as const;
export const ACTION_INTERRUPT_POLICIES = ['none', 'safe', 'immediate'] as const;
export const ACTION_SUSPENSION_REASONS = [...FAILURE_REASONS, 'WAITING_FOR_EVENT'] as const;
export const ACTION_DEPENDENCY_KINDS = ['market-stock', 'market-open', 'funds', 'route', 'target', 'owned-food', 'workplace'] as const;

export type ActionType = typeof ACTION_TYPES[number];
export type IntentSource = typeof ACTION_SOURCES[number];
export type ActionIntentState = typeof ACTION_STATES[number];
export type ActionInterruptPolicy = typeof ACTION_INTERRUPT_POLICIES[number];
export type ActionSuspensionReason = typeof ACTION_SUSPENSION_REASONS[number];

export function hasActionFoundation(workload?: NonNullable<WorldState['simulationConfig']>['workload']): boolean {
  return workload === 'phase12' || workload === 'phase13';
}

/** Event identity from an actor's observation or own state. An objective stock change
 * alone is insufficient to deliver a market-stock dependency to a citizen. */
export interface ActionDependency {
  kind: typeof ACTION_DEPENDENCY_KINDS[number];
  targetId: string;
  goodId?: string;
}

export interface ActionSuspension {
  reason: ActionSuspensionReason;
  retryAt: Tick;
  dependencies?: ActionDependency[];
  requiredCents?: number;
  evidenceAfter?: Tick;
}

export interface ActionRequest {
  actorId: string;
  type: ActionType;
  source: IntentSource;
  priorityTier: ActionLevel;
  utilityScore: number;
  targetId?: string;
  destination?: Position;
  goodId?: string;
  quantity?: number;
  purpose?: string;
  affordanceId?: string;
  earliestStart?: Tick;
  deadline?: Tick;
  expectedDuration?: number;
  interruptPolicy?: ActionInterruptPolicy;
  /** Wait for these concrete intents to complete successfully. */
  dependsOn?: string[];
  /** A child acts on behalf of its parent and must settle before its parent resumes. */
  parentIntentId?: string;
}

export interface ActionIntent extends ActionRequest {
  id: string;
  state: ActionIntentState;
  createdAt: Tick;
  attempts: number;
  interruptPolicy: ActionInterruptPolicy;
  startedAt?: Tick;
  endsAt?: Tick;
  finishedAt?: Tick;
  suspension?: ActionSuspension;
}

export interface ActionQueue {
  version: 1;
  nextSequence: number;
  intents: ActionIntent[];
}

export type ActionTransition = (
  | { state: 'active'; endsAt?: Tick }
  | { state: 'planned'; earliestStart?: Tick }
  | { state: 'suspended'; suspension: ActionSuspension }
  | { state: 'completed' | 'failed' | 'cancelled' | 'superseded' }
) & { attempted?: boolean };
