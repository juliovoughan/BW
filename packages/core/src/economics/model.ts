import type { Tick } from '../model';
import type { FoodStrategyLabel } from '../food-shelf-life';

export interface BusinessProject {
  id: string; kind: 'equipment' | 'opening'; startedAt: Tick; readyAt: Tick;
  ovens: number; materialQuantity: number; costCents: number;
  status: 'building' | 'completed'; completedAt?: Tick;
}
export interface BusinessObservation {
  at: Tick; desired: number; effective: number; sold: number; produced: number;
  priceCents: number; stock: number; cashCents: number; profitCents: number;
}
/** Inventories, workers and money remain in the existing life/building/account records. */
export interface BusinessState {
  id: string; ownerId?: string; status: 'operating' | 'insolvent' | 'closed';
  ovens: number; storageCapacity: number; lastProductionAt: Tick;
  productionCredit: number; rateMilliBatches: number; rateValidUntil: Tick; inputBudget: number;
  productionWorkerIds: string[];
  inputTarget: number; desiredFoodPerDay: number; effectiveDemand: number; potentialFoodPerDay: number;
  physicalNeed: number; unmetDemand: number; expectedPriceCents: number; unitCostCents: number;
  periodSales: number; periodRevenueCents: number; periodInputCostCents: number; periodWageCostCents: number;
  totalProduced: number; totalSales: number; totalRevenueCents: number; totalInputCostCents: number;
  totalWageCostCents: number; wageArrears: Record<string, number>; saleSequence: number;
  payrollThrough: Record<string, Tick>; lastReviewAt: Tick; lastPriceAt: Tick; nextDecisionAt: Tick;
  poorDays: number; closedAt?: Tick; project?: BusinessProject; history: BusinessObservation[];
  productId: 'bread' | 'cracker'; fixedCostArrearsCents: number;
}
export interface EconomicSettings {
  marketIntervalMinutes: number; businessIntervalMinutes: number; projectMinutes: number;
  machineBatchesPerHour: number; workerMinutesPerBatch: number; storagePerOven: number;
  desiredReserveDays: number; maxPriceChangePerHour: number; minimumPriceMultiplier: number;
  maximumPriceMultiplier: number; targetMargin: number; fixedCostPerDayCents: number;
  insolvencyGraceDays: number; equipmentPriceCents: number; materialPriceCents: number;
  materialsPerOven: number; maxOvens: number; hiringReserveDays: number; enableEntry: boolean;
  staffMealBenefit: boolean;
}
export interface EconomicState {
  version: 1; businesses: Record<string, BusinessState>; settings: EconomicSettings;
  nextProjectSequence: number; nextEntryAt: Tick; registryAccountId: string;
  consumedGoods: Record<string, number>; nutritionCorrectionUnits: number;
  stats: { productionUpdates: number; projectsStarted: number; projectsCompleted: number; hires: number;
    dismissals: number; closures: number; openings: number; fixedCostsCents: number; capitalGoodsConsumed: number; materialsConsumed: number; staffMealsProvided: number };
}
export type EconomicCommand =
  | { type: 'economic.consume'; actorId: string; goodId: string; quantity: number; pantry?: true }
  | { type: 'economic.product'; businessId: string; productId: 'bread' | 'cracker' }
  | { type: 'economic.tick'; businessId: string }
  | { type: 'economic.review'; businessId: string }
  | { type: 'economic.invest'; businessId: string; ovens: number }
  | { type: 'economic.complete'; businessId: string; projectId: string }
  | { type: 'economic.purchase'; actorId: string; businessId: string; goodId: string; quantity: number; sequence: number; strategy?: FoodStrategyLabel }
  | { type: 'economic.payroll'; businessId: string; actorId: string; from: Tick; to: Tick; workedMinutes: number; wageCentsPerMinute: number }
  | { type: 'economic.hire'; businessId: string; actorId: string }
  | { type: 'economic.dismiss'; businessId: string; actorId: string }
  | { type: 'economic.close'; businessId: string; reason: string }
  | { type: 'economic.open'; premisesId: string; investorId: string }
  | { type: 'economic.entry-check'; nextAt: Tick };
