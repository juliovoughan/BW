import type { ActorDevelopment, SocialState } from '../development-model';
import type { Personality, WorldState } from '../model';
import { personalityDefinition } from './catalog';
import { getSkillLevel } from './skills';

const clamp = (n: number) => Math.min(100, Math.max(0, n));
export function getEffectivePersonality(world: WorldState, actorId: string): Personality {
  const citizen = world.citizens[actorId];
  if (!citizen && actorId !== world.player.id) throw new Error(`Unknown actor ${actorId}.`);
  const effective = { ...(citizen?.personality ?? { sociability: 50, diligence: 50, courage: 50, curiosity: 50 }) };
  for (const trait of Object.values(world.life?.development?.actors[actorId]?.personality ?? {})) {
    if (!trait.active) continue;
    const definition = personalityDefinition(trait.id);
    if (definition) for (const [key, value] of Object.entries(definition.modifiers)) {
      const field = key as keyof Personality;
      effective[field] += value * trait.intensity / 100;
    }
  }
  for (const key of Object.keys(effective) as (keyof Personality)[]) effective[key] = clamp(effective[key]);
  return effective;
}
/** Detached snapshot: a consumer cannot mutate collective reputation by inspecting it. */
export function getReputation(world: WorldState, communityId: string, actorId: string): Record<string, SocialState> {
  return structuredClone(world.life?.development?.reputations[communityId]?.[actorId] ?? {});
}
export function getActorSkillLevel(world: WorldState, actorId: string, skillId: string): number {
  const citizen = world.citizens[actorId];
  const at = citizen && !citizen.alive ? world.archives[actorId]?.diedAt ?? world.time : world.time;
  return getSkillLevel(world.life?.development?.actors[actorId]?.skills[skillId], at);
}
/** Legacy display fields are projections only; domain selectors read the structured development state. */
export function projectDevelopmentMirrors(world: WorldState, actor: ActorDevelopment): void {
  const personality = Object.values(actor.personality).filter(p => p.active).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const profile = world.life?.profiles[actor.actorId];
  if (profile) profile.traits = personality.map(p => ({ id: p.id, source: p.source, acquiredAt: p.acquiredAt }));
  const citizen = world.citizens[actor.actorId];
  if (citizen) {
    citizen.traits = personality.map(p => p.id);
    const at = citizen.alive ? world.time : world.archives[citizen.id]?.diedAt ?? world.time;
    citizen.skills = { work: getSkillLevel(actor.skills.service, at) * 10, social: getSkillLevel(actor.skills.communication, at) * 10 };
  }
}
