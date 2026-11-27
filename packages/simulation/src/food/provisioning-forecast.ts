import { hasPantryAccess, type Citizen, type Market, type WorldState } from '@blackwater/core';
import { estimateFoodCoverage, type FoodCoverageLot } from './coverage';
import { forecastFood } from './forecast';
import { ROUTINE_MEAL_MINUTES } from './meals';

const DAY = 1440;
const SLEEP_START = 1320;
const SLEEP_END = 390;

export function provisioningMealThreshold(brain: Citizen['brain']): number {
  return brain === 'individual' ? 56 : brain === 'batch' ? 73 : 76;
}

export function provisioningVisitWindow(market: Market, at: number) {
  const clock = at % DAY;
  if (market.opensAt === market.closesAt) return { untilClose: DAY, nextOpen: at };
  const length = (market.closesAt - market.opensAt + DAY) % DAY;
  const sinceOpening = (clock - market.opensAt + DAY) % DAY;
  return { untilClose: sinceOpening < length ? length - sinceOpening : 0, nextOpen: at + DAY - sinceOpening };
}

/** Work and ordinary sleep commitments bound the next opportunity. */
export function provisioningTiming(world: WorldState, citizen: Citizen) {
  const midnight = world.time - world.time % DAY;
  const contract = world.life?.jobs[citizen.id];
  const shiftStart = contract ? midnight + contract.startMinute + (world.time > midnight + contract.startMinute ? DAY : 0) : undefined;
  const shiftDuration = contract ? ((contract.endMinute - contract.startMinute + DAY) % DAY || DAY) : 0;
  const shiftEnd = shiftStart === undefined ? undefined : shiftStart + shiftDuration;
  const lastShiftStart = contract && midnight + contract.startMinute <= world.time
    ? midnight + contract.startMinute : contract ? midnight - DAY + contract.startMinute : undefined;
  const activeShiftEnd = lastShiftStart === undefined ? undefined : lastShiftStart + shiftDuration;
  const sleepStart = world.time % DAY < SLEEP_END ? midnight - DAY + SLEEP_START : midnight + SLEEP_START;
  return { shiftStart, shiftEnd, activeShiftEnd, sleepStart, sleepEnd: sleepStart + DAY - SLEEP_START + SLEEP_END,
    isWorkTime: activeShiftEnd !== undefined && world.time < activeShiftEnd };
}

/** The visit can project usable pantry food without treating it as physically carried. */
export function provisioningPantryAccess(world: WorldState, citizen: Citizen, workTime: boolean) {
  const home = world.buildings[citizen.homeId]?.position;
  if (!home) return Infinity;
  if (hasPantryAccess(world, citizen)) return 0;
  if (workTime || home.regionId !== citizen.position.regionId) return Infinity;
  return Math.ceil(Math.hypot(home.x - citizen.position.x, home.y - citizen.position.y) / 80);
}

export function hasProvisioningMeal(lots: readonly FoodCoverageLot[]): boolean {
  return lots.some(lot => lot.expiresInMinutes > (lot.availableInMinutes ?? 0) + ROUTINE_MEAL_MINUTES);
}

export function closesSoon(citizen: Citizen, untilClose: number): boolean {
  return untilClose > 0 && untilClose <= 150 + Math.floor(citizen.personality.diligence * .6);
}

interface ProvisioningForecastContext {
  timing: ReturnType<typeof provisioningTiming>;
  window: ReturnType<typeof provisioningVisitWindow>;
  distance: number;
  finishesVisit: boolean;
  mealThreshold: number;
  ownedLots?: readonly FoodCoverageLot[];
  carriedNutrition?: number;
  pantryNutrition?: number;
}

/** Shared calculation for PNS and a later checkout. The only inventory input
 * is the supplied projection of owned lots from the current state. */
export function forecastProvisioning(world: WorldState, citizen: Citizen, market: Market, context: ProvisioningForecastContext) {
  const at = world.time;
  const { timing, window, ownedLots } = context;
  const arrivalFromHere = Math.max(1, Math.ceil(context.distance / 80));
  let nextChance = closesSoon(citizen, window.untilClose) || !window.untilClose ? window.nextOpen + arrivalFromHere : at + 20;
  const shiftConflict = context.finishesVisit && timing.activeShiftEnd !== undefined && timing.activeShiftEnd > at
    ? timing.activeShiftEnd : timing.shiftStart !== undefined && (timing.shiftStart - at <= 60 || timing.shiftStart <= nextChance)
      ? timing.shiftEnd : undefined;
  if (shiftConflict !== undefined && shiftConflict > nextChance) {
    const afterShift = shiftConflict + arrivalFromHere;
    const afterWindow = provisioningVisitWindow(market, afterShift);
    nextChance = afterWindow.untilClose > 0 ? afterShift : afterWindow.nextOpen + arrivalFromHere;
  }
  const firstMealInMinutes = ROUTINE_MEAL_MINUTES + Math.max(0, Math.ceil((context.mealThreshold - citizen.needs.hunger) / .07));
  const carriedNutrition = context.carriedNutrition ?? 0;
  const pantryNutrition = context.pantryNutrition ?? 0;
  const ownedNutrition = ownedLots ? estimateFoodCoverage(ownedLots, Math.min(DAY, nextChance - at + 20), firstMealInMinutes).nutrition
    : carriedNutrition + pantryNutrition;
  const forecast = forecastFood({
    at, hunger: citizen.needs.hunger, carriedNutrition: ownedLots ? ownedNutrition : carriedNutrition,
    pantryNutrition: ownedLots ? 0 : pantryNutrition, mealNutrition: world.life?.goods.bread?.nutrition ?? 40,
    nextOpportunityAt: nextChance, sleepStartsAt: timing.sleepStart, sleepEndsAt: timing.sleepEnd, marginMinutes: 20,
  });
  return { forecast, firstMealInMinutes, ownedNutrition };
}
