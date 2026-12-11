import type { Needs, Position, Tick } from './model';
import type { DevelopmentCommand, DevelopmentState } from './development-model';
import type { FoodShelfLifeState, FoodStrategyLabel } from './food-shelf-life';

export interface CharacterAppearance { gender: 'female' | 'male' | 'nonbinary'; hairStyle: string; face: string; skin: number; hair: number; shirt: number }
export interface AcquiredTrait { id: string; source: 'scenario' | 'creation' | 'challenge' | 'gameplay'; acquiredAt: Tick }
export interface CharacterProfile { actorId: string; appearance: CharacterAppearance; traits: AcquiredTrait[]; scenarioId?: string; challengeId?: string; homeId?: string }
export interface GoodDefinition { id: string; name: string; basePriceCents: number; nutrition: number }
export interface Market { buildingId: string; prices: Record<string, number>; opensAt: number; closesAt: number }
export type ObjectActionKind = 'eat' | 'rest' | 'wash' | 'read' | 'work';
export interface ObjectAffordance { id: string; label: string; kind: ObjectActionKind; durationMinutes: number; needDeltas: Partial<Needs>; goodsCost: Record<string, number>; feeCents: number; ownerOnly: boolean }
export interface ObjectDefinition { id: string; name: string; actions: ObjectAffordance[] }
export interface UsableObject { id: string; definitionId: string; name: string; position: Position; buildingId?: string; ownerId?: string; condition: number; reservedBy?: string; reservedUntil?: Tick }
export interface LifeAction { id: string; actorId: string; objectId: string; affordanceId: string; kind: ObjectActionKind; startedAt: Tick; endsAt: Tick }
export interface EmploymentContract { actorId: string; workplaceId: string; wageCentsPerMinute: number; startMinute: number; endMinute: number; experience: number; roleId?: string }
export interface RecurringExpense { id: string; actorId: string; payeeAccountId: string; amountCents: number; periodMinutes: number; nextDueAt: Tick; arrearsCents: number }
export interface ChallengeState { definitionId: string; startedAt: Tick; completedAt?: Tick; progress: Record<string, number> }
/** Optional, versioned extension: original v1 saves remain parseable and are explicitly bootstrapped by simulation. */
export interface LifeState {
  version: 1 | 2; development?: DevelopmentState; profiles: Record<string, CharacterProfile>; goods: Record<string, GoodDefinition>;
  inventories: Record<string, Record<string, number>>; markets: Record<string, Market>;
  foodShelfLife?: FoodShelfLifeState;
  objectDefinitions: Record<string, ObjectDefinition>; objects: Record<string, UsableObject>;
  activeActions: Record<string, LifeAction>; jobs: Record<string, EmploymentContract>;
  actionCounts?: Record<string, Partial<Record<ObjectActionKind, number>>>;
  expenses: Record<string, RecurringExpense>; challenge?: ChallengeState;
  lastNeedsAt: Tick;
  stats: { produced: number; consumed: number; trades: number; wagesCents: number; expensesCents: number; defaultsCents: number };
}
export type LifeCommand =
  | import('./households').HouseholdCommand
  | DevelopmentCommand
  | { type: 'goods.adjust'; ownerId: string; goodId: string; delta: number; reason: string }
  | { type: 'food.transfer'; fromId: string; toId: string; goodId: string; quantity: number; priceCents?: number; strategy?: FoodStrategyLabel }
  | { type: 'food.expire'; ownerId: string }
  | { type: 'pantry.store'; actorId: string; goodId: string; quantity: number }
  | { type: 'pantry.withdraw'; actorId: string; goodId: string; quantity: number }
  | { type: 'market.price'; buildingId: string; goodId: string; priceCents: number }
  | { type: 'object.reserve'; objectId: string; actorId: string; until: Tick }
  | { type: 'object.release'; objectId: string; actorId: string }
  | { type: 'action.start'; action: LifeAction }
  | { type: 'action.finish'; actorId: string; actionId: string; status: 'completed' | 'interrupted' }
  | { type: 'player.needs'; needs: Needs; lastNeedsAt?: Tick }
  | { type: 'job.assign'; actorId: string; contract: EmploymentContract | null }
  | { type: 'expense.update'; expense: RecurringExpense }
  | { type: 'trait.acquire'; actorId: string; traitId: string }
  | { type: 'challenge.update'; challenge: ChallengeState }
  | { type: 'life.stats'; key: keyof LifeState['stats']; delta: number };
export interface LifeResult { ok: boolean; reason?: string; actionId?: string; durationMinutes?: number }
