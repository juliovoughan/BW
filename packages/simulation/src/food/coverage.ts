import { PANTRY_MIN_NUTRITION, type WorldState } from '@blackwater/core';
import { ROUTINE_MEAL_MINUTES } from './meals';

const DAY = 1440;
// Same daily allowance used by the food strategy before lot-aware projections.
export const FOOD_NEED_PER_DAY = (DAY - 510) * .07 + 510 * .035;
export const MEAL_SETTLEMENT_MINUTES = ROUTINE_MEAL_MINUTES;

/** Read-only planning view of a physical lot. All times are relative to the decision. */
export interface FoodCoverageLot {
  quantity: number;
  nutrition: number;
  expiresInMinutes: number;
  /** Match the meal selection tie-break when two different foods have the same expiry. */
  goodId?: string;
  /** Time until physical access, excluding meal settlement. */
  availableInMinutes?: number;
}

/** Ordered FEFO prefix from one inventory item. Applies a staged consumption only
 * to its oldest valid lot. Quoting does not reserve or change any physical stock. */
export function foodCoverageLotsForGood(world: WorldState, ownerId: string, goodId: string,
  limit = Infinity, consumed = 0, availableInMinutes = 0): FoodCoverageLot[] {
  const life = world.life;
  const nutrition = life?.goods[goodId]?.nutrition ?? 0;
  if (nutrition < PANTRY_MIN_NUTRITION || limit <= 0) return [];

  if (!life?.foodShelfLife) {
    const quantity = Math.min(limit, (life?.inventories[ownerId]?.[goodId] ?? 0) - consumed);
    return quantity > 0 ? [{ goodId, quantity, nutrition, expiresInMinutes: Infinity, availableInMinutes }] : [];
  }

  const result: FoodCoverageLot[] = [];
  let remaining = limit;
  for (const lot of life.foodShelfLife.lots[ownerId]?.[goodId] ?? []) {
    if (lot[0] <= world.time) continue;
    const used = Math.min(lot[1], consumed);
    consumed -= used;
    const quantity = Math.min(remaining, lot[1] - used);
    if (quantity <= 0) continue;
    result.push({ goodId, quantity, nutrition, expiresInMinutes: lot[0] - world.time, availableInMinutes });
    remaining -= quantity;
    if (remaining === 0) break;
  }
  return result;
}

export function foodCoverageLots(world: WorldState, ownerId: string, consumedGoodId?: string,
  availableInMinutes = 0): FoodCoverageLot[] {
  const life = world.life;
  const goods = life?.foodShelfLife ? life.foodShelfLife.lots[ownerId] : life?.inventories[ownerId];
  const result: FoodCoverageLot[] = [];
  for (const goodId of Object.keys(goods ?? {}).sort()) {
    result.push(...foodCoverageLotsForGood(world, ownerId, goodId, Infinity, Number(goodId === consumedGoodId), availableInMinutes));
  }
  return result;
}

interface Coverage {
  units: number;
  nutrition: number;
  /** Usable nutrition expressed as usual demand time. Does not assume uninterrupted access. */
  coverageMinutes: number;
}

/** Estimate whole servings on a clock without allocating or iterating once per serving.
 * A later arrival can preempt the current lot only if it expires first. The strict
 * expiry boundary matches the resolver, which checks freshness at meal completion. */
export function estimateFoodCoverage(lots: readonly FoodCoverageLot[], horizonMinutes: number,
  firstMealInMinutes = MEAL_SETTLEMENT_MINUTES,
  observeConsumption?: (index: number, quantity: number, lastMealAt: number) => void): Coverage {
  let mealAt = Math.max(MEAL_SETTLEMENT_MINUTES, firstMealInMinutes);
  if (horizonMinutes < mealAt || !lots.length) return { units: 0, nutrition: 0, coverageMinutes: 0 };

  const ordered = lots.map((lot, index) => ({ ...lot, index, available: lot.availableInMinutes
    ? lot.availableInMinutes + MEAL_SETTLEMENT_MINUTES : 0 }));
  ordered.sort((a, b) => {
    if (a.expiresInMinutes !== b.expiresInMinutes) return a.expiresInMinutes - b.expiresInMinutes;
    const keyA = a.goodId ?? '', keyB = b.goodId ?? '';
    return keyA < keyB ? -1 : keyA > keyB ? 1 : a.index - b.index;
  });
  let units = 0;
  let nutrition = 0;
  while (mealAt <= horizonMinutes) {
    let nextAccess = Infinity;
    let found = false;
    for (const lot of ordered) {
      if (lot.quantity <= 0 || lot.nutrition <= 0 || lot.expiresInMinutes <= Math.max(mealAt, lot.available)) continue;
      if (lot.available > mealAt) {
        nextAccess = Math.min(nextAccess, lot.available);
        continue;
      }
      const interval = lot.nutrition * DAY / FOOD_NEED_PER_DAY;
      const available = Math.min(lot.quantity, Math.ceil((Math.min(nextAccess, lot.expiresInMinutes) - mealAt) / interval),
        1 + Math.floor((horizonMinutes - mealAt) / interval));
      units += available;
      nutrition += available * lot.nutrition;
      observeConsumption?.(lot.index, available, mealAt + (available - 1) * interval);
      lot.quantity -= available;
      mealAt += available * interval;
      found = true;
      break;
    }
    if (!found) {
      if (!Number.isFinite(nextAccess)) break;
      mealAt = nextAccess;
    }
  }
  return { units, nutrition, coverageMinutes: Math.round(nutrition * DAY / FOOD_NEED_PER_DAY) };
}
