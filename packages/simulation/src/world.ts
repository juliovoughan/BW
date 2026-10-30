import { RandomStreams, type WorldState } from '@blackwater/core';
import { createRegions } from './environment';
import { generatePopulation } from './population';

export function createWorld(seed: string, population: number, rng = new RandomStreams(seed)): WorldState {
  if (!Number.isSafeInteger(population) || population < 1 || population > 100_000) {
    throw new RangeError('Population must be an integer between 1 and 100,000.');
  }
  const world: WorldState = {
    version: 1, seed, time: 420, revision: 0, nextId: 1,
    player: {
      id: 'player', name: 'Alex Morgan', age: 28, position: { x: 500, y: 560, regionId: 'coast' },
      needs: { hunger: 15, energy: 85, social: 70, safety: 90 }, accountId: 'account:player', inventory: [],
    },
    citizens: {}, archives: {}, buildings: {}, regions: createRegions(), items: {},
    accounts: {
      'account:player': { id: 'account:player', ownerId: 'player', balanceCents: 20_000 },
      treasury: { id: 'treasury', ownerId: 'world', balanceCents: 100_000_000 },
    },
    transactions: [], log: [], narrative: { occurrences: [], cooldowns: {}, flags: {} },
    stats: { brainTransitions: 0, decisions: 0, events: 0, wagesPaidCents: 0 },
  };
  generatePopulation(world, population, rng);
  return world;
}
