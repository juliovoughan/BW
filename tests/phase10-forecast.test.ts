import { describe, expect, it } from 'vitest';
import { forecastFood, type FoodForecastInput } from '../packages/simulation/src/food/forecast';

const evening: FoodForecastInput = {
  at: 18 * 60 + 30,
  hunger: 58,
  carriedNutrition: 0,
  pantryNutrition: 0,
  mealNutrition: 40,
  nextOpportunityAt: 1440 + 7 * 60,
  sleepStartsAt: 23 * 60,
  sleepEndsAt: 1440 + 7 * 60,
};

describe('predictive food need', () => {
  it('identifies overnight risk before the resident currently needs a meal', () => {
    const forecast = forecastFood(evening);
    expect(forecast.projectedHunger).toBeCloseTo(93.7);
    expect(forecast.coveredHunger).toBeCloseTo(93.7);
    expect(forecast.uncoveredNutrition).toBeCloseTo(21.7);
    expect(forecast.risk).toBe('critical');
    expect(forecast.reserveTarget).toBe(1);
  });

  it('counts enough accessible owned food as coverage without shrinking the total target', () => {
    const forecast = forecastFood({ ...evening, carriedNutrition: 10, pantryNutrition: 30 });
    expect(forecast.coveredHunger).toBeCloseTo(53.7);
    expect(forecast.risk).toBe('low');
    expect(forecast.uncoveredNutrition).toBe(0);
    expect(forecast.reserveTarget).toBe(1);
  });

  it('counts only sleep overlapping the projected interval', () => {
    const input: FoodForecastInput = {
      ...evening,
      at: 180,
      hunger: 50,
      nextOpportunityAt: 240,
      sleepStartsAt: 150,
      sleepEndsAt: 210,
    };
    expect(forecastFood(input).projectedHunger).toBeCloseTo(53.15);
    expect(forecastFood({ ...input, sleepEndsAt: 179 }).projectedHunger).toBeCloseTo(54.2);
  });

  it('leaves normal meal thresholds in place and does not stockpile when the gap is short', () => {
    const soon = forecastFood({ ...evening, nextOpportunityAt: evening.at + 30 });
    expect(soon.projectedHunger).toBeCloseTo(60.1);
    expect(soon.reserveTarget).toBe(0);
    expect(soon.risk).toBe('low');
    const later = forecastFood({ ...evening, nextOpportunityAt: evening.at + 225 });
    expect(later.risk).toBe('prepare');
    expect(later.reserveTarget).toBe(1);
  });

  it('caps the horizon, published hunger scale and reserve while preserving a multi-meal shortfall', () => {
    const input: FoodForecastInput = {
      ...evening, hunger: 95, nextOpportunityAt: evening.at + 14400,
      sleepStartsAt: undefined, sleepEndsAt: undefined, marginMinutes: 1000,
    };
    const result = forecastFood(input);
    expect(result).toEqual(forecastFood({ ...input, nextOpportunityAt: evening.at + 1440 }));
    expect(result.projectedHunger).toBe(100);
    expect(result.uncoveredNutrition).toBeCloseTo(123.8);
    expect(result.reserveTarget).toBe(3);
    expect(forecastFood({ ...input, mealNutrition: 0 }).reserveTarget).toBe(0);
  });

  it('allows a bounded travel or decision margin without changing the supplied opportunity time', () => {
    const input = { ...evening, nextOpportunityAt: evening.at + 60 };
    const result = forecastFood({ ...input, marginMinutes: 500 });
    expect(result).toEqual(forecastFood({ ...input, marginMinutes: 120 }));
    expect(result.projectedHunger).toBeCloseTo(70.6);
    expect(input.nextOpportunityAt).toBe(evening.at + 60);
  });
});
