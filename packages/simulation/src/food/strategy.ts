export type FoodStrategyKind = 'DAILY' | 'SHORT' | 'WEEKLY' | 'EXTENDED';

export interface FoodStrategyOffer {
  goodId: string;
  unitPriceCents: number;
  unitsAvailable: number;
  nutrition: number;
  /** Conservative lifetime of the portions that the consumer would buy. */
  remainingLifeMinutes: number;
}

export interface FoodStrategyInput {
  budgetCents: number;
  capacityUnits: number;
  ownedUnits: number;
  /** Owned, unexpired nutrition the resident can access within the planned period. */
  ownedNutrition: number;
  uncoveredNutrition: number;
  needsMealNow: boolean;
  /** Time to repeat this outing, including return or onward travel as appropriate. */
  travelMinutes: number;
  travelCostCents?: number;
  /** The budget planner's financial horizon, distinct from storage lifetime. */
  horizonMinutes?: number;
  /** A bounded preference supplied by the caller from existing traits. */
  convenience?: number;
  recentWasteUnits?: number;
  /** Observations supplied by the caller; the planner has no access to the world. */
  offers: readonly FoodStrategyOffer[];
}

export interface FoodStrategyDecision {
  kind: FoodStrategyKind;
  goodId: string;
  quantity: number;
  costCents: number;
  coverageMinutes: number;
  /** Estimated shopping visits per seven logical days at this rate. */
  expectedTrips: number;
  expectedWasteUnits: number;
  score: number;
}

const DAY = 1440;
// Hunger accrual over the existing awake and ordinary 8.5 hour sleep durations.
const DAILY_NEED = (DAY - 510) * 0.07 + 510 * 0.035;
const MEAL_SETTLEMENT = 21;
const STRATEGIES = [
  { kind: 'DAILY', days: 1, minimumDays: 0 },
  { kind: 'SHORT', days: 3, minimumDays: 2 },
  { kind: 'WEEKLY', days: 7, minimumDays: 6 },
  { kind: 'EXTENDED', days: 10, minimumDays: 9 },
] as const;

export function planFoodStrategy(input: FoodStrategyInput): FoodStrategyDecision | undefined {
  const budget = Math.floor(input.budgetCents);
  const space = Math.floor(input.capacityUnits - input.ownedUnits);
  if (budget <= 0 || space <= 0 || (!input.needsMealNow && input.uncoveredNutrition <= 0)) return undefined;

  const ownedNutrition = Math.max(0, input.ownedNutrition);
  const convenience = Math.max(0, Math.min(1, input.convenience ?? .5));
  const financialDays = Math.max(0, Math.min(10, (input.horizonMinutes ?? 3 * DAY) / DAY));
  const pastWaste = Math.max(0, Math.min(5, input.recentWasteUnits ?? 0));
  const tripCost = Math.max(0, input.travelCostCents ?? 0) + Math.max(0, input.travelMinutes) * (4 + 4 * convenience);
  let best: FoodStrategyDecision | undefined;

  for (const offer of input.offers) {
    const { goodId, unitPriceCents, unitsAvailable, nutrition, remainingLifeMinutes } = offer;
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0 || nutrition < 10 || remainingLifeMinutes <= MEAL_SETTLEMENT) continue;
    const lifetimeDays = (remainingLifeMinutes - MEAL_SETTLEMENT) / DAY;
    const immediateNutrition = input.needsMealNow ? nutrition : 0;
    // A prompt meal can use one serving before ordinary need accrues. For
    // the bulk purchase, retain room to use food already owned before expiry.
    const useBeforeExpiry = Math.floor((DAILY_NEED * lifetimeDays + immediateNutrition - ownedNutrition) / nutrition);
    const available = Math.min(Math.floor(unitsAvailable), space, Math.floor(budget / unitPriceCents), useBeforeExpiry);
    if (available <= 0) continue;

    const centsPerDay = DAILY_NEED / nutrition * unitPriceCents;
    const financePressure = Math.min(1, Math.max(0, financialDays * centsPerDay - ownedNutrition / nutrition * unitPriceCents) / budget);
    for (const strategy of STRATEGIES) {
      const targetNutrition = Math.max(immediateNutrition, input.uncoveredNutrition, DAILY_NEED * strategy.days - ownedNutrition);
      const quantity = Math.min(available, Math.ceil(targetNutrition / nutrition));
      const purchasedNutrition = quantity * nutrition;
      const coverageDays = (ownedNutrition + purchasedNutrition) / DAILY_NEED;
      if (coverageDays < strategy.minimumDays) continue;

      const costCents = quantity * unitPriceCents;
      const expiryMargin = lifetimeDays - coverageDays + immediateNutrition / DAILY_NEED;
      const expectedWasteUnits = quantity * Math.max(0, 1 - expiryMargin) / 4;
      const uncovered = Math.max(0, input.uncoveredNutrition - purchasedNutrition);
      const upfrontShare = costCents / budget;
      const capitalCost = centsPerDay * upfrontShare ** 2 * (.25 + financePressure);
      const extraUnits = Math.max(0, purchasedNutrition - DAILY_NEED) / nutrition;
      const wasteCost = (expectedWasteUnits + pastWaste * extraUnits / 3) * unitPriceCents;
      const score = centsPerDay + (tripCost + wasteCost) / coverageDays + capitalCost + uncovered * 5;
      if (!best || score < best.score || score === best.score && (costCents < best.costCents
        || costCents === best.costCents && goodId < best.goodId)) {
        best = { kind: strategy.kind, goodId, quantity, costCents,
          coverageMinutes: Math.round(coverageDays * DAY), expectedTrips: Math.ceil(7 / coverageDays), expectedWasteUnits, score };
      }
    }
  }
  return best;
}
