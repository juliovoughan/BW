import { createHash } from 'node:crypto';
import { assertWorldIntegrity, freshFoodQuantity, pantryInventoryId, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { describe, expect, it } from 'vitest';
import { planFoodPurchase } from '../packages/simulation/src/actions/buy-food';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { foodCoverageLots } from '../packages/simulation/src/food/coverage';
import { HOUSEHOLD_RESERVE_CAPACITY } from '../packages/simulation/src/food/household-provision';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const buyerId = 'npc-00003';
const marketId = 'work-coast-0001';

function commit(simulation: Simulation, commands: WorldCommand[]) {
  return simulation.resolver.resolve([{ id: `stage142-checkout:${simulation.world.revision}`,
    source: 'test', priority: 100, commands }]);
}

function checkout() {
  const simulation = Simulation.create({ workload: 'phase13', population: 10, seed: 'personal-goal-action-levels', recovery: false });
  const { world } = simulation;
  const buyer = world.citizens[buyerId]!;
  const position = world.buildings[marketId]!.position;
  const basePrice = world.life!.goods.bread!.basePriceCents;
  const price = Math.ceil(basePrice * 1.5);
  const initialOwned = freshFoodQuantity(world, buyerId, 'bread');
  const commands: WorldCommand[] = [
    { type: 'entity.move', actorId: buyerId, to: { ...position, x: position.x + 2 }, reason: 'Buyer at checkout' },
    { type: 'job.assign', actorId: buyerId, contract: { actorId: buyerId, workplaceId: 'industry:farm',
      wageCentsPerMinute: 25, startMinute: 660, endMinute: 1020, experience: 0, roleId: 'entry-service' } },
    { type: 'citizen.update', citizenId: buyerId, patch: { needs: { ...buyer.needs, hunger: 80 }, nextDecisionAt: world.time + 120 } },
    { type: 'market.price', buildingId: marketId, goodId: 'bread', priceCents: price },
  ];
  if (initialOwned) commands.push({ type: 'food.transfer', fromId: buyerId, toId: 'world', goodId: 'bread', quantity: initialOwned });
  expect(commit(simulation, commands).rejected).toEqual([]);

  // Repartition existing retail stock into two origin hours, preserving quantity and book value.
  const retailLots = world.life!.foodShelfLife!.lots[marketId]!;
  const retailStock = freshFoodQuantity(world, marketId, 'bread');
  const later = retailLots.bread![0]![0];
  const earlier = later - 60;
  const bookValue = retailLots.bread!.reduce((sum, lot) => sum + lot[2], 0);
  expect(retailStock).toBeGreaterThan(2);
  retailLots.bread = [[earlier, 1, basePrice], [later, retailStock - 1, bookValue - basePrice]];
  assertWorldIntegrity(world);
  // Load once before either arm so the expiry index uses the fixture's earlier origin.
  const indexed = Simulation.fromSave(simulation.snapshot());
  simulation.dispose();
  return { simulation: indexed, earlier, later, price, retailStock };
}

function portableHash(simulation: Simulation): string {
  return createHash('sha256').update(serializeSave(simulation.snapshot())).digest('hex');
}

describe('Stage 14.2 baseline food checkout', () => {
  it('distinguishes the qualitative forecast from an explicit purchase limit', () => {
    const { simulation, price } = checkout();
    const { world } = simulation;
    const budget = new HouseholdBudgetPlanner(world, simulation.bus);
    try {
      const buyer = world.citizens[buyerId]!;
      const request = { goodId: 'bread', needsMealNow: true };
      const before = serializeSave(simulation.snapshot());
      expect(foodCoverageLots(world, buyerId)).toEqual([]);
      expect(foodCoverageLots(world, pantryInventoryId(buyerId, buyer.homeId))).toEqual([]);
      expect(planFoodPurchase(world, buyer, marketId, budget, { ...request, revalidateForecast: false }))
        .toMatchObject({ ok: true, quantity: 3, costCents: price * 3 });
      expect(planFoodPurchase(world, buyer, marketId, budget, { ...request, revalidateForecast: true }))
        .toMatchObject({ ok: true, quantity: 1, costCents: price });
      for (const quantity of [1, 2, 3]) {
        const explicit = { ...request, quantity };
        const explicitQuote = planFoodPurchase(world, buyer, marketId, budget, explicit);
        expect(explicitQuote).toMatchObject({ ok: true, quantity, costCents: price * quantity });
        expect(planFoodPurchase(world, buyer, marketId, budget, { ...explicit, revalidateForecast: true })).toEqual(explicitQuote);
      }
      expect(serializeSave(simulation.snapshot())).toBe(before);
    } finally { budget.dispose(); simulation.dispose(); }
  });

  it('declines the qualitative quote when requested bread is unavailable and leaves cash and stock untouched', () => {
    const { simulation, retailStock } = checkout();
    const { world } = simulation;
    const budget = new HouseholdBudgetPlanner(world, simulation.bus);
    try {
      expect(commit(simulation, [{ type: 'food.transfer', fromId: marketId, toId: 'world', goodId: 'bread', quantity: retailStock }]).rejected)
        .toEqual([]);
      const before = portableHash(simulation);
      const quote = planFoodPurchase(world, world.citizens[buyerId]!, marketId, budget,
        { goodId: 'bread', needsMealNow: true, revalidateForecast: true });
      expect(quote).toEqual({ ok: false, reason: 'ITEM_UNAVAILABLE' });
      expect(portableHash(simulation)).toBe(before);
    } finally { budget.dispose(); simulation.dispose(); }
  });

  it('settles an explicit PNS order once after portable restoration, preserving both FEFO lots', () => {
    const { simulation, earlier, later, price, retailStock } = checkout();
    try {
      const { world } = simulation;
      const accountId = world.citizens[buyerId]!.accountId;
      const beforeCash = world.accounts[accountId]!.balanceCents;
      const beforeSequence = world.economics!.businesses[marketId]!.saleSequence;
      const beforeTotals = conservedTotals(world);
      expect(simulation.actions!.request({ actorId: buyerId, type: 'buy-food', source: 'pns', targetId: marketId,
        goodId: 'bread', quantity: 2, priorityTier: 5, utilityScore: 150 }).outcome).toBe('created');
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(0);
      const restored = Simulation.fromSave(parseSave(serializeSave(simulation.snapshot())));
      try {
        for (const run of [simulation, restored]) {
          run.advance(8, { interruptible: false });
          const result = run.world;
          expect(result.citizens[buyerId]!.householdFood).toMatchObject({ purchasedUnits: 2, spentCents: price * 2 });
          expect(result.accounts[accountId]!.balanceCents).toBe(beforeCash - price * 2);
          expect(result.economics!.businesses[marketId]!.saleSequence).toBe(beforeSequence + 1);
          expect(freshFoodQuantity(result, marketId, 'bread')).toBe(retailStock - 2);
          expect(result.life!.foodShelfLife!.lots[buyerId]!.bread!.map(lot => lot.slice(0, 3)))
            .toEqual([[earlier, 1, price], [later, 1, price]]);
          assertWorldIntegrity(result);
          assertConserved(result, beforeTotals);
          expect(run.bus.errors).toEqual([]);
        }
        expect(portableHash(restored)).toBe(portableHash(simulation));
      } finally { restored.dispose(); }
    } finally { simulation.dispose(); }
  });

  it.each(['stock', 'budget', 'capacity'] as const)('allows a partial explicit purchase constrained by %s', constraint => {
    const { simulation, price, retailStock } = checkout();
    const { world } = simulation;
    const budget = new HouseholdBudgetPlanner(world, simulation.bus);
    try {
      const buyer = world.citizens[buyerId]!;
      const cash = world.accounts[buyer.accountId]!.balanceCents;
      const existingReserve = budget.plan(buyer, { knownMealPriceCents: price, mealNutrition: 40, ownedNutrition: 0 }).essentialReserveCents;
      const trim: Record<typeof constraint, WorldCommand> = {
        stock: { type: 'food.transfer', fromId: marketId, toId: 'world', goodId: 'bread', quantity: retailStock - 1 },
        budget: { type: 'expense.update', expense: { id: `stage142-obligation:${buyerId}`, actorId: buyerId,
          payeeAccountId: 'treasury', amountCents: cash - existingReserve - price, periodMinutes: 30 * 1440,
          nextDueAt: world.time + 60, arrearsCents: 0 } },
        capacity: { type: 'food.transfer', fromId: marketId, toId: buyerId, goodId: 'bread', quantity: HOUSEHOLD_RESERVE_CAPACITY - 1 },
      };
      const totals = conservedTotals(world);
      expect(commit(simulation, [trim[constraint]]).rejected).toEqual([]);
      const quote = planFoodPurchase(world, world.citizens[buyerId]!, marketId, budget,
        { goodId: 'bread', quantity: 3, needsMealNow: true, revalidateForecast: true });
      expect(quote).toMatchObject({ ok: true, quantity: 1, costCents: price });
      if (!quote.ok) throw new Error(quote.reason);
      const oldOwned = freshFoodQuantity(world, buyerId, 'bread');
      const oldStock = freshFoodQuantity(world, marketId, 'bread');
      expect(commit(simulation, quote.commands).rejected).toEqual([]);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(oldOwned + 1);
      expect(freshFoodQuantity(world, marketId, 'bread')).toBe(oldStock - 1);
      expect(world.accounts[buyer.accountId]!.balanceCents).toBe(cash - price);
      if (constraint === 'budget') {
        expect(budget.plan(world.citizens[buyerId]!, { knownMealPriceCents: price, mealNutrition: 40, ownedNutrition: 0 }))
          .toMatchObject({ foodBudgetCents: 0, essentialReserveCents: cash - price });
      }
      expect(commit(simulation, quote.commands).rejected).toHaveLength(1);
      expect(world.accounts[buyer.accountId]!.balanceCents).toBe(cash - price);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(oldOwned + 1);
      assertConserved(world, totals);
    } finally { budget.dispose(); simulation.dispose(); }
  });

  it('acquires first, then consumes one owned serving in FEFO order without an extra sale', () => {
    const { simulation, later, price, retailStock } = checkout();
    const { world } = simulation;
    const settlements: { at: number; effect: string }[] = [];
    const off = simulation.bus.on('world.changed', event => {
      if (!event.actorIds?.includes(buyerId)) return;
      for (const effect of event.commands) {
        if (effect === 'economic.purchase' || effect === 'economic.consume') settlements.push({ at: event.at, effect });
      }
    });
    try {
      const buyer = world.citizens[buyerId]!;
      const initialHunger = buyer.needs.hunger;
      const initialCash = world.accounts[buyer.accountId]!.balanceCents;
      const initialSequence = world.economics!.businesses[marketId]!.saleSequence;
      const totals = conservedTotals(world);
      const purchase = simulation.actions!.request({ actorId: buyerId, type: 'buy-food', source: 'pns', targetId: marketId,
        goodId: 'bread', quantity: 2, priorityTier: 5, utilityScore: 150 });
      expect(purchase.outcome).toBe('created');
      expect(simulation.actions!.request({ actorId: buyerId, type: 'eat', source: 'system', priorityTier: 5,
        utilityScore: 150, dependsOn: [purchase.intentId!] }).outcome).toBe('created');
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(0);
      const deadline = world.time + 90;
      while (!settlements.some(row => row.effect === 'economic.consume') && world.time < deadline) {
        simulation.advance(1, { interruptible: false });
      }
      simulation.advance(5, { interruptible: false });
      expect(settlements.map(row => row.effect)).toEqual(['economic.purchase', 'economic.consume']);
      expect(settlements[1]!.at).toBeGreaterThan(settlements[0]!.at);
      expect(world.life!.foodShelfLife!.lots[buyerId]!.bread!.map(lot => lot.slice(0, 3))).toEqual([[later, 1, price]]);
      expect(freshFoodQuantity(world, marketId, 'bread')).toBe(retailStock - 2);
      expect(world.accounts[buyer.accountId]!.balanceCents).toBe(initialCash - price * 2);
      expect(world.economics!.businesses[marketId]!.saleSequence).toBe(initialSequence + 1);
      expect(world.citizens[buyerId]!.needs.hunger).toBeLessThan(initialHunger);
      assertWorldIntegrity(world);
      assertConserved(world, totals);
      expect(simulation.bus.errors).toEqual([]);
    } finally { off(); simulation.dispose(); }
  });
});
