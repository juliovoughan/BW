import type { ActorDevelopment, DevelopmentCommand, DevelopmentState, QueuedEvidence, SocialState } from '../development-model';
import type { Citizen, Player, WorldState } from '../model';
import { integer } from '../life-validation';
import { invariant } from '../validation';
import { developmentCatalog, personalityDefinition } from './catalog';
import { getSkillLevel, settleSkill } from './skills';
import { validateActorDevelopment, validateEvidence, validateSocialState } from './validation';
import { hasEvidenceReceipt } from '../compaction/receipts';

interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen }
export class DevelopmentDraft {
  private readonly actors = new Map<string, ActorDevelopment>();
  private readonly reputations = new Map<string, Map<string, Record<string, SocialState>>>();
  private readonly added: QueuedEvidence[] = [];
  private readonly receipts = new Set<string>();
  private readonly stats = new Map<keyof DevelopmentState['stats'], number>();
  private through?: number;
  private readonly dead = new Set<string>();
  private prepared = false;
  constructor(private readonly host: Host) {}
  private get state() { const life = this.host.world.life; invariant(life?.version === 2 && life.development, 'Development is not initialized'); return life.development; }
  private addStat(key: keyof DevelopmentState['stats'], value: number): void {
    const next = (this.stats.get(key) ?? this.state.stats[key]) + value; integer(next, 'development statistic'); this.stats.set(key, next);
  }
  apply(command: DevelopmentCommand): void {
    const { world } = this.host;
    switch (command.type) {
      case 'development.record': {
        // Receipts survive log compaction and pending consumption.
        if (hasEvidenceReceipt(this.state, command.evidence.id) || this.receipts.has(command.evidence.id)) return;
        validateEvidence(command.evidence, world, true);
        const sequence = this.state.nextSequence + this.added.length; integer(sequence, 'evidence sequence', 1);
        integer(sequence + 1, 'next evidence sequence', 1);
        this.receipts.add(command.evidence.id); this.added.push({ ...structuredClone(command.evidence), sequence }); this.addStat('evidenceRecorded', 1); break;
      }
      case 'development.actor': {
        this.host.actor(command.actor.actorId); validateActorDevelopment(command.actor, world);
        invariant(Object.hasOwn(this.state.actors, command.actor.actorId), 'Development actor not initialized');
        const previous = this.actors.get(command.actor.actorId) ?? this.state.actors[command.actor.actorId]!;
        for (const trait of Object.values(previous.personality)) {
          const next = command.actor.personality[trait.id];
          invariant(next && next.source === trait.source && (next.acquiredAt === trait.acquiredAt || !trait.active && next.active && next.acquiredAt >= trait.acquiredAt), 'Personality provenance cannot be erased');
        }
        for (const skill of Object.values(previous.skills)) {
          const next = command.actor.skills[skill.id];
          invariant(next, 'An existing skill cannot be removed');
          invariant(skill.learnedAt === undefined || next.learnedAt === skill.learnedAt, 'Learned skill identity cannot be lost');
          invariant(next.lastPracticedAt >= skill.lastPracticedAt && next.lastSettledAt >= skill.lastSettledAt, 'Skill clocks cannot regress');
        }
        for (const id of previous.backgrounds) {
          invariant(command.actor.backgrounds.includes(id), 'An existing background cannot be removed');
          const origin = previous.backgroundOrigins?.[id];
          const next = command.actor.backgroundOrigins?.[id];
          invariant(!origin || next?.id === origin.id && next.source === origin.source && next.acquiredAt === origin.acquiredAt, 'Background provenance cannot be erased');
        }
        for (const milestone of previous.milestones) {
          invariant(command.actor.milestones.some(next => next.id === milestone.id && next.source === milestone.source && next.at === milestone.at), 'Milestone provenance cannot be erased');
        }
        for (const trait of previous.legacyTraits) {
          invariant(command.actor.legacyTraits.some(next => next.id === trait.id && next.source === trait.source && next.acquiredAt === trait.acquiredAt), 'Quarantined legacy traits cannot be erased');
        }
        for (const [id, score] of Object.entries(previous.legacySkills ?? {})) invariant(command.actor.legacySkills?.[id] === score, 'Quarantined legacy skills cannot be erased');
        this.actors.set(command.actor.actorId, structuredClone(command.actor)); break;
      }
      case 'development.social': {
        this.host.actor(command.actorId); invariant(Object.hasOwn(world.regions, command.communityId), 'Unknown social community'); validateSocialState(command.state, world);
        let actors = this.reputations.get(command.communityId); if (!actors) { actors = new Map(); this.reputations.set(command.communityId, actors); }
        const traits = actors.get(command.actorId) ?? { ...this.state.reputations[command.communityId]?.[command.actorId] };
        traits[command.state.id] = structuredClone(command.state); actors.set(command.actorId, traits); break;
      }
      case 'development.consume': {
        integer(command.throughSequence, 'evidence cursor');
        invariant(command.throughSequence >= (this.through ?? this.state.processedSequence) && command.throughSequence < this.state.nextSequence + this.added.length, 'Invalid evidence cursor');
        this.through = command.throughSequence; break;
      }
      case 'development.stats': {
        invariant(Object.hasOwn(this.state.stats, command.key), 'Unknown development statistic'); integer(command.delta, 'development statistic delta');
        invariant(command.key !== 'evidenceRecorded' && command.key !== 'evidenceProcessed', 'Evidence statistics are managed by the journal');
        this.addStat(command.key, command.delta); break;
      }
    }
  }
  acquire(actorId: string, traitId: string): void {
    const world = this.host.world; this.host.actor(actorId);
    const actor = structuredClone(this.actors.get(actorId) ?? this.state.actors[actorId]); invariant(actor, 'Actor development missing');
    if (personalityDefinition(traitId)) {
      invariant(!actor.personality[traitId]?.active, 'Trait already acquired');
      const previous = actor.personality[traitId];
      actor.personality[traitId] = previous ? { ...previous, active: true, intensity: developmentCatalog.personalityRules.initialIntensity } : {
        id: traitId, active: true, intensity: developmentCatalog.personalityRules.initialIntensity, source: 'gameplay', acquiredAt: world.time,
        supportDays: developmentCatalog.personalityRules.acquisitionDays, contradictionDays: 0, lastSupportDay: Math.floor(world.time / 1440), lastContradictionDay: -1,
      };
      this.addStat('personalityChanges', 1);
    } else if (developmentCatalog.backgrounds.includes(traitId)) {
      invariant(!actor.backgrounds.includes(traitId), 'Background already acquired'); actor.backgrounds.push(traitId);
      actor.backgroundOrigins ??= {}; actor.backgroundOrigins[traitId] = { id: traitId, source: 'gameplay', acquiredAt: world.time };
    } else if (developmentCatalog.milestones.includes(traitId)) {
      invariant(!actor.milestones.some(m => m.id === traitId), 'Milestone already acquired'); actor.milestones.push({ id: traitId, source: 'gameplay', at: world.time });
    } else throw new Error(`Unknown or non-grantable development trait ${traitId}`);
    validateActorDevelopment(actor, world); this.actors.set(actorId, actor);
  }
  onDeath(actorId: string): void {
    if (!this.host.world.life?.development) return;
    this.dead.add(actorId);
    const actor = structuredClone(this.actors.get(actorId) ?? this.state.actors[actorId]);
    if (actor) { for (const [id, skill] of Object.entries(actor.skills)) actor.skills[id] = settleSkill(skill, this.host.world.time); this.actors.set(actorId, actor); }
  }
  prepare(): void {
    if (this.prepared || !this.host.world.life?.development) return;
    if (this.through !== undefined || this.dead.size) {
      const pending = this.added.length ? [...this.state.pending, ...this.added] : this.state.pending;
      const removed = pending.filter(e => (this.through !== undefined && e.sequence <= this.through) || this.dead.has(e.actorId)).length;
      this.addStat('evidenceProcessed', removed);
    }
    this.prepared = true;
  }
  commit(): void {
    if (!this.host.world.life?.development) return;
    this.prepare();
    const world = this.host.world, state = this.state;
    let filtered: QueuedEvidence[] | undefined;
    if (this.through !== undefined || this.dead.size) {
      const pending = this.added.length ? [...state.pending, ...this.added] : state.pending;
      filtered = pending.filter(e => (this.through === undefined || e.sequence > this.through) && !this.dead.has(e.actorId));
    }
    for (const [actorId, actor] of this.actors) {
      state.actors[actorId] = actor;
      const personality = Object.values(actor.personality).filter(p => p.active).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const profile = world.life!.profiles[actorId];
      if (profile) profile.traits = personality.map(p => ({ id: p.id, source: p.source, acquiredAt: p.acquiredAt }));
      const citizen = world.citizens[actorId];
      if (citizen) { citizen.traits = personality.map(p => p.id); citizen.skills = { work: getSkillLevel(actor.skills.service, world.time) * 10, social: getSkillLevel(actor.skills.communication, world.time) * 10 }; }
    }
    for (const [community, actors] of this.reputations) {
      const current = state.reputations[community] ??= {};
      for (const [actor, traits] of actors) current[actor] = traits;
    }
    for (const id of this.receipts) state.receipts[id] = true;
    state.nextSequence += this.added.length;
    if (filtered !== undefined) state.pending = filtered;
    else if (this.added.length) state.pending.push(...this.added);
    if (this.through !== undefined) state.processedSequence = this.through;
    for (const [key, value] of this.stats) state.stats[key] = value;
  }
}
