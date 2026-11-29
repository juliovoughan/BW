import {
  freshFoodQuantity, isInTransit, isUrbanResident, nextFoodExpiry, PANTRY_MIN_NUTRITION, pantryInventoryId,
  type Citizen, type FailureReason, type Market, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { isMarketOpen, planPurchase } from '../economy/planning';
import type { HouseholdBudgetPlanner } from '../food/budget';
import { estimateFoodCoverage, foodCoverageLots, FOOD_NEED_PER_DAY } from '../food/coverage';
import { evaluateHouseholdSale, HOUSEHOLD_RESERVE_CAPACITY, type createHouseholdFoodMetrics } from '../food/household-provision';
import { ROUTINE_MEAL_MINUTES } from '../food/meals';
import { forecastProvisioning, hasProvisioningMeal, provisioningMealThreshold, provisioningPantryAccess, provisioningTiming, provisioningVisitWindow } from '../food/provisioning-forecast';
import { BUY_FOOD_RANGE_METRES, withinInteractionRange } from './interaction';

const DAY = 1440;
export const CHECKOUT_MINUTES = 1;

export interface FoodPurchaseRequest {
  goodId?: string;
  quantity?: number;
  uncoveredNutrition?: number;
  firstMealInMinutes?: number;
  needsMealNow?: boolean;
  /** Recompute a qualitative PNS request when it physically reaches checkout. */
  revalidateForecast?: boolean;
  onwardFareCents?: number;
  metrics?: ReturnType<typeof createHouseholdFoodMetrics>;
}

export type FoodPurchasePlan =
  | { ok: true; commands: WorldCommand[]; quantity: number; goodId: string; costCents: number }
  | { ok: false; reason: FailureReason | 'NO_PROVISIONING_NEEDED'; retryAt?: number; requiredCents?: number };

function nextOpening(market: Market, at: number): number | undefined {
  const minute = at % DAY;
  const openFor = (market.closesAt - market.opensAt + DAY) % DAY;
  const sinceOpen = (minute - market.opensAt + DAY) % DAY;
  if (openFor && sinceOpen >= openFor) return at + DAY - sinceOpen;
  // A business may be closed despite its advertised hours. The next visit
  // then depends on backoff and new evidence, rather than an invented opening.
  return undefined;
}

/** Point-of-sale execution contract. All origins share the household budget,
 * FEFO quote, reserve capacity and the existing atomic commerce transaction. */
export function planFoodPurchase(world: WorldState, citizen: Citizen, marketId: string, budget: HouseholdBudgetPlanner,
  request: FoodPurchaseRequest = {}): FoodPurchasePlan {
  const life = world.life, market = life?.markets[marketId], building = world.buildings[marketId];
  const actor = world.citizens[citizen.id];
  if (!life || !actor?.alive || !isUrbanResident(world, actor.id) || !market || !building) return { ok: false, reason: 'TARGET_UNAVAILABLE' };
  if (isInTransit(world, actor.id) || life.activeActions[actor.id] || actor.activity.kind !== 'idle' && actor.activity.until > world.time) {
    return { ok: false, reason: 'RESOURCE_RESERVED' };
  }
  const from = actor.position, to = building.position;
  if (!withinInteractionRange(from, { position: to, range: BUY_FOOD_RANGE_METRES })) {
    return { ok: false, reason: 'ACCESS_DENIED' };
  }
  if (request.quantity !== undefined && (!Number.isSafeInteger(request.quantity) || request.quantity < 1)
    || request.goodId !== undefined && (life.goods[request.goodId]?.nutrition ?? 0) < PANTRY_MIN_NUTRITION) {
    return { ok: false, reason: 'PRECONDITION_CHANGED' };
  }
  if (!isMarketOpen(world, marketId)) {
    const retryAt = nextOpening(market, world.time);
    return { ok: false, reason: 'SHOP_CLOSED', ...(retryAt !== undefined ? { retryAt } : {}) };
  }

  const home = world.buildings[actor.homeId]?.position;
  const timing = request.revalidateForecast && request.quantity === undefined ? provisioningTiming(world, actor) : undefined;
  const homeAccess = timing ? provisioningPantryAccess(world, actor, timing.isWorkTime)
    : home?.regionId === from.regionId ? Math.ceil(Math.hypot(home.x - from.x, home.y - from.y) / 78) : Infinity;
  const carried = foodCoverageLots(world, actor.id);
  const reserve = foodCoverageLots(world, pantryInventoryId(actor.id, actor.homeId), undefined, homeAccess);
  const ownedLots = [...carried, ...reserve];
  const ownedUnits = ownedLots.reduce((sum, lot) => sum + lot.quantity, 0);
  if (ownedUnits >= HOUSEHOLD_RESERVE_CAPACITY) return { ok: false, reason: 'NO_CAPACITY' };
  const threshold = timing ? provisioningMealThreshold(actor.brain) : 73;
  const projection = timing ? forecastProvisioning(world, actor, market, {
    timing, window: provisioningVisitWindow(market, world.time), distance: Math.hypot(to.x - from.x, to.y - from.y),
    finishesVisit: true, mealThreshold: threshold, ownedLots,
  }) : undefined;
  const firstMealInMinutes = projection?.firstMealInMinutes ?? request.firstMealInMinutes ?? ROUTINE_MEAL_MINUTES + CHECKOUT_MINUTES;
  const ownedNutrition = projection?.ownedNutrition ?? estimateFoodCoverage(ownedLots, DAY, firstMealInMinutes).nutrition;
  const uncoveredNutrition = projection?.forecast.uncoveredNutrition ?? request.uncoveredNutrition ?? Math.max(0, FOOD_NEED_PER_DAY - ownedNutrition);
  const needsMealNow = projection ? actor.needs.hunger >= threshold && !hasProvisioningMeal(ownedLots)
    : request.needsMealNow ?? (actor.needs.hunger >= threshold && !carried.some(lot => lot.expiresInMinutes > firstMealInMinutes));
  if (projection?.forecast.risk === 'low' && !needsMealNow) return { ok: false, reason: 'NO_PROVISIONING_NEEDED' };

  // Short-lived FEFO heads cannot be passed over to quote a fresher unit of
  // the same product. A different viable good can still be quoted.
  const prices: Record<string, number> = {};
  const mealThrough = world.time + CHECKOUT_MINUTES + ROUTINE_MEAL_MINUTES;
  for (const [goodId, cents] of Object.entries(market.prices)) {
    if (request.goodId !== undefined && goodId !== request.goodId || (life.goods[goodId]?.nutrition ?? 0) < PANTRY_MIN_NUTRITION
      || !Number.isSafeInteger(cents) || cents < 1) continue;
    const available = life.foodShelfLife ? (nextFoodExpiry(world, marketId, goodId) ?? 0) > mealThrough
      : freshFoodQuantity(world, marketId, goodId) > 0;
    if (available) prices[goodId] = cents;
  }
  if (!Object.keys(prices).length) {
    if (request.metrics) {
      const hasPhysicalFood = Object.entries(life.inventories[marketId] ?? {}).some(([goodId, quantity]) => quantity > 0
        && (request.goodId === undefined || request.goodId === goodId) && (life.goods[goodId]?.nutrition ?? 0) >= PANTRY_MIN_NUTRITION);
      if (hasPhysicalFood) request.metrics.retailExpiredStock++;
      else request.metrics.retailNoStock++;
    }
    return { ok: false, reason: 'ITEM_UNAVAILABLE' };
  }
  const result = evaluateHouseholdSale(world, actor, { ...market, prices }, {
    ownedUnits, ownedNutrition, ownedLots, firstMealInMinutes, uncoveredNutrition, needsMealNow,
    requestedGoodId: request.goodId, maxPurchaseUnits: request.quantity,
  }, { budget, onwardFareCents: request.onwardFareCents, metrics: request.metrics, onPlan() {} });
  if (!result.decision) return result.failure === 'INSUFFICIENT_FUNDS'
    ? { ok: false, reason: result.failure, requiredCents: result.requiredCents }
    : { ok: false, reason: 'PRECONDITION_CHANGED' };
  const { goodId, kind, quantity, costCents } = result.decision;
  const purchase = planPurchase(world, actor.id, marketId, goodId, quantity, kind);
  if (!purchase.ok) return { ok: false, reason: purchase.failure?.perceivedReason ?? 'PRECONDITION_CHANGED' };
  return { ok: true, goodId, quantity, costCents, commands: [...purchase.commands,
    { type: 'citizen.update', citizenId: actor.id, patch: { householdFood: result.snapshot } }] };
}
