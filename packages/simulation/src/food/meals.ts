import { earliestOwnedFood, freshFoodQuantity, pantryAtHome, pantryInventoryId, type Citizen, type WorldState } from '@blackwater/core';
import { planMeal } from '../economy/planning';

/** Coverage for the current decision, including a meal staged in its transaction. */
export function edibleGood(world: WorldState, inventory: Readonly<Record<string, number>> | undefined, spent?: string, ownerId?: string): string | undefined {
  let choice: string | undefined;
  let quantity = 0;
  for (const key of Object.keys(inventory ?? {})) {
    const available = ownerId && world.life?.foodShelfLife ? freshFoodQuantity(world, ownerId, key) : inventory![key]!;
    const remaining = available - Number(key === spent);
    if (remaining <= 0 || (world.life?.goods[key]?.nutrition ?? 0) < 10) continue;
    if (remaining > quantity || remaining === quantity && choice !== undefined && key < choice) {
      choice = key;
      quantity = remaining;
    }
  }
  return choice;
}

/** Meals consume existing property. Buying, carrying and storing are separate actions. */
export function planOwnedMeal(world: WorldState, citizen: Citizen): ReturnType<typeof planMeal> {
  if (world.life?.foodShelfLife) {
    const pantryId = pantryAtHome(world, citizen) ? pantryInventoryId(citizen.id, citizen.homeId) : undefined;
    const food = earliestOwnedFood(world, citizen.id, pantryId);
    return food ? { fed: true, nutrition: world.life.goods[food.goodId]!.nutrition, commands: [{
      type: 'economic.consume', actorId: citizen.id, goodId: food.goodId, quantity: 1,
      ...(food.ownerId === pantryId ? { pantry: true } : {}),
    }] } : { fed: false, commands: [] };
  }
  const carried = planMeal(world, citizen.id, []);
  if (carried.fed) return carried;
  const goodId = edibleGood(world, pantryAtHome(world, citizen));
  if (!goodId) return { fed: false, commands: [] };
  return { fed: true, nutrition: world.life!.goods[goodId]!.nutrition,
    commands: [{ type: 'economic.consume', actorId: citizen.id, goodId, quantity: 1, pantry: true }] };
}

export function createFoodMetrics() {
  return {
    forecasts: 0, raisedPriority: 0, purchases: 0, purchasedUnits: 0, storedUnits: 0,
    carriedMeals: 0, pantryMeals: 0, immediateMeals: 0, recoveryMeals: 0, forecastsCancelled: 0,
    provisionFailures: 0, arpTriggers: 0, blockedChecks: 0, householdStockouts: 0,
    forecastMs: 0, provisionMs: 0, pantryMs: 0, failureReasons: {} as Record<string, number>,
  };
}
