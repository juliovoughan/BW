import type { Tick } from '../model';

/**
 * Phase 15.2 basic life cycle (opt-in). Minors are NOT citizens: every Citizen stays an
 * adult (validateCitizen), so employment, autonomy, migration, economy, narrative and
 * objects keep their adult-only contracts untouched. A minor exists only as a dependent
 * record of an existing household (the home building, `Citizen.homeId`) under the
 * responsibility of existing adult citizens, until the adult transition creates the
 * Citizen with the same persistent ID.
 */
export const LIFECYCLE_VERSION = 1;
/** Same year length used by population generation (365.2425 days), times 10 to stay integer. */
export const MINUTES_PER_YEAR_X10 = 5_259_492;
export const ADULT_AGE_YEARS = 18;
/** First integer minute at which `ageYears` reaches 18: ceil(18 × 525949.2). */
export const ADULT_AGE_MINUTES = 9_467_086;

export interface ScheduledBirth {
  id: string; sequence: number;
  /** Existing adult citizens; kinship facts recorded once, never re-derived. */
  parentIds: string[];
  /** The household (existing home) whose capacity is reserved from scheduling onward. */
  homeId: string; name: string;
  scheduledAt: Tick; dueAt: Tick;
  status: 'pending' | 'born' | 'cancelled';
  childId?: string; resolvedAt?: Tick; cause?: string;
  /** Stable ID of an external confirmed-birth event (see ConfirmedBirthEvent); absent for scheduled births and old saves. */
  sourceEventId?: string;
}
/**
 * Origin-agnostic bridge: an external module (for example a future game module that owns
 * everything before birth) notifies the life cycle that a birth is confirmed at the current
 * logical minute. The engine does not model anything before this notification. The event
 * is applied through the canonical `lifecycle.schedule-birth` + `lifecycle.birth` path in a
 * single atomic proposal, and `eventId` makes it apply exactly once, also across save/load.
 */
export interface ConfirmedBirthEvent {
  /** Stable, unique per birth, chosen by the source; 1–128 characters. */
  eventId: string;
  /** One or two existing adult citizens living in the household (they become responsible). */
  parentIds: string[];
  /** Existing home building = the household. */
  homeId: string;
  name?: string;
}
export const MAX_BIRTH_EVENT_ID_LENGTH = 128;
export interface DependentRecord {
  id: string; name: string; bornAt: Tick; homeId: string;
  /** Immutable parentage (may later point to archived citizens). */
  parentIds: string[];
  /** Current responsibility: living, co-resident, urban adult citizens. Empty ⇔ unattended. */
  guardianIds: string[];
  origin: 'birth' | 'scenario';
  birthId?: string;
  /** bornAt + ADULT_AGE_MINUTES; the transition is due at this exact minute. */
  adultAt: Tick;
  status: 'dependent' | 'adult';
  becameAdultAt?: Tick;
  memberRevision?: number;
  unattendedSince?: Tick;
}
export interface LifeCycleStats {
  scheduledBirths: number; births: number; cancelledBirths: number; scenarioDependents: number;
  adultTransitions: number; guardianLosses: number; guardianReassignments: number; unattended: number;
}
export interface LifeCycleState {
  version: 1; enabledAt: Tick;
  nextBirthSequence: number; nextPersonSequence: number;
  births: Record<string, ScheduledBirth>;
  dependents: Record<string, DependentRecord>;
  stats: LifeCycleStats;
}
export type LifeCycleCommand =
  /** With `eventId` (confirmed external birth) `dueAt` may equal the current minute; the ID is consumed once. */
  | { type: 'lifecycle.schedule-birth'; parentIds: string[]; homeId: string; dueAt: Tick; name: string; eventId?: string }
  | { type: 'lifecycle.cancel-birth'; birthId: string; cause: string }
  | { type: 'lifecycle.birth'; birthId: string }
  | { type: 'lifecycle.seed-dependent'; name: string; bornAt: Tick; homeId: string; parentIds: string[] }
  | { type: 'lifecycle.adult'; actorId: string }
  /** Applied by the resolver itself inside the same transaction that kills a guardian. */
  | { type: 'lifecycle.guardian-lost'; actorId: string };

export const emptyLifeCycleStats = (): LifeCycleStats => ({
  scheduledBirths: 0, births: 0, cancelledBirths: 0, scenarioDependents: 0,
  adultTransitions: 0, guardianLosses: 0, guardianReassignments: 0, unattended: 0,
});
