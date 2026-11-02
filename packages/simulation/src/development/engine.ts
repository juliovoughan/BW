import {
  developmentCatalog, getSkillLevel, getSkillNextDecayAt, settleSkill, skillDefinition, xpForLevel,
  type ActorDevelopment, type DevelopmentEvidence, type LifeResult, type PersonalityState,
  type ScheduledTask, type SkillState, type SocialState, type TaskOutcome, type WorldCommand,
} from '@blackwater/core';
import type { EngineContext } from '../context';
import { applyPersonality, applyPractice, applySocial } from './rules';

const PROCESS_ID = 'development:process';
const PROCESS_KIND = 'development.process';
const DECAY_KIND = 'development.decay';
const BATCH = 128;
export interface SkillView { id: string; learned: boolean; level: number; xp: number; nextLevelXp?: number; nextDecayAt?: number; lastPracticedAt?: number }

/** Shared deterministic processors, rather than ticking every character or holding AI copies. */
export class CharacterDevelopmentEngine {
  private installed = false;
  private readonly subscriptions: (() => void)[] = [];
  private readonly ids: string[];
  private readonly cohortByActor = new Map<string, number>();
  private readonly cohorts: string[][] = [];

  constructor(private readonly ctx: EngineContext) {
    this.ids = Object.keys(ctx.world.life?.development?.actors ?? {}).sort((a,b)=>Number(!!ctx.world.demography?.admissions?.[a])-Number(!!ctx.world.demography?.admissions?.[b])||(a<b?-1:a>b?1:0));
    for (let offset = 0; offset < this.ids.length; offset += BATCH) {
      const ids = this.ids.slice(offset, offset + BATCH), index = this.cohorts.length;
      this.cohorts.push(ids);
      for (const id of ids) this.cohortByActor.set(id, index);
    }
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const { scheduler, bus } = this.ctx;
    scheduler.register(PROCESS_KIND, () => this.process());
    scheduler.register(DECAY_KIND, task => this.decay(task));
    this.ensureProcess();
    const pending = new Set(scheduler.pending.map(t => t.id));
    for (let index = 0; index < this.cohorts.length; index++) if (!pending.has(this.decayId(index))) this.ensureDecay(index);
    this.subscriptions.push(bus.on('world.changed', event => {
      if (event.commands.some(command=>command.startsWith('demography.'))) for (const id of event.actorIds??[]) {
        if (!this.cohortByActor.has(id) && this.ctx.world.life?.development?.actors[id]) {
          const index=Math.floor(this.ids.length/BATCH);this.ids.push(id);
          (this.cohorts[index]??= []).push(id);this.cohortByActor.set(id,index);
        }
        const cohort=this.cohortByActor.get(id);if(cohort!==undefined)this.ensureDecay(cohort);
      }
      if (event.commands.includes('development.record')) this.ensureProcess();
    }));
    this.subscriptions.push(bus.on('citizen.died', event => {
      const cohort = this.cohortByActor.get(event.citizenId);
      if (cohort !== undefined) this.ensureDecay(cohort);
      this.ensureProcess();
    }));
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    this.installed = false;
  }

  /** Trusted simulation input: the resolver validates definitions, clocks and social proof. */
  record(evidence: DevelopmentEvidence): LifeResult {
    const { resolver, world } = this.ctx;
    const result = resolver.resolve([{ id: `evidence:${evidence.id}:${world.revision}`, source: 'development.input', priority: 50, commands: [{ type: 'development.record', evidence }] }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }

  personality(actorId: string): Record<string, PersonalityState> { return structuredClone(this.actor(actorId).personality); }
  skill(actorId: string, skillId: string): SkillView {
    if (!skillDefinition(skillId)) throw new Error(`Unknown skill ${skillId}.`);
    const actor = this.actor(actorId), skill = actor.skills[skillId], at = this.actorTime(actorId);
    const projected = skill ? settleSkill(skill, at) : undefined;
    const level = getSkillLevel(skill, at);
    return { id: skillId, learned: projected?.learnedAt !== undefined, level, xp: projected?.xp ?? 0,
      ...(level < developmentCatalog.skillRules.maxLevel ? { nextLevelXp: level === 0 ? developmentCatalog.skillRules.acquisitionXp : xpForLevel(level + 1) } : {}),
      ...(projected ? { lastPracticedAt: projected.lastPracticedAt, ...(this.living(actorId) ? { nextDecayAt: getSkillNextDecayAt(projected, at) } : {}) } : {}),
    };
  }
  reputation(actorId: string, communityId: string): Record<string, SocialState> {
    this.actor(actorId);
    if (!this.ctx.world.regions[communityId]) throw new Error(`Unknown community ${communityId}.`);
    return structuredClone(this.ctx.world.life?.development?.reputations[communityId]?.[actorId] ?? {});
  }
  inspect(actorId: string, communityId?: string) {
    const actor = this.actor(actorId);
    const region = communityId ?? (actorId === this.ctx.world.player.id ? this.ctx.world.player.position.regionId : this.ctx.world.citizens[actorId]!.position.regionId);
    const cohort = this.cohortByActor.get(actorId);
    return {
      actorId, personality: this.personality(actorId),
      skills: Object.fromEntries(developmentCatalog.skills.map(s => [s.id, this.skill(actorId, s.id)])),
      reputation: this.reputation(actorId, region), backgrounds: [...actor.backgrounds],
      milestones: structuredClone(actor.milestones), legacyTraits: structuredClone(actor.legacyTraits),
      nextUpdateAt: cohort === undefined ? undefined : this.ctx.scheduler.getTask(this.decayId(cohort))?.dueAt,
    };
  }

  private actor(id: string): ActorDevelopment {
    const actor = this.ctx.world.life?.development?.actors[id];
    if (!actor) throw new Error(`Unknown development actor ${id}.`);
    return actor;
  }
  private living(id: string): boolean { return id === this.ctx.world.player.id || this.ctx.world.citizens[id]?.alive === true; }
  private actorTime(id: string): number { return this.living(id) ? this.ctx.world.time : this.ctx.world.archives[id]?.diedAt ?? this.ctx.world.time; }

  private ensureProcess(): void {
    const { world, scheduler } = this.ctx;
    if (!world.life?.development?.pending.length || scheduler.hasTask(PROCESS_ID)) return;
    scheduler.schedule({ id: PROCESS_ID, kind: PROCESS_KIND, dueAt: world.time, priority: 50, maxInterval: 1, estimatedCost: 1 });
  }

  private process(): TaskOutcome | void {
    const { world } = this.ctx, development = world.life?.development;
    if (!development?.pending.length) return;
    const batch = development.pending.slice(0, BATCH);
    const actors = new Map<string, ActorDevelopment>();
    const social = new Map<string, { communityId: string; actorId: string; state: SocialState }>();
    let personalityChanges = 0, skillChanges = 0, reputationChanges = 0;
    for (const evidence of batch) {
      if (!this.living(evidence.actorId)) continue;
      if (evidence.kind.startsWith('social.')) {
        const communityId = evidence.communityId!;
        const key = JSON.stringify([communityId, evidence.actorId, evidence.targetId]);
        const previous = social.get(key)?.state ?? development.reputations[communityId]?.[evidence.actorId]?.[evidence.targetId];
        const state = applySocial(previous, evidence);
        if (state) { social.set(key, { communityId, actorId: evidence.actorId, state }); reputationChanges++; }
      } else {
        let actor = actors.get(evidence.actorId);
        if (!actor) { actor = structuredClone(this.actor(evidence.actorId)); actors.set(evidence.actorId, actor); }
        if (evidence.kind === 'practice') { if (applyPractice(actor, evidence)) skillChanges++; }
        else if (applyPersonality(actor, evidence)) personalityChanges++;
      }
    }
    const commands: WorldCommand[] = [
      ...[...actors.values()].map((actor): WorldCommand => ({ type: 'development.actor', actor })),
      ...[...social.values()].map((entry): WorldCommand => ({ type: 'development.social', ...entry })),
      { type: 'development.consume', throughSequence: batch[batch.length - 1]!.sequence },
      ...(personalityChanges ? [{ type: 'development.stats' as const, key: 'personalityChanges' as const, delta: personalityChanges }] : []),
      ...(skillChanges ? [{ type: 'development.stats' as const, key: 'skillChanges' as const, delta: skillChanges }] : []),
      ...(reputationChanges ? [{ type: 'development.stats' as const, key: 'reputationChanges' as const, delta: reputationChanges }] : []),
    ];
    this.commit(`process:${batch[0]!.sequence}`, commands);
    const cohorts = new Set([...actors.keys()].map(id => this.cohortByActor.get(id)).filter((id): id is number => id !== undefined));
    for (const index of cohorts) this.ensureDecay(index);
    if (development.pending.length) return { nextAt: world.time };
  }

  private decayId(index: number): string { return `development:decay:${index}`; }
  private nextDecay(index: number): number | undefined {
    let next = Infinity;
    for (const id of this.cohorts[index] ?? []) {
      if (!this.living(id)) continue;
      for (const skill of Object.values(this.actor(id).skills)) {
        const due = getSkillNextDecayAt(skill, this.ctx.world.time);
        if (due !== undefined) next = Math.min(next, due);
      }
    }
    return Number.isFinite(next) ? next : undefined;
  }
  private ensureDecay(index: number): void {
    const { scheduler, world } = this.ctx, id = this.decayId(index);
    const next = this.nextDecay(index);
    const existing = scheduler.getTask(id);
    if (next === undefined) { if (existing) scheduler.cancel(id); return; }
    if (existing) { if (existing.dueAt > next) scheduler.reschedule(id, next); return; }
    scheduler.schedule({ id, kind: DECAY_KIND, dueAt: Math.max(world.time + 1, next), priority: 50,
      payload: index, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: this.cohorts[index]?.length ?? 0 });
  }
  private decay(task: Readonly<ScheduledTask>): TaskOutcome | void {
    if (typeof task.payload !== 'number' || !Number.isInteger(task.payload) || !this.cohorts[task.payload]) throw new Error('Invalid development cohort.');
    const { world } = this.ctx;
    const commands: WorldCommand[] = [];
    let changes = 0;
    for (const id of this.cohorts[task.payload]!) {
      if (!this.living(id)) continue;
      const original = this.actor(id);
      const updates: Record<string, SkillState> = {};
      for (const [skillId, skill] of Object.entries(original.skills)) {
        const settled = settleSkill(skill, world.time);
        if (settled.xp !== skill.xp) { updates[skillId] = settled; changes++; }
      }
      if (Object.keys(updates).length) commands.push({ type: 'development.actor', actor: { ...structuredClone(original), skills: { ...original.skills, ...updates } } });
    }
    if (commands.length) this.commit(`decay:${task.payload}`, [...commands, { type: 'development.stats', key: 'skillChanges', delta: changes }]);
    const nextAt = this.nextDecay(task.payload);
    return nextAt === undefined ? undefined : { nextAt };
  }
  private commit(id: string, commands: WorldCommand[]): void {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `development:${id}:${world.time}:${world.revision}`, source: 'development', priority: 50, commands }]);
    if (result.rejected.length) throw new Error(`Development transaction rejected: ${result.rejected[0]!.reason}`);
  }
}
