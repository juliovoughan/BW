import { describe, expect, it } from 'vitest';
import { EventBus, StateResolver, initializeEconomics, initializeIndustry, initializeMobility, initializeProperty, type RecurringExpense } from '@blackwater/core';
import { HouseholdBudgetPlanner } from '../packages/simulation/src/food/budget';
import { initializeLife } from '../packages/simulation/src/life';
import { initializeTransport } from '../packages/simulation/src/transport';
import { createWorld } from '../packages/simulation/src/world';

const meal = { knownMealPriceCents: 100, mealNutrition: 40, ownedNutrition: 0 };

function fixture() {
  const world = createWorld('phase11-budget', 10), bus = new EventBus(), resolver = new StateResolver(world, bus);
  initializeLife(world); initializeTransport(world); initializeEconomics(world);
  initializeMobility(world); initializeIndustry(world); initializeProperty(world);
  const citizen = Object.values(world.citizens)[0]!;
  const cash = world.accounts[citizen.accountId]!;
  const lease = Object.values(world.property!.leases).find(lease => lease.actorId === citizen.id)!;
  const planner = new HouseholdBudgetPlanner(world, bus);
  const employer = Object.values(world.economics!.businesses)[0]!;
  citizen.needs.hunger = 96;
  cash.balanceCents = 1000;
  world.life!.jobs[citizen.id] = { actorId: citizen.id, workplaceId: employer.id, startMinute: 390, endMinute: 960, wageCentsPerMinute: 25, experience: 0 };
  const dispose = () => { planner.dispose(); bus.clear(); };
  return { resolver, world, citizen, cash, lease, planner, employer, dispose };
}

describe('Phase11 household food budget', () => {
  it('reserves real recurring bills, rent arrears and a quoted future fare before allocating food money', () => {
    const { world, citizen, cash, lease, planner, dispose } = fixture();
    try {
      delete world.life!.jobs[citizen.id];
      cash.balanceCents = 700;
      lease.arrearsCents = 50;
      world.life!.expenses.bill = { id: 'bill', actorId: citizen.id, payeeAccountId: 'treasury', amountCents: 125,
        periodMinutes: 2880, nextDueAt: world.time + 180, arrearsCents: 25 };
      const before = JSON.stringify(world);
      expect(planner.plan(citizen, { ...meal, plannedEssentialFareCents: 100 })).toMatchObject({
        currentCashCents: 700, obligationsCents: 550, essentialReserveCents: 550, disposableCents: 150, foodBudgetCents: 150,
        nextObligationAt: world.time, incomeRisk: 'none', horizonMinutes: 10080,
      });
      expect(JSON.stringify(world)).toBe(before);
      const shortfall = planner.plan(citizen, { ...meal, plannedEssentialFareCents: 100 });
      expect(shortfall.anticipatedFoodDeficitCents).toBe(shortfall.expectedFoodCostCents - 150);
      cash.balanceCents = 100;
      expect(planner.plan(citizen, meal)).toMatchObject({ essentialReserveCents: 100, disposableCents: 0, foodBudgetCents: 0 });
    } finally { dispose(); }
  });

  it('counts an externally collected lease once and skips rent on a home already owned by the resident', () => {
    const { world, citizen, lease, planner, dispose } = fixture();
    try {
      lease.externalExpenseId = 'legacy-rent';
      world.life!.expenses['legacy-rent'] = { id: 'legacy-rent', actorId: citizen.id, payeeAccountId: 'treasury',
        nextDueAt: world.time + 120, amountCents: 300, periodMinutes: 1440, arrearsCents: 20 };
      const ownLease = { ...lease, id: 'self-lease' };
      delete ownLease.externalExpenseId;
      world.property!.leases[ownLease.id] = ownLease;
      world.property!.records[lease.buildingId]!.ownerAccountId = citizen.accountId;
      expect(planner.plan(citizen, meal)).toMatchObject({ obligationsCents: 320, essentialReserveCents: 320, disposableCents: 680 });
    } finally { dispose(); }
  });

  it('uses a known work settlement to shorten the horizon while spending only cash actually received', () => {
    const { world, citizen, cash, lease, planner, employer, dispose } = fixture();
    try {
      cash.balanceCents = 120;
      lease.nextDueAt = world.time + 1441;
      citizen.activity = { kind: 'working', targetId: employer.id, startedAt: 390, until: 450 };
      employer.payrollThrough[citizen.id] = 410;
      const awaiting = planner.plan(citizen, meal);
      expect(awaiting).toMatchObject({
        incomeRisk: 'expected', horizonMinutes: 30, nextIncomeAt: 450, expectedIncomeCents: 1000, foodBudgetCents: 120, expectedFoodCostCents: 100,
      });
      employer.wageArrears[citizen.id] = 80;
      const atRisk = planner.plan(citizen, meal);
      expect(atRisk).toMatchObject({ incomeRisk: 'uncertain', nextIncomeAt: 450, knownUnpaidIncomeCents: 80, foodBudgetCents: 120, horizonMinutes: 10080 });
      expect(atRisk.anticipatedFoodDeficitCents).toBeGreaterThan(awaiting.anticipatedFoodDeficitCents);
      cash.balanceCents += 1000;
      expect(planner.plan(citizen, meal).foodBudgetCents).toBeGreaterThan(120);
    } finally { dispose(); }
  });

  it('refreshes new obligations from the resolver and uses food already held to shrink the forecasted budget', () => {
    const { resolver, world, citizen, planner, lease, dispose } = fixture();
    try {
      lease.nextDueAt = world.time + 1441;
      const short = { ...meal, maxHorizonMinutes: 180 };
      expect(planner.plan(citizen, short)).toMatchObject({ obligationsCents: 0, foodBudgetCents: 100 });
      const expense: RecurringExpense = { id: 'new-obligation', actorId: citizen.id, payeeAccountId: 'treasury',
        nextDueAt: world.time + 60, amountCents: 200, periodMinutes: 1440, arrearsCents: 0 };
      expect(resolver.resolve([{ id: 'budget-expense', priority: 0, source: 'test', commands: [{ type: 'expense.update', expense }] }]).accepted)
        .toEqual(['budget-expense']);
      const stocked = planner.plan(citizen, { ...short, ownedNutrition: 40 });
      expect(stocked).toMatchObject({ obligationsCents: 200, essentialReserveCents: 200, foodBudgetCents: 0, expectedFoodCostCents: 0 });
      expect(planner.plan(citizen, { ...short, ownedNutrition: 40 })).toEqual(stocked);
    } finally { dispose(); }
  });
});
