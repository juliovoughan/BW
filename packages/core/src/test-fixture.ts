import type { Citizen, WorldState } from './model';

/** Tiny complete world used only by core tests. */
export function fixtureWorld(): WorldState {
  const world: WorldState = {
    version: 1, seed: 'core-test', time: 420, revision: 0, nextId: 1,
    player: { id: 'player', name: 'Player', age: 28, position: { x: 0, y: 0, regionId: 'coast' }, needs: { hunger: 20, energy: 80, social: 70, safety: 100 }, accountId: 'account:player', inventory: [] },
    citizens: {}, archives: {}, buildings: {}, regions: {}, items: {}, accounts: {}, transactions: [], log: [],
    narrative: { occurrences: [], cooldowns: {}, flags: {} }, stats: { brainTransitions: 0, decisions: 0, events: 0, wagesPaidCents: 0 },
  };
  world.regions.coast = { id: 'coast', name: 'Coast', biome: 'coast', center: { x: 0, y: 0, regionId: 'coast' }, radius: 1000, weather: { temperature: 20, humidity: 0.5, wind: 2, precipitation: 0, cloud: 0.2, condition: 'clear', trend: 0, stormUntil: 0 }, soilMoisture: 0.5, vegetation: 0.7, flood: 0, fire: 0, wildlife: { herbivores: 10, predators: 1, birds: 40 }, lastUpdateAt: 420, nextUpdateAt: 480, revision: 0 };
  world.buildings.home = { id: 'home', name: 'Home', kind: 'home', position: { x: 10, y: 10, regionId: 'coast' }, capacity: 2, residents: ['alice', 'bob'], employees: [], jobs: 0, width: 20, height: 20, accountId: 'account:home' };
  world.buildings.shop = { id: 'shop', name: 'Shop', kind: 'shop', position: { x: 50, y: 10, regionId: 'coast' }, capacity: 0, residents: [], employees: ['alice'], jobs: 1, width: 20, height: 20, accountId: 'account:shop' };
  const citizen = (id: string): Citizen => ({
    id, origin: 'procedural', name: id, age: 28, appearance: { skin: 0xffffff, hair: 0, shirt: 0x334455 }, personality: { sociability: 0.5, diligence: 0.5, courage: 0.5, curiosity: 0.5 }, traits: [], skills: { service: 0.5 }, preferences: [],
    needs: { hunger: 20, energy: 80, social: 70, safety: 100 }, health: 100, emotion: 'calm', goals: [{ id: 'goal', kind: 'work', priority: 1 }], memories: [{ id: `memory:${id}`, at: 0, kind: 'arrival', summary: 'Arrived in Blackwater Bay', importance: 1 }], knowledge: [], homeId: 'home', occupation: 'unemployed', accountId: `account:${id}`, inventory: [], relationships: {}, position: { x: 10, y: 10, regionId: 'coast' }, brain: 'individual', promotedUntil: 0, activity: { kind: 'idle', startedAt: 420, until: 420 }, nextDecisionAt: 420, lastUpdateAt: 420, bornAt: -10000000, alive: true,
  });
  world.citizens.alice = { ...citizen('alice'), workplaceId: 'shop', occupation: 'shopkeeper', inventory: ['key'] };
  world.citizens.bob = citizen('bob');
  world.items.key = { id: 'key', name: 'Unique brass key', ownerId: 'alice' };
  for (const owner of ['player', 'alice', 'bob', 'home', 'shop']) world.accounts[`account:${owner}`] = { id: `account:${owner}`, ownerId: owner, balanceCents: 1000 };
  return world;
}
