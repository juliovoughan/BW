import type { WorldState } from '../model';
import { knownActor, lifeId, integer } from '../life-validation';
import { invariant, range, tick } from '../validation';
import type { CharacterBelief, CharacterKnowledge, FactClaim, FormalBond, SocialActor, SocialContact, SocietyState, WorldFact } from './model';

const encounterKinds = ['conversation', 'career', 'help', 'conflict'];
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be a record`);
  for (const id of Object.keys(value)) lifeId(id, `${label} key`);
}
function past(value: number, world: WorldState, label: string): void { tick(value, label); invariant(value <= world.time, `${label} is in the future`); }
export function validateClaim(claim: FactClaim, world: WorldState): void {
  invariant(claim && typeof claim === 'object', 'Social claim missing');
  switch (claim.type) {
    case 'training-advice': invariant(world.buildings[claim.workplaceId]?.jobs! > 0 && claim.skillId === 'service' && claim.method === 'paid-practice', 'Invalid professional training advice'); break;
    case 'job-requirement':
      invariant(world.buildings[claim.workplaceId]?.jobs! > 0 && world.buildings[claim.workplaceId]?.kind !== 'home', 'Unknown job workplace');
      lifeId(claim.roleId, 'job role'); lifeId(claim.skillId, 'job skill'); integer(claim.minimumLevel, 'minimum skill level'); invariant(claim.minimumLevel <= 10, 'Invalid minimum skill level'); break;
    case 'encounter': knownActor(world, claim.a); knownActor(world, claim.b); invariant(claim.a !== claim.b && encounterKinds.includes(claim.kind), 'Invalid encounter claim'); break;
    case 'incident': knownActor(world, claim.subjectId); lifeId(claim.label, 'incident label'); break;
    default: throw new Error('Unknown social claim type');
  }
}
export function validateWorldFact(fact: WorldFact, world: WorldState): void {
  invariant(fact && typeof fact === 'object', 'Social fact missing'); lifeId(fact.id, 'fact'); past(fact.at, world, 'fact.at');
  invariant(Object.hasOwn(world.regions, fact.regionId), 'Unknown fact region'); validateClaim(fact.claim, world);
  invariant(Array.isArray(fact.entityIds) && fact.entityIds.length > 0 && new Set(fact.entityIds).size === fact.entityIds.length, 'Invalid fact entities');
  for (const id of fact.entityIds) invariant(id === world.player.id || Object.hasOwn(world.citizens, id) || Object.hasOwn(world.buildings, id), `Unknown fact entity ${id}`);
  invariant(['observation', 'institution'].includes(fact.origin), 'Invalid fact origin');
  if (fact.origin === 'institution') invariant(fact.institutionId && world.buildings[fact.institutionId]?.position.regionId === fact.regionId, 'Invalid fact institution');
  range(fact.importance, 0, 1, 'fact importance'); invariant(['public', 'private', 'secret'].includes(fact.disclosure), 'Invalid fact disclosure'); integer(fact.transmissions, 'fact transmissions');
}
export function validateContact(contact: SocialContact, world: WorldState): void {
  knownActor(world, contact.actorId); past(contact.lastInteraction, world, 'contact interaction');
  for (const field of ['affinity', 'trust'] as const) range(contact[field], -100, 100, `contact ${field}`);
  for (const field of ['familiarity', 'respect', 'friendship', 'rivalry', 'emotionalCloseness'] as const) range(contact[field], 0, 100, `contact ${field}`);
  invariant(Array.isArray(contact.history) && contact.history.length <= 8, 'Contact history must be bounded');
  for (const entry of contact.history) { past(entry.at, world, 'social history'); invariant(encounterKinds.includes(entry.kind), 'Invalid social history kind'); range(entry.affinityDelta, -100, 100, 'history affinity'); range(entry.trustDelta, -100, 100, 'history trust'); }
}
function source(value: CharacterKnowledge['source'], world: WorldState): void {
  invariant(value && ['witness', 'institution', 'person', 'legacy'].includes(value.kind), 'Invalid information source');
  if (value.kind === 'person') { invariant(value.id, 'Person source missing'); knownActor(world, value.id); }
  if (value.kind === 'institution') invariant(value.id && Object.hasOwn(world.buildings, value.id), 'Institution source missing');
}
export function validateKnowledge(value: CharacterKnowledge, world: WorldState, getFact: (id: string) => WorldFact | undefined): void {
  invariant(value && getFact(value.factId), 'Knowledge refers to an unknown fact'); past(value.learnedAt, world, 'knowledge learnedAt'); source(value.source, world);
  range(value.certainty, 0, 1, 'knowledge certainty'); validateClaim(value.receivedClaim, world); integer(value.hops, 'information hops');
  invariant(Number.isSafeInteger(value.lastSharedDay) && value.lastSharedDay >= -1 && value.lastSharedDay <= Math.floor(world.time / 1440), 'Invalid information share day');
}
export function validateBelief(value: CharacterBelief, world: WorldState, getFact: (id: string) => WorldFact | undefined): void {
  invariant(value && getFact(value.factId), 'Belief refers to an unknown fact'); validateClaim(value.claim, world); source(value.source, world); range(value.confidence, 0, 1, 'belief confidence'); past(value.updatedAt, world, 'belief updatedAt');
}
export function validateSocialActor(actor: SocialActor, world: WorldState, getFact: (id: string) => WorldFact | undefined): void {
  knownActor(world, actor.actorId); record(actor.contacts, 'contacts'); record(actor.knowledge, 'knowledge'); record(actor.beliefs, 'beliefs');
  for (const [id, contact] of Object.entries(actor.contacts)) { invariant(id === contact.actorId && id !== actor.actorId, 'Invalid contact key'); validateContact(contact, world); }
  for (const [id, value] of Object.entries(actor.knowledge)) { invariant(id === value.factId, 'Knowledge key mismatch'); validateKnowledge(value, world, getFact); }
  for (const [id, value] of Object.entries(actor.beliefs)) { invariant(id === value.factId && Object.hasOwn(actor.knowledge, id), 'Belief lacks received information'); validateBelief(value, world, getFact); }
  validatePlaceBeliefs(actor, world);
  invariant(Array.isArray(actor.memories), 'Social memories missing'); const memoryIds = new Set<string>();
  for (const memory of actor.memories) {
    lifeId(memory.id, 'social memory'); invariant(!memoryIds.has(memory.id), 'Duplicate social memory'); memoryIds.add(memory.id); past(memory.at, world, 'memory.at');
    invariant(['meeting', 'information', 'conflict', 'bond'].includes(memory.kind) && typeof memory.protected === 'boolean', 'Invalid social memory'); range(memory.importance, 0, 1, 'social memory importance');
    invariant(Array.isArray(memory.actorIds), 'Memory actors missing'); for (const id of memory.actorIds) knownActor(world, id);
    if (memory.factId !== undefined) invariant(getFact(memory.factId), 'Memory fact missing');
  }
  invariant(Number.isSafeInteger(actor.encounterDay) && actor.encounterDay >= -1 && actor.encounterDay <= Math.floor(world.time / 1440), 'Invalid encounter day'); integer(actor.encountersToday, 'daily encounters'); integer(actor.updates, 'social updates'); past(actor.lastEncounterAt, world, 'last encounter');
  if (actor.lastDecision) { past(actor.lastDecision.at, world, 'social decision'); knownActor(world, actor.lastDecision.targetId); invariant(encounterKinds.includes(actor.lastDecision.kind), 'Unknown social decision'); lifeId(actor.lastDecision.reason, 'social decision reason'); }
}
function validatePlaceBeliefs(actor: SocialActor, world: WorldState): void {
  if (actor.placeBeliefs === undefined) return;
  const state = world.society!; invariant(state.beliefRevision, 'Place beliefs require belief revision');
  record(actor.placeBeliefs, 'place beliefs'); invariant(Object.keys(actor.placeBeliefs).length <= state.settings.maxKnowledge, 'Place belief capacity exceeded');
  for (const [id, value] of Object.entries(actor.placeBeliefs)) {
    invariant(id === value.placeId && world.life?.markets[id] && Object.hasOwn(world.buildings, id), 'Belief about an unknown place');
    invariant(typeof value.open === 'boolean', 'Invalid place status');
    past(value.observedAt, world, 'place observedAt'); past(value.receivedAt, world, 'place receivedAt'); invariant(value.observedAt <= value.receivedAt, 'Belief delivered before it was observed');
    knownActor(world, value.witnessId); knownActor(world, value.sourceId); range(value.confidence, 0, 1, 'place confidence');
    integer(value.hops, 'place hops'); invariant(value.hops <= state.settings.maxRumorHops, 'Place report exceeds rumor bounds');
    const own = value.witnessId === actor.actorId;
    invariant(value.hops === 0 ? own && value.sourceId === actor.actorId && value.observedAt === value.receivedAt && value.confidence === 1
      : !own && value.sourceId !== actor.actorId && (value.hops > 1 || value.sourceId === value.witnessId), 'Invalid place belief provenance');
  }
}
export function validateBond(bond: FormalBond, world: WorldState): void {
  lifeId(bond.id, 'bond'); knownActor(world, bond.a); knownActor(world, bond.b); invariant(bond.a !== bond.b, 'A bond needs two distinct adults');
  invariant(['siblings', 'marriage'].includes(bond.kind), 'Invalid formal bond'); past(bond.establishedAt, world, 'bond establishedAt');
}
export function validateSocietySettings(state: SocietyState): void {
  const settings = state.settings; invariant(settings && typeof settings === 'object', 'Society settings missing');
  for (const key of ['interactionRadius', 'intervalMinutes', 'minimumEncounterInterval', 'maxEncountersPerDay', 'maxContacts', 'maxKnowledge', 'maxRumorHops', 'maxFactTransmissions'] as const) integer(settings[key], `society ${key}`, 1);
  invariant(settings.interactionRadius <= 200 && settings.maxEncountersPerDay <= 12 && settings.maxContacts <= 256 && settings.maxKnowledge <= 256 && settings.maxRumorHops <= 8, 'Society settings exceed bounded processing limits'); range(settings.distortionChance, 0, 1, 'rumor distortion chance');
}
export function assertSocietyIntegrity(world: WorldState): void {
  const state = world.society; if (!state) return;
  if (state.beliefRevision !== undefined) {
    invariant(state.beliefRevision?.version === 1, 'Unsupported belief revision version');
    for (const key of ['observations', 'reports', 'corrections'] as const) integer(state.beliefRevision[key], `belief revision ${key}`);
  }
  invariant(state.version === 1, 'Unsupported society version'); past(state.initializedAt, world, 'society initializedAt'); validateSocietySettings(state);
  record(state.actors, 'social actors'); record(state.facts, 'world facts'); record(state.bonds, 'formal bonds');
  for (const id of [world.player.id, ...Object.keys(world.citizens)]) invariant(Object.hasOwn(state.actors, id), `Social actor missing ${id}`);
  const getFact = (id: string) => state.facts[id];
  for (const [id, fact] of Object.entries(state.facts)) { invariant(id === fact.id, 'Fact key mismatch'); validateWorldFact(fact, world); }
  for (const [id, actor] of Object.entries(state.actors)) {
    invariant(id === actor.actorId, 'Social actor key mismatch'); validateSocialActor(actor, world, getFact);
    for (const info of Object.values(actor.knowledge)) {
      invariant(info.learnedAt >= state.facts[info.factId]!.at && info.hops <= state.settings.maxRumorHops, 'Information predates its source or exceeds rumor bounds');
      if (info.source.kind === 'person') {
        const sourceInfo = state.actors[info.source.id!]?.knowledge[info.factId];
        invariant(info.source.id !== id && sourceInfo && sourceInfo.learnedAt <= info.learnedAt && info.hops === sourceInfo.hops + 1, 'Knowledge transmission lacks a causal source');
      } else if (info.source.kind === 'witness') invariant(info.source.id === id && info.hops === 0, 'Witness knowledge has an invalid origin');
      else if (info.source.kind === 'institution') invariant(state.facts[info.factId]!.institutionId === info.source.id && info.hops === 0, 'Institutional knowledge has an invalid origin');
    }
  }
  const spouses = new Set<string>(); const pairs = new Set<string>();
  for (const [id, bond] of Object.entries(state.bonds)) {
    invariant(id === bond.id, 'Bond key mismatch'); validateBond(bond, world); const pair = [bond.a, bond.b].sort().join('|');
    invariant(!pairs.has(pair), 'Conflicting formal bonds'); pairs.add(pair);
    if (bond.kind === 'marriage') { invariant(!spouses.has(bond.a) && !spouses.has(bond.b), 'Contradictory simultaneous marriages'); spouses.add(bond.a); spouses.add(bond.b); }
  }
  integer(state.nextEncounterSequence, 'next encounter sequence', 1); record(state.stats, 'social statistics');
  for (const key of ['encounters', 'conflicts', 'transmissions', 'distortedTransmissions', 'facts'] as const) integer(state.stats[key], `social stats ${key}`);
  invariant(state.nextEncounterSequence === state.stats.encounters + 1, 'Social encounter sequence mismatch'); invariant(state.stats.facts === Object.keys(state.facts).length, 'Social fact count mismatch');
}
