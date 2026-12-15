import { isUrbanResident } from '../demography';
import type { Citizen, Player, WorldState } from '../model';
import { invariant } from '../validation';
import { getEffectivePersonality, getActorSkillLevel } from '../development/selectors';
import { isInTransit } from '../mobility';
import { isPlaceOpen, supersedesPlaceBelief } from './place';
import type { CharacterKnowledge, EncounterKind, FactClaim, FormalBond, PlaceBelief, SocialActor,SocialContact, SocialMemory, SocietyCommand, SocietyState, WorldFact } from './model';
import { jobFactId } from './model';
import { validateBond, validateClaim, validateSocialActor, validateWorldFact } from './validation';

interface Host { isUrbanResident?(id:string): boolean; isTravelling?(id: string): boolean; peekActor?(id: string): Player | Citizen | undefined; world: WorldState;actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen }
const clamp = (value: number, minimum = 0, maximum = 100) => Math.round(Math.max(minimum, Math.min(maximum, value)) * 100) / 100;
const sameClaim = (a: FactClaim, b: FactClaim) => JSON.stringify(a) === JSON.stringify(b);
const blankContact = (actorId: string): SocialContact => ({ actorId, familiarity: 0, affinity: 0, trust: 0, respect: 50, friendship: 0, rivalry: 0, emotionalCloseness: 0, lastInteraction: 0, history: [] });

/** Copy-on-write social transaction, sharing the world's resolver with other systems. */
export class SocietyDraft {
  private readonly actors = new Map<string, SocialActor>();
  private readonly facts = new Map<string, WorldFact>();
  private readonly bonds = new Map<string, FormalBond>();
  private readonly stats = new Map<keyof SocietyState['stats'], number>();
  private nextSequence?: number;
  private revision?: NonNullable<SocietyState['beliefRevision']>;
  constructor(private readonly host: Host) {}
  private get state(): SocietyState { invariant(this.host.world.society, 'Society is not initialized'); return this.host.world.society; }
  private getFact = (id: string): WorldFact | undefined => this.facts.get(id) ?? this.state.facts[id];
  private actor(id: string): SocialActor {
    this.host.actor(id);
    return this.record(id);
  }
  /** The social record alone: does not mark the physical citizen as changed. */
  private record(id: string): SocialActor {
    let actor = this.actors.get(id);
    if (!actor) { invariant(this.state.actors[id], 'Social actor not initialized'); actor = structuredClone(this.state.actors[id]!); this.actors.set(id, actor); }
    return actor;
  }
  private stat(key: keyof SocietyState['stats'], amount = 1): void {
    const value = (this.stats.get(key) ?? this.state.stats[key]) + amount;
    invariant(Number.isSafeInteger(value) && value >= 0, 'Social statistic overflow'); this.stats.set(key, value);
  }
  private addFact(fact: WorldFact): void {
    validateWorldFact(fact, this.host.world); invariant(!this.getFact(fact.id), 'World facts are immutable and unique');
    this.facts.set(fact.id, structuredClone(fact)); this.stat('facts');
  }
  private memory(actor: SocialActor, memory: SocialMemory): void {
    actor.memories.push(memory);
    const ordinary = actor.memories.filter(m => !m.protected && m.importance < 0.7);
    if (ordinary.length > 16) {
      const keep = new Set(ordinary.slice(-16).map(m => m.id));
      actor.memories = actor.memories.filter(m => m.protected || m.importance >= 0.7 || keep.has(m.id));
    }
  }
  private learn(actor: SocialActor, fact: WorldFact, knowledge: CharacterKnowledge): boolean {
    if (actor.knowledge[fact.id]) return false;
    invariant(Object.keys(actor.knowledge).length < this.state.settings.maxKnowledge, 'Knowledge capacity reached');
    actor.knowledge[fact.id] = knowledge;
    actor.beliefs[fact.id] = { factId: fact.id, claim: structuredClone(knowledge.receivedClaim), confidence: knowledge.certainty, source: structuredClone(knowledge.source), updatedAt: this.host.world.time };
    this.memory(actor, { id: `information:${actor.actorId}:${fact.id}`, at: this.host.world.time, kind: 'information', actorIds: knowledge.source.kind === 'person' && knowledge.source.id ? [knowledge.source.id] : [], factId: fact.id, importance: fact.importance, protected: fact.claim.type === 'job-requirement' });
    return true;
  }
  private revisionStats(): NonNullable<SocietyState['beliefRevision']> {
    invariant(this.state.beliefRevision, 'Belief revision is not enabled');
    return this.revision ??= { ...this.state.beliefRevision };
  }
  /** Stores evidence only when it outranks what this actor already holds. */
  private revise(actor: SocialActor, next: PlaceBelief): void {
    const held = actor.placeBeliefs ??= {}, current = held[next.placeId];
    if (!supersedesPlaceBelief(next, current)) return;
    if (!current && Object.keys(held).length >= this.state.settings.maxKnowledge) {
      // Bounded: forget the oldest event, unless the new evidence is older still.
      const oldest = Object.values(held).sort((a, b) => a.observedAt - b.observedAt || (a.placeId < b.placeId ? -1 : 1))[0]!;
      if (next.observedAt < oldest.observedAt) return;
      delete held[oldest.placeId];
    }
    held[next.placeId] = next;
    const stats = this.revisionStats();
    if (next.hops === 0) stats.observations++; else stats.reports++;
    if (current && current.open !== next.open) stats.corrections++;
  }
  /** Each participant passes on at most one belief that improves on the listener's. */
  private exchangePlaceBeliefs(a: SocialActor, b: SocialActor): void {
    const pick = (from: SocialActor, to: SocialActor): PlaceBelief | undefined => {
      const trust = to.contacts[from.actorId]?.trust ?? 0;
      let best: PlaceBelief | undefined;
      for (const held of Object.values(from.placeBeliefs ?? {})) {
        if (held.hops >= this.state.settings.maxRumorHops || held.witnessId === to.actorId) continue;
        const current = to.placeBeliefs?.[held.placeId];
        // Repeating an equally recent event adds nothing.
        if (current && current.observedAt === held.observedAt && current.open === held.open) continue;
        const report: PlaceBelief = { ...held, receivedAt: this.host.world.time, sourceId: from.actorId, hops: held.hops + 1,
          confidence: Math.round(held.confidence * (0.55 + (trust + 100) / 400) * 0.95 * 10000) / 10000 };
        if (!supersedesPlaceBelief(report, current)) continue;
        if (!best || report.observedAt > best.observedAt || report.observedAt === best.observedAt && report.placeId < best.placeId) best = report;
      }
      return best;
    };
    // Both sides are chosen before either listens, so nothing echoes back.
    const toB = pick(a, b), toA = pick(b, a);
    if (toB) this.revise(b, toB);
    if (toA) this.revise(a, toA);
  }
  apply(command: SocietyCommand): void {
    const { world } = this.host;
    switch (command.type) {
      case 'social.relationship': {
        invariant(command.a !== command.b && Number.isFinite(command.affinity) && Number.isFinite(command.trust), 'Invalid social relationship consequence');
        for (const [id, other] of [[command.a, command.b], [command.b, command.a]] as const) {
          const actor = this.actor(id), contact = actor.contacts[other] ?? blankContact(other);
          contact.affinity = clamp(contact.affinity + command.affinity, -100); contact.trust = clamp(contact.trust + command.trust, -100);
          contact.familiarity = clamp(contact.familiarity + 2); contact.lastInteraction = world.time;
          contact.friendship = clamp(contact.friendship + Math.max(-3, Math.min(3, command.affinity)));
          actor.contacts[other] = contact; actor.updates++;
        }
        break;
      }
      case 'social.advice': {
        invariant(getActorSkillLevel(world, command.mentorId, 'service') >= 2, 'Professional advice requires a genuinely qualified mentor');
        const learner = this.actor(command.learnerId), mentor = this.actor(command.mentorId), id = `training:${command.workplaceId}:service`;
        invariant(learner.knowledge[jobFactId(command.workplaceId)] && mentor.knowledge[jobFactId(command.workplaceId)], 'Professional advice requires legitimately acquired workplace information');
        let fact = this.getFact(id);
        if (!fact) {
          const physical = this.host.actor(command.mentorId);
          fact = { id, at: world.time, regionId: physical.position.regionId, entityIds: [command.mentorId, command.workplaceId], claim: { type: 'training-advice', workplaceId: command.workplaceId, skillId: 'service', method: 'paid-practice' }, origin: 'observation', importance: 0.8, disclosure: 'public', transmissions: 0 };
          this.addFact(fact);
        }
        this.learn(mentor, fact, { factId: id, learnedAt: world.time, source: { kind: 'witness', id: command.mentorId }, certainty: 1, receivedClaim: structuredClone(fact.claim), hops: 0, lastSharedDay: -1 });
        const info = mentor.knowledge[id]!;
        this.apply({ type: 'social.encounter', sequence: command.sequence, a: command.learnerId, b: command.mentorId, kind: 'career', reason: 'A qualified nearby mentor explained how actual paid service practice builds the required skill.', transmissions: learner.knowledge[id] ? [] : [{ from: command.mentorId, to: command.learnerId, factId: id, claim: structuredClone(info.receivedClaim), confidence: Math.min(.95, info.certainty), distorted: false }] });
        break;
      }
      case 'social.discover-job': {
        invariant(this.host.isUrbanResident?.(command.actorId) ?? isUrbanResident(world,command.actorId), 'Nonresident cannot inspect an urban posting');
        const physical = this.host.actor(command.actorId), workplace = world.buildings[command.workplaceId];
        invariant(workplace && workplace.kind !== 'home' && workplace.jobs > 0, 'Unknown job opportunity');
        const employed = world.life?.jobs[command.actorId]?.workplaceId === workplace.id;
        invariant(employed || physical.position.regionId === workplace.position.regionId && Math.hypot(physical.position.x - workplace.position.x, physical.position.y - workplace.position.y) <= 80, 'Job knowledge requires a workplace visit or existing employment');
        const actor = this.actor(command.actorId), id = jobFactId(workplace.id, command.roleId);
        const claim: FactClaim = { type: 'job-requirement', workplaceId: workplace.id, roleId: command.roleId, skillId: command.skillId, minimumLevel: command.minimumLevel };
        validateClaim(claim, world);
        let fact = this.getFact(id);
        if (fact) invariant(sameClaim(fact.claim, claim), 'Posted job requirements cannot silently change');
        else { fact = { id, at: world.time, regionId: workplace.position.regionId, entityIds: [workplace.id], claim, origin: 'institution', institutionId: workplace.id, importance: 0.8, disclosure: 'public', transmissions: 0 }; this.addFact(fact); }
        this.learn(actor, fact, { factId: id, learnedAt: world.time, source: { kind: 'institution', id: workplace.id }, certainty: 1, receivedClaim: structuredClone(claim), hops: 0, lastSharedDay: -1 });
        break;
      }
      case 'social.fact': {
        invariant(command.fact.at === world.time && command.fact.transmissions === 0, 'A new fact must describe the current logical instant');
        invariant(command.witnessIds.length > 0 && new Set(command.witnessIds).size === command.witnessIds.length, 'A fact requires distinct actual witnesses');
        this.addFact(command.fact);
        for (const id of command.witnessIds) {
          invariant(this.host.isUrbanResident?.(id) ?? isUrbanResident(world,id), 'Nonresident cannot witness an urban event');
          const physical = this.host.actor(id);
          invariant(physical.position.regionId === command.fact.regionId, 'Witness is outside the event region');
          const nearby = command.fact.entityIds.some(entityId => {
            const entity = entityId === world.player.id ? world.player : world.citizens[entityId] ?? world.buildings[entityId];
            return entity && entity.position.regionId === physical.position.regionId && Math.hypot(entity.position.x - physical.position.x, entity.position.y - physical.position.y) <= this.state.settings.interactionRadius;
          });
          invariant(nearby, 'Witness did not observe this event');
          this.learn(this.actor(id), command.fact, { factId: command.fact.id, learnedAt: world.time, source: { kind: 'witness', id }, certainty: 1, receivedClaim: structuredClone(command.fact.claim), hops: 0, lastSharedDay: -1 });
        }
        break;
      }
      case 'social.encounter': {
        const sequence = this.nextSequence ?? this.state.nextEncounterSequence;
        invariant(command.sequence === sequence && Number.isSafeInteger(sequence + 1), 'Stale or duplicated social encounter');
        const a = this.host.actor(command.a), b = this.host.actor(command.b);
        invariant(a.id !== b.id && a.age >= 18 && b.age >= 18, 'Encounters require two distinct adults');
        invariant(['conversation', 'career', 'help', 'conflict'].includes(command.kind), 'Unknown encounter kind');
        invariant(typeof command.reason === 'string' && command.reason.length > 0, 'Social decision reason missing');
        invariant(a.position.regionId === b.position.regionId && Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) <= this.state.settings.interactionRadius, 'Encounter participants are not together');
        for (const physical of [a, b]) {
          invariant(!world.life?.activeActions[physical.id], 'Participant is occupied by an object action');
          const citizen = world.citizens[physical.id];
          if (citizen) invariant((this.host.isUrbanResident?.(citizen.id) ?? isUrbanResident(world,citizen.id)) && !['walking', 'sleeping', 'sheltering'].includes(citizen.activity.kind), 'Participant is unavailable for conversation');
        }
        const actors = [this.actor(a.id), this.actor(b.id)], day = Math.floor(world.time / 1440);
        for (const actor of actors) {
          if (actor.encounterDay !== day) { actor.encounterDay = day; actor.encountersToday = 0; }
          invariant(actor.encountersToday < this.state.settings.maxEncountersPerDay, 'Daily social encounter limit reached');
          invariant(actor.updates === 0 || world.time - actor.lastEncounterAt >= this.state.settings.minimumEncounterInterval, 'Social encounter is on cooldown');
        }
        const newContact = !actors[0]!.contacts[b.id] || !actors[1]!.contacts[a.id];
        for (let i = 0; i < 2; i++) {
          const actor = actors[i]!, other = actors[1 - i]!;
          invariant(actor.contacts[other.actorId] || Object.keys(actor.contacts).length < this.state.settings.maxContacts, 'Contact capacity reached');
        }
        let fact: WorldFact | undefined;
        if (newContact && actors.every(actor => Object.keys(actor.knowledge).length < this.state.settings.maxKnowledge)) {
          fact = { id: `meeting:${sequence}`, at: world.time, regionId: a.position.regionId, entityIds: [a.id, b.id], claim: { type: 'encounter', a: a.id, b: b.id, kind: command.kind }, origin: 'observation', importance: command.kind === 'conflict' ? 0.65 : 0.35, disclosure: 'public', transmissions: 0 };
          this.addFact(fact);
          for (const actor of actors) this.learn(actor, fact, { factId: fact.id, learnedAt: world.time, source: { kind: 'witness', id: actor.actorId }, certainty: 1, receivedClaim: structuredClone(fact.claim), hops: 0, lastSharedDay: -1 });
        }
        for (let i = 0; i < 2; i++) this.updateContact(actors[i]!, actors[1 - i]!.actorId, command.kind, command.reason, fact?.id);
        invariant(Array.isArray(command.transmissions) && command.transmissions.length <= 1, 'An encounter may transmit at most one fact');
        for (const transmission of command.transmissions) {
          invariant([a.id, b.id].includes(transmission.from) && [a.id, b.id].includes(transmission.to) && transmission.from !== transmission.to, 'Invalid encounter transmission participants');
          const from = this.actor(transmission.from), to = this.actor(transmission.to), info = from.knowledge[transmission.factId], truth = this.getFact(transmission.factId);
          invariant(info && truth && truth.disclosure === 'public', 'The source does not possess shareable information');
          invariant(!to.knowledge[truth.id], 'Information was already received');
          invariant(info.hops < this.state.settings.maxRumorHops && info.lastSharedDay !== day && truth.transmissions < this.state.settings.maxFactTransmissions, 'Rumor transmission limit reached');
          validateClaim(transmission.claim, world); invariant(Number.isFinite(transmission.confidence) && transmission.confidence >= 0 && transmission.confidence <= info.certainty, 'Rumor confidence cannot exceed source certainty');
          invariant(transmission.distorted || sameClaim(transmission.claim, info.receivedClaim), 'An unmarked transmission changed the source information');
          if (this.learn(to, truth, { factId: truth.id, learnedAt: world.time, source: { kind: 'person', id: from.actorId }, certainty: transmission.confidence, receivedClaim: structuredClone(transmission.claim), hops: info.hops + 1, lastSharedDay: -1 })) {
            info.lastSharedDay = day;
            this.facts.set(truth.id, { ...structuredClone(truth), transmissions: truth.transmissions + 1 });
            this.stat('transmissions'); if (transmission.distorted) this.stat('distortedTransmissions');
          }
        }
        if (this.state.beliefRevision) this.exchangePlaceBeliefs(actors[0]!, actors[1]!);
        this.nextSequence = sequence + 1; this.stat('encounters'); if (command.kind === 'conflict') this.stat('conflicts');
        break;
      }
      case 'social.observe-place': {
        this.revisionStats();
        const place = world.buildings[command.placeId];
        invariant(place && world.life?.markets[command.placeId], 'Unknown observable place');
        invariant(Array.isArray(command.witnessIds) && command.witnessIds.length > 0 && command.witnessIds.length <= 64 && new Set(command.witnessIds).size === command.witnessIds.length, 'An observation requires 1 to 64 distinct witnesses');
        const open = isPlaceOpen(world, place.id);
        for (const id of command.witnessIds) {
          invariant(this.host.isUrbanResident?.(id) ?? isUrbanResident(world, id), 'Nonresident cannot observe an urban place');
          // Read-only: looking at a shop must not wake workplace or citizen listeners.
          const physical = this.host.peekActor?.(id) ?? this.host.actor(id), citizen = world.citizens[id] ? physical as Citizen : undefined;
          invariant(!citizen || citizen.alive, 'A witness must be alive');
          invariant(physical.position.regionId === place.position.regionId && Math.hypot(physical.position.x - place.position.x, physical.position.y - place.position.y) <= this.state.settings.interactionRadius, 'Witness cannot see this place');
          invariant(!world.life.activeActions[id] && !(this.host.isTravelling?.(id) ?? isInTransit(world, id))
            && !(citizen && citizen.activity.kind === 'sleeping' && citizen.activity.until > world.time), 'Witness is not able to observe');
          this.revise(this.record(id), { placeId: place.id, open, observedAt: world.time, receivedAt: world.time, witnessId: id, sourceId: id, hops: 0, confidence: 1 });
        }
        break;
      }
      case 'social.bond': {
        const bond = command.bond; validateBond(bond, world); invariant(bond.establishedAt === world.time, 'A new bond must use the logical clock');
        this.host.actor(bond.a); this.host.actor(bond.b);
        invariant(!this.state.bonds[bond.id] && !this.bonds.has(bond.id), 'Formal bond already exists');
        if (bond.kind === 'marriage') invariant(command.consentIds.includes(bond.a) && command.consentIds.includes(bond.b), 'Marriage requires explicit consent by both adults');
        const existing = [...Object.values(this.state.bonds), ...this.bonds.values()];
        for (const other of existing) {
          invariant(!([other.a, other.b].includes(bond.a) && [other.a, other.b].includes(bond.b)), 'Pair already has a formal bond');
          if (bond.kind === 'marriage' && other.kind === 'marriage') invariant(![other.a, other.b].some(id => id === bond.a || id === bond.b), 'An adult already has a spouse');
        }
        this.bonds.set(bond.id, structuredClone(bond));
        for (const id of [bond.a, bond.b]) this.memory(this.actor(id), { id: `bond:${bond.id}:${id}`, at: world.time, kind: 'bond', actorIds: [bond.a, bond.b], importance: 1, protected: true });
        break;
      }
    }
  }
  private updateContact(actor: SocialActor, otherId: string, kind: EncounterKind, reason: string, factId?: string): void {
    const world = this.host.world, contact = actor.contacts[otherId] ?? blankContact(otherId);
    const personality = getEffectivePersonality(world, actor.actorId), base = kind === 'conflict' ? -6 : kind === 'help' ? 4 : kind === 'career' ? 3 : 2;
    const affinityDelta = Math.round(base * (0.75 + personality.sociability / 200) * 100) / 100;
    const trustDelta = Math.round((kind === 'conflict' ? -7 : kind === 'conversation' ? 1 : 3) * (0.75 + personality.diligence / 200) * 100) / 100;
    contact.familiarity = clamp(contact.familiarity + 4); contact.affinity = clamp(contact.affinity + affinityDelta, -100); contact.trust = clamp(contact.trust + trustDelta, -100);
    contact.respect = clamp(contact.respect + (kind === 'conflict' ? -2 : 1)); contact.friendship = clamp(contact.friendship + (base > 0 ? base / 2 : base));
    contact.rivalry = clamp(contact.rivalry + (kind === 'conflict' ? 5 : -1)); contact.emotionalCloseness = clamp(contact.emotionalCloseness + (kind === 'conflict' ? -3 : 1)); contact.lastInteraction = world.time;
    const history = [...contact.history, { at: world.time, kind, ...(factId ? { factId } : {}), affinityDelta, trustDelta }];
    // Keep the latest consequential interaction of each kind alongside recent ordinary contact.
    const retained = new Set<number>();
    for (const important of ['career', 'help', 'conflict']) {
      for (let index = history.length - 1; index >= 0; index--) if (history[index]!.kind === important) { retained.add(index); break; }
    }
    for (let index = history.length - 1; index >= 0 && retained.size < 8; index--) retained.add(index);
    contact.history = history.filter((_, index) => retained.has(index));
    actor.contacts[otherId] = contact; actor.lastEncounterAt = world.time; actor.encountersToday++; actor.updates++;
    actor.lastDecision = { at: world.time, targetId: otherId, kind, reason };
    if (kind === 'conflict') this.memory(actor, { id: `conflict:${this.nextSequence ?? this.state.nextEncounterSequence}:${actor.actorId}`, at: world.time, kind: 'conflict', actorIds: [otherId], ...(factId ? { factId } : {}), importance: 0.6, protected: false });
  }
  prepare(): void { for (const actor of this.actors.values()) validateSocialActor(actor, this.host.world, this.getFact); }
  commit(): void {
    if (!this.host.world.society) return;
    const state = this.state;
    for (const [id, actor] of this.actors) state.actors[id] = actor;
    for (const [id, fact] of this.facts) state.facts[id] = fact;
    for (const [id, bond] of this.bonds) state.bonds[id] = bond;
    for (const [key, value] of this.stats) state.stats[key] = value;
    if (this.nextSequence !== undefined) state.nextEncounterSequence = this.nextSequence;
    if (this.revision) state.beliefRevision = this.revision;
  }
}
export function societyResources(command: SocietyCommand): string[] {
  switch (command.type) {
    case 'social.relationship': return [`social:actor:${command.a}`, `social:actor:${command.b}`];
    case 'social.advice': return ['social:sequence', `social:actor:${command.learnerId}`, `social:actor:${command.mentorId}`, `social:fact:training:${command.workplaceId}:service`];
    case 'social.encounter': return ['social:sequence', `social:actor:${command.a}`, `social:actor:${command.b}`];
    case 'social.discover-job': return [`social:actor:${command.actorId}`, `social:fact:${jobFactId(command.workplaceId, command.roleId)}`];
    case 'social.fact': return [`social:fact:${command.fact.id}`, ...command.witnessIds.map(id => `social:actor:${id}`)];
    case 'social.observe-place': return command.witnessIds.map(id => `social:actor:${id}`);
    case 'social.bond': return [`social:bond:${command.bond.id}`, `social:actor:${command.bond.a}`, `social:actor:${command.bond.b}`];
  }
}
