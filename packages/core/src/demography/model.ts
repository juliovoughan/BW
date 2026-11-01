import type { Tick } from '../model';

export interface ResidencyRecord {
  actorId: string; status: 'resident' | 'outside' | 'travelling'; lastHomeId: string;
  hardshipDays: number; lastPressure: number; lastAssessmentDay: number;
  currentTripId?: string; destination?: string; cause?: string; lastMoveAt?: Tick; outsideSince?: Tick;
}
export interface MigrationTrip {
  id: string; sequence: number; direction: 'outbound' | 'return'; actorIds: string[];
  homeByActor: Record<string, string>; destination: string; cause: string;
  departedAt: Tick; arrivesAt: Tick; status: 'travelling' | 'arrived'; arrivedAt?: Tick;
  costPerActorCents: number; completedActorIds?: string[];
}
export interface DemographySettings {
  reviewIntervalMinutes: number; graceMinutes: number; minimumHardshipDays: number;
  departurePressure: number; movingCostCents: number; travelMinutes: number;
  minimumOutsideMinutes: number; returnAttraction: number; maxDeparturesPerReview: number;
  outsideDestination: string;
}
export interface DemographyState {
  version: 1; initializedAt: Tick; residency: Record<string, ResidencyRecord>;
  trips: Record<string, MigrationTrip>; housingReservations: Record<string, string[]>;
  nextTripSequence: number; nextDecisionAt: Tick; outsideAccountId: string; settings: DemographySettings;
  stats: { assessments: number; blockedForFunds: number; departures: number; outsideArrivals: number; returns: number; completedTrips: number; faresCents: number };
}
export interface MigrationAssessment { actorId: string; pressure: number; blockedForFunds: boolean }
export type DemographyCommand =
  | { type: 'demography.assess'; assessments: MigrationAssessment[]; nextAt: Tick }
  | { type: 'demography.depart'; actorIds: string[]; consentIds: string[]; destination: string; cause: string }
  | { type: 'demography.return'; actorIds: string[]; consentIds: string[]; homeId: string; cause: string }
  | { type: 'demography.arrive'; tripId: string };

export const DEFAULT_DEMOGRAPHY_SETTINGS: Readonly<DemographySettings> = Object.freeze({
  reviewIntervalMinutes: 1440, graceMinutes: 10080, minimumHardshipDays: 3,
  departurePressure: 55, movingCostCents: 5000, travelMinutes: 720,
  minimumOutsideMinutes: 20160, returnAttraction: 65, maxDeparturesPerReview: 16,
  outsideDestination: 'New Jersey mainland',
});
