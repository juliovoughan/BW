import { freshFoodQuantity, nextFoodExpiry, PANTRY_CAPACITY, PANTRY_MIN_NUTRITION, type Citizen, type HouseholdFoodRecord, type Market, type WorldState } from '@blackwater/core';
import type { HouseholdBudgetPlanner } from './budget';
import { planFoodStrategy } from './strategy';

export const HOUSEHOLD_RESERVE_CAPACITY = PANTRY_CAPACITY + 2;

export function createHouseholdFoodMetrics() {
  return {
    budgetCalls: 0, budgetMs: 0, strategyCalls: 0, strategyMs: 0, tripCalls: 0, tripMs: 0,
    consolidatedStarted: 0, consolidatedCompleted: 0, consolidatedAbandoned: 0,
    detourMetres: 0, detourMinutes: 0, plannedDeficits: 0, deferredForWork: 0,
    purchasedDaily: 0, purchasedShort: 0, purchasedWeekly: 0, purchasedExtended: 0,
  };
}

export interface HouseholdProvisioning {
  budget: HouseholdBudgetPlanner;
  metrics: ReturnType<typeof createHouseholdFoodMetrics>;
  onPlan: (plan: HouseholdFoodRecord) => void;
  onwardFareCents?: number;
  workDeparture?: boolean;
  stopMarketId?: string;
}

interface Inputs {
  ownedUnits: number;
  ownedNutrition: number;
  uncoveredNutrition: number;
  needsMealNow: boolean;
}

export function evaluateHouseholdSale(world: WorldState, citizen: Citizen, market: Market, input: Inputs, household: HouseholdProvisioning) {
  const life = world.life!;
  const offers = [];
  for (const good of Object.values(life.goods)) {
    const unitPriceCents = market.prices[good.id];
    if (good.nutrition < PANTRY_MIN_NUTRITION || !Number.isSafeInteger(unitPriceCents) || unitPriceCents! <= 0) continue;
    const stock = freshFoodQuantity(world, market.buildingId, good.id);
    const immediateUnits = Math.max(Number(input.needsMealNow), Math.ceil(input.uncoveredNutrition / good.nutrition));
    const premium = unitPriceCents! * 4 >= good.basePriceCents * 5;
    const unitsAvailable = premium ? Math.min(stock, immediateUnits) : stock;
    const expiresAt = nextFoodExpiry(world, market.buildingId, good.id);
    if (unitsAvailable <= 0 || expiresAt === undefined) continue;
    offers.push({ goodId: good.id, unitPriceCents: unitPriceCents!, unitsAvailable, nutrition: good.nutrition, remainingLifeMinutes: expiresAt - world.time });
  }
  const quote = offers.reduce<(typeof offers)[number] | undefined>((best, offer) =>
    !best || offer.unitPriceCents / offer.nutrition < best.unitPriceCents / best.nutrition ? offer : best, undefined);
  if (!quote) return { failure: 'ITEM_UNAVAILABLE' as const };

  const { metrics } = household;
  const budgetStart = performance.now();
  const budget = household.budget.plan(citizen, { knownMealPriceCents: quote.unitPriceCents, mealNutrition: quote.nutrition,
    ownedNutrition: input.ownedNutrition, plannedEssentialFareCents: household.onwardFareCents });
  metrics.budgetCalls++;
  metrics.budgetMs += performance.now() - budgetStart;
  const previous = citizen.householdFood;
  const waste = life.foodShelfLife?.wasteByActor[citizen.id]?.units ?? 0;
  const start = performance.now();
  const home = world.buildings[citizen.homeId]?.position;
  const distanceFromHome = home && home.regionId === citizen.position.regionId
    ? Math.hypot(home.x - citizen.position.x, home.y - citizen.position.y) : 1000;
  const recentWaste = previous?.lastPurchaseAt !== undefined && world.time - previous.lastPurchaseAt <= 3 * 1440
    ? Math.max(0, waste - (previous.wasteUnitsAtPurchase ?? 0)) : 0;
  const decision = planFoodStrategy({ ...input, budgetCents: budget.foodBudgetCents, capacityUnits: HOUSEHOLD_RESERVE_CAPACITY,
    horizonMinutes: budget.horizonMinutes, recentWasteUnits: recentWaste, convenience: citizen.personality.diligence / 100,
    travelMinutes: Math.max(4, Math.ceil(distanceFromHome * 2 / 78) + 1), offers });
  metrics.strategyCalls++;
  metrics.strategyMs += performance.now() - start;

  const snapshot: HouseholdFoodRecord = {
    ...previous, evaluatedAt: world.time,
    reviewAt: Math.min(world.time + 1440, budget.nextIncomeAt ?? Infinity, budget.nextObligationAt ?? Infinity),
    foodBudgetCents: budget.foodBudgetCents, essentialReserveCents: budget.essentialReserveCents,
    expectedFoodCostCents: budget.expectedFoodCostCents, anticipatedFoodDeficitCents: budget.anticipatedFoodDeficitCents,
    ...(budget.nextIncomeAt === undefined ? {} : { nextIncomeAt: budget.nextIncomeAt }),
  };
  if (budget.nextIncomeAt === undefined) delete snapshot.nextIncomeAt;
  if (budget.anticipatedFoodDeficitCents) metrics.plannedDeficits++;
  if (decision) return { decision, snapshot: { ...snapshot, strategy: decision.kind, lastPurchaseAt: world.time,
    purchasedUnits: decision.quantity, spentCents: decision.costCents, wasteUnitsAtPurchase: waste } };
  if (!previous || world.time >= previous.reviewAt || previous.foodBudgetCents !== snapshot.foodBudgetCents
    || previous.essentialReserveCents !== snapshot.essentialReserveCents) household.onPlan(snapshot);
  return { failure: offers.some(offer => offer.unitPriceCents <= budget.foodBudgetCents) ? 'ITEM_UNAVAILABLE' as const : 'INSUFFICIENT_FUNDS' as const };
}
