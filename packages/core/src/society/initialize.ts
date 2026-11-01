import type { WorldState } from '../model';
import { DEFAULT_SOCIETY_SETTINGS, type SocialActor, type SocialContact, type SocietyState } from './model';

const clamp = (value: number) => Math.max(0, Math.min(100, value));
export function emptySocialActor(actorId: string): SocialActor {
  return { actorId, contacts: {}, knowledge: {}, beliefs: {}, memories: [], encounterDay: -1, encountersToday: 0, lastEncounterAt: 0, updates: 0 };
}
/** Explicit bootstrap of an optional extension; callers migrate a detached, validated world. */
export function initializeSociety(world: WorldState): void {
  if (world.society) return;
  const state: SocietyState = { version: 1, initializedAt: world.time, actors: {}, facts: {}, bonds: {}, nextEncounterSequence: 1, settings: { ...DEFAULT_SOCIETY_SETTINGS }, stats: { encounters: 0, conflicts: 0, transmissions: 0, distortedTransmissions: 0, facts: 0 } };
  for (const id of [world.player.id, ...Object.keys(world.citizens).sort()]) {
    const actor = emptySocialActor(id);
    const citizen = world.citizens[id];
    for (const [otherId, old] of Object.entries(citizen?.relationships ?? {})) {
      const contact: SocialContact = { actorId: otherId, familiarity: 30, affinity: old.affinity, trust: old.trust, respect: clamp(50 + old.trust / 2), friendship: clamp(old.affinity), rivalry: clamp(-old.affinity), emotionalCloseness: clamp(old.affinity / 2), lastInteraction: old.lastInteraction, history: [] };
      actor.contacts[otherId] = contact;
    }
    state.actors[id] = actor;
  }
  world.society = state;
}
