import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, foodLotExpiry, foodShelfLifeMinutes, pantryInventoryId } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planPurchase } from '../packages/simulation/src/economy/planning';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { estimateFoodCoverage, foodCoverageLots, type FoodCoverageLot } from '../packages/simulation/src/food/coverage';
import { createHouseholdFoodMetrics, evaluateHouseholdSale } from '../packages/simulation/src/food/household-provision';
import { planFoodStrategy, type FoodStrategyInput } from '../packages/simulation/src/food/strategy';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const DAY = 1440;
const bread = (quantity: number, expiresInMinutes: number): FoodCoverageLot => ({ quantity, nutrition: 40, expiresInMinutes });

function strategy(lots: FoodCoverageLot[], overrides: Partial<FoodStrategyInput> = {}) {
  return planFoodStrategy({ budgetCents: 5000, capacityUnits: 6, ownedUnits: 0, ownedNutrition: 0, uncoveredNutrition: 200,
    needsMealNow: false, travelMinutes: 45, ...overrides, offers: [{ goodId: 'bread', unitPriceCents: 150,
      unitsAvailable: lots.reduce((total, lot) => total + lot.quantity, 0), nutrition: 40,
      remainingLifeMinutes: lots[0]!.expiresInMinutes, lots }] });
}

describe('Phase 11 coverage follows each physical FEFO lot', () => {
  it('credits only eight of twelve servings before two batches expire', () => {
    const older = bread(6, DAY), newer = bread(6, 5 * DAY);
    const consumed: [number, number][] = [];
    const coverage = estimateFoodCoverage([newer, older], 5 * DAY, DAY / 2,
      (index, quantity) => consumed.push([index, quantity]));
    expect(consumed).toEqual([[1, 2], [0, 6]]);
    expect(coverage).toMatchObject({ units: 8, nutrition: 320 });
    expect(older.quantity).toBe(6);
    expect(newer.quantity).toBe(6);
  });

  it('rejects expiry at completion and delayed pantry access that would miss expiry', () => {
    expect(estimateFoodCoverage([bread(1, 20)], DAY).units).toBe(0);
    expect(estimateFoodCoverage([{ ...bread(1, 220), availableInMinutes: 200 }], DAY).units).toBe(0);
    expect(estimateFoodCoverage([{ ...bread(1, 221), availableInMinutes: 200 }], 219).units).toBe(0);
    expect(estimateFoodCoverage([{ ...bread(1, 221), availableInMinutes: 200 }], 220).units).toBe(1);
  });

  it('subtracts a staged serving from the oldest lot only and leaves physical stock untouched', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'phase11-coverage-staged' });
    try {
      const { world } = simulation;
      const actor = Object.values(world.citizens)[0]!;
      const pantry = pantryInventoryId(actor.id, actor.homeId);
      const life = world.life!;
      life.inventories[pantry] = { bread: 3 };
      life.foodShelfLife!.lots[pantry] = { bread: [[world.time + DAY, 2, 300], [world.time + 2 * DAY, 1, 150]] };
      expect(foodCoverageLots(world, pantry, 'bread')).toMatchObject([bread(1, DAY), bread(1, 2 * DAY)]);
      expect(life.inventories[pantry]!.bread).toBe(3);
      expect(life.foodShelfLife!.lots[pantry]!.bread?.[0]?.[1]).toBe(2);
    } finally { simulation.dispose(); }
  });

  it('quotes a valid multi-batch purchase and transfers the same FEFO prefix in the resolver', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'phase11-coverage-multi-sale' });
    try {
      const { world } = simulation;
      world.time += 3 * DAY;
      const actor = Object.values(world.citizens)[0]!;
      const market = world.life!.markets[`work-${actor.position.regionId}-0001`]!;
      const source = market.buildingId;
      const life = world.life!;
      actor.position = { ...world.buildings[source]!.position };
      life.inventories[source]!.bread = 52;
      life.inventories[source]!.cracker = 0;
      market.prices.bread = 150;
      const earlier = world.time + DAY;
      const later = foodLotExpiry(world.time, foodShelfLifeMinutes(world, 'bread')!);
      life.foodShelfLife!.lots[source] = { bread: [[earlier, 2, 300], [later, 50, 7500]] };
      life.inventories[actor.id]!.bread = 1;
      life.foodShelfLife!.lots[actor.id] = { bread: [[world.time + 180, 1, 150]] };
      const initialOwned = life.inventories[actor.id]!.bread ?? 0;
      const totals = conservedTotals(world);
      const metrics = createHouseholdFoodMetrics();
      const evaluated = evaluateHouseholdSale(world, actor, market,
        { ownedUnits: 1, ownedNutrition: 0, ownedLots: foodCoverageLots(world, actor.id),
          uncoveredNutrition: 200, needsMealNow: false, firstMealInMinutes: DAY / 2 },
        { budget: new HouseholdBudgetPlanner(world), metrics, onPlan() {} });
      expect(evaluated.decision).toMatchObject({ goodId: 'bread', quantity: 5 });
      expect(life.inventories[source]!.bread).toBe(52);
      const purchase = planPurchase(world, actor.id, source, 'bread', evaluated.decision!.quantity, evaluated.decision!.kind);
      expect(purchase.ok).toBe(true);
      const sale = simulation.resolver.resolve([{ id: 'lot-aware-purchase', source: 'test', priority: 0, commands: purchase.commands }]);
      expect(sale.rejected).toEqual([]);
      const bought = life.foodShelfLife!.lots[actor.id]!.bread!.filter(lot => lot[3] === evaluated.decision!.kind);
      expect(bought).toEqual([[earlier, 2, 300, evaluated.decision!.kind], [later, 3, 450, evaluated.decision!.kind]]);
      expect(life.inventories[source]!.bread).toBe(47);
      expect(life.inventories[actor.id]!.bread).toBe(initialOwned + 5);
      assertWorldIntegrity(world);
      assertConserved(world, totals);
    } finally { simulation.dispose(); }
  });

  it('does not promise a younger lot when FEFO must first sell an unusable portion', () => {
    expect(strategy([bread(2, 30), bread(50, 4 * DAY)], { firstMealInMinutes: 35 })).toBeUndefined();
    expect(strategy([bread(2, 100), bread(50, 4 * DAY)], { needsMealNow: true, firstMealInMinutes: 21 }))
      .toMatchObject({ kind: 'DAILY', quantity: 1 });
  });

  it('allows the four strategy sizes only with compatible capacity, lifetime and travel cost', () => {
    const extensive = [bread(100, 30 * DAY)];
    expect(strategy(extensive, { uncoveredNutrition: 28, budgetCents: 300, travelMinutes: 1 }))
      .toMatchObject({ kind: 'DAILY', quantity: 2 });
    expect(strategy(extensive, { uncoveredNutrition: 28 })).toMatchObject({ kind: 'SHORT', quantity: 6 });
    expect(strategy(extensive, { uncoveredNutrition: 28, capacityUnits: 16 })).toMatchObject({ kind: 'WEEKLY', quantity: 15 });
    expect(strategy(extensive, { uncoveredNutrition: 28, capacityUnits: 25, travelMinutes: 150, budgetCents: 10000 }))
      .toMatchObject({ kind: 'EXTENDED', quantity: 21 });
  });
});
