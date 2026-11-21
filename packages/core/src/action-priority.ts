import type { PlannedActionKind } from './autonomy/model';
import type { ObjectActionKind } from './life-model';
import type { Goal } from './model';
import type { RecoveryActionKind } from './recovery/model';
import type { EncounterKind } from './society/model';

export const ACTION_LEVELS = Object.freeze({
  INCIDENTAL: 1,
  OPTIONAL_SOCIAL: 2,
  IMPORTANT_SOCIAL: 3,
  IMPORTANT: 4,
  VITAL: 5,
} as const);

export type ActionLevel = typeof ACTION_LEVELS[keyof typeof ACTION_LEVELS];
export type ActionKind = Goal['kind'] | ObjectActionKind | RecoveryActionKind | PlannedActionKind | EncounterKind
  | 'idle' | 'inspect-prices' | 'observe-scene' | 'purchase' | 'quit-job' | 'obtain-meal';

const { INCIDENTAL, OPTIONAL_SOCIAL, IMPORTANT_SOCIAL, IMPORTANT, VITAL } = ACTION_LEVELS;
const levels = {
  idle: INCIDENTAL,
  read: INCIDENTAL,
  explore: INCIDENTAL,
  'inspect-prices': INCIDENTAL,
  'observe-scene': INCIDENTAL,
  socialize: OPTIONAL_SOCIAL,
  conversation: OPTIONAL_SOCIAL,
  'meet-contact': OPTIONAL_SOCIAL,
  career: IMPORTANT_SOCIAL,
  help: IMPORTANT_SOCIAL,
  conflict: IMPORTANT_SOCIAL,
  'seek-advice': IMPORTANT_SOCIAL,
  work: IMPORTANT,
  travel: IMPORTANT,
  income: IMPORTANT,
  purchase: IMPORTANT,
  'quit-job': IMPORTANT,
  'visit-workplace': IMPORTANT,
  'practice-service': IMPORTANT,
  'apply-entry': IMPORTANT,
  'apply-qualified': IMPORTANT,
  'buy-food': IMPORTANT,
  eat: VITAL,
  rest: VITAL,
  wash: VITAL,
  shelter: VITAL,
  'obtain-meal': VITAL,
} as const satisfies Record<ActionKind, ActionLevel>;

export function actionLevel<Kind extends ActionKind>(kind: Kind): typeof levels[Kind] {
  return levels[kind];
}

export function isRecoveryActionLevel(level: unknown): level is 4 | 5 {
  return level === IMPORTANT || level === VITAL;
}

/** Order eligible actions by level, then by utility or urgency within that level. */
export function compareActionPriority(a: { level: ActionLevel; priority: number }, b: { level: ActionLevel; priority: number }): number {
  return b.level - a.level || b.priority - a.priority;
}
