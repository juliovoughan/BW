import type { WaterCommand, WaterService } from './water';
import type { Tick } from '../model';

/** Generic recipes are shared by primary extraction and secondary processing. */
export interface IndustryRecipe {
  id: string; name: string; inputs: Record<string, number>; outputs: Record<string, number>;
  workerMinutesPerBatch: number; machineBatchesPerHour: number; equipmentGoodId: string;
  outputGoodId: string; inputReserveBatches: number; storageUnits: number;
}
export type IndustryBottleneck = 'none' | 'labor' | 'inputs' | 'equipment' | 'storage' | 'closed' | 'water';
export interface IndustryObservation {
  at: Tick; produced: number; stock: number; demand: number; priceCents: number;
  bottleneck: IndustryBottleneck; cashCents: number;
}
export interface MachineWear {
  /** Remaining complete batches before loss of the first equipment slot. */
  condition: number; attempts: number; repairs: number;
  /** Installed slots at rate preparation. Absent only in pre-fix pilot saves. */
  preparedSlots?: number;
  pending?: { startedAt: Tick; dueAt: Tick };
}
/** Identity, cash, jobs, equipment and goods live in the existing canonical records. */
export interface IndustryFacility {
  machineWear?: MachineWear;
  id: string; buildingId: string; recipeId: string; status: 'operating' | 'closed';
  machineryLimit: number; storageCapacity: number; expectedPriceCents: number;
  lastProductionAt: Tick; rateValidUntil: Tick; rateMilliBatches: number; productionCredit: number;
  inputBudget: number; productionWorkerIds: string[]; bottleneck: IndustryBottleneck;
  lastReviewAt: Tick; nextReviewAt: Tick; totalBatches: number; totalProduced: number;
  observedDemand: number; history: IndustryObservation[]; completedExpansions: Record<string, number>;
}
export interface IndustryDemand {
  buyerId: string; goodId: string; target: number; requestedAt: Tick; expiresAt: Tick;
}
export interface IndustrySettings {
  productionIntervalMinutes: number; reviewIntervalMinutes: number; demandLifetimeMinutes: number;
  maxPriceChangeFraction: number; minimumPriceMultiplier: number; maximumPriceMultiplier: number;
  wageCentsPerMinute: number; staffingTarget: number; hiringReserveDays: number;
}
export interface IndustryState {
  water?: WaterService;
  version: 1; facilities: Record<string, IndustryFacility>; recipes: Record<string, IndustryRecipe>;
  demands: Record<string, IndustryDemand>; settings: IndustrySettings;
  /** Explicit, finite scenario endowments. These are audit records, never restocking targets. */
  initialGoods: Record<string, number>; initialCapitalCents: number;
  consumedGoods: Record<string, number>; producedGoods: Record<string, number>;
  stats: { productionUpdates: number; batches: number; hires: number; reviews: number; expansions: number };
}
export interface IndustryOffer { facilityId: string; buildingId: string; quantity: number; unitPriceCents: number }
export type IndustryCommand =
  | WaterCommand
  | { type: 'industry.repair-start' | 'industry.repair-cancel' | 'industry.repair-finish'; facilityId: string; attempt: number }
  | { type: 'industry.tick'; facilityId: string }
  | { type: 'industry.review'; facilityId: string }
  | { type: 'industry.demand'; buyerId: string; goodId: string; target: number }
  | { type: 'industry.hire'; facilityId: string; actorId: string }
  | { type: 'industry.expand'; facilityId: string; projectId: string; equipmentDelta: number };
