import type { RecoveryState, RecoveryActor, RecoveryStats } from './recovery/model';
import type { WarmArchiveState } from './storage/warm-archive';
import type { IndustryCommand, IndustryState } from './industry/model';
import type { PropertyCommand, PropertyState } from './property/model';
import type { MobilityCommand, MobilityState } from './mobility/model';
import type { ColdHistoryState } from './storage/cold-history';
import type { EconomicCommand, EconomicState } from './economics/model';
import type { DemographyCommand, DemographyState } from './demography/model';
import type { HouseholdState } from './households';
import type { LifeCommand, LifeState } from './life-model';
import type { FoodPurchaseRetry, HouseholdFoodRecord } from './household-food';
import type { SocietyCommand, SocietyState } from './society/model';
import type { AutonomyCommand, AutonomyState } from './autonomy/model';
import type { EcologyCommand, EcologyState } from './ecology/model';
import type { TransportCommand, TransportState } from './transport/model';
import type { ActionQueue } from './actions/model';
import type { OrganizationCommand, OrganizationState } from './organizations';
import type { SpaceCommand, SpaceRefusalEvent, SpaceState } from './spaces/model';
import type { LifeCycleCommand, LifeCycleState } from './lifecycle/model';
import type { ServiceCommand, ServiceState } from './services/model';
import type { CareCommand, CareState } from './care/model';
/** All coordinates are metres; time is integer minutes since 2026-09-01 00:00 UTC. */
export type EntityId = string;
export type Tick = number;
export interface Position { x: number; y: number; regionId: string }
export type BrainTier = 'individual' | 'batch' | 'simple';
export interface Needs { hunger: number; energy: number; social: number; safety: number }
export interface Personality { sociability: number; diligence: number; courage: number; curiosity: number }
export interface Memory { id: string; at: Tick; kind: string; summary: string; subjectId?: EntityId; importance: number }
export interface Goal { id: string; kind: 'work' | 'rest' | 'eat' | 'socialize' | 'shelter' | 'explore'; targetId?: EntityId; priority: number }
export interface Activity { kind: 'idle' | 'walking' | 'working' | 'sleeping' | 'eating' | 'socializing' | 'sheltering'; startedAt: Tick; until: Tick; targetId?: EntityId; destination?: Position }
export interface Relationship { affinity: number; trust: number; lastInteraction: Tick }
export interface Citizen {
  id: EntityId; origin: 'manual' | 'procedural'; name: string; age: number; appearance: { skin: number; hair: number; shirt: number };
  personality: Personality; traits: string[]; skills: Record<string, number>; preferences: string[];
  needs: Needs; health: number; emotion: string; goals: Goal[]; memories: Memory[]; knowledge: string[];
  homeId: EntityId; workplaceId?: EntityId; occupation: string; accountId: string; inventory: EntityId[];
  relationships: Record<EntityId, Relationship>; position: Position; brain: BrainTier; promotedUntil: Tick;
  activity: Activity; nextDecisionAt: Tick; lastUpdateAt: Tick; bornAt: Tick; alive: boolean;
  householdFood?: HouseholdFoodRecord;
  foodPurchaseRetry?: FoodPurchaseRetry;
  actionQueue?: ActionQueue;
}
export interface CitizenArchive { id: string; name: string; age: number; bornAt: Tick; diedAt: Tick; cause: string; occupation: string; relationships: Record<string, Relationship>; biography: string[]; pendingConsequences: string[] }
export interface Building { id: string; name: string; kind: 'home' | 'shop' | 'workplace' | 'clinic'; position: Position; capacity: number; residents: EntityId[]; employees: EntityId[]; jobs: number; ownerId?: EntityId; width: number; height: number; accountId: string }
export interface Weather { temperature: number; humidity: number; wind: number; precipitation: number; cloud: number; condition: 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'storm'; trend: number; stormUntil: Tick }
export interface Wildlife { herbivores: number; predators: number; birds: number }
export interface Region { id: string; name: string; biome: 'coast' | 'town' | 'forest' | 'wetland' | 'island'; center: Position; radius: number; weather: Weather; soilMoisture: number; vegetation: number; flood: number; fire: number; wildlife: Wildlife; lastUpdateAt: Tick; nextUpdateAt: Tick; revision: number }
export interface UniqueItem { id: string; name: string; ownerId: EntityId }
export interface Account { id: string; balanceCents: number; ownerId: EntityId }
export interface Transaction { id: string; at: Tick; from: string; to: string; amountCents: number; reason: string }
export interface WorldLogEntry { id: string; at: Tick; type: string; message: string; entityIds: string[]; important: boolean }
export interface Player { id: string; name: string; age: number; position: Position; needs: Needs; accountId: string; inventory: string[]; actionQueue?: ActionQueue }
export interface NarrativeOccurrence { id: string; eventId: string; at: Tick; actorIds: string[]; textId: string; text: string; choices: string[]; resolved: boolean; choiceId?: string }
export interface WorldState {
  coldHistory?: ColdHistoryState; warmArchive?: WarmArchiveState;
  industry?: IndustryState; property?: PropertyState; mobility?: MobilityState;
  economics?: EconomicState; demography?: DemographyState;
  society?: SocietyState; autonomy?: AutonomyState; ecology?: EcologyState; transport?: TransportState;
  simulationConfig?: { version: 1; workload: 'phase04' | 'phase05' | 'phase06' | 'phase09' | 'phase10' | 'phase11' | 'phase12' | 'phase13'; brainDistances?: { individual: number; batch: number; hysteresis: number }; actionPlanningLimit?: number; deliberateActionQueue?: true };
  recovery?: RecoveryState;
  /** Phase 15.0 opt-in logical spaces; absent in every default or historical world. */
  spaces?: SpaceState;
  households?: HouseholdState;
  /** Phase 15.2 opt-in basic life cycle (births, dependents, adult transition); absent unless enabled. */
  lifeCycle?: LifeCycleState;
  organizations?: OrganizationState;
  /** Phase 15.4 opt-in timed services; absent in every default or historical world. */
  services?: ServiceState;
  /** Phase 15.5 opt-in injuries, rest and clinic care; absent in every default or historical world. */
  care?: CareState;
  life?: LifeState;
  version: 1; seed: string; time: Tick; revision: number; nextId: number; player: Player;
  citizens: Record<EntityId, Citizen>; archives: Record<EntityId, CitizenArchive>; buildings: Record<EntityId, Building>;
  regions: Record<string, Region>; items: Record<string, UniqueItem>; accounts: Record<string, Account>; transactions: Transaction[];
  log: WorldLogEntry[]; narrative: { occurrences: NarrativeOccurrence[]; cooldowns: Record<string, Tick>; flags: Record<string, boolean> };
  stats: { brainTransitions: number; decisions: number; events: number; wagesPaidCents: number };
}
export type CitizenPatch = Partial<Pick<Citizen, 'needs' | 'health' | 'emotion' | 'goals' | 'memories' | 'knowledge' | 'brain' | 'promotedUntil' | 'activity' | 'nextDecisionAt' | 'lastUpdateAt' | 'skills' | 'householdFood'>> & { foodPurchaseRetry?: FoodPurchaseRetry | null; actionQueue?: ActionQueue | null };
export type RegionPatch = Partial<Omit<Region, 'id' | 'name' | 'biome' | 'center' | 'radius'>>;
export type WorldCommand =
  | IndustryCommand | PropertyCommand | MobilityCommand | SpaceCommand | LifeCycleCommand | OrganizationCommand | ServiceCommand | CareCommand
  | SocietyCommand | AutonomyCommand | EcologyCommand | TransportCommand | EconomicCommand | DemographyCommand
  | { type: 'recovery.actor'; actor: RecoveryActor }
  | { type: 'recovery.stats'; key: keyof RecoveryStats; delta: number }
  | { type: 'action.queue'; actorId: string; queue: ActionQueue | null }
  | LifeCommand
  | { type: 'entity.move'; actorId: string; to: Position; reason: string }
  | { type: 'citizen.update'; citizenId: string; patch: CitizenPatch }
  | { type: 'region.update'; regionId: string; patch: RegionPatch }
  | { type: 'item.transfer'; itemId: string; from: string; to: string }
  | { type: 'money.transfer'; from: string; to: string; amountCents: number; reason: string }
  | { type: 'relationship.change'; a: string; b: string; affinity: number; trust: number }
  | { type: 'citizen.die'; citizenId: string; cause: string; pendingConsequences?: string[] }
  | { type: 'narrative.record'; occurrence: NarrativeOccurrence; cooldownUntil: Tick }
  | { type: 'narrative.resolve'; occurrenceId: string; choiceId: string }
  | { type: 'flag.set'; flag: string; value: boolean }
  | { type: 'log.add'; entry: Omit<WorldLogEntry, 'id' | 'at'> }
  | { type: 'stats.add'; key: keyof WorldState['stats']; value: number };
export interface CommandProposal { id: string; source: string; priority: number; commands: WorldCommand[] }
export interface Resolution { accepted: string[]; rejected: { id: string; reason: string }[];
  /**
   * Refusals counted by committed `space.attempt` proposals, keyed by proposal ID; absent when none.
   * Prototype-free record: every key is an own enumerable property (same JSON shape as a plain object).
   */
  spaceRefusals?: Record<string, SpaceRefusalEvent> }
export interface WorldEventMap {
  'world.changed': { at: Tick; revision: number; source: string; commands: WorldCommand['type'][]; actorIds?: string[]; regionIds?: string[]; inventoryOwners?: string[] };
  'entity.moved': { actorId: string; from: Position; to: Position; at: Tick };
  'citizen.died': { citizenId: string; at: Tick };
  'weather.changed': { regionId: string; condition: Weather['condition']; previous: Weather['condition']; at: Tick };
  'brain.changed': { citizenId: string; from: BrainTier; to: BrainTier; at: Tick };
  'narrative.triggered': { occurrenceId: string; eventId: string; at: Tick };
  'simulation.interrupt': { reason: string; at: Tick; entityId?: string };
  'space.refused': SpaceRefusalEvent;
}
