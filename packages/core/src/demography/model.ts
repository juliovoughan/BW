import type { Citizen, Tick } from '../model';

export interface ResidencyRecord {
  actorId: string; status: 'resident' | 'outside' | 'travelling'; lastHomeId: string;
  hardshipDays: number; lastPressure: number; lastAssessmentDay: number;
  currentTripId?: string; destination?: string; cause?: string; lastMoveAt?: Tick; outsideSince?: Tick;
}
export interface MigrationTrip {
  id: string; sequence: number; direction: 'outbound' | 'return' | 'immigration'; actorIds: string[];
  homeByActor: Record<string, string>; destination: string; cause: string;
  departedAt: Tick; arrivesAt: Tick; status: 'travelling' | 'arrived' | 'cancelled'; arrivedAt?: Tick; cancelledAt?: Tick;
  costPerActorCents: number; completedActorIds?: string[];
}
export interface ImmigrationSettings {
  enabled: boolean; maxPerReview: number; capitalCents: number; attraction: number;
}
export interface ImmigrationAdmission {
  actorId: string; sequence: number; homeId: string; workplaceId: string;
  capitalCents: number; fareCents: number; admittedAt: Tick; memberRevision?: number; arrivedAt?: Tick; cancelledAt?: Tick;
}
export interface DemographySettings {
  immigration?: ImmigrationSettings;
  reviewIntervalMinutes: number; graceMinutes: number; minimumHardshipDays: number;
  departurePressure: number; movingCostCents: number; travelMinutes: number;
  minimumOutsideMinutes: number; returnAttraction: number; maxDeparturesPerReview: number;
  outsideDestination: string;
}
export interface DemographyState {
  version: 1; initializedAt: Tick; admissions?: Record<string, ImmigrationAdmission>; nextImmigrantSequence?: number; residency: Record<string, ResidencyRecord>;
  trips: Record<string, MigrationTrip>; housingReservations: Record<string, string[]>;
  nextTripSequence: number; nextDecisionAt: Tick; outsideAccountId: string; settings: DemographySettings;
  stats: { immigrantAdmissions?: number; immigrantArrivals?: number; cancelledAdmissions?: number; assessments: number; blockedForFunds: number; departures: number; outsideArrivals: number; returns: number; completedTrips: number; faresCents: number };
}
export interface MigrationAssessment { actorId: string; pressure: number; blockedForFunds: boolean }
export type DemographyCommand =
  | { type: 'demography.configure-immigration'; settings: ImmigrationSettings }
  | { type: 'demography.cancel-admission'; actorId: string }
  | { type: 'demography.admit'; actorId: string; citizen: Citizen; homeId: string; workplaceId: string; capitalCents: number; sequence: number }
  | { type: 'demography.assess'; assessments: MigrationAssessment[]; nextAt: Tick }
  | { type: 'demography.depart'; actorIds: string[]; consentIds: string[]; destination: string; cause: string }
  | { type: 'demography.return'; actorIds: string[]; consentIds: string[]; homeId: string; cause: string }
  | { type: 'demography.arrive'; tripId: string };

export const DEFAULT_IMMIGRATION_SETTINGS: Readonly<ImmigrationSettings> = Object.freeze({ enabled: true, maxPerReview: 1, capitalCents: 20000, attraction: 65 });

export const DEFAULT_DEMOGRAPHY_SETTINGS: Readonly<DemographySettings> = Object.freeze({
  reviewIntervalMinutes: 1440, graceMinutes: 10080, minimumHardshipDays: 3,
  departurePressure: 55, movingCostCents: 5000, travelMinutes: 720,
  minimumOutsideMinutes: 20160, returnAttraction: 65, maxDeparturesPerReview: 16,
  outsideDestination: 'New Jersey mainland',
});
