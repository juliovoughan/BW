export interface FoodForecastInput {
  /** All times are absolute logical minutes. The caller supplies a known, plausible opportunity. */
  at: number;
  hunger: number;
  carriedNutrition: number;
  /** Include only nutrition the resident expects to be able to reach in this interval. */
  pantryNutrition: number;
  /** Nutrition of one representative serving used to size the reserve target. */
  mealNutrition: number;
  nextOpportunityAt: number;
  sleepStartsAt?: number;
  sleepEndsAt?: number;
  marginMinutes?: number;
}

export type NeedRiskBand = 'low' | 'prepare' | 'high' | 'critical';

export interface FoodForecast {
  /** Expected hunger at the horizon without consuming a meal, on the ordinary 0–100 scale. */
  projectedHunger: number;
  /** Expected hunger assuming available nutrition is consumed as needed. */
  coveredHunger: number;
  risk: NeedRiskBand;
  /** Total target in representative servings, including coverage already owned. */
  reserveTarget: number;
  /** Nutrition still needed to reach the preparation band, before applying procurement limits. */
  uncoveredNutrition: number;
}

const AWAKE_HUNGER_PER_MINUTE = 0.07;
const SLEEPING_HUNGER_PER_MINUTE = 0.035;
const MAX_HORIZON_MINUTES = 1440;
const MAX_MARGIN_MINUTES = 120;
const PREPARE_ABOVE = 72;
const MAX_RESERVE_SERVINGS = 3;

function bounded(value: number, maximum: number): number {
  return Math.min(maximum, Math.max(0, value));
}

/**
 * Forecast one opportunity gap in constant time using the population engine's
 * existing awake/asleep rates. The projection rates also apply while working
 * or travelling. The caller reflects those commitments in the opportunity.
 * This estimate ignores intermediate choices and future market conditions.
 */
export function forecastFood(input: FoodForecastInput): FoodForecast {
  const margin = bounded(input.marginMinutes ?? 0, MAX_MARGIN_MINUTES);
  const horizon = bounded(Math.max(0, input.nextOpportunityAt - input.at) + margin, MAX_HORIZON_MINUTES);
  const end = input.at + horizon;
  const sleepMinutes = input.sleepStartsAt !== undefined && input.sleepEndsAt !== undefined
    ? Math.max(0, Math.min(end, input.sleepEndsAt) - Math.max(input.at, input.sleepStartsAt))
    : 0;
  const gain = (horizon - sleepMinutes) * AWAKE_HUNGER_PER_MINUTE + sleepMinutes * SLEEPING_HUNGER_PER_MINUTE;
  // Use the accumulated need before capping the display value. An interval
  // long enough to require several meals must not collapse to a one-meal gap.
  const projected = bounded(input.hunger, 100) + gain;
  const covered = projected - Math.max(0, input.carriedNutrition) - Math.max(0, input.pantryNutrition);
  const targetNutrition = Math.max(0, projected - PREPARE_ABOVE);
  const uncoveredNutrition = Math.max(0, covered - PREPARE_ABOVE);
  const risk: NeedRiskBand = covered >= 90 ? 'critical' : covered >= 80 ? 'high' : covered > PREPARE_ABOVE ? 'prepare' : 'low';
  return {
    projectedHunger: bounded(projected, 100),
    coveredHunger: bounded(covered, 100),
    risk,
    reserveTarget: input.mealNutrition > 0 ? bounded(Math.ceil(targetNutrition / input.mealNutrition), MAX_RESERVE_SERVINGS) : 0,
    uncoveredNutrition,
  };
}
