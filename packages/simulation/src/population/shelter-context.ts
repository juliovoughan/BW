import { isInTransit, isUrbanResident, type Citizen, type WorldState } from '@blackwater/core';

export interface ShelterContext { shelteredAtHome: boolean; hasOwnedMeal: boolean }

/** Project only the actor's own confirmed-to-be-consumed pantry item. */
export function ownedMealAvailable(world: WorldState, actorId: string, consumed?: { goodId: string; quantity: number }): boolean {
  return Object.entries(world.life?.inventories[actorId] ?? {}).some(([goodId, quantity]) =>
    quantity - (consumed?.goodId === goodId ? consumed.quantity : 0) > 0 && (world.life?.goods[goodId]?.nutrition ?? 0) >= 10);
}

/** Current physical shelter and private pantry knowledge; no commercial stock
 * queries or inferred knowledge about other people enter this context.
 * Earlier workloads retain their existing behavior until explicitly upgraded.
 */
export function shelterContext(world: WorldState, citizen: Citizen): ShelterContext {
  if (!world.mobility || !citizen.alive || !isUrbanResident(world, citizen.id)) return { shelteredAtHome: false, hasOwnedMeal: false };
  const home = world.buildings[citizen.homeId], region = home && world.regions[home.position.regionId];
  const shelteredAtHome = !!home && home.kind === 'home' && !!region && region.flood < .6 && region.fire < .25
    && citizen.position.regionId === home.position.regionId && !isInTransit(world, citizen.id)
    && Math.hypot(citizen.position.x - home.position.x, citizen.position.y - home.position.y) <= 4;
  const hasOwnedMeal = shelteredAtHome && ownedMealAvailable(world, citizen.id);
  return { shelteredAtHome, hasOwnedMeal };
}
