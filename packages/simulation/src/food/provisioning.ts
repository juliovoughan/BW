import {
  actionLevel, freshFoodQuantity, hasPantryAccess, isInTransit, isUrbanResident, PANTRY_CAPACITY, PANTRY_MIN_NUTRITION, pantryInventoryId,
  type ActionFailure, type Building, type Citizen, type FailureReason, type HouseholdFoodRecord, type Market, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { isMarketOpen, planPurchase } from '../economy/planning';
import { foodCoverageLots } from './coverage';
import type { FoodForecast } from './forecast';
import { evaluateHouseholdSale, HOUSEHOLD_RESERVE_CAPACITY, type HouseholdProvisioning } from './household-provision';
import { closesSoon, forecastProvisioning, hasProvisioningMeal, provisioningPantryAccess, provisioningTiming, provisioningVisitWindow } from './provisioning-forecast';
import { marketCanSupplyMeal } from './retry';

export interface ProvisioningContext {
  storm: boolean;
  isNight: boolean;
  isWorkTime: boolean;
  mealThreshold: number;
  plannedConsumption?: { goodId: string; pantry?: true };
  canAttempt?: (marketId: string, immediateMeal: boolean) => boolean;
  onForecast?: (forecast: FoodForecast, elapsedMs: number) => void;
  household?: HouseholdProvisioning;
  requestOnly?: boolean;
}

export type ProvisionDecision =
  | { kind: 'travel'; targetId: string; forecast: FoodForecast }
  | { kind: 'request'; targetId: string; forecast: FoodForecast; immediate: boolean; earliestStart?: number }
  | { kind: 'purchase'; targetId: string; commands: WorldCommand[]; forecast: FoodForecast; quantity: number; household?: HouseholdFoodRecord }
  | { kind: 'failure'; failure: ActionFailure; forecast: FoodForecast; deferPurchase?: true }
  | { kind: 'store'; commands: WorldCommand[]; quantity: number };

const PURCHASE_RADIUS = 4;
const MAX_RESERVE_UNITS = 3;

interface FoodHolding { units: number; nutrition: number }
function holdings(world: WorldState, ownerId: string, consumedGoodId?: string): FoodHolding {
  let units = 0, nutrition = 0;
  for (const [id, count] of Object.entries(world.life?.inventories[ownerId] ?? {})) {
    const food = world.life?.goods[id];
    if (!food || food.nutrition < PANTRY_MIN_NUTRITION) continue;
    const available = world.life?.foodShelfLife ? freshFoodQuantity(world, ownerId, id) : count;
    const remaining = Math.max(0, available - Number(consumedGoodId === id));
    if (!remaining) continue;
    units += remaining;
    nutrition += remaining * food.nutrition;
  }
  return { units, nutrition };
}

/** A resident recognises the original public regional store and nearby shops.
 * Advertised hours are known; live prices, stock and solvency are read only
 * once the resident is at the point of sale. A remote new shop is not discoverable here.
 */
function visitTarget(world: WorldState, citizen: Citizen, marketIds: readonly string[], home: Building | undefined) {
  const life = world.life!;
  const observationRadius = world.society?.settings.interactionRadius ?? 80;
  const familiarId = home && `work-${home.position.regionId}-0001`;
  let result: { building: Building; market: Market; distance: number; window: ReturnType<typeof provisioningVisitWindow>; ready: boolean } | undefined;
  for (const id of marketIds) {
    const building = world.buildings[id], market = life.markets[id];
    if (!building || !market || building.position.regionId !== citizen.position.regionId) continue;
    const distance = Math.hypot(building.position.x - citizen.position.x, building.position.y - citizen.position.y);
    if (id !== familiarId && distance > observationRadius) continue;
    const window = provisioningVisitWindow(market, world.time);
    const ready = window.untilClose > Math.max(0, distance <= PURCHASE_RADIUS ? 0 : Math.ceil(distance / 80));
    if (!result || (ready && !result.ready) || ready === result.ready && (
      (ready ? distance < result.distance : window.nextOpen < result.window.nextOpen)
      || (ready ? distance === result.distance : window.nextOpen === result.window.nextOpen) && id < result.building.id
    )) result = { building, market, distance, window, ready };
  }
  return result;
}

function stockAtHome(citizen: Citizen, world: WorldState, carried: FoodHolding, reserve: FoodHolding, context: ProvisioningContext, shiftStart?: number): ProvisionDecision | undefined {
  if (!carried.units || reserve.units >= PANTRY_CAPACITY || !hasPantryAccess(world, citizen)) return undefined;
  // Keep a serving to carry into the next imminent work commitment.
  const nearShift = shiftStart !== undefined && shiftStart >= world.time && shiftStart - world.time <= (context.household ? 120 : 60);
  const keep = nearShift ? context.household ? 2 : 1 : 0;
  let available = Math.min(carried.units - keep, PANTRY_CAPACITY - reserve.units);
  const initial = Math.max(0, available);
  const commands: WorldCommand[] = [];
  const inventory = world.life!.inventories[citizen.id] ?? {};
  for (const goodId of Object.keys(inventory).sort()) {
    if (available <= 0) break;
    if ((world.life!.goods[goodId]?.nutrition ?? 0) < PANTRY_MIN_NUTRITION) continue;
    const consumed = !context.plannedConsumption?.pantry && context.plannedConsumption?.goodId === goodId ? 1 : 0;
    const units = context.household ? freshFoodQuantity(world, citizen.id, goodId) : inventory[goodId]!;
    const quantity = Math.min(available, Math.max(0, units - consumed));
    if (!quantity) continue;
    commands.push({ type: 'pantry.store', actorId: citizen.id, goodId, quantity });
    available -= quantity;
  }
  if (commands.length) return { kind: 'store', commands, quantity: initial - available };
  return undefined;
}

/** Calculate a bounded provisioning action. Commit these commands through the
 * state resolver. Purchasing, storing and consumption are three distinct events.
 */
export function planProvisioning(world: WorldState, citizen: Citizen, marketIds: readonly string[], context: ProvisioningContext): ProvisionDecision | undefined {
  const life = world.life;
  if (!life || !world.economics || !citizen.alive || !isUrbanResident(world, citizen.id)
    || isInTransit(world, citizen.id) || life.activeActions[citizen.id]
    || citizen.activity.kind !== 'idle' && citizen.activity.until > world.time) return undefined;
  const at = world.time;
  const home = world.buildings[citizen.homeId];
  const pantryId = pantryInventoryId(citizen.id, citizen.homeId);
  const usedCarried = context.plannedConsumption?.pantry ? undefined : context.plannedConsumption?.goodId;
  const usedPantry = context.plannedConsumption?.pantry ? context.plannedConsumption.goodId : undefined;
  const carried = holdings(world, citizen.id, usedCarried);
  const reserve = holdings(world, pantryId, usedPantry);
  const timing = provisioningTiming(world, citizen);
  const store = stockAtHome(citizen, world, carried, reserve, context, timing.shiftStart);
  if (store) return store;
  const capacity = context.household ? HOUSEHOLD_RESERVE_CAPACITY : MAX_RESERVE_UNITS;
  if (context.storm || context.isNight || carried.units + reserve.units >= capacity) return undefined;

  // Count household food when the resident can reach home between commitments.
  // It stays physically inaccessible away from home regardless of this estimate.
  const reserveAccess = reserve.units ? provisioningPantryAccess(world, citizen, context.isWorkTime) : Infinity;
  const reserveReachable = Number.isFinite(reserveAccess);
  const knownPantryNutrition = reserveReachable ? reserve.nutrition : 0;
  const ownedLots = context.household ? [
    ...(carried.units ? foodCoverageLots(world, citizen.id, usedCarried) : []),
    ...(reserveReachable && reserve.units ? foodCoverageLots(world, pantryId, usedPantry, reserveAccess) : []),
  ] : undefined;
  const canFinishOwnedMeal = ownedLots ? hasProvisioningMeal(ownedLots)
    : carried.nutrition + knownPantryNutrition > 0;
  const needsMealNow = citizen.needs.hunger >= context.mealThreshold && !canFinishOwnedMeal;
  const nearShift = timing.shiftStart !== undefined && timing.shiftEnd !== undefined && timing.shiftStart - at <= 60;
  const journey = world.mobility?.journeys[citizen.id];
  const shopArrival = journey?.purpose === 'shop' && journey.status === 'arrived' && journey.arrivedAt === at ? journey.destinationId : undefined;
  const workStop = context.household?.workDeparture && citizen.needs.hunger < 90;
  if (context.isWorkTime && !needsMealNow && !shopArrival && !workStop) return undefined;
  const target = visitTarget(world, citizen, context.household?.stopMarketId ? [context.household.stopMarketId] : marketIds, home);
  if (!target) return undefined;
  const { building, market, distance, window } = target;
  const finishingVisit = shopArrival === building.id && distance <= PURCHASE_RADIUS;
  // A completed arrival can finish a purchase at the counter, but may
  // not turn an active shift into a fresh journey toward another store.
  if (context.isWorkTime && !needsMealNow && !finishingVisit && !workStop) return undefined;
  const nearClosing = closesSoon(citizen, window.untilClose);
  if (!needsMealNow && !nearClosing && !nearShift && !finishingVisit && !workStop) return undefined;

  const forecastStartedAt = context.onForecast ? performance.now() : 0;
  const { forecast, firstMealInMinutes, ownedNutrition } = forecastProvisioning(world, citizen, market, {
    timing, window, distance, finishesVisit: finishingVisit || !!workStop, mealThreshold: context.mealThreshold,
    ownedLots, carriedNutrition: carried.nutrition, pantryNutrition: knownPantryNutrition,
  });
  context.onForecast?.(forecast, performance.now() - forecastStartedAt);
  if (!needsMealNow && forecast.risk === 'low') return undefined;
  const maxToBuy = context.household ? capacity - carried.units - reserve.units
    : Math.min(MAX_RESERVE_UNITS, Math.max(Number(needsMealNow), forecast.reserveTarget)) - carried.units - reserve.units;
  if (maxToBuy <= 0) return undefined;
  if (context.canAttempt && !context.canAttempt(building.id, needsMealNow)) return undefined;
  if (context.requestOnly) return { kind: 'request', targetId: building.id, forecast, immediate: needsMealNow,
    ...(!target.ready ? { earliestStart: window.nextOpen } : {}) };

  const failure = (reason: FailureReason, deferPurchase = false): ProvisionDecision => ({
    kind: 'failure', forecast,
    ...(deferPurchase ? { deferPurchase: true as const } : {}),
    failure: {
      id: `${citizen.id}:provision:${at}:${building.id}`, actorId: citizen.id, at,
      action: 'eat', level: context.household && !needsMealNow && forecast.risk !== 'critical' ? actionLevel('buy-food') : actionLevel('obtain-meal'),
      priority: citizen.needs.hunger >= 90 || forecast.risk === 'critical' ? 'CRITICAL' : 'HIGH',
      trueReason: reason, perceivedReason: reason, observableByActor: true, perceivedTargetId: building.id,
    },
  });
  const cash = world.accounts[citizen.accountId]?.balanceCents ?? 0;
  if (!target.ready) {
    // The advertised schedule is sufficient to wait. Emit a real failure only
    // for someone who reached the counter and still needs a meal.
    return distance <= PURCHASE_RADIUS && needsMealNow && (!window.untilClose || !isMarketOpen(world, building.id))
      ? failure('SHOP_CLOSED', !!context.household) : undefined;
  }
  if (!cash) return needsMealNow || forecast.risk === 'critical' ? failure('INSUFFICIENT_FUNDS') : undefined;
  if (distance > PURCHASE_RADIUS) return { kind: 'travel', targetId: building.id, forecast };
  if (!isMarketOpen(world, building.id)) return failure('SHOP_CLOSED', !!context.household);

  if (context.household) {
    const priced = evaluateHouseholdSale(world, citizen, market, {
      ownedUnits: carried.units + reserve.units, ownedNutrition,
      uncoveredNutrition: forecast.uncoveredNutrition, needsMealNow, ownedLots, firstMealInMinutes,
    }, context.household);
    if (!priced.decision) {
      if (!needsMealNow && forecast.risk !== 'critical') return undefined;
      if (priced.failure !== 'ITEM_UNAVAILABLE') return failure(priced.failure);
      return marketCanSupplyMeal(world, building.id) ? failure('PRECONDITION_CHANGED') : failure('ITEM_UNAVAILABLE', true);
    }
    const { goodId, quantity, kind } = priced.decision;
    const purchase = planPurchase(world, citizen.id, building.id, goodId, quantity, kind);
    if (!purchase.ok) {
      const reason = purchase.failure?.perceivedReason ?? 'UNKNOWN_FAILURE';
      return failure(reason, reason === 'SHOP_CLOSED' || reason === 'ITEM_UNAVAILABLE' && !marketCanSupplyMeal(world, building.id));
    }
    return { kind: 'purchase', targetId: building.id, commands: purchase.commands, forecast, quantity, household: priced.snapshot };
  }

  let stocked = false, affordable = false;
  const offers = Object.values(life.goods).filter(good => good.nutrition >= PANTRY_MIN_NUTRITION && Number.isSafeInteger(market.prices[good.id]) && market.prices[good.id]! > 0);
  offers.sort((a, b) => market.prices[a.id]! / a.nutrition - market.prices[b.id]! / b.nutrition || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const good of offers) {
    const price = market.prices[good.id]!, stock = life.inventories[building.id]?.[good.id] ?? 0;
    if (stock <= 0) continue;
    stocked = true;
    if (cash < price) continue;
    affordable = true;
    const firstServing = needsMealNow || forecast.risk === 'critical' && !carried.units && !reserve.units ? price : 0;
    const budget = Math.max(Math.floor(cash / 4), firstServing);
    const quantity = Math.min(maxToBuy, stock, Math.floor(budget / price),
      Math.max(Number(needsMealNow), Math.ceil(forecast.uncoveredNutrition / good.nutrition)));
    if (quantity <= 0) continue;
    const plan = planPurchase(world, citizen.id, building.id, good.id, quantity);
    if (!plan.ok) return failure(plan.failure?.perceivedReason ?? 'UNKNOWN_FAILURE');
    return { kind: 'purchase', targetId: building.id, commands: plan.commands, forecast, quantity };
  }
  if (!stocked) return needsMealNow || forecast.risk === 'critical' ? failure('ITEM_UNAVAILABLE') : undefined;
  if (!affordable) return needsMealNow || forecast.risk === 'critical' ? failure('INSUFFICIENT_FUNDS') : undefined;
  return undefined;
}
