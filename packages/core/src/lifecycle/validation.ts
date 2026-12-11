import type { Building, Citizen, WorldState } from '../model';
import { invariant, tick } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import { ADULT_AGE_MINUTES, MAX_BIRTH_EVENT_ID_LENGTH, type LifeCycleState } from './model';
import { birthId, bornPersonId, lifeCycleHousing } from './selectors';

/** Read access to people and homes: the committed world, or a transaction's staged view. */
export interface LifeCycleReader {
  citizen(id: string): Citizen | undefined;
  building(id: string): Building | undefined;
  urbanResident(id: string): boolean;
}
export function worldLifeCycleReader(world: WorldState): LifeCycleReader {
  return {
    citizen: id => Object.hasOwn(world.citizens, id) ? world.citizens[id] : undefined,
    building: id => Object.hasOwn(world.buildings, id) ? world.buildings[id] : undefined,
    urbanResident: id => isUrbanResident(world, id),
  };
}

const integer = (value: unknown, label: string, min = 0): void => invariant(Number.isSafeInteger(value) && (value as number) >= min, `Invalid life-cycle ${label}`);
const distinctIds = (ids: unknown, label: string, min: number, max: number): void =>
  invariant(Array.isArray(ids) && ids.length >= min && ids.length <= max && ids.every(id => typeof id === 'string' && id.length > 0) && new Set(ids).size === ids.length, `Invalid life-cycle ${label}`);

/** A guardian is a living, urban, co-resident adult citizen of the dependent's household. */
export function isEligibleGuardian(read: LifeCycleReader, actorId: string, homeId: string): boolean {
  const c = read.citizen(actorId);
  return !!c && c.alive && c.age >= 18 && read.urbanResident(actorId) && c.homeId === homeId && !!read.building(homeId)?.residents.includes(actorId);
}

/** Record rules, cross-references and derived statistics. Lateness is a reported signal, not a load failure. */
export function validateLifeCycleState(state: LifeCycleState, world: WorldState, read: LifeCycleReader = worldLifeCycleReader(world)): void {
  invariant(state && state.version === 1 && state.births && state.dependents && state.stats, 'Unsupported or missing life-cycle state');
  tick(state.enabledAt, 'life-cycle activation'); invariant(state.enabledAt <= world.time, 'Life cycle enabled in the future');
  integer(state.nextBirthSequence, 'birth sequence', 1); integer(state.nextPersonSequence, 'person sequence', 1);
  const births = Object.values(state.births);
  invariant(births.length === state.nextBirthSequence - 1, 'Life-cycle birth sequence contains missing records');
  const children = new Set<string>(), events = new Set<string>();
  for (const [id, b] of Object.entries(state.births)) {
    integer(b.sequence, 'birth sequence', 1);
    invariant(id === b.id && id === birthId(b.sequence) && b.sequence < state.nextBirthSequence, 'Birth identity/sequence mismatch');
    distinctIds(b.parentIds, 'birth parents', 1, 2);
    for (const p of b.parentIds) invariant(read.citizen(p), `Birth ${id} references unknown parent ${p}`);
    invariant(read.building(b.homeId)?.kind === 'home', `Birth ${id} household is not a home`);
    invariant(typeof b.name === 'string' && b.name.trim().length > 0 && b.name.length <= 80, `Birth ${id} name missing`);
    tick(b.scheduledAt, 'birth scheduling'); tick(b.dueAt, 'birth due time');
    if (b.sourceEventId !== undefined) {
      // A confirmed external event is born in the same transaction it is recorded.
      invariant(typeof b.sourceEventId === 'string' && b.sourceEventId.length > 0 && b.sourceEventId.length <= MAX_BIRTH_EVENT_ID_LENGTH && !events.has(b.sourceEventId), `Birth ${id} event ID invalid or duplicated`);
      events.add(b.sourceEventId);
      invariant(b.dueAt === b.scheduledAt && b.status === 'born' && b.resolvedAt === b.dueAt, `Birth ${id} confirmed event not applied atomically`);
    } else invariant(b.dueAt > b.scheduledAt, `Birth ${id} timing invalid`);
    invariant(b.scheduledAt <= world.time, `Birth ${id} timing invalid`);
    if (b.status === 'pending') invariant(b.childId === undefined && b.resolvedAt === undefined && b.cause === undefined, `Pending birth ${id} already resolved`);
    else if (b.status === 'born') {
      tick(b.resolvedAt, 'birth time');
      invariant(b.resolvedAt! >= b.dueAt && b.resolvedAt! <= world.time && typeof b.childId === 'string' && state.dependents[b.childId]?.birthId === id && !children.has(b.childId), `Birth ${id} child record mismatch`);
      children.add(b.childId!);
    } else {
      invariant(b.status === 'cancelled', `Birth ${id} has invalid status`);
      tick(b.resolvedAt, 'birth cancellation');
      invariant(b.resolvedAt! >= b.scheduledAt && b.resolvedAt! <= world.time && b.childId === undefined && typeof b.cause === 'string' && b.cause.length > 0, `Cancelled birth ${id} invalid`);
    }
  }
  for (const [id, d] of Object.entries(state.dependents)) {
    invariant(id === d.id && /^npc-born-\d{12}$/.test(id) && Number(id.slice(-12)) < state.nextPersonSequence && id === bornPersonId(Number(id.slice(-12))), `Dependent identity mismatch ${id}`);
    invariant(id !== world.player.id && !read.building(id) && !Object.hasOwn(world.items, id), `Dependent ${id} collides with another entity`);
    invariant(typeof d.name === 'string' && d.name.trim().length > 0 && d.name.length <= 80, `Dependent ${id} name missing`);
    invariant(Number.isSafeInteger(d.bornAt) && d.bornAt <= world.time && d.adultAt === d.bornAt + ADULT_AGE_MINUTES, `Dependent ${id} age record invalid`);
    invariant(read.building(d.homeId)?.kind === 'home', `Dependent ${id} household is not a home`);
    distinctIds(d.parentIds, `dependent ${id} parents`, 0, 2); distinctIds(d.guardianIds, `dependent ${id} guardians`, 0, 4);
    for (const p of d.parentIds) invariant(read.citizen(p), `Dependent ${id} references unknown parent ${p}`);
    if (d.origin === 'birth') invariant(typeof d.birthId === 'string' && state.births[d.birthId]?.status === 'born' && state.births[d.birthId]!.childId === id && d.bornAt === state.births[d.birthId]!.resolvedAt, `Dependent ${id} birth receipt mismatch`);
    else invariant(d.origin === 'scenario' && d.birthId === undefined, `Dependent ${id} origin invalid`);
    if (d.status === 'dependent') {
      invariant(!read.citizen(id) && !Object.hasOwn(world.archives, id) && !Object.hasOwn(world.accounts, `citizen:${id}`), `Dependent ${id} already has adult components`);
      invariant(d.becameAdultAt === undefined && d.memberRevision === undefined, `Dependent ${id} has an adult timestamp`);
      invariant((d.guardianIds.length === 0) === (d.unattendedSince !== undefined), `Dependent ${id} attendance flag mismatch`);
      if (d.unattendedSince !== undefined) { tick(d.unattendedSince, 'unattended time'); invariant(d.unattendedSince <= world.time, `Dependent ${id} unattended in the future`); }
      for (const g of d.guardianIds) invariant(isEligibleGuardian(read, g, d.homeId), `Dependent ${id} guardian ${g} is not a living co-resident adult`);
    } else {
      invariant(d.status === 'adult', `Dependent ${id} has invalid status`);
      tick(d.becameAdultAt, 'adult transition'); invariant(d.becameAdultAt! >= d.adultAt && d.becameAdultAt! <= world.time, `Adult ${id} transition time invalid`);
      if (d.memberRevision !== undefined) {
        integer(d.memberRevision, 'adult member revision');
        invariant(d.memberRevision <= world.revision, `Adult ${id} member revision is in the future`);
      }
      const c = read.citizen(id);
      invariant(c && c.bornAt === d.bornAt && c.name === d.name, `Adult ${id} lost its citizen identity`);
      invariant(d.guardianIds.length === 0 && d.unattendedSince === undefined, `Adult ${id} still has guardianship`);
    }
  }
  const s = state.stats;
  for (const value of Object.values(s)) integer(value, 'statistic');
  invariant(Object.keys(s).length === 8, 'Life-cycle statistics shape mismatch');
  invariant(s.scheduledBirths === births.length && s.births === births.filter(b => b.status === 'born').length && s.cancelledBirths === births.filter(b => b.status === 'cancelled').length, 'Life-cycle birth statistics mismatch');
  const dependents = Object.values(state.dependents);
  invariant(s.scenarioDependents === dependents.filter(d => d.origin === 'scenario').length && s.adultTransitions === dependents.filter(d => d.status === 'adult').length, 'Life-cycle person statistics mismatch');
  invariant(dependents.length === s.births + s.scenarioDependents, 'Life-cycle person records mismatch');
  invariant(s.guardianLosses >= s.guardianReassignments + s.unattended, 'Life-cycle guardianship statistics mismatch');
}

/** Household places used by everyone sharing the home's capacity. */
export function householdPlacesUsed(world: WorldState, home: Building, state: LifeCycleState | undefined, reservations: number): number {
  return home.residents.length + Number(world.life?.profiles[world.player.id]?.homeId === home.id) + reservations + lifeCycleHousing(state, home.id);
}

/** Full audit: record rules plus the shared household capacity including life-cycle places. */
export function assertLifeCycleIntegrity(world: WorldState): void {
  const state = world.lifeCycle; if (!state) return;
  validateLifeCycleState(state, world);
  for (const homeId of new Set([...Object.values(state.dependents).filter(d => d.status === 'dependent').map(d => d.homeId), ...Object.values(state.births).filter(b => b.status === 'pending').map(b => b.homeId)])) {
    const home = world.buildings[homeId]!;
    invariant(householdPlacesUsed(world, home, state, world.demography?.housingReservations[homeId]?.length ?? 0) <= home.capacity, `Household ${homeId} exceeds housing capacity with life-cycle places`);
  }
}
