import { isUrbanResident } from './demography/selectors';
import { isPredictiveFoodWorkload } from './household-food';
import { isInTransit } from './mobility/routes';
import type { Building, Citizen, Position, WorldState } from './model';

const PREFIX = 'pantry:';
export const PANTRY_CAPACITY = 4;
export const PANTRY_MIN_NUTRITION = 10;

/** Stocks remain in the canonical inventory ledger. The compartment belongs
 * to one resident and remains at the home where it was filled. */
export function pantryInventoryId(actorId: string, homeId: string): string {
  return PREFIX + JSON.stringify([actorId, homeId]);
}

export function isPantryInventoryId(id: string): boolean {
  return id.startsWith(PREFIX);
}

export function pantryOwner(id: string): { actorId: string; homeId: string } | undefined {
  if (!isPantryInventoryId(id)) return undefined;
  try {
    const pair: unknown = JSON.parse(id.slice(PREFIX.length));
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') return undefined;
    const [actorId, homeId] = pair as [string, string];
    return id === pantryInventoryId(actorId, homeId) ? { actorId, homeId } : undefined;
  } catch {
    return undefined;
  }
}

interface PantryAccess {
  resident?: boolean;
  travelling?: boolean;
  busy?: boolean;
}

export function hasPantryAccess(world: WorldState, citizen: Citizen, staged: PantryAccess = {}): boolean {
  if (!isPredictiveFoodWorkload(world.simulationConfig?.workload) || !citizen.alive || citizen.age < 18) return false;
  if (!(staged.resident ?? isUrbanResident(world, citizen.id)) || (staged.travelling ?? isInTransit(world, citizen.id))) return false;
  if (staged.busy ?? !!world.life?.activeActions[citizen.id]) return false;
  return isAtSafePantry(world, citizen.position, world.buildings[citizen.homeId]);
}

export function isAtSafePantry(world: WorldState, at: Position, home: Building | undefined, reach = 4): boolean {
  const region = home && world.regions[home.position.regionId];
  return !!home && home.kind === 'home' && !!region && region.flood < .6 && region.fire < .25
    && at.regionId === home.position.regionId
    && Math.hypot(at.x - home.position.x, at.y - home.position.y) <= reach;
}

export function pantryAtHome(world: WorldState, citizen: Citizen): Readonly<Record<string, number>> | undefined {
  if (!hasPantryAccess(world, citizen)) return undefined;
  return world.life?.inventories[pantryInventoryId(citizen.id, citizen.homeId)];
}

export function pantryUnits(inventory?: Readonly<Record<string, number>>): number {
  let units = 0;
  if (inventory) for (const quantity of Object.values(inventory)) units += quantity;
  return units;
}
