import { hasPantryAccess, pantryAtHome, pantryInventoryId, type ActionIntent, type Activity, type Citizen, type WorldState } from '@blackwater/core';
import { edibleGood, ROUTINE_MEAL_MINUTES } from '../food/meals';
import { shelterContext } from '../population/shelter-context';

export function harmfulWeather(world: WorldState, citizen: Citizen): boolean {
  const region = world.regions[citizen.position.regionId]!;
  return region.weather.condition === 'storm' || region.flood >= .6 || region.fire >= .25;
}

export function hasMealHere(world: WorldState, citizen: Citizen): boolean {
  const at = world.time + ROUTINE_MEAL_MINUTES;
  return !!(edibleGood(world, world.life?.inventories[citizen.id], undefined, citizen.id, at)
    ?? edibleGood(world, pantryAtHome(world, citizen), undefined, pantryInventoryId(citizen.id, citizen.homeId), at));
}

export function mealDestination(world: WorldState, citizen: Citizen): string | undefined {
  if (hasMealHere(world, citizen)) return undefined;
  return edibleGood(world, world.life?.inventories[pantryInventoryId(citizen.id, citizen.homeId)], undefined,
    pantryInventoryId(citizen.id, citizen.homeId), world.time + ROUTINE_MEAL_MINUTES) ? citizen.homeId : undefined;
}

export const activityForIntent = {
  work: 'working', eat: 'eating', rest: 'sleeping', shelter: 'sheltering', socialize: 'socializing',
} as const satisfies Partial<Record<ActionIntent['type'], Activity['kind']>>;

export function routineActivity(world: WorldState, citizen: Citizen, intent: ActionIntent): Activity | undefined {
  const startedAt = world.time, minute = startedAt % 1440;
  let kind: Activity['kind'];
  let duration: number;
  switch (intent.type) {
    case 'eat':
      if (!hasMealHere(world, citizen) || harmfulWeather(world, citizen) && !shelterContext(world, citizen).shelteredAtHome) return undefined;
      kind = 'eating'; duration = ROUTINE_MEAL_MINUTES;
      break;
    case 'work': {
      const job = world.life?.jobs[citizen.id];
      if (!job || job.workplaceId !== intent.targetId || harmfulWeather(world, citizen)) return undefined;
      const shift = (job.endMinute - job.startMinute + 1440) % 1440 || 1440;
      const worked = (minute - job.startMinute + 1440) % 1440;
      if (worked >= shift) return undefined;
      kind = 'working'; duration = Math.min(intent.expectedDuration ?? 60, shift - worked);
      break;
    }
    case 'rest':
      if (!hasPantryAccess(world, citizen) || harmfulWeather(world, citizen) && !shelterContext(world, citizen).shelteredAtHome) return undefined;
      kind = 'sleeping'; duration = minute >= 1320 ? 1440 - minute + 390 : minute < 390 ? 390 - minute : 90;
      break;
    case 'shelter':
      if (!harmfulWeather(world, citizen)) return undefined;
      kind = 'sheltering'; duration = 20;
      break;
    case 'socialize':
      if (harmfulWeather(world, citizen)) return undefined;
      kind = 'socializing'; duration = 30;
      break;
    default: return undefined;
  }
  return { kind, startedAt, until: startedAt + Math.max(1, duration), ...(intent.targetId ? { targetId: intent.targetId } : {}) };
}
