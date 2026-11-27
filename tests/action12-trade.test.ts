import { describe, expect, it } from 'vitest';
import { freshFoodQuantity, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planFoodPurchase } from '../packages/simulation/src/actions/buy-food';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { forecastFood } from '../packages/simulation/src/food/forecast';

const BUYER = 'npc-00003';
const MARKET = 'work-coast-0001';

function resolve(simulation: Simulation, commands: WorldCommand[]) {
  return simulation.resolver.resolve([{ id: `action12-commerce-test:${simulation.world.revision}`, source: 'test', priority: 100, commands }]);
}

function fixture(distance: number) {
  const simulation = Simulation.create({ seed: 'personal-goal-action-levels', workload: 'phase11', population: 10, recovery: false });
  const world = simulation.world;
  const position = world.buildings[MARKET]!.position;
  const held = freshFoodQuantity(world, BUYER, 'bread');
  const setup: WorldCommand[] = [{ type: 'entity.move', actorId: BUYER, to: { ...position, x: position.x + distance }, reason: 'Commerce fixture' }];
  if (held) setup.push({ type: 'food.transfer', fromId: BUYER, toId: 'world', goodId: 'bread', quantity: held });
  expect(resolve(simulation, setup).rejected).toEqual([]);
  const budget = new HouseholdBudgetPlanner(world, simulation.bus);
  return { simulation, world, budget, dispose() { budget.dispose(); simulation.dispose(); } };
}

describe('Phase 12 shared food purchase contract', () => {
  it('applies an essential obligation before proposing any purchase with the resulting zero budget', () => {
    const { simulation, world, budget, dispose } = fixture(2);
    try {
      const buyer = world.citizens[BUYER]!;
      const balance = world.accounts[buyer.accountId]!.balanceCents;
      const good = world.life!.goods.bread!;
      const price = world.life!.markets[MARKET]!.prices.bread!;
      expect(balance).toBeGreaterThan(price * 3);
      expect(resolve(simulation, [{ type: 'expense.update', expense: { id: `phase12-bill:${BUYER}`, actorId: BUYER,
        payeeAccountId: 'treasury', amountCents: balance, periodMinutes: 30 * 1440, nextDueAt: world.time + 60, arrearsCents: 0 } }]).rejected).toEqual([]);
      expect(budget.plan(buyer, { knownMealPriceCents: price, mealNutrition: good.nutrition, ownedNutrition: 0 }).foodBudgetCents).toBe(0);
      const before = serializeSave(simulation.snapshot());
      const plan = planFoodPurchase(world, buyer, MARKET, budget, { goodId: 'bread', quantity: 3 });
      expect(plan).toEqual({ ok: false, reason: 'INSUFFICIENT_FUNDS', requiredCents: price });
      expect(serializeSave(simulation.snapshot())).toBe(before);
    } finally { dispose(); }
  });

  it('refuses a point-of-sale quote at twenty metres and accepts the exact physical counter boundary', () => {
    const { simulation, world, budget, dispose } = fixture(20);
    try {
      const plan = () => planFoodPurchase(world, world.citizens[BUYER]!, MARKET, budget, { goodId: 'bread', quantity: 1 });
      expect(plan()).toEqual({ ok: false, reason: 'ACCESS_DENIED' });
      const position = world.buildings[MARKET]!.position;
      expect(resolve(simulation, [{ type: 'entity.move', actorId: BUYER, to: { ...position, x: position.x + 4 }, reason: 'At counter' }]).rejected).toEqual([]);
      const result = plan();
      expect(result).toMatchObject({ ok: true, quantity: 1, goodId: 'bread' });
      if (!result.ok) throw new Error(result.reason);
      const balance = world.accounts[world.citizens[BUYER]!.accountId]!.balanceCents;
      const stock = freshFoodQuantity(world, MARKET, 'bread');
      expect(resolve(simulation, result.commands).rejected).toEqual([]);
      expect(freshFoodQuantity(world, MARKET, 'bread')).toBe(stock - 1);
      expect(freshFoodQuantity(world, BUYER, 'bread')).toBe(1);
      expect(world.accounts[world.citizens[BUYER]!.accountId]!.balanceCents).toBe(balance - result.costCents);
      expect(world.citizens[BUYER]!.householdFood?.purchasedUnits).toBe(1);
    } finally { dispose(); }
  });

  it('isolates the effect of a missing forecast on a purchase at scarcity pricing', () => {
    const { simulation, world, budget, dispose } = fixture(2);
    try {
      const good = world.life!.goods.bread!;
      const priceCents = Math.ceil(good.basePriceCents * 1.5);
      expect(resolve(simulation, [{ type: 'market.price', buildingId: MARKET, goodId: 'bread', priceCents }]).rejected).toEqual([]);
      const actor = world.citizens[BUYER]!;
      const forecast = forecastFood({ at: world.time, hunger: 80, carriedNutrition: 0, pantryNutrition: 0,
        mealNutrition: good.nutrition, nextOpportunityAt: world.time + 20 });
      expect(forecast.uncoveredNutrition).toBeGreaterThan(0);
      expect(forecast.uncoveredNutrition).toBeLessThan(good.nutrition);

      const options = { goodId: 'bread', needsMealNow: true };
      const defaultQuote = planFoodPurchase(world, actor, MARKET, budget, options);
      const forecastQuote = planFoodPurchase(world, actor, MARKET, budget, { ...options, uncoveredNutrition: forecast.uncoveredNutrition });
      if (!defaultQuote.ok) throw new Error(defaultQuote.reason);
      if (!forecastQuote.ok) throw new Error(forecastQuote.reason);
      expect(defaultQuote.quantity).toBeGreaterThan(forecastQuote.quantity);
      expect(forecastQuote.quantity).toBe(1);

      const stock = freshFoodQuantity(world, MARKET, 'bread');
      const balance = world.accounts[actor.accountId]!.balanceCents;
      expect(resolve(simulation, forecastQuote.commands).rejected).toEqual([]);
      expect(freshFoodQuantity(world, MARKET, 'bread')).toBe(stock - 1);
      expect(freshFoodQuantity(world, BUYER, 'bread')).toBe(1);
      expect(world.accounts[actor.accountId]!.balanceCents).toBe(balance - priceCents);
    } finally { dispose(); }
  });

  it('lets the resolver reject stale stock without charging or recording a completed purchase', () => {
    const { simulation, world, budget, dispose } = fixture(2);
    try {
      const buyer = world.citizens[BUYER]!;
      const before = world.accounts[buyer.accountId]!.balanceCents;
      const result = planFoodPurchase(world, buyer, MARKET, budget, { goodId: 'bread', quantity: 1 });
      if (!result.ok) throw new Error(result.reason);
      const stock = freshFoodQuantity(world, MARKET, 'bread');
      expect(resolve(simulation, [{ type: 'food.transfer', fromId: MARKET, toId: 'world', goodId: 'bread', quantity: stock }]).rejected).toEqual([]);
      expect(resolve(simulation, result.commands).rejected).toHaveLength(1);
      expect(world.accounts[buyer.accountId]!.balanceCents).toBe(before);
      expect(freshFoodQuantity(world, BUYER, 'bread')).toBe(0);
      expect(world.citizens[BUYER]!.householdFood).toBeUndefined();
      expect(planFoodPurchase(world, buyer, MARKET, budget, { goodId: 'bread', quantity: 1 })).toEqual({ ok: false, reason: 'ITEM_UNAVAILABLE' });
    } finally { dispose(); }
  });
});
