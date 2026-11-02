import type { WorldState } from '../model';
import { invariant } from '../validation';
import { DEFAULT_DEMOGRAPHY_SETTINGS, DEFAULT_IMMIGRATION_SETTINGS, type DemographySettings, type DemographyState } from './model';
import { assertDemographyIntegrity } from './validation';

/** New worlds or explicit detached upgrades only. Loading does not create actors or grants. */
export function initializeDemography(world: WorldState, settings: Partial<DemographySettings> = {}): void {
  if (world.demography) { assertDemographyIntegrity(world); return; }
  const outsideAccountId = world.transport?.outsideAccountId;
  invariant(outsideAccountId && world.accounts[outsideAccountId], 'Demography requires the existing external economic counterpart');
  const configured = { ...DEFAULT_DEMOGRAPHY_SETTINGS, ...settings, immigration: { ...(settings.immigration ?? DEFAULT_IMMIGRATION_SETTINGS) } };
  const state: DemographyState = { version: 1, initializedAt: world.time, residency: {}, trips: {}, housingReservations: {}, nextTripSequence: 1,
    nextDecisionAt: world.time + configured.reviewIntervalMinutes, outsideAccountId,
    settings: configured, stats: { assessments: 0, blockedForFunds: 0, departures: 0, outsideArrivals: 0, returns: 0, completedTrips: 0, faresCents: 0 } };
  assertDemographyIntegrity({ ...world, demography: state }); world.demography = state;
}
