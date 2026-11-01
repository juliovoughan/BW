import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import { invariant } from '../validation';
import type { DemographyCommand, DemographyState, MigrationTrip, ResidencyRecord } from './model';
import { isUrbanResident } from './selectors';
import { validateDemographyState } from './validation';

interface Host {
  world: WorldState; actor(id: string, requireAlive?: boolean): Citizen | Player;
  citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building;
  account(id: string): Account; apply(command: WorldCommand): void;
}
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
function workedMinutes(start: number, end: number, shiftStart: number, shiftEnd: number): number {
  let total = 0;
  for (let day = Math.floor(start / 1440); day <= Math.floor(end / 1440); day++) {
    const base = day * 1440;
    if (shiftStart < shiftEnd) total += Math.max(0, Math.min(end, base + shiftEnd) - Math.max(start, base + shiftStart));
    else {
      total += Math.max(0, Math.min(end, base + 1440) - Math.max(start, base + shiftStart));
      total += Math.max(0, Math.min(end, base + shiftEnd) - Math.max(start, base));
    }
  }
  return total;
}

/** Migration is a normal atomic world proposal, including fares, wages, jobs and housing. */
export class DemographyDraft {
  private next?: DemographyState;
  private readonly touchedHomes = new Set<string>();
  private readonly profileHomes = new Map<string, string>();
  constructor(private readonly host: Host) {}
  urbanResident(id: string): boolean { return id === this.host.world.player.id || ((this.next ?? this.host.world.demography)?.residency[id]?.status ?? 'resident') === 'resident'; }
  private edit(): DemographyState {
    const state = this.host.world.demography; invariant(state, 'Demography is not initialized');
    return this.next ??= { ...state, residency: { ...state.residency }, trips: { ...state.trips }, housingReservations: { ...state.housingReservations }, stats: { ...state.stats } };
  }
  private record(state: DemographyState, id: string): ResidencyRecord {
    const citizen = this.host.world.citizens[id], old = state.residency[id]; invariant(citizen, 'Unknown migration actor');
    const record: ResidencyRecord = old ? { ...old } : { actorId: id, status: 'resident', lastHomeId: citizen.homeId, hardshipDays: 0, lastPressure: 0, lastAssessmentDay: -1 };
    state.residency[id] = record; return record;
  }
  private validateParty(actorIds: string[], consentIds: string[]): void {
    invariant(Array.isArray(actorIds) && actorIds.length > 0 && actorIds.length <= 16 && new Set(actorIds).size === actorIds.length, 'Migration party must contain distinct citizens');
    invariant(Array.isArray(consentIds) && consentIds.length === actorIds.length && new Set(consentIds).size === consentIds.length && actorIds.every(id => consentIds.includes(id)), 'Every adult must consent to a household migration');
    for (const id of actorIds) { const actor = this.host.citizen(id); invariant(actor.age >= 18, 'Migration requires adults'); }
  }
  private settleAndRelease(citizen: Citizen): void {
    const { world } = this.host, now = world.time, contract = world.life?.jobs[citizen.id];
    const action = world.life?.activeActions[citizen.id];
    const clamp = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 1000) / 1000;
    let objectElapsed = 0;
    if (action) {
      const object = world.life!.objects[action.objectId]!, definition = world.life!.objectDefinitions[object.definitionId]!;
      const affordance = definition.actions.find(a => a.id === action.affordanceId)!;
      objectElapsed = Math.max(0, Math.min(now, action.endsAt) - action.startedAt);
      const fraction = objectElapsed / (action.endsAt - action.startedAt);
      citizen.needs = { hunger: clamp(citizen.needs.hunger + objectElapsed * .07), energy: clamp(citizen.needs.energy - objectElapsed * .025),
        social: clamp(citizen.needs.social - objectElapsed * .018), safety: clamp(citizen.needs.safety + objectElapsed * .08) };
      if (action.kind !== 'eat') for (const key of Object.keys(affordance.needDeltas) as (keyof Citizen['needs'])[]) citizen.needs[key] = clamp(citizen.needs[key] + affordance.needDeltas[key]! * fraction);
      if (action.kind === 'eat') {
        for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) if (quantity) this.host.apply({ type: 'goods.adjust', ownerId: citizen.id, goodId, delta: quantity, reason: 'Unconsumed meal returned before relocation' });
      }
      if ((action.kind === 'read' || action.kind === 'work') && objectElapsed > 0 && world.life?.development?.actors[citizen.id]) this.host.apply({ type: 'development.record', evidence: {
        id: `${action.id}:practice`, actorId: citizen.id, kind: 'practice', targetId: action.kind === 'read' ? 'study' : 'service', at: now, minutes: objectElapsed, cause: 'system',
      } });
      this.host.apply({ type: 'action.finish', actorId: citizen.id, actionId: action.id, status: 'interrupted' });
    } else {
      const elapsed = Math.max(0, now - citizen.lastUpdateAt), sleeping = citizen.activity.kind === 'sleeping', region = world.regions[citizen.position.regionId]!;
      const storm = region.weather.condition === 'storm' || region.flood >= .6 || region.fire >= .25;
      const exertion = citizen.activity.kind === 'walking' ? .09 : citizen.activity.kind === 'working' ? .055 : .025;
      citizen.needs = { hunger: clamp(citizen.needs.hunger + elapsed * (sleeping ? .035 : .07)), energy: clamp(citizen.needs.energy + elapsed * (sleeping ? .18 : -exertion)),
        social: clamp(citizen.needs.social - elapsed * (sleeping ? .006 : .018)), safety: clamp(citizen.needs.safety + elapsed * (storm && citizen.activity.kind !== 'sheltering' && !sleeping ? -.12 : .08)) };
    }
    if (contract && (citizen.activity.kind === 'working' || action?.kind === 'work')) {
      const start = action?.kind === 'work' ? action.startedAt : citizen.activity.startedAt;
      const end = Math.min(now, action?.kind === 'work' ? action.endsAt : citizen.activity.until), minutes = workedMinutes(start, end, contract.startMinute, contract.endMinute);
      const employer = this.host.building(contract.workplaceId), wage = Math.min(minutes * contract.wageCentsPerMinute, this.host.account(employer.accountId).balanceCents);
      invariant(integer(wage), 'Migration wage overflow');
      if (world.economics?.businesses[employer.id]) this.host.apply({ type: 'economic.payroll', businessId: employer.id, actorId: citizen.id, from: start, to: end, workedMinutes: minutes, wageCentsPerMinute: contract.wageCentsPerMinute });
      else if (wage > 0) {
        this.host.apply({ type: 'money.transfer', from: employer.accountId, to: citizen.accountId, amountCents: wage, reason: `Wage settlement before migration: ${citizen.id}` });
        this.host.apply({ type: 'life.stats', key: 'wagesCents', delta: wage });
        this.host.apply({ type: 'stats.add', key: 'wagesPaidCents', value: wage });
      }
      if (!action && minutes > 0 && world.life?.development?.actors[citizen.id]) this.host.apply({ type: 'development.record', evidence: {
        id: `${citizen.id}:routine:work:${citizen.activity.startedAt}:${citizen.activity.until}:practice`, actorId: citizen.id, kind: 'practice', targetId: 'service', at: now, minutes,
      } });
    }
    citizen.activity = { kind: 'idle', startedAt: now, until: now }; citizen.lastUpdateAt = now; citizen.nextDecisionAt = now;
    if (contract || citizen.workplaceId) this.host.apply({ type: 'job.assign', actorId: citizen.id, contract: null });
    const home = this.host.building(citizen.homeId); home.residents = home.residents.filter(id => id !== citizen.id); this.touchedHomes.add(home.id);
  }
  apply(command: DemographyCommand): void {
    const state = this.edit(), world = this.host.world, now = world.time;
    if (command.type === 'demography.assess') {
      invariant(Array.isArray(command.assessments) && new Set(command.assessments.map(a => a.actorId)).size === command.assessments.length, 'Duplicate migration assessment');
      invariant(Number.isSafeInteger(command.nextAt) && command.nextAt > now, 'Migration review must be scheduled in the future');
      const day = Math.floor(now / 1440);
      for (const assessment of command.assessments) {
        const actor = world.citizens[assessment.actorId]; invariant(actor?.alive && isUrbanResident(world, actor.id), 'Only living urban residents are assessed for departure');
        invariant(Number.isFinite(assessment.pressure) && assessment.pressure >= 0 && assessment.pressure <= 100 && typeof assessment.blockedForFunds === 'boolean', 'Invalid migration assessment');
        const record = this.record(state, actor.id); invariant(record.lastAssessmentDay < day, 'A migration assessment cannot repeat in one day');
        record.hardshipDays = assessment.pressure >= state.settings.departurePressure ? record.lastAssessmentDay === day - 1 ? record.hardshipDays + 1 : 1 : 0;
        record.lastAssessmentDay = day; record.lastPressure = assessment.pressure; state.stats.assessments++;
        if (assessment.blockedForFunds) state.stats.blockedForFunds++;
      }
      state.nextDecisionAt = command.nextAt; return;
    }
    if (command.type === 'demography.depart' || command.type === 'demography.return') {
      this.validateParty(command.actorIds, command.consentIds);
      invariant(typeof command.cause === 'string' && command.cause.length > 0, 'Migration cause missing');
      const returning = command.type === 'demography.return', homes: Record<string, string> = {};
      if (returning) {
        const home = this.host.building(command.homeId), reservations = state.housingReservations[home.id] ?? [];
        const playerOccupancy = Number(world.life?.profiles[world.player.id]?.homeId === home.id);
        invariant(home.kind === 'home' && home.capacity - home.residents.length - playerOccupancy - reservations.length >= command.actorIds.length, 'No housing capacity for returning household');
        state.housingReservations[home.id] = [...reservations, ...command.actorIds]; this.touchedHomes.add(home.id);
      } else {
        invariant(typeof command.destination === 'string' && command.destination.length > 0, 'Outside destination missing');
        const firstHome = this.host.citizen(command.actorIds[0]!).homeId;
        invariant(command.actorIds.every(id => this.host.citizen(id).homeId === firstHome), 'A joint migration requires a shared household');
      }
      const sequence = state.nextTripSequence++, tripId = `migration:${sequence}`;
      for (const id of command.actorIds) {
        const citizen = this.host.citizen(id), record = this.record(state, id);
        invariant(returning ? record.status === 'outside' : record.status === 'resident', 'Citizen already travelling or not eligible for this migration direction');
        if (!returning) invariant(this.host.building(citizen.homeId).residents.includes(id), 'Departure requires actual urban residency');
        if (!returning) this.settleAndRelease(citizen);
        if (state.settings.movingCostCents > 0) this.host.apply({ type: 'money.transfer', from: citizen.accountId, to: state.outsideAccountId, amountCents: state.settings.movingCostCents, reason: `${returning ? 'Return' : 'Departure'} fare: ${tripId}` });
        homes[id] = returning ? command.homeId : citizen.homeId;
        record.lastHomeId = citizen.homeId; record.status = 'travelling'; record.currentTripId = tripId; record.lastMoveAt = now;
        record.destination = returning ? world.regions[this.host.building(command.homeId).position.regionId]!.name : command.destination;
        record.cause = command.cause; record.hardshipDays = 0;
        state.stats.faresCents += state.settings.movingCostCents;
        if (!returning) state.stats.departures++;
      }
      const trip: MigrationTrip = { id: tripId, sequence, direction: returning ? 'return' : 'outbound', actorIds: [...command.actorIds], homeByActor: homes,
        destination: returning ? world.regions[this.host.building(command.homeId).position.regionId]!.name : command.destination, cause: command.cause,
        departedAt: now, arrivesAt: now + state.settings.travelMinutes, status: 'travelling', costPerActorCents: state.settings.movingCostCents };
      state.trips[tripId] = trip;
      this.host.apply({ type: 'log.add', entry: { type: `demography.${returning ? 'returning' : 'departing'}`, message: `${command.actorIds.length} adulto(s): ${command.cause}; destino ${trip.destination}.`, entityIds: [...command.actorIds], important: true } });
      return;
    }
    const oldTrip = state.trips[command.tripId]; invariant(oldTrip?.status === 'travelling' && oldTrip.arrivesAt <= now, 'Migration cannot arrive early or twice');
    const trip = { ...oldTrip, actorIds: [...oldTrip.actorIds], homeByActor: { ...oldTrip.homeByActor }, status: 'arrived' as const, arrivedAt: now, completedActorIds: [] as string[] };
    for (const id of trip.actorIds) {
      const citizen = this.host.citizen(id, false), record = this.record(state, id);
      invariant(record.currentTripId === trip.id && record.status === 'travelling', 'Migration actor changed travel identity');
      delete record.currentTripId;
      if (trip.direction === 'outbound') {
        record.status = 'outside'; record.outsideSince = now;
        if (citizen.alive) { trip.completedActorIds.push(id); state.stats.outsideArrivals++; }
      } else {
        const homeId = trip.homeByActor[id]!, reservations = state.housingReservations[homeId] ?? [];
        invariant(reservations.includes(id), 'Return lost reserved housing'); state.housingReservations[homeId] = reservations.filter(other => other !== id); this.touchedHomes.add(homeId);
        if (citizen.alive) {
          const home = this.host.building(homeId), playerOccupancy = Number(world.life?.profiles[world.player.id]?.homeId === homeId); invariant(home.residents.length + playerOccupancy < home.capacity, 'Return home became unavailable');
          const previousHome = citizen.homeId; citizen.homeId = homeId; home.residents.push(id);
          if (world.life?.profiles[id]) this.profileHomes.set(id, homeId);
          citizen.goals = citizen.goals.map(goal => ['rest', 'eat', 'shelter'].includes(goal.kind) && goal.targetId === previousHome ? { ...goal, targetId: homeId } : goal);
          citizen.activity = { kind: 'idle', startedAt: now, until: now }; citizen.lastUpdateAt = now; citizen.nextDecisionAt = now;
          this.host.apply({ type: 'entity.move', actorId: id, to: { ...home.position }, reason: 'return from migration' });
          record.status = 'resident'; record.lastHomeId = homeId; record.lastMoveAt = now; record.hardshipDays = 0;
          delete record.outsideSince; delete record.destination; trip.completedActorIds.push(id); state.stats.returns++;
        } else record.status = 'outside';
      }
    }
    state.trips[trip.id] = trip; state.stats.completedTrips++;
    this.host.apply({ type: 'log.add', entry: { type: 'demography.arrived', message: `${trip.completedActorIds.length} adulto(s) chegaram a ${trip.destination}.`, entityIds: [...trip.actorIds], important: true } });
  }
  prepare(): void {
    if (!this.next) return; validateDemographyState(this.next, this.host.world);
    for (const homeId of this.touchedHomes) {
      const home = this.host.building(homeId), playerOccupancy = Number(this.host.world.life?.profiles[this.host.world.player.id]?.homeId === homeId);
      invariant(home.residents.length + playerOccupancy + (this.next.housingReservations[homeId]?.length ?? 0) <= home.capacity, 'Migration exceeds housing capacity');
    }
  }
  commit(): void {
    if (this.next) this.host.world.demography = this.next;
    for (const [actorId, homeId] of this.profileHomes) {
      const profile = this.host.world.life!.profiles[actorId]!;
      this.host.world.life!.profiles[actorId] = { ...profile, homeId };
    }
  }
}
export function demographyResources(command: DemographyCommand): string[] {
  if (command.type === 'demography.assess') return ['demography:review'];
  if (command.type === 'demography.arrive') return [`demography:trip:${command.tripId}`];
  return ['demography:sequence', ...command.actorIds.map(id => `citizen:${id}:*`), ...(command.type === 'demography.return' ? [`building:${command.homeId}:housing`] : [])];
}
