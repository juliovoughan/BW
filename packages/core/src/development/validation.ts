import type { ActorDevelopment, DevelopmentEvidence, DevelopmentState, PersonalityState, SkillState, SocialState } from '../development-model';
import type { WorldState } from '../model';
import { invariant, range, tick } from '../validation';
import { integer, knownActor, lifeId } from '../life-validation';
import { developmentCatalog, personalityDefinition, skillDefinition, socialDefinition } from './catalog';
import { hasEvidenceReceipt, receiptCount, validateReceiptArchive } from '../compaction/receipts';

const sources = ['scenario', 'creation', 'challenge', 'gameplay'];
const kinds = ['practice', 'personality.support', 'personality.contradict', 'social.support', 'social.contradict'];
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be a record`);
  for (const id of Object.keys(value)) lifeId(id, `${label} key`);
}
function day(value: unknown, label: string): void { invariant(Number.isSafeInteger(value) && (value as number) >= -1, `${label} must be an integer day or -1`); }
function source(value: unknown): void { invariant(sources.includes(value as string), 'Invalid development source'); }

export function validatePersonality(value: PersonalityState, world: WorldState): void {
  invariant(value && personalityDefinition(value.id), `Unknown personality ${value?.id}`);
  invariant(typeof value.active === 'boolean', 'Personality active state missing'); integer(value.intensity, 'personality intensity'); range(value.intensity, 0, 100, 'personality intensity');
  source(value.source); tick(value.acquiredAt, 'personality acquiredAt'); invariant(value.acquiredAt <= world.time, 'Personality acquired in future');
  integer(value.supportDays, 'personality support days'); integer(value.contradictionDays, 'personality contradiction days');
  day(value.lastSupportDay, 'personality support day'); day(value.lastContradictionDay, 'personality contradiction day');
  invariant(value.lastSupportDay <= Math.floor(world.time / 1440) && value.lastContradictionDay <= Math.floor(world.time / 1440), 'Personality evidence in future');
}
export function validateSkill(value: SkillState, world: WorldState): void {
  invariant(value && skillDefinition(value.id), `Unknown skill ${value?.id}`); integer(value.xp, 'skill XP');
  const rules = developmentCatalog.skillRules;
  invariant(value.xp <= rules.acquisitionXp + rules.levelFactor * (rules.maxLevel - 1) ** 2, 'Skill XP exceeds maximum');
  tick(value.lastPracticedAt, 'skill practice clock'); tick(value.lastSettledAt, 'skill settlement clock');
  invariant(value.lastPracticedAt <= world.time && value.lastSettledAt <= world.time && value.lastSettledAt >= value.lastPracticedAt, 'Invalid skill clock');
  if (value.learnedAt !== undefined) { tick(value.learnedAt, 'skill learnedAt'); invariant(value.learnedAt <= value.lastPracticedAt && value.xp >= rules.acquisitionXp, 'Learned skill identity/clock is invalid'); }
  else invariant(value.xp < rules.acquisitionXp, 'Acquired skill requires learnedAt');
}
export function validateActorDevelopment(value: ActorDevelopment, world: WorldState): void {
  invariant(value && typeof value === 'object', 'Actor development missing'); knownActor(world, value.actorId);
  record(value.personality, 'personality'); record(value.skills, 'skills');
  let free = 0;
  for (const [id, trait] of Object.entries(value.personality)) { invariant(id === trait.id, 'Personality key mismatch'); validatePersonality(trait, world); if (trait.source === 'creation') free++; }
  invariant(free <= 1, 'Only one free creation personality is allowed');
  for (const [id, skill] of Object.entries(value.skills)) { invariant(id === skill.id, 'Skill key mismatch'); validateSkill(skill, world); }
  invariant(Array.isArray(value.backgrounds) && new Set(value.backgrounds).size === value.backgrounds.length, 'Invalid duplicate backgrounds');
  for (const id of value.backgrounds) invariant(developmentCatalog.backgrounds.includes(id), `Unknown background ${id}`);
  if (value.backgroundOrigins !== undefined) {
    record(value.backgroundOrigins, 'background origins');
    for (const [id, origin] of Object.entries(value.backgroundOrigins)) {
      invariant(value.backgrounds.includes(id) && origin.id === id, 'Background provenance mismatch'); source(origin.source); tick(origin.acquiredAt, 'background acquiredAt'); invariant(origin.acquiredAt <= world.time, 'Background acquired in future');
    }
  }
  invariant(Array.isArray(value.milestones), 'Milestones missing'); const milestones = new Set<string>();
  for (const milestone of value.milestones) { invariant(milestone && developmentCatalog.milestones.includes(milestone.id) && !milestones.has(milestone.id), 'Invalid duplicate milestone'); milestones.add(milestone.id); source(milestone.source); tick(milestone.at, 'milestone time'); invariant(milestone.at <= world.time, 'Milestone in future'); }
  invariant(Array.isArray(value.legacyTraits), 'Legacy traits missing');
  for (const trait of value.legacyTraits) { lifeId(trait.id, 'legacy trait'); source(trait.source); tick(trait.acquiredAt, 'legacy trait time'); invariant(trait.acquiredAt <= world.time, 'Legacy trait in future'); }
  if (value.legacySkills !== undefined) { record(value.legacySkills, 'legacy skills'); for (const score of Object.values(value.legacySkills)) range(score, 0, 100, 'legacy skill score'); }
}
export function validateSocialState(value: SocialState, world: WorldState): void {
  invariant(value && socialDefinition(value.id), `Unknown social trait ${value?.id}`); invariant(typeof value.active === 'boolean', 'Social active state missing'); source(value.source);
  integer(value.supportDays, 'social support days'); integer(value.recoveryDays, 'social recovery days'); day(value.lastSupportDay, 'social support day');
  invariant(value.lastSupportDay <= Math.floor(world.time / 1440), 'Social support in future');
  for (const key of ['acquiredAt', 'lostAt', 'lastContradictionAt'] as const) if (value[key] !== undefined) { tick(value[key], `social ${key}`); invariant(value[key]! <= world.time, 'Social state in future'); }
  invariant(!value.active || value.acquiredAt !== undefined, 'Active reputation requires acquisition time');
}
export function validateEvidence(value: DevelopmentEvidence, world: WorldState, recording = false): void {
  invariant(value && typeof value === 'object', 'Development evidence missing'); lifeId(value.id, 'evidence'); knownActor(world, value.actorId, recording);
  invariant(kinds.includes(value.kind), 'Unknown evidence kind'); tick(value.at, 'evidence time'); invariant(recording ? value.at === world.time : value.at <= world.time, 'Invalid evidence time');
  if (value.cause !== undefined) invariant(['voluntary', 'weather', 'movement', 'system'].includes(value.cause), 'Unknown interruption cause');
  if (value.kind === 'practice') { invariant(skillDefinition(value.targetId), 'Unknown practiced skill'); integer(value.minutes, 'practice minutes', 1); invariant(value.minutes! <= 525600, 'Practice duration too large'); }
  else if (value.kind.startsWith('personality.')) invariant(personalityDefinition(value.targetId), 'Unknown personality evidence');
  else {
    invariant(socialDefinition(value.targetId), 'Unknown social evidence');
    invariant(typeof value.communityId === 'string' && Object.hasOwn(world.regions, value.communityId), 'Social evidence requires a known community');
    const actor = value.actorId === world.player.id ? world.player : world.citizens[value.actorId]!;
    if (recording) invariant(actor.position.regionId === value.communityId, 'Social evidence must be local');
    invariant(value.institutionId !== undefined || (Array.isArray(value.witnessIds) && value.witnessIds.length > 0), 'Social evidence requires a counterpart or witness');
    if (value.institutionId !== undefined) invariant(world.buildings[value.institutionId]?.position.regionId === value.communityId && world.buildings[value.institutionId]?.kind !== 'home', 'Invalid institutional evidence');
    if (value.witnessIds !== undefined) {
      invariant(Array.isArray(value.witnessIds) && new Set(value.witnessIds).size === value.witnessIds.length, 'Invalid witnesses');
      for (const id of value.witnessIds) {
        knownActor(world, id, recording); invariant(id !== value.actorId, 'An actor cannot witness itself');
        const witness = id === world.player.id ? world.player : world.citizens[id]!;
        if (recording) invariant(witness.position.regionId === value.communityId && Math.hypot(witness.position.x - actor.position.x, witness.position.y - actor.position.y) <= 100, 'Witness is not nearby');
      }
    }
  }
}
export function assertDevelopmentIntegrity(world: WorldState): void {
  const development = world.life?.development;
  if (world.life?.version !== 2) { invariant(development === undefined, 'Development requires life version 2'); return; }
  invariant(development && (development.version === 1 || development.version === 2), 'Unsupported/missing development version');
  record(development.actors, 'development actors'); record(development.reputations, 'community reputations'); record(development.receipts, 'evidence receipts'); record(development.stats, 'development stats');
  validateReceiptArchive(development);
  for (const [id, actor] of Object.entries(development.actors)) { invariant(id === actor.actorId, 'Development actor key mismatch'); validateActorDevelopment(actor, world); }
  invariant(Object.hasOwn(development.actors, world.player.id), 'Player development missing');
  for (const id of Object.keys(world.citizens)) invariant(Object.hasOwn(development.actors, id), `Citizen development missing ${id}`);
  for (const [community, actors] of Object.entries(development.reputations)) {
    invariant(Object.hasOwn(world.regions, community), 'Unknown reputation community'); record(actors, 'community actors');
    for (const [actor, states] of Object.entries(actors)) { knownActor(world, actor); record(states, 'social traits'); for (const [id, state] of Object.entries(states)) { invariant(id === state.id, 'Social key mismatch'); validateSocialState(state, world); } }
  }
  integer(development.nextSequence, 'next evidence sequence', 1); integer(development.processedSequence, 'processed sequence'); invariant(development.processedSequence < development.nextSequence, 'Evidence cursor beyond recorded sequence');
  invariant(Array.isArray(development.pending), 'Pending evidence missing'); let previous = development.processedSequence, previousAt = -1; const ids = new Set<string>();
  for (const evidence of development.pending) {
    validateEvidence(evidence, world); integer(evidence.sequence, 'evidence sequence', 1);
    invariant(evidence.sequence > previous && evidence.sequence < development.nextSequence, 'Invalid evidence ordering'); previous = evidence.sequence;
    invariant(evidence.at >= previousAt, 'Evidence timestamps cannot regress'); previousAt = evidence.at;
    invariant(!ids.has(evidence.id) && hasEvidenceReceipt(development, evidence.id), 'Duplicate/unreceipted evidence'); ids.add(evidence.id);
  }
  for (const receipt of Object.values(development.receipts)) invariant(receipt === true, 'Invalid evidence receipt');
  for (const key of ['evidenceRecorded', 'evidenceProcessed', 'personalityChanges', 'skillChanges', 'reputationChanges'] as const) integer(development.stats[key], `development statistic ${key}`);
  invariant(development.stats.evidenceRecorded === receiptCount(development) && development.stats.evidenceRecorded === development.nextSequence - 1, 'Evidence receipts/count mismatch');
  invariant(development.stats.evidenceProcessed + development.pending.length === development.stats.evidenceRecorded, 'Evidence processing count mismatch');
}

export function emptyDevelopment(): DevelopmentState { return { version: 1, actors: {}, reputations: {}, pending: [], receipts: {}, nextSequence: 1, processedSequence: 0, stats: { evidenceRecorded: 0, evidenceProcessed: 0, personalityChanges: 0, skillChanges: 0, reputationChanges: 0 } }; }
