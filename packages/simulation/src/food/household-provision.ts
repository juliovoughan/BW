import { PANTRY_CAPACITY, PANTRY_MIN_NUTRITION, type Citizen, type HouseholdFoodRecord, type Market, type WorldState } from '@blackwater/core';
import type { HouseholdBudgetPlanner } from './budget';
import { foodCoverageLotsForGood, type FoodCoverageLot } from './coverage';
import { planFoodStrategy } from './strategy';

export const HOUSEHOLD_RESERVE_CAPACITY = PANTRY_CAPACITY + 2;

export function createHouseholdFoodMetrics() {
  return {
    budgetCalls: 0, budgetMs: 0, strategyCalls: 0, strategyMs: 0, tripCalls: 0, tripMs: 0,
    consolidatedStarted: 0, consolidatedCompleted: 0, consolidatedAbandoned: 0,
    detourMetres: 0, detourMinutes: 0, plannedDeficits: 0, deferredForWork: 0,
    purchasedDaily: 0, purchasedShort: 0, purchasedWeekly: 0, purchasedExtended: 0,
    retailNoStock: 0, retailExpiredStock: 0, retailCoverageRefusals: 0, retailBudgetRefusals: 0,
  };
}

export interface HouseholdProvisioning {
  budget: HouseholdBudgetPlanner;
  metrics?: ReturnType<typeof createHouseholdFoodMetrics>;
  onPlan: (plan: HouseholdFoodRecord) => void;
  onwardFareCents?: number;
  workDeparture?: boolean;
  stopMarketId?: string;
}

interface Inputs {
  ownedUnits: number;
  ownedNutrition: number;
  ownedLots?: readonly FoodCoverageLot[];
  firstMealInMinutes?: number;
  uncoveredNutrition: number;
  needsMealNow: boolean;
  requestedGoodId?: string;
  maxPurchaseUnits?: number;
}

export function evaluateHouseholdSale(world: WorldState, citizen: Citizen, market: Market, input: Inputs, household: HouseholdProvisioning) {
  const life = world.life!;
  const offers = [];
  const { metrics } = household;
  const space = Math.max(0, Math.min(HOUSEHOLD_RESERVE_CAPACITY - input.ownedUnits, input.maxPurchaseUnits ?? HOUSEHOLD_RESERVE_CAPACITY));
  let physicalStock = false;
  for (const good of Object.values(life.goods)) {
    if (input.requestedGoodId && good.id !== input.requestedGoodId) continue;
    const unitPriceCents = market.prices[good.id];
    if (good.nutrition < PANTRY_MIN_NUTRITION || !Number.isSafeInteger(unitPriceCents) || unitPriceCents! <= 0) continue;
    if ((life.inventories[market.buildingId]?.[good.id] ?? 0) <= 0) continue;
    physicalStock = true;
    const immediateUnits = Math.max(Number(input.needsMealNow), Math.ceil(input.uncoveredNutrition / good.nutrition));
    const premium = unitPriceCents! * 4 >= good.basePriceCents * 5;
    const lots = foodCoverageLotsForGood(world, market.buildingId, good.id, premium ? Math.min(space, immediateUnits) : space);
    if (!lots.length) continue;
    const unitsAvailable = lots.reduce((quantity, lot) => quantity + lot.quantity, 0);
    offers.push({ goodId: good.id, unitPriceCents: unitPriceCents!, unitsAvailable, nutrition: good.nutrition,
      remainingLifeMinutes: lots[0]!.expiresInMinutes, lots });
  }
  const quote = offers.reduce<(typeof offers)[number] | undefined>((best, offer) =>
    !best || offer.unitPriceCents / offer.nutrition < best.unitPriceCents / best.nutrition ? offer : best, undefined);
  if (!quote) {
    if (metrics) {
      if (!physicalStock) metrics.retailNoStock++;
      else if (space > 0 && (input.needsMealNow || input.uncoveredNutrition > 0)) metrics.retailExpiredStock++;
      else metrics.retailCoverageRefusals++;
    }
    return { failure: 'ITEM_UNAVAILABLE' as const };
  }

  const budgetStart = metrics ? performance.now() : 0;
  const budget = household.budget.plan(citizen, { knownMealPriceCents: quote.unitPriceCents, mealNutrition: quote.nutrition,
    ownedNutrition: input.ownedNutrition, plannedEssentialFareCents: household.onwardFareCents });
  if (metrics) {
    metrics.budgetCalls++;
    metrics.budgetMs += performance.now() - budgetStart;
  }
  const previous = citizen.householdFood;
  const waste = life.foodShelfLife?.wasteByActor[citizen.id]?.units ?? 0;
  const start = metrics ? performance.now() : 0;
  const home = world.buildings[citizen.homeId]?.position;
  const distanceFromHome = home && home.regionId === citizen.position.regionId
    ? Math.hypot(home.x - citizen.position.x, home.y - citizen.position.y) : 1000;
  const recentWaste = previous?.lastPurchaseAt !== undefined && world.time - previous.lastPurchaseAt <= 3 * 1440
    ? Math.max(0, waste - (previous.wasteUnitsAtPurchase ?? 0)) : 0;
  const decision = planFoodStrategy({ ...input, budgetCents: budget.foodBudgetCents, capacityUnits: input.ownedUnits + space,
    horizonMinutes: budget.horizonMinutes, recentWasteUnits: recentWaste, convenience: citizen.personality.diligence / 100,
    travelMinutes: Math.max(4, Math.ceil(distanceFromHome * 2 / 78) + 1), offers });
  if (metrics) {
    metrics.strategyCalls++;
    metrics.strategyMs += performance.now() - start;
  }

  const snapshot: HouseholdFoodRecord = {
    ...previous, evaluatedAt: world.time,
    reviewAt: Math.min(world.time + 1440, budget.nextIncomeAt ?? Infinity, budget.nextObligationAt ?? Infinity),
    foodBudgetCents: budget.foodBudgetCents, essentialReserveCents: budget.essentialReserveCents,
    expectedFoodCostCents: budget.expectedFoodCostCents, anticipatedFoodDeficitCents: budget.anticipatedFoodDeficitCents,
    ...(budget.nextIncomeAt === undefined ? {} : { nextIncomeAt: budget.nextIncomeAt }),
  };
  if (budget.nextIncomeAt === undefined) delete snapshot.nextIncomeAt;
  if (metrics && budget.anticipatedFoodDeficitCents) metrics.plannedDeficits++;
  if (decision) return { decision, snapshot: { ...snapshot, strategy: decision.kind, lastPurchaseAt: world.time,
    purchasedUnits: decision.quantity, spentCents: decision.costCents, wasteUnitsAtPurchase: waste } };
  if (!previous || world.time >= previous.reviewAt || previous.foodBudgetCents !== snapshot.foodBudgetCents
    || previous.essentialReserveCents !== snapshot.essentialReserveCents) household.onPlan(snapshot);
  if (offers.some(offer => offer.unitPriceCents <= budget.foodBudgetCents)) {
    if (metrics) metrics.retailCoverageRefusals++;
    return { failure: 'ITEM_UNAVAILABLE' as const };
  }
  if (metrics) metrics.retailBudgetRefusals++;
  return { failure: 'INSUFFICIENT_FUNDS' as const, requiredCents: Math.min(...offers.map(offer => offer.unitPriceCents)) };
}
