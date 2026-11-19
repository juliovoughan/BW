import { shiftOverlap, type Citizen, type EventBus, type WorldEventMap, type WorldState } from '@blackwater/core';

const DAY = 1440;
const WEEK = 7 * DAY;
const WORK_PERIOD = 60;
const SLEEP_START = 1320;
const SLEEP_END = 390;
const SAFE_HUNGER = 72;

export interface HouseholdBudgetInput {
  /** A legitimately known or explicitly estimated price for the representative meal. */
  knownMealPriceCents: number;
  mealNutrition: number;
  /** Count only edible food expected to be physically accessible within the horizon. */
  ownedNutrition: number;
  /** Optional future fare from an actual essential route quote. Already paid travel is excluded. */
  plannedEssentialFareCents?: number;
  maxHorizonMinutes?: number;
}

export interface HouseholdBudgetPlan {
  currentCashCents: number;
  obligationsCents: number;
  essentialReserveCents: number;
  disposableCents: number;
  foodBudgetCents: number;
  expectedFoodCostCents: number;
  anticipatedFoodDeficitCents: number;
  horizonMinutes: number;
  commitmentUntilAt: number;
  nextObligationAt?: number;
  nextIncomeAt?: number;
  expectedIncomeCents: number;
  knownUnpaidIncomeCents: number;
  incomeRisk: 'none' | 'expected' | 'uncertain';
}

type IncomeEstimate = Pick<HouseholdBudgetPlan, 'nextIncomeAt' | 'expectedIncomeCents' | 'knownUnpaidIncomeCents' | 'incomeRisk'>;
type Obligations = { nextAt?: number; cents: number };

function amount(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Number.isFinite(value) ? Math.floor(value) : 0));
}

function estimateIncome(world: WorldState, citizen: Citizen): IncomeEstimate {
  const job = world.life?.jobs[citizen.id];
  const employer = job && world.buildings[job.workplaceId];
  const business = employer && world.economics?.businesses[employer.id];
  if (!citizen.alive || !job || !employer || business?.status === 'closed') {
    return { expectedIncomeCents: 0, knownUnpaidIncomeCents: 0, incomeRisk: 'none' };
  }

  const now = world.time;
  const unpaid = business?.wageArrears[citizen.id] ?? 0;
  const active = world.life?.activeActions[citizen.id];
  const action = active?.kind === 'work' ? { start: active.startedAt, end: active.endsAt }
    : citizen.activity.kind === 'working' && citizen.activity.targetId === employer.id
      ? { start: citizen.activity.startedAt, end: citizen.activity.until } : undefined;
  const paidThrough = business?.payrollThrough[citizen.id] ?? 0;
  let nextIncomeAt = action && action.end >= now ? action.end : undefined;
  let minutes = nextIncomeAt !== undefined && action
    ? shiftOverlap(Math.max(action.start, paidThrough), nextIncomeAt, job.startMinute, job.endMinute) : 0;
  if (!minutes) {
    // Estimate the first normal settlement within the current or next shift.
    // When already commuting for this contract, the known arrival is a lower bound.
    const journey = world.mobility?.journeys[citizen.id];
    const arrive = journey?.status === 'in-transit' && journey.purpose === 'work' && journey.destinationId === employer.id ? journey.eta : now;
    const available = Math.max(now, paidThrough, arrive);
    const duration = (job.endMinute - job.startMinute + DAY) % DAY || DAY;
    const sinceShiftStart = ((available % DAY) - job.startMinute + DAY) % DAY;
    const working = sinceShiftStart < duration;
    const start = working ? available : available + DAY - sinceShiftStart;
    minutes = Math.min(WORK_PERIOD, working ? duration - sinceShiftStart : duration);
    nextIncomeAt = start + minutes;
  }
  return {
    ...(nextIncomeAt === undefined ? {} : { nextIncomeAt }),
    expectedIncomeCents: amount(minutes * job.wageCentsPerMinute),
    knownUnpaidIncomeCents: unpaid,
    incomeRisk: unpaid > 0 ? 'uncertain' : 'expected',
  };
}

function sleepUntil(at: number): number {
  const clock = at % DAY;
  return Math.floor(at / DAY) * (DAY - SLEEP_START + SLEEP_END) + Math.min(clock, SLEEP_END) + Math.max(0, clock - SLEEP_START);
}

function estimatedFoodCost(citizen: Citizen, input: HouseholdBudgetInput, at: number, minutes: number): number {
  if (!Number.isFinite(input.mealNutrition) || input.mealNutrition <= 0) return 0;
  const sleep = sleepUntil(at + minutes) - sleepUntil(at);
  const gain = (minutes - sleep) * .07 + sleep * .035;
  const need = Math.max(0, citizen.needs.hunger + gain - SAFE_HUNGER - Math.max(0, input.ownedNutrition));
  return amount(Math.ceil(need / input.mealNutrition) * amount(input.knownMealPriceCents));
}

function addObligation(result: Obligations, at: number, until: number, dueAt: number, period: number, cents: number, arrears: number): void {
  const count = until >= dueAt && cents ? Math.floor((until - dueAt) / period) + 1 : 0;
  result.cents = amount(result.cents + arrears + count * cents);
  const nextAt = arrears > 0 ? at : cents > 0 ? Math.max(at, dueAt) : undefined;
  if (nextAt !== undefined) result.nextAt = Math.min(result.nextAt ?? nextAt, nextAt);
}

/** Derived membership indices; each plan reads current terms and balances by ID. */
export class HouseholdBudgetPlanner {
  private leaseIds = new Map<string, string[]>();
  private expenseIds = new Map<string, string[]>();
  private leasesChanged = true;
  private expensesChanged = true;
  private readonly unsubscribe?: () => void;

  constructor(private readonly world: WorldState, bus?: EventBus<WorldEventMap>) {
    if (bus) this.unsubscribe = bus.on('world.changed', event => {
      for (const command of event.commands) {
        if (command === 'expense.update') this.expensesChanged = true;
        if (command === 'property.lease' || command === 'property.move' || command === 'property.end-lease' || command === 'demography.arrive') this.leasesChanged = true;
      }
    });
  }

  dispose(): void { this.unsubscribe?.(); }

  private updateIndices(): void {
    if (this.leasesChanged) {
      this.leaseIds.clear();
      for (const lease of Object.values(this.world.property?.leases ?? {})) {
        if (lease.externalExpenseId || lease.status === 'ended' && lease.arrearsCents === 0) continue;
        const ids = this.leaseIds.get(lease.actorId);
        if (ids) ids.push(lease.id);
        else this.leaseIds.set(lease.actorId, [lease.id]);
      }
      this.leasesChanged = false;
    }
    if (this.expensesChanged) {
      this.expenseIds.clear();
      for (const expense of Object.values(this.world.life?.expenses ?? {})) {
        const ids = this.expenseIds.get(expense.actorId);
        if (ids) ids.push(expense.id);
        else this.expenseIds.set(expense.actorId, [expense.id]);
      }
      this.expensesChanged = false;
    }
  }

  plan(citizen: Citizen, input: HouseholdBudgetInput): HouseholdBudgetPlan {
    const { world } = this;
    const now = world.time;
    const limit = Math.min(WEEK, Math.max(1, amount(input.maxHorizonMinutes ?? WEEK)));
    const income = estimateIncome(world, citizen);
    const horizonMinutes = income.incomeRisk === 'expected' && income.nextIncomeAt !== undefined
      ? Math.min(limit, Math.max(1, income.nextIncomeAt - now)) : limit;
    // Keep obligations due within the next day covered even when a work payment is expected sooner.
    // Check only one day of future bills without a reliable income forecast, alongside any arrears.
    const commitmentUntilAt = now + (income.incomeRisk === 'expected' ? Math.max(Math.min(limit, DAY), horizonMinutes) : Math.min(limit, DAY));
    const obligations: Obligations = { cents: amount(input.plannedEssentialFareCents ?? 0) };
    this.updateIndices();
    for (const id of this.expenseIds.get(citizen.id) ?? []) {
      const expense = world.life?.expenses[id];
      if (expense) addObligation(obligations, now, commitmentUntilAt, expense.nextDueAt, expense.periodMinutes, expense.amountCents, expense.arrearsCents);
    }
    for (const id of this.leaseIds.get(citizen.id) ?? []) {
      const lease = world.property?.leases[id];
      if (!lease || world.property?.records[lease.buildingId]?.ownerAccountId === citizen.accountId) continue;
      const rent = lease.status === 'active' && lease.buildingId === citizen.homeId ? lease.rentCents : 0;
      addObligation(obligations, now, commitmentUntilAt, lease.nextDueAt, lease.periodMinutes, rent, lease.arrearsCents);
    }
    const currentCashCents = world.accounts[citizen.accountId]?.balanceCents ?? 0;
    const essentialReserveCents = Math.min(currentCashCents, obligations.cents);
    const disposableCents = currentCashCents - essentialReserveCents;
    const expectedFoodCostCents = estimatedFoodCost(citizen, input, now, horizonMinutes);
    const foodBudgetCents = Math.min(disposableCents, estimatedFoodCost(citizen, input, now, limit));
    return {
      currentCashCents, obligationsCents: obligations.cents, essentialReserveCents, disposableCents,
      foodBudgetCents, expectedFoodCostCents, anticipatedFoodDeficitCents: Math.max(0, expectedFoodCostCents - foodBudgetCents),
      horizonMinutes, commitmentUntilAt,
      ...(obligations.nextAt === undefined ? {} : { nextObligationAt: obligations.nextAt }),
      ...income,
    };
  }
}
