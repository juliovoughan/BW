import { describe, expect, it } from 'vitest';
import { freshFoodQuantity, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planFoodPurchase } from '../packages/simulation/src/actions/buy-food';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';

const buyerId = 'npc-00003';
const marketId = 'work-coast-0001';

function commit(sim: Simulation, commands: WorldCommand[]) {
  const result = sim.resolver.resolve([{ id: `phase13-food-test:${sim.world.revision}`, source: 'test', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}

function checkoutFixture(workload: 'phase12' | 'phase13' = 'phase12') {
  const sim = Simulation.create({ workload, population: 10, seed: 'personal-goal-action-levels', recovery: false });
  const { world } = sim;
  const actor = () => world.citizens[buyerId]!;
  const position = world.buildings[marketId]!.position;
  const owned = freshFoodQuantity(world, buyerId, 'bread');
  const priceCents = Math.ceil(world.life!.goods.bread!.basePriceCents * 1.5);
  commit(sim, [
    { type: 'entity.move', actorId: buyerId, to: { ...position, x: position.x + 2 }, reason: 'Buyer at the attended counter' },
    { type: 'job.assign', actorId: buyerId, contract: { actorId: buyerId, workplaceId: 'industry:farm',
      wageCentsPerMinute: 25, startMinute: 660, endMinute: 1020, experience: 0, roleId: 'entry-service' } },
    { type: 'citizen.update', citizenId: buyerId, patch: { needs: { ...actor().needs, hunger: 80 }, nextDecisionAt: world.time + 120 } },
    { type: 'market.price', buildingId: marketId, goodId: 'bread', priceCents },
    ...(owned ? [{ type: 'food.transfer' as const, fromId: buyerId, toId: 'world', goodId: 'bread', quantity: owned }] : []),
  ]);
  const budget = new HouseholdBudgetPlanner(world, sim.bus);
  const balance = () => world.accounts[actor().accountId]!.balanceCents;
  const quote = (revalidateForecast: boolean) => planFoodPurchase(world, actor(), marketId, budget,
    { goodId: 'bread', needsMealNow: true, revalidateForecast });
  return { sim, world, actor, balance, priceCents, quote, dispose() { budget.dispose(); sim.dispose(); } };
}

describe('Phase 13 owned coverage at the shared food checkout', () => {
  it('recomputes one serving rather than reserving three under the same scarcity price', () => {
    const { sim, world, balance, priceCents, quote, dispose } = checkoutFixture();
    try {
      expect(quote(false)).toMatchObject({ ok: true, quantity: 3, costCents: priceCents * 3 });
      const canonical = serializeSave(sim.snapshot());
      const plan = quote(true);
      expect(plan).toMatchObject({ ok: true, quantity: 1, costCents: priceCents });
      expect(serializeSave(sim.snapshot())).toBe(canonical);
      if (!plan.ok) throw new Error(plan.reason);
      const cash = balance();
      const before = freshFoodQuantity(world, marketId, 'bread');
      commit(sim, plan.commands);
      expect(balance()).toBe(cash - priceCents);
      expect(freshFoodQuantity(world, marketId, 'bread')).toBe(before - 1);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(1);
    } finally { dispose(); }
  });

  it('ignores a future two-unit purchase yet respects physically acquired food', () => {
    const { sim, world, balance, quote, dispose } = checkoutFixture();
    try {
      commit(sim, [{ type: 'job.assign', actorId: buyerId, contract: { actorId: buyerId, workplaceId: 'industry:farm',
        wageCentsPerMinute: 25, startMinute: 421, endMinute: 1370, experience: 0, roleId: 'entry-service' } }]);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(0);
      const before = quote(true);
      expect(before).toMatchObject({ ok: true, quantity: 3 });
      const planned = sim.actions!.request({ actorId: buyerId, type: 'buy-food', source: 'personal-goal', targetId: marketId,
        goodId: 'bread', quantity: 2, priorityTier: 4, utilityScore: 100, earliestStart: world.time + 100 });
      expect(planned.outcome).toBe('created');
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(0);
      expect(quote(true)).toEqual(before);

      commit(sim, [{ type: 'food.transfer', fromId: marketId, toId: buyerId, goodId: 'bread', quantity: 1 }]);
      const cash = balance();
      expect(quote(true)).toMatchObject({ ok: true, quantity: 2 });
      expect(balance()).toBe(cash);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(1);
    } finally { dispose(); }
  });

  it('drops a stale purchase when owned food now covers the next opportunity', () => {
    const { sim, world, balance, quote, dispose } = checkoutFixture();
    try {
      expect(quote(true)).toMatchObject({ ok: true, quantity: 1 });
      commit(sim, [{ type: 'food.transfer', fromId: marketId, toId: buyerId, goodId: 'bread', quantity: 1 }]);
      const cash = balance();
      expect(quote(true)).toEqual({ ok: false, reason: 'NO_PROVISIONING_NEEDED' });
      expect(balance()).toBe(cash);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(1);
    } finally { dispose(); }
  });

  it('uses the current shift window at the counter, replacing a stale daily or projected gap', () => {
    const { sim, world, quote, dispose } = checkoutFixture();
    try {
      expect(quote(true)).toMatchObject({ ok: true, quantity: 1 });
      commit(sim, [{ type: 'job.assign', actorId: buyerId, contract: { actorId: buyerId, workplaceId: 'industry:farm',
        wageCentsPerMinute: 25, startMinute: 421, endMinute: 1240, experience: 0, roleId: 'entry-service' } }]);
      const updated = quote(true);
      expect(updated.ok).toBe(true);
      if (!updated.ok) throw new Error(updated.reason);
      expect(updated.quantity).toBeGreaterThan(1);
      expect(world.citizens[buyerId]!.needs.hunger).toBe(80);
    } finally { dispose(); }
  });

  it('applies the revalidated amount along the Phase 13 PNS action dispatch path', () => {
    const { sim, world, actor, balance, priceCents, dispose } = checkoutFixture('phase13');
    try {
      const initial = balance();
      const action = sim.actions!.request({ actorId: buyerId, type: 'buy-food', source: 'pns', targetId: marketId,
        goodId: 'bread', priorityTier: 5, utilityScore: 150 });
      expect(action.outcome).toBe('created');
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(0);
      for (let minutes = 0; !actor().householdFood?.lastPurchaseAt && minutes < 8; minutes++) {
        sim.advance(1, { interruptible: false });
      }
      expect(actor().householdFood).toMatchObject({ purchasedUnits: 1, spentCents: priceCents });
      expect(balance()).toBe(initial - priceCents);
      expect(freshFoodQuantity(world, buyerId, 'bread')).toBe(1);
      expect(sim.bus.errors).toEqual([]);
    } finally { dispose(); }
  });
});
