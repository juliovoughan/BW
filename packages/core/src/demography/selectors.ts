import type { WorldState } from '../model';

/** Urban eligibility never changes identity, biological life or the selected brain. */
export function isUrbanResident(world: WorldState, actorId: string): boolean {
  if (actorId === world.player.id) return true;
  const status = world.demography?.residency[actorId]?.status;
  return status === undefined || status === 'resident';
}
export function activeUrbanCitizens(world: WorldState): string[] {
  return Object.keys(world.citizens).filter(id => world.citizens[id]!.alive && isUrbanResident(world, id)).sort();
}
/** The player's housing contract also occupies capacity although the legacy residents list contains NPCs only. */
export function availableHousingCapacity(world: WorldState, homeId: string): number {
  const home = world.buildings[homeId];
  if (home?.kind !== 'home') return 0;
  const playerOccupancy = Number(world.life?.profiles[world.player.id]?.homeId === homeId);
  return Math.max(0, home.capacity - home.residents.length - playerOccupancy - (world.demography?.housingReservations[homeId]?.length ?? 0));
}
