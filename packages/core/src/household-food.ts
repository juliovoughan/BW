/** The latest household plan and transaction, retained across brains and saves. */
export type HouseholdFoodStrategy = 'DAILY' | 'SHORT' | 'WEEKLY' | 'EXTENDED';

export interface HouseholdFoodRecord {
  evaluatedAt: number;
  reviewAt: number;
  foodBudgetCents: number;
  essentialReserveCents: number;
  expectedFoodCostCents: number;
  anticipatedFoodDeficitCents: number;
  nextIncomeAt?: number;
  strategy?: HouseholdFoodStrategy;
  lastPurchaseAt?: number;
  purchasedUnits?: number;
  spentCents?: number;
  wasteUnitsAtPurchase?: number;
}

/** One unresolved household purchase, suspended until a recheck is justified. */
export interface FoodPurchaseRetry {
  marketId: string;
  failedAt: number;
  retryAt: number;
  level: 4 | 5;
  priority: 'HIGH' | 'CRITICAL';
  reason: 'ITEM_UNAVAILABLE' | 'SHOP_CLOSED';
}

export function isPredictiveFoodWorkload(workload: string | undefined): boolean {
  return workload === 'phase10' || hasHouseholdFoodPlanning(workload);
}

export function hasHouseholdFoodPlanning(workload: string | undefined): boolean {
  return workload === 'phase11' || workload === 'phase12' || workload === 'phase13';
}
