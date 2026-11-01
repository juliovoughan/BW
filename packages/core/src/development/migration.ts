import type { ActorDevelopment, DevelopmentState, PersonalityState } from '../development-model';
import type { AcquiredTrait } from '../life-model';
import type { WorldState } from '../model';
import { developmentCatalog, personalityDefinition, skillDefinition, socialDefinition } from './catalog';
import { projectDevelopmentMirrors } from './selectors';
import { xpForLevel } from './skills';

/** Bootstrap only; the caller first validates the legacy save, then validates the migrated result. */
export function migrateDevelopment(world: WorldState): void {
  const life = world.life;
  if (!life) return;
  if (life.version === 2) {
    if (!life.development || ![1, 2].includes(life.development.version)) throw new Error('Version 2 life state requires development data.');
    return;
  }
  if (life.version !== 1 || life.development !== undefined) throw new Error('Unsupported or inconsistent life migration.');
  const state: DevelopmentState = { version: 1, actors: {}, reputations: {}, pending: [], nextSequence: 1, processedSequence: 0, receipts: {}, stats: { evidenceRecorded: 0, evidenceProcessed: 0, personalityChanges: 0, skillChanges: 0, reputationChanges: 0 } };
  const day = Math.floor(world.time / 1440);
  for (const actorId of [world.player.id, ...Object.keys(world.citizens).sort()]) {
    const citizen = world.citizens[actorId];
    const migratedAt = citizen && !citizen.alive ? world.archives[actorId]?.diedAt ?? world.time : world.time;
    const profile = life.profiles[actorId];
    const actor: ActorDevelopment = { actorId, personality: {}, skills: {}, backgrounds: [], milestones: [], legacyTraits: [] };
    const oldTraits: AcquiredTrait[] = profile?.traits ?? (citizen?.traits ?? []).map(id => ({ id, source: 'scenario', acquiredAt: world.time }));
    const seen = new Set<string>();
    for (const trait of oldTraits) {
      if (seen.has(trait.id)) continue; seen.add(trait.id);
      if (personalityDefinition(trait.id)) {
        const p: PersonalityState = { ...trait, active: true, intensity: developmentCatalog.personalityRules.initialIntensity, supportDays: developmentCatalog.personalityRules.acquisitionDays, contradictionDays: 0, lastSupportDay: day, lastContradictionDay: -1 };
        actor.personality[trait.id] = p;
      } else if (socialDefinition(trait.id)) {
        const community = (citizen?.position ?? world.player.position).regionId;
        const communityMap = state.reputations[community] ??= {};
        const beliefs = communityMap[actorId] ??= {};
        beliefs[trait.id] = { id: trait.id, active: true, acquiredAt: trait.acquiredAt, supportDays: developmentCatalog.socialRules.acquisitionDays, lastSupportDay: day, recoveryDays: 0, source: trait.source };
      } else if (developmentCatalog.backgrounds.includes(trait.id)) {
        actor.backgrounds.push(trait.id); actor.backgroundOrigins ??= {}; actor.backgroundOrigins[trait.id] = structuredClone(trait);
      }
      else if (developmentCatalog.milestones.includes(trait.id)) actor.milestones.push({ id: trait.id, source: trait.source, at: trait.acquiredAt });
      else actor.legacyTraits.push(structuredClone(trait));
    }
    for (const [oldId, value] of Object.entries(citizen?.skills ?? {})) {
      if (!Number.isFinite(value) || value < 0 || value > 100 || ['__proto__', 'prototype', 'constructor'].includes(oldId)) throw new Error(`Invalid legacy skill ${actorId}/${oldId}.`);
      const id = oldId === 'work' ? 'service' : oldId === 'social' ? 'communication' : oldId;
      if (!skillDefinition(id)) { actor.legacySkills ??= {}; actor.legacySkills[oldId] = value; continue; }
      const level = 1 + Math.floor(value * (developmentCatalog.skillRules.maxLevel - 1) / 100);
      const old = actor.skills[id];
      const xp = Math.max(old?.xp ?? 0, xpForLevel(level));
      actor.skills[id] = { id, xp, learnedAt: migratedAt, lastPracticedAt: migratedAt, lastSettledAt: migratedAt };
    }
    if (actorId === world.player.id && profile?.scenarioId === 'worker' && life.jobs[actorId] && !actor.skills.service) actor.skills.service = { id: 'service', xp: xpForLevel(1), learnedAt: world.time, lastPracticedAt: world.time, lastSettledAt: world.time };
    state.actors[actorId] = actor;
  }
  // All validation above completes before the authoritative structures are replaced.
  life.development = state; life.version = 2;
  for (const actor of Object.values(state.actors)) projectDevelopmentMirrors(world, actor);
}
