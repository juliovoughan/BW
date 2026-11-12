import type { Tick } from '../model';

export const FAILURE_REASONS = ['INSUFFICIENT_FUNDS', 'PAYMENT_UNPAID', 'ITEM_UNAVAILABLE', 'SHOP_CLOSED', 'ROUTE_BLOCKED', 'TARGET_UNAVAILABLE', 'NO_CAPACITY', 'NO_KNOWN_PROVIDER', 'EMPLOYMENT_REQUIRED', 'RESOURCE_RESERVED', 'ACCESS_DENIED', 'WEATHER_UNSAFE', 'ACTION_INTERRUPTED', 'PRECONDITION_CHANGED', 'UNKNOWN_FAILURE'] as const;
export type FailureReason = typeof FAILURE_REASONS[number];
export type RecoveryPriority = 'CRITICAL' | 'HIGH' | 'NORMAL' | 'LOW';
/** 1 futile, 2 optional social, 3 important social, 4 important, 5 vital. */
export type ActionLevel = 1 | 2 | 3 | 4 | 5;
export type RecoveryActionKind = 'eat' | 'rest' | 'shelter' | 'travel' | 'income';
export type RetryClass = 'TRANSIENT' | 'ALTERNATIVE_AVAILABLE' | 'STRUCTURAL';
export type RecoveryRouteKind = 'consume-owned' | 'buy-known' | 'seek-known-job' | 'wait-payment' | 'wait-provider' | 'wait-route' | 'wait-safe' | 'rest' | 'wait';
export type RecoveryBlocker = 'money' | 'employment' | 'unpaid-work' | 'supply' | 'opening-hours' | 'route' | 'safety' | 'access' | 'capacity' | 'unknown';

/** Technical truth is diagnostic only. The planner receives the perceived projection. */
export interface ActionFailure {
  id: string; actorId: string; at: Tick; action: RecoveryActionKind; level: ActionLevel; priority: RecoveryPriority;
  trueReason: FailureReason; perceivedReason: FailureReason; observableByActor: boolean;
  perceivedTargetId?: string; sourceGoalId?: string;
}
export interface RecoveryRequirement { key: string; satisfied: boolean; alternatives?: readonly string[] }
export interface RecoveryOption {
  id: string; kind: RecoveryRouteKind; targetId?: string; goodId?: string; roleId?: string;
  knownPriceCents?: number; estimatedMinutes: number; confidence: number; risk: number; observedAt: Tick;
  source: 'self' | 'observation' | 'knowledge' | 'belief' | 'routine'; requirements?: readonly RecoveryRequirement[];
}
/** All fields must come from private state, observation or the actor's own knowledge. */
export interface RecoveryContext {
  at: Tick; actorId: string; regionId: string;
  needs: { hunger: number; energy: number; social: number };
  personality: { sociability: number; diligence: number; courage: number; curiosity: number };
  cashCents: number; ownedFood: readonly { goodId: string; quantity: number; nutrition: number }[];
  employment: { employed: boolean; workplaceId?: string; expectedPaymentAt?: Tick; unpaidWagesCents?: number; dailyIncomeCents?: number };
  options: readonly RecoveryOption[];
  signals: { knowledge: string; route: string; environment: string };
}
export interface RecoveryFingerprint {
  cashCents: number; food: string; employment: string; regionId: string;
  knowledge: string; route: string; environment: string;
}
export interface RecoveryFailureMemory {
  id: string; at: Tick; action: RecoveryActionKind; level: 4 | 5; priority: RecoveryPriority; reason: FailureReason;
  targetId?: string; sourceGoalId?: string; retryClass: RetryClass; blocker: RecoveryBlocker;
  repetitions: number; retryAt: Tick; requiredCents?: number;
  /** Compact perception signature at the actual failure, never global truth. */
  condition?: string;
}
export interface RecoverySubgoal {
  id: string; horizon: 'immediate' | 'medium' | 'long'; purpose: 'food' | 'income' | 'rest' | 'safety' | 'travel';
  status: 'ready' | 'waiting' | 'blocked' | 'completed' | 'abandoned'; route?: RecoveryOption;
  reason: string; createdAt: Tick; updatedAt: Tick; retryAt: Tick; sourceGoalId?: string;
}
export interface RecoveryDecision {
  at: Tick; failureId: string; outcome: 'ready' | 'waiting' | 'blocked' | 'budget';
  routeId?: string; reason: string; nodes: number; depth: number; cycles: number;
}
export interface RecoveryActor {
  actorId: string; failures: RecoveryFailureMemory[]; subgoals: RecoverySubgoal[]; recentFailureIds: string[];
  /** One compact unresolved root survives bounded secondary-failure history.
   * Older version-one actors without it use their latest failure. */
  objective?: RecoveryFailureMemory;
  createdAt: Tick; updatedAt: Tick; nextAt: Tick; fingerprint: RecoveryFingerprint;
  updates: number; lastDecision?: RecoveryDecision;
}
export interface RecoverySettings {
  enabled: boolean; maxFailures: number; maxSubgoals: number; maxReceipts: number; maxOptions: number;
  maxNodes: number; maxDepth: number; immediateMinutes: number; maxLogicalMinutes: number;
  transientBackoffMinutes: number; alternativeBackoffMinutes: number; structuralBackoffMinutes: number;
  maxBackoffMinutes: number; memoryMinutes: number;
}
export interface RecoveryStats {
  failures: number; plans: number; ready: number; blocked: number; cycles: number; budgetStops: number;
  nodes: number; repeated: number; preventedRetries: number; reactivated: number; completed: number;
}
export interface RecoveryState { version: 1; initializedAt: Tick; settings: RecoverySettings; actors: Record<string, RecoveryActor>; stats: RecoveryStats }
export interface RecoveryResult { actor: RecoveryActor; stats: Partial<RecoveryStats>; changed: boolean }
export const RECOVERY_LIMITS = { failures: 6, subgoals: 3, receipts: 8, options: 48, nodes: 128, depth: 8 } as const;
export const DEFAULT_RECOVERY_SETTINGS: Readonly<RecoverySettings> = Object.freeze({
  enabled: true, maxFailures: 6, maxSubgoals: 3, maxReceipts: 8, maxOptions: 24,
  maxNodes: 32, maxDepth: 4, immediateMinutes: 180, maxLogicalMinutes: 10080,
  transientBackoffMinutes: 10, alternativeBackoffMinutes: 30, structuralBackoffMinutes: 180,
  maxBackoffMinutes: 1440, memoryMinutes: 10080,
});
export function createRecoveryState(at: Tick, settings: Partial<RecoverySettings> = {}): RecoveryState {
  return { version: 1, initializedAt: at, settings: { ...DEFAULT_RECOVERY_SETTINGS, ...settings }, actors: {}, stats: { failures: 0, plans: 0, ready: 0, blocked: 0, cycles: 0, budgetStops: 0, nodes: 0, repeated: 0, preventedRetries: 0, reactivated: 0, completed: 0 } };
}
