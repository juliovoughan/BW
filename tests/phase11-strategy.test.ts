import { describe, expect, it } from 'vitest';
import { planFoodStrategy, type FoodStrategyInput, type FoodStrategyOffer } from '../packages/simulation/src/food/strategy';

const DAY = 1440;
const BREAD: FoodStrategyOffer = { goodId: 'bread', unitPriceCents: 150, unitsAvailable: 100, nutrition: 40, remainingLifeMinutes: 3 * DAY };

function strategy(overrides: Partial<FoodStrategyInput> = {}) {
  return planFoodStrategy({ budgetCents: 5000, capacityUnits: 6, ownedUnits: 0, ownedNutrition: 0,
    uncoveredNutrition: 28, needsMealNow: false, travelMinutes: 45, offers: [BREAD], ...overrides });
}

describe('Phase11 food provisioning strategy', () => {
  it('pays for a larger reserve when fewer repeat journeys justify the expense', () => {
    const near = strategy({ travelMinutes: 1 });
    const distant = strategy();
    expect(near).toMatchObject({ kind: 'DAILY', quantity: 3 });
    expect(distant).toMatchObject({ kind: 'SHORT', quantity: 6, costCents: 900 });
    expect(distant!.expectedTrips).toBeLessThan(near!.expectedTrips);
    expect(distant!.coverageMinutes).toBeGreaterThan(2 * DAY);
  });

  it('keeps purchases within the currently spendable food budget even shortly before expected income', () => {
    expect(strategy({ budgetCents: 310, horizonMinutes: 30 })).toMatchObject({ kind: 'DAILY', quantity: 2, costCents: 300 });
    expect(strategy({ budgetCents: 149, needsMealNow: true, horizonMinutes: 30 })).toBeUndefined();
    expect(strategy({ horizonMinutes: 30 })?.quantity).toBeGreaterThan(2);
  });

  it('only chooses weekly or extended coverage when the stock, validity and capacity support it', () => {
    const durable = { ...BREAD, goodId: 'preserved-bread', remainingLifeMinutes: 9 * DAY };
    const weekly = strategy({ capacityUnits: 16, offers: [durable] });
    expect(weekly).toMatchObject({ kind: 'WEEKLY', quantity: 15, expectedTrips: 1 });
    expect(weekly!.coverageMinutes).toBeGreaterThanOrEqual(7 * DAY);
    const extended = strategy({ capacityUnits: 25, budgetCents: 10000, travelMinutes: 150,
      offers: [{ ...durable, remainingLifeMinutes: 30 * DAY }] });
    expect(extended).toMatchObject({ kind: 'EXTENDED', quantity: 21 });
    expect(strategy({ offers: [durable] })?.kind).toBe('SHORT');
    expect(strategy({ capacityUnits: 16, offers: [{ ...durable, unitsAvailable: 1 }] })).toMatchObject({ kind: 'DAILY', quantity: 1 });
  });

  it('allows a prompt meal with a usable expiry and limits bulk buying to consumption before expiry', () => {
    const yesterday = { ...BREAD, remainingLifeMinutes: 100 };
    expect(strategy({ offers: [yesterday] })).toBeUndefined();
    expect(strategy({ needsMealNow: true, offers: [yesterday] })).toMatchObject({ kind: 'DAILY', quantity: 1 });
    expect(strategy({ needsMealNow: true, offers: [{ ...yesterday, remainingLifeMinutes: 20 }] })).toBeUndefined();
    expect(strategy({ capacityUnits: 20, offers: [{ ...BREAD, remainingLifeMinutes: 1.6 * DAY }] })).toMatchObject({ kind: 'DAILY', quantity: 3 });
  });

  it('accounts for a reserve already owned and can use recent spoilage to favour a smaller batch', () => {
    expect(strategy({ ownedUnits: 3, ownedNutrition: 120 })?.quantity).toBe(3);
    expect(strategy({ ownedUnits: 6, ownedNutrition: 240 })).toBeUndefined();
    expect(strategy({ uncoveredNutrition: 0 })).toBeUndefined();
    expect(strategy({ recentWasteUnits: 5 })).toMatchObject({ kind: 'DAILY', quantity: 3 });
  });

  it('selects a cheaper source by nutrition and breaks ties independently of receipt order', () => {
    const a = { ...BREAD, goodId: 'food-a' };
    const b = { ...BREAD, goodId: 'food-b' };
    const lessEconomical = { ...BREAD, goodId: 'small-food', unitPriceCents: 110, nutrition: 20 };
    expect(strategy({ offers: [lessEconomical, b, a] })?.goodId).toBe('food-a');
    expect(strategy({ offers: [a, b, lessEconomical] })).toEqual(strategy({ offers: [lessEconomical, b, a] }));
  });
});
