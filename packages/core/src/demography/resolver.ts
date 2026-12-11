import { foodShelfLifeMinutes } from '../food-shelf-life';
import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import { invariant, validateCitizen, assertWorldIntegrity } from '../validation';
import { admissionComponents, immigrantId, nextImmigrantSequence, type AdmissionComponents } from './admission';
import type { DemographyCommand, DemographyState, MigrationTrip, ResidencyRecord } from './model';
import { fundedImmigrationVacancies, isUrbanResident } from './selectors';
import { validateDemographyState } from './validation';

interface Host {
  world: WorldState; actor(id: string, requireAlive?: boolean): Citizen | Player;
  citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building;
  account(id: string): Account; apply(command: WorldCommand): void; stageCitizen(citizen: Citizen, account: Account): void;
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
  private readonly admitted = new Map<string, { citizen: Citizen; components: AdmissionComponents }>();
  private readonly touchedHomes = new Set<string>();
  private readonly profileHomes = new Map<string, string>();
  constructor(private readonly host: Host) {}
  housingReservations(id: string): readonly string[] { return (this.next ?? this.host.world.demography)?.housingReservations[id] ?? []; }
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
        for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) if (quantity && !(world.life!.foodShelfLife && foodShelfLifeMinutes(world, goodId))) this.host.apply({ type: 'goods.adjust', ownerId: citizen.id, goodId, delta: quantity, reason: 'Unconsumed meal returned before relocation' });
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
    if (citizen.actionQueue) citizen.actionQueue = { ...citizen.actionQueue, intents: [] };
    if (contract || citizen.workplaceId) this.host.apply({ type: 'job.assign', actorId: citizen.id, contract: null });
    const home = this.host.building(citizen.homeId); home.residents = home.residents.filter(id => id !== citizen.id); this.touchedHomes.add(home.id);
  }
  apply(command: DemographyCommand): void {
    const state = this.edit(), world = this.host.world, now = world.time;
    if (command.type === 'demography.cancel-admission') {
      const actor = this.host.citizen(command.actorId, false), admission = state.admissions?.[actor.id], record = state.residency[actor.id];
      invariant(!actor.alive && admission && admission.arrivedAt === undefined && admission.cancelledAt === undefined && record?.currentTripId, 'Only a dead incoming adult has a cancellable admission');
      const old = state.trips[record.currentTripId]!; invariant(old.direction === 'immigration' && old.status === 'travelling', 'No active incoming trip');
      state.trips[old.id] = { ...old, status: 'cancelled', cancelledAt: now }; state.stats.cancelledAdmissions = (state.stats.cancelledAdmissions ?? 0) + 1;
      state.admissions = { ...state.admissions, [actor.id]: { ...admission, cancelledAt: now } };
      state.housingReservations[admission.homeId] = (state.housingReservations[admission.homeId] ?? []).filter(id => id !== actor.id); this.touchedHomes.add(admission.homeId);
      state.residency[actor.id] = { ...record, status: 'outside' }; delete state.residency[actor.id]!.currentTripId;
      this.host.apply({ type: 'log.add', entry: { type: 'demography.admission-cancelled', message: `${actor.name}: viagem cancelada após morte, reservas libertadas.`, entityIds: [actor.id], important: true } }); return;
    }
    if (command.type === 'demography.configure-immigration') {
      invariant(command.settings && typeof command.settings.enabled === 'boolean', 'Invalid immigration policy');
      state.settings = {...state.settings,immigration:structuredClone(command.settings)}; return;
    }
    if (command.type === 'demography.admit') {
      invariant(this.admitted.size === 0, 'One adult admission is allowed per atomic proposal');
      invariant(world.life?.version === 2 && world.life.development && world.society && world.autonomy, 'Admission requires all existing adult components');
      const sequence = nextImmigrantSequence(world, state.nextImmigrantSequence ?? 1);
      invariant(command.sequence === sequence && command.actorId === immigrantId(sequence) && command.citizen.id === command.actorId, 'Admission sequence/identity mismatch');
      invariant(integer(command.capitalCents) && command.capitalCents >= state.settings.movingCostCents + 1 && command.capitalCents <= 10000000, 'Admission capital must cover the paid fare and settlement reserve');
      const home = this.host.building(command.homeId), workplace = this.host.building(command.workplaceId);
      const playerOccupancy = Number(world.life.profiles[world.player.id]?.homeId === home.id);
      invariant(home.kind === 'home' && home.capacity - home.residents.length - playerOccupancy - (state.housingReservations[home.id]?.length ?? 0) > 0, 'No housing capacity for a new adult');
      invariant(workplace.kind !== 'home' && workplace.position.regionId === home.position.regionId, 'Employment must be in the destination region');
      const reservations = Object.values(state.admissions ?? {}).filter(a => a.workplaceId === workplace.id && a.arrivedAt === undefined && a.cancelledAt === undefined && world.citizens[a.actorId]?.alive).length;
      const occupied = workplace.employees.length + Number(world.life.jobs[world.player.id]?.workplaceId === workplace.id);
      invariant(workplace.jobs > occupied + reservations && fundedImmigrationVacancies(world, workplace.id) > 0, 'No funded productive unreserved job vacancy for immigration');
      invariant(world.economics?.businesses[workplace.id]?.status !== 'closed' && this.host.account(workplace.accountId).balanceCents >= 3 * 480 * 25, 'Employer cannot fund an actual job offer');
      const registryId = world.economics!.registryAccountId;
      invariant(registryId !== state.outsideAccountId && this.host.account(state.outsideAccountId).balanceCents >= command.capitalCents, 'Outside counterpart cannot fund admission');
      const citizen = structuredClone(command.citizen);
      invariant(citizen.age >= 18 && citizen.alive && citizen.origin === 'procedural' && citizen.accountId === `citizen:${citizen.id}` && citizen.homeId === home.id && !citizen.workplaceId, 'Invalid adult admission identity');
      invariant(citizen.inventory.length === 0 && Object.keys(citizen.relationships).length === 0 && citizen.activity.kind === 'idle' && citizen.lastUpdateAt === now && citizen.nextDecisionAt === now, 'Admission must start without invented property, relationships or active work');
      const components = admissionComponents(world, citizen);
      const account = { id: citizen.accountId, ownerId: citizen.id, balanceCents: 0 };
      validateCitizen(citizen, { ...world, accounts: { ...world.accounts, [account.id]: account } });
      this.host.stageCitizen(citizen, account); this.admitted.set(citizen.id, { citizen, components });
      this.host.apply({ type: 'money.transfer', from: state.outsideAccountId, to: account.id, amountCents: command.capitalCents, reason: 'Explicit exterior-funded adult immigration settlement capital' });
      if (state.settings.movingCostCents) this.host.apply({ type: 'money.transfer', from: account.id, to: registryId, amountCents: state.settings.movingCostCents, reason: 'Actual inbound immigration fare' });
      const tripSequence = state.nextTripSequence++, tripId = `migration:${tripSequence}`;
      state.housingReservations[home.id] = [...state.housingReservations[home.id] ?? [], citizen.id]; this.touchedHomes.add(home.id);
      state.admissions = { ...state.admissions, [citizen.id]: { actorId: citizen.id, sequence, homeId: home.id, workplaceId: workplace.id, capitalCents: command.capitalCents, fareCents: state.settings.movingCostCents, admittedAt: now, ...(world.lifeCycle ? { memberRevision: world.revision } : {}) } };
      state.nextImmigrantSequence = sequence + 1; state.stats.immigrantAdmissions = (state.stats.immigrantAdmissions ?? 0) + 1;
      state.residency[citizen.id] = { actorId: citizen.id, status: 'travelling', lastHomeId: home.id, hardshipDays: 0, lastPressure: 0, lastAssessmentDay: -1, currentTripId: tripId, lastMoveAt: now, destination: world.regions[home.position.regionId]!.name, cause: 'Accepted funded employment and available housing' };
      state.trips[tripId] = { id: tripId, sequence: tripSequence, direction: 'immigration', actorIds: [citizen.id], homeByActor: { [citizen.id]: home.id }, destination: world.regions[home.position.regionId]!.name, cause: 'New adult immigration with reserved employment and housing', departedAt: now, arrivesAt: now + state.settings.travelMinutes, status: 'travelling', costPerActorCents: state.settings.movingCostCents };
      state.stats.faresCents += state.settings.movingCostCents;
      this.host.apply({ type: 'log.add', entry: { type: 'demography.admitted', message: `${citizen.name}: chegada adulta paga e agendada.`, entityIds: [citizen.id, home.id, workplace.id], important: true } });
      return;
    }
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
          delete record.outsideSince; delete record.destination; trip.completedActorIds.push(id);
          if (trip.direction === 'immigration') {
            state.stats.immigrantArrivals = (state.stats.immigrantArrivals ?? 0) + 1;
            citizen.memories.push({ id: `${trip.id}:${id}:arrival`, at: now, kind: 'biography', importance: .9, summary: `Chegou a ${trip.destination} após uma viagem paga, com alojamento reservado.` });
            const admission = state.admissions![id]!; state.admissions = { ...state.admissions, [id]: { ...admission, arrivedAt: now } };
            const employer = this.host.building(admission.workplaceId);
            const occupied = employer.employees.length + Number(world.life!.jobs[world.player.id]?.workplaceId === employer.id);
            if (employer.jobs > occupied && world.economics?.businesses[employer.id]?.status !== 'closed' && this.host.account(employer.accountId).balanceCents >= 480 * 25) {
              this.host.apply({ type: 'job.assign', actorId: id, contract: { actorId: id, workplaceId: employer.id, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' } });
              citizen.goals.push({ id: `${id}:work`, kind: 'work', targetId: employer.id, priority: 50 });
            } else this.host.apply({ type: 'log.add', entry: { type: 'demography.offer-lost', message: `${citizen.name}: a oferta de emprego tornou-se indisponível durante a viagem.`, entityIds: [id, employer.id], important: true } });
          } else state.stats.returns++;
        } else record.status = 'outside';
      }
    }
    state.trips[trip.id] = trip; state.stats.completedTrips++;
    this.host.apply({ type: 'log.add', entry: { type: 'demography.arrived', message: `${trip.completedActorIds.length} adulto(s) chegaram a ${trip.destination}.`, entityIds: [...trip.actorIds], important: true } });
  }
  prepare(): void {
    if (!this.next) return;
    const view = this.admissionView(); validateDemographyState(this.next, view);
    if (this.admitted.size) assertWorldIntegrity(view);
    for (const homeId of this.touchedHomes) {
      const home = this.host.building(homeId), playerOccupancy = Number(this.host.world.life?.profiles[this.host.world.player.id]?.homeId === homeId);
      invariant(home.residents.length + playerOccupancy + (this.next.housingReservations[homeId]?.length ?? 0) <= home.capacity, 'Migration exceeds housing capacity');
    }
  }
  private admissionView(): WorldState {
    const world = this.host.world; if (!this.admitted.size) return this.next ? { ...world, demography: this.next } : world;
    const view = { ...world, citizens: { ...world.citizens }, accounts: { ...world.accounts }, buildings: { ...world.buildings }, demography: this.next!,
      life: { ...world.life!, profiles: { ...world.life!.profiles }, inventories: { ...world.life!.inventories }, development: { ...world.life!.development!, actors: { ...world.life!.development!.actors }, reputations: { ...world.life!.development!.reputations } } },
      society: { ...world.society!, actors: { ...world.society!.actors } }, autonomy: { ...world.autonomy!, actors: { ...world.autonomy!.actors } } };
    for (const [id, entry] of this.admitted) {
      view.citizens[id] = entry.citizen; view.accounts[entry.citizen.accountId] = this.host.account(entry.citizen.accountId);
      view.life.profiles[id] = entry.components.profile; view.life.inventories[id] = {}; view.life.development.actors[id] = entry.components.development;
      view.society.actors[id] = entry.components.social; view.autonomy.actors[id] = entry.components.autonomy;
      for (const [region, actors] of Object.entries(entry.components.reputations)) view.life.development.reputations[region] = { ...view.life.development.reputations[region], ...actors };
    }
    for (const home of this.touchedHomes) view.buildings[home] = this.host.building(home);
    view.accounts[this.next!.outsideAccountId] = this.host.account(this.next!.outsideAccountId);
    view.accounts[world.economics!.registryAccountId] = this.host.account(world.economics!.registryAccountId);
    return view;
  }
  commit(): void {
    for (const [id, entry] of this.admitted) {
      const life = this.host.world.life!; life.profiles[id] = entry.components.profile; life.inventories[id] = {}; life.development!.actors[id] = entry.components.development;
      this.host.world.society!.actors[id] = entry.components.social; this.host.world.autonomy!.actors[id] = entry.components.autonomy;
      for (const [region, actors] of Object.entries(entry.components.reputations)) life.development!.reputations[region] = { ...life.development!.reputations[region], ...actors };
    }
    if (this.next) this.host.world.demography = this.next;
    for (const [actorId, homeId] of this.profileHomes) {
      const profile = this.host.world.life!.profiles[actorId]!;
      this.host.world.life!.profiles[actorId] = { ...profile, homeId };
    }
  }
}
export function demographyResources(command: DemographyCommand): string[] {
  if (command.type === 'demography.configure-immigration') return ['demography:immigration-policy'];
  if (command.type === 'demography.assess') return ['demography:review'];
  if (command.type === 'demography.cancel-admission') return [`citizen:${command.actorId}:*`];
  if (command.type === 'demography.admit') return ['demography:admission-sequence', 'demography:sequence', `citizen:${command.actorId}:*`, `building:${command.homeId}:housing`, `building:${command.workplaceId}:employment`];
  if (command.type === 'demography.arrive') return [`demography:trip:${command.tripId}`];
  return ['demography:sequence', ...command.actorIds.map(id => `citizen:${id}:*`), ...(command.type === 'demography.return' ? [`building:${command.homeId}:housing`] : [])];
}
