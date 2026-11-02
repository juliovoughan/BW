import type { Citizen, WorldState } from '../model';
import type { CharacterProfile } from '../life-model';
import type { ActorDevelopment, DevelopmentState } from '../development-model';
import { migrateDevelopment } from '../development/migration';
import { emptySocialActor } from '../society/initialize';
import type { SocialActor } from '../society/model';
import type { ActorAutonomy } from '../autonomy/model';

export function immigrantId(sequence: number): string { return `npc-immigrant-${String(sequence).padStart(12, '0')}`; }
/** IDs survive reload; pre-existing authored identities/accounts are never overwritten. */
export function nextImmigrantSequence(world: WorldState, start = world.demography?.nextImmigrantSequence ?? 1): number {
  let sequence = start;
  while (Object.hasOwn(world.citizens, immigrantId(sequence)) || Object.hasOwn(world.archives, immigrantId(sequence)) || Object.hasOwn(world.accounts, `citizen:${immigrantId(sequence)}`) || Object.hasOwn(world.buildings, immigrantId(sequence)) || Object.hasOwn(world.items, immigrantId(sequence)) || world.player.id === immigrantId(sequence)) sequence++;
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Immigrant sequence exhausted');
  return sequence;
}
export interface AdmissionComponents { profile: CharacterProfile; development: ActorDevelopment; reputations: DevelopmentState['reputations']; social: SocialActor; autonomy: ActorAutonomy }
/** Reuse the same development bootstrap as initial adults, in a private one-citizen context. */
export function admissionComponents(world: WorldState, citizen: Citizen): AdmissionComponents {
  const profile: CharacterProfile = { actorId: citizen.id, homeId: citizen.homeId,
    appearance: { ...citizen.appearance, gender: (['female', 'male', 'nonbinary'] as const)[Number(citizen.id.slice(-12)) % 3]!, hairStyle: 'short', face: 'oval' },
    traits: citizen.traits.map(id => ({ id, source: 'scenario', acquiredAt: world.time })) };
  const life = { ...world.life!, version: 1 as const, profiles: { [citizen.id]: profile } }; delete life.development;
  const scratch: WorldState = { ...world, citizens: { [citizen.id]: citizen }, life };
  migrateDevelopment(scratch);
  return { profile, development: scratch.life!.development!.actors[citizen.id]!, reputations: scratch.life!.development!.reputations,
    social: emptySocialActor(citizen.id), autonomy: { actorId: citizen.id, goals: {}, nextAt: world.time, updates: 0, events: 0, brainTransitions: 0, lastBrain: citizen.brain } };
}
