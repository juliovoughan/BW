import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import { invariant } from '../validation';
import { admissionComponents, type AdmissionComponents } from '../demography/admission';
import { ADULT_AGE_MINUTES, MAX_BIRTH_EVENT_ID_LENGTH, type DependentRecord, type LifeCycleCommand, type LifeCycleState } from './model';
import { ageYears, birthId, bornPersonId, markCommittedLifeCycle, markStagedLifeCycle } from './selectors';
import { householdPlacesUsed, isEligibleGuardian, validateLifeCycleState, type LifeCycleReader } from './validation';

interface Host {
  world: WorldState;
  citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building;
  apply(command: WorldCommand): void; stageCitizen(citizen: Citizen, account: Account): void;
  peekActor?(id: string): Player | Citizen | undefined; peekBuilding?(id: string): Building | undefined;
  isUrbanResident?(id: string): boolean; housingReservations?(id: string): readonly string[];
  noteArchiveConsequence?(actorId: string, text: string): void;
}

/** FNV-1a: a private, stable identity hash; shared RNG streams are never consumed. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
const pick = <T>(seed: string, values: readonly T[]): T => values[hash(seed) % values.length]!;
const span = (seed: string, min: number, max: number): number => min + hash(seed) % (max - min + 1);
const SKIN = [0xf2cfab, 0xc7976f, 0x996548, 0x6e4934, 0xe0b58d], HAIR = [0x302c2a, 0x79533c, 0xb99a64, 0xbbb8b0, 0x543629], SHIRTS = [0x5b7996, 0xc48763, 0x789578, 0x8f729e, 0xc6a562, 0x8a6864];
const validName = (name: unknown): name is string => typeof name === 'string' && name.trim().length > 0 && name.length <= 80;

/**
 * Births, dependents and the adult transition share the ordinary atomic resolver.
 * No money, goods or capacity is created: a pending birth reserves a real household
 * place, the newborn occupies it, and the adult transition converts it into residency.
 */
export class LifeCycleDraft {
  private next?: LifeCycleState;
  private readonly adults = new Map<string, { citizen: Citizen; components?: AdmissionComponents }>();
  private readonly touchedHomes = new Set<string>();
  constructor(private readonly host: Host) {}
  staged(): LifeCycleState | undefined { return this.next ?? this.host.world.lifeCycle; }
  private edit(): LifeCycleState {
    const state = this.host.world.lifeCycle; invariant(state, 'Life cycle is not enabled');
    if (!this.next) { this.next = { ...state, births: { ...state.births }, dependents: { ...state.dependents }, stats: { ...state.stats } }; markStagedLifeCycle(this.next); }
    return this.next;
  }
  private reader(): LifeCycleReader {
    const host = this.host, world = host.world;
    return {
      citizen: id => { if (id === world.player.id) return undefined; const actor = host.peekActor?.(id) ?? (Object.hasOwn(world.citizens, id) ? world.citizens[id] : undefined); return actor && 'alive' in actor ? actor as Citizen : undefined; },
      building: id => host.peekBuilding?.(id) ?? (Object.hasOwn(world.buildings, id) ? world.buildings[id] : undefined),
      urbanResident: id => host.isUrbanResident?.(id) ?? true,
    };
  }
  private reservations(homeId: string): number { return (this.host.housingReservations?.(homeId) ?? this.host.world.demography?.housingReservations[homeId] ?? []).length; }
  /** Claims one more household place, checked against everything else sharing the home. */
  private claimPlace(state: LifeCycleState, homeId: string): void {
    const home = this.host.building(homeId); invariant(home.kind === 'home', 'Life-cycle household must be an existing home');
    this.touchedHomes.add(homeId);
    invariant(householdPlacesUsed(this.host.world, home, state, this.reservations(homeId)) + 1 <= home.capacity, 'No housing capacity in this household');
  }
  private chooseGuardians(read: LifeCycleReader, candidates: readonly string[], homeId: string): string[] {
    const own = [...candidates].filter(id => isEligibleGuardian(read, id, homeId)).sort();
    if (own.length) return own;
    const fallback = [...read.building(homeId)?.residents ?? []].filter(id => isEligibleGuardian(read, id, homeId)).sort();
    return fallback.slice(0, 1);
  }
  private personId(state: LifeCycleState): string {
    const world = this.host.world;
    for (;;) {
      const id = bornPersonId(state.nextPersonSequence++);
      invariant(Number.isSafeInteger(state.nextPersonSequence), 'Life-cycle person sequence exhausted');
      if (id !== world.player.id && !Object.hasOwn(world.citizens, id) && !Object.hasOwn(world.archives, id) && !Object.hasOwn(world.accounts, `citizen:${id}`) && !Object.hasOwn(world.buildings, id) && !Object.hasOwn(world.items, id) && !state.dependents[id]) return id;
    }
  }
  private log(type: string, message: string, entityIds: string[]): void {
    this.host.apply({ type: 'log.add', entry: { type, message, entityIds, important: true } });
  }
  private remember(actorId: string, id: string, summary: string): void {
    const citizen = this.host.citizen(actorId);
    if (!citizen.memories.some(m => m.id === id)) citizen.memories.push({ id, at: this.host.world.time, kind: 'biography', importance: .9, summary });
  }
  apply(command: LifeCycleCommand): void {
    const state = this.edit(), world = this.host.world, now = world.time, read = this.reader();
    switch (command.type) {
      case 'lifecycle.schedule-birth': {
        invariant(validName(command.name), 'Birth requires a name');
        invariant(Array.isArray(command.parentIds) && command.parentIds.length >= 1 && command.parentIds.length <= 2 && new Set(command.parentIds).size === command.parentIds.length, 'A birth names one or two distinct parents');
        const confirmed = command.eventId !== undefined;
        if (confirmed) {
          invariant(typeof command.eventId === 'string' && command.eventId.length > 0 && command.eventId.length <= MAX_BIRTH_EVENT_ID_LENGTH, 'Invalid birth event ID');
          invariant(!Object.values(state.births).some(b => b.sourceEventId === command.eventId), 'Birth event already applied');
          invariant(command.dueAt === now, 'A confirmed birth event applies at the current logical minute');
        } else invariant(Number.isSafeInteger(command.dueAt) && command.dueAt > now, 'A birth must be scheduled in the future');
        for (const id of command.parentIds) invariant(isEligibleGuardian(read, id, command.homeId), 'Birth parents must be living adult residents of the household');
        const busy = new Set(Object.values(state.births).filter(b => b.status === 'pending').flatMap(b => b.parentIds));
        invariant(command.parentIds.every(id => !busy.has(id)), 'A parent already has a pending birth');
        this.claimPlace(state, command.homeId);
        const sequence = state.nextBirthSequence++, id = birthId(sequence);
        state.births[id] = { id, sequence, parentIds: [...command.parentIds].sort(), homeId: command.homeId, name: command.name.trim(), scheduledAt: now, dueAt: command.dueAt, status: 'pending', ...(confirmed ? { sourceEventId: command.eventId } : {}) };
        state.stats.scheduledBirths++;
        this.log('lifecycle.birth-scheduled', `${command.name.trim()}: nascimento previsto; lugar reservado em ${this.host.building(command.homeId).name}.`, [...command.parentIds, command.homeId]);
        return;
      }
      case 'lifecycle.cancel-birth': {
        const old = state.births[command.birthId]; invariant(old?.status === 'pending', 'Only a pending birth can be cancelled');
        invariant(typeof command.cause === 'string' && command.cause.length > 0, 'Cancellation cause missing');
        state.births[old.id] = { ...old, status: 'cancelled', resolvedAt: now, cause: command.cause }; state.stats.cancelledBirths++;
        this.touchedHomes.add(old.homeId);
        this.log('lifecycle.birth-cancelled', `${old.name}: nascimento cancelado (${command.cause}); lugar libertado.`, [...old.parentIds, old.homeId]);
        return;
      }
      case 'lifecycle.birth': {
        const old = state.births[command.birthId]; invariant(old?.status === 'pending', 'Birth already resolved or unknown');
        invariant(old.dueAt <= now, 'A birth cannot happen before it is due');
        const guardians = this.chooseGuardians(read, old.parentIds, old.homeId);
        this.touchedHomes.add(old.homeId);
        if (!guardians.length) {
          // No adult can take responsibility: the outcome is explicit and counted, never a silent orphan.
          state.births[old.id] = { ...old, status: 'cancelled', resolvedAt: now, cause: 'No living co-resident adult could take responsibility' }; state.stats.cancelledBirths++;
          this.log('lifecycle.birth-cancelled', `${old.name}: sem adulto responsável no agregado; nascimento não ocorreu.`, [...old.parentIds, old.homeId]);
          return;
        }
        const childId = this.personId(state);
        state.dependents[childId] = { id: childId, name: old.name, bornAt: now, homeId: old.homeId, parentIds: [...old.parentIds], guardianIds: guardians, origin: 'birth', birthId: old.id, adultAt: now + ADULT_AGE_MINUTES, status: 'dependent' };
        state.births[old.id] = { ...old, status: 'born', resolvedAt: now, childId }; state.stats.births++;
        for (const id of [...new Set([...old.parentIds, ...guardians])].sort()) if (read.citizen(id)?.alive) this.remember(id, `${old.id}:${id}`, `Nasceu ${old.name} em ${this.host.building(old.homeId).name}.`);
        this.log('lifecycle.born', `${old.name} nasceu; responsáveis: ${guardians.join(', ')}.`, [childId, ...guardians, old.homeId]);
        return;
      }
      case 'lifecycle.seed-dependent': {
        invariant(validName(command.name), 'Dependent requires a name');
        invariant(Number.isSafeInteger(command.bornAt) && command.bornAt <= now && now < command.bornAt + ADULT_AGE_MINUTES, 'A scenario dependent must be a minor at seeding time');
        invariant(Array.isArray(command.parentIds) && command.parentIds.length <= 2 && new Set(command.parentIds).size === command.parentIds.length && command.parentIds.every(id => read.citizen(id)), 'Scenario parents must be existing citizens');
        const guardians = this.chooseGuardians(read, command.parentIds, command.homeId);
        invariant(guardians.length > 0, 'A scenario dependent needs a living co-resident adult');
        this.claimPlace(state, command.homeId);
        const id = this.personId(state);
        state.dependents[id] = { id, name: command.name.trim(), bornAt: command.bornAt, homeId: command.homeId, parentIds: [...command.parentIds].sort(), guardianIds: guardians, origin: 'scenario', adultAt: command.bornAt + ADULT_AGE_MINUTES, status: 'dependent' };
        state.stats.scenarioDependents++;
        this.log('lifecycle.dependent-seeded', `${command.name.trim()} (${ageYears(command.bornAt, now)} anos) vive em ${this.host.building(command.homeId).name}.`, [id, ...guardians, command.homeId]);
        return;
      }
      case 'lifecycle.adult': {
        const old = state.dependents[command.actorId]; invariant(old?.status === 'dependent', 'Adult transition already happened or unknown dependent');
        invariant(now >= old.adultAt && ageYears(old.bornAt, now) >= 18, 'The adult transition is not due yet');
        invariant(world.life?.version === 2 && world.life.development && world.society && world.autonomy, 'Adult transition requires the existing adult components');
        const home = this.host.building(old.homeId); this.touchedHomes.add(home.id);
        const id = old.id, ties = [...new Set([...old.guardianIds, ...old.parentIds])].filter(other => read.citizen(other)?.alive).sort();
        const relationships: Citizen['relationships'] = {};
        for (const other of ties) relationships[other] = { affinity: 60, trust: 70, lastInteraction: now };
        const citizen: Citizen = {
          id, origin: 'procedural', name: old.name, age: ageYears(old.bornAt, now),
          appearance: { skin: pick(`${id}:skin`, SKIN), hair: pick(`${id}:hair`, HAIR), shirt: pick(`${id}:shirt`, SHIRTS) },
          personality: { sociability: span(`${id}:sociability`, 10, 95), diligence: span(`${id}:diligence`, 20, 95), courage: span(`${id}:courage`, 10, 95), curiosity: span(`${id}:curiosity`, 10, 95) },
          traits: [pick(`${id}:trait`, ['patient', 'practical', 'reserved', 'outgoing', 'restless'])], skills: { work: 15, social: span(`${id}:social`, 15, 40) },
          preferences: [pick(`${id}:preference`, ['coast', 'forest', 'music', 'reading', 'gardening'])],
          needs: { hunger: 30, energy: 80, social: 70, safety: 95 }, health: 100, emotion: 'calm',
          goals: [{ id: `${id}:rest`, kind: 'rest', targetId: home.id, priority: 30 }, { id: `${id}:eat`, kind: 'eat', targetId: home.id, priority: 35 }, { id: `${id}:social`, kind: 'socialize', priority: 20 }],
          memories: [{ id: `${id}:adulthood`, at: now, kind: 'biography', importance: .9, summary: `Tornou-se adulto em ${home.name}${old.guardianIds.length ? `, depois de crescer ao cuidado de ${old.guardianIds.join(', ')}` : ''}.` }],
          knowledge: [home.id], homeId: home.id, occupation: 'independente', accountId: `citizen:${id}`, inventory: [], relationships,
          position: { ...home.position }, brain: 'simple', promotedUntil: 0,
          activity: { kind: 'idle', startedAt: now, until: now }, nextDecisionAt: now, lastUpdateAt: now, bornAt: old.bornAt, alive: true,
        };
        this.host.stageCitizen(citizen, { id: citizen.accountId, ownerId: id, balanceCents: 0 });
        const staged = this.host.citizen(id);
        for (const other of ties) { const c = this.host.citizen(other); c.relationships[id] = { ...relationships[other]! }; }
        home.residents = [...home.residents, id];
        this.adults.set(id, { citizen: staged, components: admissionComponents(world, staged) });
        state.dependents[id] = { ...old, guardianIds: [], status: 'adult', becameAdultAt: now, memberRevision: world.revision }; delete state.dependents[id]!.unattendedSince;
        state.stats.adultTransitions++;
        this.log('lifecycle.adult', `${old.name} fez 18 anos e é agora residente adulto de ${home.name}.`, [id, ...ties, home.id]);
        return;
      }
      case 'lifecycle.guardian-lost': {
        const actor = read.citizen(command.actorId);
        invariant(actor && !actor.alive, 'Guardianship is only lost through death in this phase');
        let affected = 0;
        for (const d of Object.values(state.dependents).sort((a, b) => a.id < b.id ? -1 : 1)) {
          if (d.status !== 'dependent' || !d.guardianIds.includes(command.actorId)) continue;
          affected++; state.stats.guardianLosses++;
          const remaining = d.guardianIds.filter(id => id !== command.actorId);
          const next: DependentRecord = { ...d, guardianIds: remaining.length ? remaining : this.chooseGuardians(read, [], d.homeId) };
          if (!remaining.length && next.guardianIds.length) { state.stats.guardianReassignments++; this.log('lifecycle.guardian-reassigned', `${d.name}: a responsabilidade passou para ${next.guardianIds[0]} no mesmo agregado.`, [d.id, ...next.guardianIds, d.homeId]); }
          if (!next.guardianIds.length) { next.unattendedSince = now; state.stats.unattended++; this.log('lifecycle.unattended', `${d.name}: sem adulto responsável no agregado.`, [d.id, d.homeId]); }
          state.dependents[d.id] = next;
          this.host.noteArchiveConsequence?.(command.actorId, `Dependente ${d.name} (${d.id}): ${next.guardianIds.length ? `ao cuidado de ${next.guardianIds.join(', ')}` : 'sem adulto responsável'}.`);
        }
        invariant(affected > 0, 'Citizen was not a guardian');
        return;
      }
    }
  }
  prepare(): void {
    if (!this.next) return;
    validateLifeCycleState(this.next, this.host.world, this.reader());
    for (const homeId of this.touchedHomes) {
      const home = this.host.building(homeId);
      invariant(householdPlacesUsed(this.host.world, home, this.next, this.reservations(homeId)) <= home.capacity, 'Life cycle exceeds housing capacity');
    }
  }
  commit(): void {
    const world = this.host.world;
    for (const [id, entry] of this.adults) {
      if (!entry.components) continue;
      const life = world.life!, c = entry.components;
      life.profiles[id] = c.profile; life.inventories[id] = {}; life.development!.actors[id] = c.development;
      world.society!.actors[id] = c.social; world.autonomy!.actors[id] = c.autonomy;
      for (const [region, actors] of Object.entries(c.reputations)) life.development!.reputations[region] = { ...life.development!.reputations[region], ...actors };
    }
    if (this.next) { markCommittedLifeCycle(this.next); world.lifeCycle = this.next; }
  }
}

export function lifeCycleResources(command: LifeCycleCommand): string[] {
  switch (command.type) {
    case 'lifecycle.schedule-birth': return ['lifecycle:state', `building:${command.homeId}:housing`, ...(Array.isArray(command.parentIds) ? command.parentIds : []).map(id => `citizen:${id}:lifecycle`)];
    case 'lifecycle.seed-dependent': return ['lifecycle:state', `building:${command.homeId}:housing`];
    case 'lifecycle.adult': case 'lifecycle.guardian-lost': return ['lifecycle:state', `citizen:${command.actorId}:*`];
    default: return ['lifecycle:state'];
  }
}
