import type { WorldState } from '../model';
import { invariant, range, tick } from '../validation';
import type { DemographyState, MigrationTrip, ResidencyRecord } from './model';

function integer(value: unknown, label: string, min = 0): asserts value is number { invariant(Number.isSafeInteger(value) && (value as number) >= min, `Invalid ${label}`); }
export function validateResidency(record: ResidencyRecord, world: WorldState): void {
  invariant(record && typeof record === 'object' && world.citizens[record.actorId], 'Unknown migration actor');
  invariant(['resident', 'outside', 'travelling'].includes(record.status), 'Invalid residency status');
  invariant(world.buildings[record.lastHomeId]?.kind === 'home', 'Unknown historical migration home');
  integer(record.hardshipDays, 'hardship days'); integer(record.lastAssessmentDay, 'assessment day', -1); range(record.lastPressure, 0, 100, 'migration pressure');
  invariant(record.lastAssessmentDay <= Math.floor(world.time / 1440), 'Migration assessment is in the future');
  for (const field of ['lastMoveAt', 'outsideSince'] as const) if (record[field] !== undefined) { tick(record[field], field); invariant(record[field]! <= world.time, 'Migration timestamp in future'); }
  invariant(record.status !== 'travelling' || typeof record.currentTripId === 'string', 'Travelling citizen has no trip');
  invariant(record.status === 'travelling' || record.currentTripId === undefined, 'Inactive trip reference');
  if (record.destination !== undefined) invariant(typeof record.destination === 'string' && record.destination.length > 0, 'Invalid migration destination');
  if (record.cause !== undefined) invariant(typeof record.cause === 'string' && record.cause.length > 0, 'Invalid migration cause');
}
export function validateMigrationTrip(trip: MigrationTrip, world: WorldState): void {
  invariant(trip && typeof trip.id === 'string' && trip.id === `migration:${trip.sequence}`, 'Invalid trip identity');
  integer(trip.sequence, 'migration sequence', 1);
  invariant(['outbound', 'return', 'immigration'].includes(trip.direction) && ['travelling', 'arrived', 'cancelled'].includes(trip.status), 'Invalid trip direction/status');
  invariant(Array.isArray(trip.actorIds) && trip.actorIds.length > 0 && trip.actorIds.length <= 16 && new Set(trip.actorIds).size === trip.actorIds.length && trip.actorIds.every(id => !!world.citizens[id]), 'Invalid migration party');
  invariant(trip.actorIds.every(id => world.buildings[trip.homeByActor[id]!]?.kind === 'home') && Object.keys(trip.homeByActor).length === trip.actorIds.length, 'Trip home references mismatch');
  invariant(typeof trip.destination === 'string' && trip.destination.length > 0 && typeof trip.cause === 'string' && trip.cause.length > 0, 'Trip explanation missing');
  tick(trip.departedAt, 'migration departure'); tick(trip.arrivesAt, 'migration arrival'); integer(trip.costPerActorCents, 'migration fare');
  invariant(trip.departedAt <= world.time && trip.arrivesAt > trip.departedAt, 'Invalid migration timing');
  if (trip.status === 'arrived') { tick(trip.arrivedAt, 'actual migration arrival'); invariant(trip.arrivedAt! <= world.time && trip.arrivedAt! >= trip.arrivesAt, 'Premature migration arrival'); }
  else invariant(trip.arrivedAt === undefined && trip.completedActorIds === undefined, 'Unfinished migration already completed');
  if (trip.status === 'cancelled') { tick(trip.cancelledAt, 'migration cancellation'); invariant(trip.direction === 'immigration' && trip.cancelledAt! >= trip.departedAt && trip.cancelledAt! <= world.time, 'Invalid immigration cancellation'); }
  else invariant(trip.cancelledAt === undefined, 'Active trip has cancellation metadata');
  if (trip.completedActorIds !== undefined) invariant(Array.isArray(trip.completedActorIds) && new Set(trip.completedActorIds).size === trip.completedActorIds.length && trip.completedActorIds.every(id => trip.actorIds.includes(id)), 'Invalid completed migration party');
}
export function validateDemographyState(state: DemographyState, world: WorldState): void {
  invariant(state && state.version === 1 && state.residency && state.trips && state.housingReservations && state.settings && state.stats, 'Unsupported or missing demography state');
  tick(state.initializedAt, 'demography initialization'); invariant(state.initializedAt <= world.time, 'Demography initialized in future');
  tick(state.nextDecisionAt, 'demography deadline'); integer(state.nextTripSequence, 'next migration sequence', 1);
  invariant(state.outsideAccountId === world.transport?.outsideAccountId && world.accounts[state.outsideAccountId]?.ownerId === 'world', 'Migration economic counterpart missing');
  const s = state.settings;
  for (const field of ['reviewIntervalMinutes', 'minimumHardshipDays', 'travelMinutes', 'maxDeparturesPerReview'] as const) integer(s[field], field, 1);
  for (const field of ['graceMinutes', 'movingCostCents', 'minimumOutsideMinutes'] as const) integer(s[field], field);
  range(s.departurePressure, 0, 100, 'departure threshold'); range(s.returnAttraction, 0, 100, 'return threshold');
  invariant(typeof s.outsideDestination === 'string' && s.outsideDestination.length > 0, 'Outside destination missing');
  if (s.immigration !== undefined) {
    invariant(typeof s.immigration.enabled === 'boolean', 'Invalid immigration activation');
    integer(s.immigration.maxPerReview, 'maximum new admissions'); invariant(s.immigration.maxPerReview <= 16, 'Unbounded immigration batch');
    integer(s.immigration.capitalCents, 'immigrant settlement capital', 1); invariant(s.immigration.capitalCents <= 10000000, 'Unbounded immigration funding');
    range(s.immigration.attraction, 0, 100, 'immigration attraction');
  }
  if (state.nextImmigrantSequence !== undefined) integer(state.nextImmigrantSequence, 'next immigrant sequence', 1);
  for (const [id, admission] of Object.entries(state.admissions ?? {})) {
    invariant(admission.actorId === id && !!world.citizens[id] && admission.sequence < state.nextImmigrantSequence!, 'Admission identity/sequence mismatch');
    invariant(id === `npc-immigrant-${String(admission.sequence).padStart(12, '0')}`, 'Admission persistent identity mismatch');
    integer(admission.sequence, 'admission sequence', 1); integer(admission.capitalCents, 'admission capital', 1); integer(admission.fareCents, 'admission fare');
    invariant(admission.capitalCents > admission.fareCents, 'Admission has no settlement reserve');
    invariant(world.buildings[admission.homeId]?.kind === 'home' && world.buildings[admission.workplaceId]?.kind !== 'home' && !!world.buildings[admission.workplaceId], 'Admission housing/employer missing');
    tick(admission.admittedAt, 'admission time'); invariant(admission.admittedAt <= world.time, 'Admission in future');
    if (admission.memberRevision !== undefined) invariant(Number.isSafeInteger(admission.memberRevision) && admission.memberRevision >= 0 && admission.memberRevision <= world.revision, 'Invalid admission member revision');
    if (admission.cancelledAt !== undefined) { tick(admission.cancelledAt, 'admission cancellation'); invariant(!world.citizens[id]!.alive && admission.cancelledAt >= admission.admittedAt && admission.cancelledAt <= world.time && admission.arrivedAt === undefined, 'Invalid cancelled admission'); }
    if (admission.arrivedAt !== undefined) { tick(admission.arrivedAt, 'immigration arrival'); invariant(admission.arrivedAt >= admission.admittedAt && admission.arrivedAt <= world.time, 'Invalid immigration arrival time'); }
  }
  for (const [id, record] of Object.entries(state.residency)) { invariant(id === record.actorId, 'Residency key mismatch'); validateResidency(record, world); }
  const occupiedTrips = new Set<string>();
  for (const [id, trip] of Object.entries(state.trips)) {
    invariant(id === trip.id && trip.sequence < state.nextTripSequence, 'Trip sequence/key mismatch'); validateMigrationTrip(trip, world);
    if (trip.direction === 'immigration') for (const id of trip.actorIds) invariant(state.admissions?.[id] && state.admissions[id]!.homeId === trip.homeByActor[id], 'Immigration trip lacks admission');
    if (trip.status === 'travelling') for (const actorId of trip.actorIds) { invariant(!occupiedTrips.has(actorId), 'Citizen has two simultaneous migration trips'); occupiedTrips.add(actorId); invariant(state.residency[actorId]?.currentTripId === id, 'Trip residency reference mismatch'); }
  }
  invariant(Object.keys(state.trips).length === state.nextTripSequence - 1, 'Migration sequence contains missing trips');
  for (const record of Object.values(state.residency)) if (record.currentTripId) invariant(state.trips[record.currentTripId]?.status === 'travelling' && state.trips[record.currentTripId]!.actorIds.includes(record.actorId), 'Residency points to missing migration trip');
  const reserved = new Set<string>();
  for (const [homeId, actorIds] of Object.entries(state.housingReservations)) {
    invariant(world.buildings[homeId]?.kind === 'home' && Array.isArray(actorIds) && new Set(actorIds).size === actorIds.length, 'Invalid returning household reservation');
    for (const actorId of actorIds) {
      const trip = state.trips[state.residency[actorId]?.currentTripId ?? ''];
      invariant(!reserved.has(actorId) && (trip?.direction === 'return' || trip?.direction === 'immigration') && trip.status === 'travelling' && trip.homeByActor[actorId] === homeId, 'Housing reservation is not backed by a returning trip'); reserved.add(actorId);
    }
  }
  for (const trip of Object.values(state.trips)) if (trip.status === 'travelling' && (trip.direction === 'return' || trip.direction === 'immigration')) for (const actorId of trip.actorIds) invariant(state.housingReservations[trip.homeByActor[actorId]!]?.includes(actorId), 'Returning traveller lost housing reservation');
  for (const count of Object.values(state.stats)) integer(count, 'migration statistic');
  const admissions = Object.values(state.admissions ?? {});
  invariant((state.stats.immigrantAdmissions ?? 0) === admissions.length && (state.stats.immigrantArrivals ?? 0) === admissions.filter(a => a.arrivedAt !== undefined).length && (state.stats.cancelledAdmissions ?? 0) === admissions.filter(a => a.cancelledAt !== undefined).length, 'Immigration statistics mismatch');
  const trips = Object.values(state.trips);
  invariant(state.stats.departures === trips.filter(t => t.direction === 'outbound').reduce((sum, t) => sum + t.actorIds.length, 0), 'Departure statistics mismatch');
  invariant(state.stats.completedTrips === trips.filter(t => t.status === 'arrived').length, 'Completed migration statistics mismatch');
  invariant(state.stats.faresCents === trips.reduce((sum, t) => sum + t.actorIds.length * t.costPerActorCents, 0), 'Migration fare statistics mismatch');
  invariant(state.stats.returns === trips.filter(t => t.direction === 'return').reduce((sum, t) => sum + (t.completedActorIds?.length ?? 0), 0), 'Return statistics mismatch');
  invariant(state.stats.outsideArrivals === trips.filter(t => t.direction === 'outbound').reduce((sum, t) => sum + (t.completedActorIds?.length ?? 0), 0), 'Outside arrival statistics mismatch');
}
/** Full audit additionally checks urban occupancy. Transaction drafts validate their touched copies before commit. */
export function assertDemographyIntegrity(world: WorldState): void {
  const state = world.demography; if (!state) return; validateDemographyState(state, world);
  for (const [homeId, actorIds] of Object.entries(state.housingReservations)) invariant(world.buildings[homeId]!.residents.length + actorIds.length + Number(world.life?.profiles[world.player.id]?.homeId === homeId) <= world.buildings[homeId]!.capacity, 'Return reservations exceed housing capacity');
  for (const record of Object.values(state.residency)) {
    const actor = world.citizens[record.actorId]!;
    if (!actor.alive) continue;
    if (record.status !== 'resident') {
      invariant(!world.life?.jobs[actor.id] && !actor.workplaceId && !world.life?.activeActions[actor.id], 'Emigrant retains active urban employment/action');
      invariant(!world.buildings[actor.homeId]!.residents.includes(actor.id), 'Emigrant still occupies an urban home');
      invariant(actor.activity.kind === 'idle', 'Emigrant executes an urban routine');
    }
  }
}
