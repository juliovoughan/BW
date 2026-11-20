import { estimateFoodCoverage, FOOD_NEED_PER_DAY, MEAL_SETTLEMENT_MINUTES, type FoodCoverageLot } from './coverage';

export type FoodStrategyKind = 'DAILY' | 'SHORT' | 'WEEKLY' | 'EXTENDED';

export interface FoodStrategyOffer {
  goodId: string;
  unitPriceCents: number;
  unitsAvailable: number;
  nutrition: number;
  /** Lifetime for single-lot quotes. Real Phase 11 retail also supplies the FEFO prefix. */
  remainingLifeMinutes: number;
  lots?: readonly FoodCoverageLot[];
}

export interface FoodStrategyInput {
  budgetCents: number;
  capacityUnits: number;
  ownedUnits: number;
  /** Owned, unexpired nutrition the resident can access within the planned period. */
  ownedNutrition: number;
  ownedLots?: readonly FoodCoverageLot[];
  /** Preferred time of first meal completion based on the citizen's current need. */
  firstMealInMinutes?: number;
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
const CHECKOUT_AND_MEAL = 1 + MEAL_SETTLEMENT_MINUTES;
const STRATEGIES = [
  { kind: 'DAILY', days: 1, minimumDays: 0 },
  { kind: 'SHORT', days: 3, minimumDays: 2 },
  { kind: 'WEEKLY', days: 7, minimumDays: 6 },
  { kind: 'EXTENDED', days: 10, minimumDays: 9 },
] as const;

function prefix(lots: readonly FoodCoverageLot[], quantity: number): FoodCoverageLot[] {
  const result: FoodCoverageLot[] = [];
  for (const lot of lots) {
    if (quantity <= 0) break;
    const take = Math.min(lot.quantity, quantity);
    result.push({ ...lot, quantity: take });
    quantity -= take;
  }
  return result;
}

function batchQuote(input: FoodStrategyInput, offer: FoodStrategyOffer, available: number) {
  if (!offer.lots) return undefined;
  const firstMeal = Math.max(CHECKOUT_AND_MEAL, input.firstMealInMinutes
    ?? (input.needsMealNow ? CHECKOUT_AND_MEAL : CHECKOUT_AND_MEAL + offer.nutrition * DAY / FOOD_NEED_PER_DAY));
  const horizon = firstMeal + STRATEGIES.at(-1)!.days * DAY;
  const owned = input.ownedLots ?? [];
  const ownedNutrition = estimateFoodCoverage(owned, horizon, firstMeal).nutrition;
  const quotedLots = prefix(offer.lots, available);
  const consumed = quotedLots.map(() => 0);
  estimateFoodCoverage([...owned, ...quotedLots], horizon, firstMeal, (index, quantity) => {
    if (index >= owned.length) consumed[index - owned.length]! += quantity;
  });
  // The seller will deliver a FEFO prefix. Passing over an unusable older unit
  // to promise a younger one would disagree with the actual purchase transaction.
  let usable = 0;
  for (let index = 0; index < quotedLots.length; index++) {
    usable += consumed[index]!;
    if (consumed[index]! < quotedLots[index]!.quantity) break;
  }
  return { firstMeal, horizon, owned, ownedNutrition, available: usable, quotedLots };
}

export function planFoodStrategy(input: FoodStrategyInput): FoodStrategyDecision | undefined {
  const budget = Math.floor(input.budgetCents);
  const space = Math.floor(input.capacityUnits - input.ownedUnits);
  if (budget <= 0 || space <= 0 || (!input.needsMealNow && input.uncoveredNutrition <= 0)) return undefined;

  const convenience = Math.max(0, Math.min(1, input.convenience ?? .5));
  const financialDays = Math.max(0, Math.min(10, (input.horizonMinutes ?? 3 * DAY) / DAY));
  const pastWaste = Math.max(0, Math.min(5, input.recentWasteUnits ?? 0));
  const tripCost = Math.max(0, input.travelCostCents ?? 0) + Math.max(0, input.travelMinutes) * (4 + 4 * convenience);
  let best: FoodStrategyDecision | undefined;

  for (const offer of input.offers) {
    const { goodId, unitPriceCents, unitsAvailable, nutrition, remainingLifeMinutes } = offer;
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0 || nutrition < 10 || remainingLifeMinutes <= CHECKOUT_AND_MEAL) continue;
    const lifetimeDays = (remainingLifeMinutes - CHECKOUT_AND_MEAL) / DAY;
    const immediateNutrition = input.needsMealNow ? nutrition : 0;
    const buyLimit = Math.min(Math.floor(unitsAvailable), space, Math.floor(budget / unitPriceCents));
    if (buyLimit <= 0) continue;
    const batch = batchQuote(input, offer, buyLimit);
    const ownedNutrition = batch?.ownedNutrition ?? Math.max(0, input.ownedNutrition);
    const available = batch?.available ?? Math.min(buyLimit,
      Math.floor((FOOD_NEED_PER_DAY * lifetimeDays + immediateNutrition - ownedNutrition) / nutrition));
    if (available <= 0) continue;

    const centsPerDay = FOOD_NEED_PER_DAY / nutrition * unitPriceCents;
    const financePressure = Math.min(1, Math.max(0, financialDays * centsPerDay - ownedNutrition / nutrition * unitPriceCents) / budget);
    for (const strategy of STRATEGIES) {
      const targetNutrition = Math.max(immediateNutrition, input.uncoveredNutrition, FOOD_NEED_PER_DAY * strategy.days - ownedNutrition);
      const quantity = Math.min(available, Math.ceil(targetNutrition / nutrition));
      const purchasedNutrition = quantity * nutrition;
      let usableNutrition = ownedNutrition + purchasedNutrition;
      const expiryMargin = lifetimeDays - usableNutrition / FOOD_NEED_PER_DAY + immediateNutrition / FOOD_NEED_PER_DAY;
      let expectedWasteUnits = quantity * Math.max(0, 1 - expiryMargin) / 4;
      if (batch) {
        const purchased = prefix(batch.quotedLots, quantity);
        expectedWasteUnits = 0;
        const coverage = estimateFoodCoverage([...batch.owned, ...purchased], batch.horizon, batch.firstMeal, (index, count, lastMealAt) => {
          if (index < batch.owned.length) return;
          const lot = purchased[index - batch.owned.length]!;
          expectedWasteUnits += count * Math.max(0, 1 - (lot.expiresInMinutes - lastMealAt) / DAY) / 4;
        });
        usableNutrition = coverage.nutrition;
      }
      const additionalNutrition = usableNutrition - ownedNutrition;
      if (additionalNutrition <= 0) continue;
      const coverageDays = usableNutrition / FOOD_NEED_PER_DAY;
      if (coverageDays < strategy.minimumDays) continue;

      const costCents = quantity * unitPriceCents;
      const uncovered = Math.max(0, input.uncoveredNutrition - additionalNutrition);
      const upfrontShare = costCents / budget;
      const capitalCost = centsPerDay * upfrontShare ** 2 * (.25 + financePressure);
      const extraUnits = Math.max(0, purchasedNutrition - FOOD_NEED_PER_DAY) / nutrition;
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
