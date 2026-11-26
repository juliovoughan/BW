import {
  actionLevel, freshFoodQuantity, hasPantryAccess, isInTransit, isUrbanResident, PANTRY_CAPACITY, PANTRY_MIN_NUTRITION, pantryInventoryId,
  type ActionFailure, type Building, type Citizen, type FailureReason, type HouseholdFoodRecord, type Market, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { isMarketOpen, planPurchase } from '../economy/planning';
import { estimateFoodCoverage, foodCoverageLots } from './coverage';
import { forecastFood, type FoodForecast } from './forecast';
import { evaluateHouseholdSale, HOUSEHOLD_RESERVE_CAPACITY, type HouseholdProvisioning } from './household-provision';
import { ROUTINE_MEAL_MINUTES } from './meals';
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

const DAY = 1440;
const SLEEP_START = 1320;
const SLEEP_END = 390;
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

interface VisitWindow { untilClose: number; nextOpen: number }
function visitWindow(market: Market, at: number): VisitWindow {
  const clock = at % DAY;
  if (market.opensAt === market.closesAt) return { untilClose: DAY, nextOpen: at };
  const length = (market.closesAt - market.opensAt + DAY) % DAY;
  const sinceOpening = (clock - market.opensAt + DAY) % DAY;
  return { untilClose: sinceOpening < length ? length - sinceOpening : 0, nextOpen: at + DAY - sinceOpening };
}

/** A resident recognises the original public regional store and nearby shops.
 * Advertised hours are known; live prices, stock and solvency are read only
 * once the resident is at the point of sale. A remote new shop is not discoverable here.
 */
function visitTarget(world: WorldState, citizen: Citizen, marketIds: readonly string[], home: Building | undefined) {
  const life = world.life!;
  const observationRadius = world.society?.settings.interactionRadius ?? 80;
  const familiarId = home && `work-${home.position.regionId}-0001`;
  let result: { building: Building; market: Market; distance: number; window: VisitWindow; ready: boolean } | undefined;
  for (const id of marketIds) {
    const building = world.buildings[id], market = life.markets[id];
    if (!building || !market || building.position.regionId !== citizen.position.regionId) continue;
    const distance = Math.hypot(building.position.x - citizen.position.x, building.position.y - citizen.position.y);
    if (id !== familiarId && distance > observationRadius) continue;
    const window = visitWindow(market, world.time);
    const ready = window.untilClose > Math.max(0, distance <= PURCHASE_RADIUS ? 0 : Math.ceil(distance / 80));
    if (!result || (ready && !result.ready) || ready === result.ready && (
      (ready ? distance < result.distance : window.nextOpen < result.window.nextOpen)
      || (ready ? distance === result.distance : window.nextOpen === result.window.nextOpen) && id < result.building.id
    )) result = { building, market, distance, window, ready };
  }
  return result;
}

/** Use the current job and the existing 22:00–06:30 sleep timetable.
 * Shift boundaries are mathematical expectations, never peeks at future tasks.
 */
function timePlan(world: WorldState, citizen: Citizen) {
  const midnight = world.time - world.time % DAY;
  const contract = world.life!.jobs[citizen.id];
  const shiftStart = contract ? midnight + contract.startMinute + (world.time > midnight + contract.startMinute ? DAY : 0) : undefined;
  const shiftDuration = contract ? ((contract.endMinute - contract.startMinute + DAY) % DAY || DAY) : 0;
  const shiftEnd = shiftStart === undefined ? undefined : shiftStart + shiftDuration;
  const lastShiftStart = contract && midnight + contract.startMinute <= world.time
    ? midnight + contract.startMinute : contract ? midnight - DAY + contract.startMinute : undefined;
  const activeShiftEnd = lastShiftStart === undefined ? undefined : lastShiftStart + shiftDuration;
  const sleepStart = world.time % DAY < SLEEP_END ? midnight - DAY + SLEEP_START : midnight + SLEEP_START;
  return { shiftStart, shiftEnd, activeShiftEnd, sleepStart, sleepEnd: sleepStart + DAY - SLEEP_START + SLEEP_END };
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
  const timing = timePlan(world, citizen);
  const store = stockAtHome(citizen, world, carried, reserve, context, timing.shiftStart);
  if (store) return store;
  const capacity = context.household ? HOUSEHOLD_RESERVE_CAPACITY : MAX_RESERVE_UNITS;
  if (context.storm || context.isNight || carried.units + reserve.units >= capacity) return undefined;

  // Count household food when the resident can reach home between commitments.
  // It stays physically inaccessible away from home regardless of this estimate.
  const pantryHere = home && hasPantryAccess(world, citizen);
  const reserveReachable = home && (pantryHere || !context.isWorkTime
    && home.position.regionId === citizen.position.regionId);
  const knownPantryNutrition = reserveReachable ? reserve.nutrition : 0;
  const ownedLots = context.household ? [
    ...(carried.units ? foodCoverageLots(world, citizen.id, usedCarried) : []),
    ...(reserveReachable && reserve.units ? foodCoverageLots(world, pantryId, usedPantry,
      pantryHere ? 0 : Math.ceil(Math.hypot(home.position.x - citizen.position.x, home.position.y - citizen.position.y) / 80)) : []),
  ] : undefined;
  const canFinishOwnedMeal = ownedLots ? ownedLots.some(lot => lot.expiresInMinutes > (lot.availableInMinutes ?? 0) + ROUTINE_MEAL_MINUTES)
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
  const lead = 150 + Math.floor(citizen.personality.diligence * .6);
  const nearClosing = window.untilClose > 0 && window.untilClose <= lead;
  if (!needsMealNow && !nearClosing && !nearShift && !finishingVisit && !workStop) return undefined;

  const arrivalFromHere = Math.max(1, Math.ceil(distance / 80));
  // Estimate the next opportunity after the period this purchase would cover.
  // Near closing it is the next opening; on an upcoming shift it cannot be
  // inside the shift. No forecasting of real future stock or market prices.
  let nextChance = nearClosing || !window.untilClose ? window.nextOpen + arrivalFromHere : at + 20;
  const shiftConflict = (finishingVisit || workStop) && timing.activeShiftEnd !== undefined && timing.activeShiftEnd > at
    ? timing.activeShiftEnd
    : timing.shiftStart !== undefined && (nearShift || timing.shiftStart <= nextChance) ? timing.shiftEnd : undefined;
  if (shiftConflict !== undefined && shiftConflict > nextChance) {
    const afterShift = shiftConflict + arrivalFromHere;
    const afterWindow = visitWindow(market, afterShift);
    nextChance = afterWindow.untilClose > 0 ? afterShift : afterWindow.nextOpen + arrivalFromHere;
  }
  const forecastStartedAt = context.onForecast ? performance.now() : 0;
  const firstMealInMinutes = ROUTINE_MEAL_MINUTES + Math.max(0, Math.ceil((context.mealThreshold - citizen.needs.hunger) / .07));
  const effectiveNutrition = ownedLots ? estimateFoodCoverage(ownedLots, Math.min(DAY, nextChance - at + 20), firstMealInMinutes).nutrition
    : carried.nutrition + knownPantryNutrition;
  const forecastInput = {
    at, hunger: citizen.needs.hunger, carriedNutrition: ownedLots ? effectiveNutrition : carried.nutrition,
    pantryNutrition: ownedLots ? 0 : knownPantryNutrition,
    mealNutrition: life.goods.bread?.nutrition ?? 40, nextOpportunityAt: nextChance,
    sleepStartsAt: timing.sleepStart, sleepEndsAt: timing.sleepEnd, marginMinutes: 20,
  };
  const forecast = forecastFood(forecastInput);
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
      ownedUnits: carried.units + reserve.units, ownedNutrition: effectiveNutrition,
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
