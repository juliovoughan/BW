import { RandomStreams, immigrantId, nextImmigrantSequence, type Citizen, type WorldState } from '@blackwater/core';
import { generatePopulation } from '../population/generation';

/** Reuses procedural identity/personality/appearance/aptitude generation without inserting its bootstrap assets. */
export function generateImmigrant(world: WorldState, homeId: string, workplaceId: string): { citizen: Citizen; sequence: number } {
  const sequence = nextImmigrantSequence(world), id = immigrantId(sequence), home = world.buildings[homeId];
  if (!home || home.kind !== 'home') throw new Error('Immigrant destination home is missing');
  if (!world.buildings[workplaceId] || world.buildings[workplaceId]!.kind === 'home') throw new Error('Immigrant employer is missing');
  const scratch: WorldState = { ...world, citizens: {}, buildings: {}, accounts: {}, archives: {} };
  const rng = new RandomStreams(`${world.seed}:immigration-identity:${sequence}`);
  generatePopulation(scratch, 2, rng);
  const citizen = scratch.citizens['npc-00002']!;
  citizen.id = id; citizen.accountId = `citizen:${id}`; citizen.homeId = homeId; delete citizen.workplaceId;
  citizen.occupation = 'incoming worker'; citizen.position = { ...home.position }; citizen.inventory = []; citizen.relationships = {};
  citizen.goals = [{ id: `${id}:rest`, kind: 'rest', targetId: homeId, priority: 30 }, { id: `${id}:eat`, kind: 'eat', targetId: homeId, priority: 35 }, { id: `${id}:social`, kind: 'socialize', priority: 20 }];
  citizen.memories = [{ id: `${id}:immigration`, at: world.time, kind: 'biography', importance: .9, summary: `Aceitou uma vaga em ${world.buildings[workplaceId]!.name} e alojamento em ${home.name}; a viagem ainda não terminou.` }];
  citizen.knowledge = [homeId, workplaceId]; citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time };
  citizen.nextDecisionAt = world.time; citizen.lastUpdateAt = world.time;
  return { citizen, sequence };
}
