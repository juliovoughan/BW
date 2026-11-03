import type { Position, Tick } from '../model';

export interface PropertyRecord {
  buildingId: string; ownerId: string; ownerAccountId: string; valueCents: number;
  rentCents: number; condition: number; lastReviewAt: Tick; listed: boolean;
}
export interface PropertyLease {
  id: string; buildingId: string; actorId: string; startedAt: Tick; nextDueAt: Tick;
  rentCents: number; periodMinutes: number; arrearsCents: number; totalPaidCents: number;
  status: 'active' | 'ended'; endedAt?: Tick; externalExpenseId?: string;
}
export interface ConstructionPlot { id: string; position: Position; ownerId: string; priceCents: number; projectId?: string; buildingId?: string }
export interface PropertyProject {
  id: string; kind: 'housing' | 'productive'; investorId: string; investorAccountId: string;
  builderId: string; plotId?: string; targetBuildingId?: string; expansionUnits: number;
  status: 'waiting-materials' | 'building' | 'blocked' | 'completed' | 'cancelled' | 'failed';
  startedAt: Tick; lastUpdateAt: Tick; nextUpdateAt: Tick; completedAt?: Tick;
  materialRequired: number; reservedMaterial: number; materialConsumed: number;
  laborRequired: number; laborDone: number; budgetCents: number; paidCents: number;
  blockedReason?: string; blockedSince?: Tick; resultBuildingId?: string;
  /** Worker signature is the rate valid at lastUpdateAt, never work invented at input arrival. */
  workerIds: string[]; laborRate: number; rateValidUntil: Tick;
}
export interface PropertySettings {
  reviewMinutes: number; constructionTickMinutes: number; rentPeriodMinutes: number;
  baseRentCents: number; minRentCents: number; maxRentCents: number; maxRentChange: number;
  materialPerHome: number; laborPerHome: number; constructionRateCents: number;
  projectBudgetCents: number; failureMinutes: number; enableAutonomousConstruction: boolean;
}
export interface PropertyState {
  version: 1; records: Record<string, PropertyRecord>; leases: Record<string, PropertyLease>;
  plots: Record<string, ConstructionPlot>; projects: Record<string, PropertyProject>;
  builderId: string; nextProjectSequence: number; nextReviewAt: Tick; settings: PropertySettings;
  stats: { rentPaidCents: number; arrearsCents: number; moves: number; sales: number;
    projectsStarted: number; projectsCompleted: number; projectsFailed: number;
    materialsConsumed: number; laborMinutes: number; constructionPaidCents: number;
    initialEquipment: number; initialWorkingCapitalCents: number };
}
export type PropertyCommand =
  | { type: 'property.review' }
  | { type: 'property.lease'; actorId: string; buildingId: string }
  | { type: 'property.collect'; leaseId: string }
  | { type: 'property.end-lease'; leaseId: string }
  | { type: 'property.move'; actorId: string; buildingId: string }
  | { type: 'property.sell'; buildingId: string; buyerId: string; priceCents: number }
  | { type: 'property.start'; investorId: string; kind: 'housing' | 'productive'; plotId?: string; targetBuildingId?: string; budgetCents?: number }
  | { type: 'property.tick'; projectId: string }
  | { type: 'property.cancel'; projectId: string; reason: string };
