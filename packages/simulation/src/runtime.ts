import { AdaptiveRecoveryEngine } from './recovery/engine';
import { admitDeliberate } from './actions/deliberate';
import { createRecoveryState } from '@blackwater/core';
import { IndustryEngine } from './industry';
import { PropertyEngine } from './property';
import { MobilityEngine } from './mobility';
import { CausalTurnScheduler, type CausalTurnOptions, type CausalPreparationOptions } from './causal';
import { initializeIndustry, initializeProperty, initializeMobility, isInTransit, MemoryBudgetManager, WarmArchiveStore, jsonByteLength, type MemoryBudgetOptions, type WarmArchiveSelection, type JsonSink } from '@blackwater/core';
import { writePortableSave } from '../../core/src/storage/portable';
import { HistoryController } from './history';
import { ColdHistoryStore, JournalStore, type ColdArchiveOptions } from '../../core/src/storage';
import { UrbanContextIndex } from './context/urban-index';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, validateSave,
  hasActionFoundation, hasHouseholdFoodPlanning, isPredictiveFoodWorkload, pruneActionHistory, migrateDevelopment, initializeSociety, compactSave, isUrbanResident,
  type AdvanceResult, type Position, type SaveSnapshot, type WorldEventMap, type WorldState, type LifeResult,
  type CheckpointStore, type CheckpointWriteOptions, type CheckpointWriteResult, type PersonRouteMemo,
} from '@blackwater/core';
import { NarrativeEngine } from '@blackwater/content';
import { EnvironmentEngine } from './environment';
import { PopulationEngine } from './population';
import { createWorld } from './world';
import { initializeLife } from './life';
import { EconomyEngine, EmploymentEngine } from './economy';
import { initializeEconomics } from '../../core/src/economics';
import { DemographyEngine, initializeDemography } from './demography';
import { ObjectEngine } from './objects';
import { ChallengeEngine, type CreationOptions } from './creation';
import { PlayerNeedsEngine } from './player-needs';
import { CharacterDevelopmentEngine } from './development';
import { SocialEngine } from './society';
import { AutonomyEngine, initializeAutonomy } from './autonomy';
import { EcologicalEngine, initializeEcology } from './ecology';
import { TransportEngine, initializeTransport, initializeEconomicTransport } from './transport';
import { findWalkingRoute, nearestRegion, positionAlongRoute, routeLength, WALK_METRES_PER_MINUTE } from './navigation';
import { initializeFoodShelfLife } from '@blackwater/core';
import { HouseholdBudgetPlanner } from './food/budget';
import { FoodExpiryEngine } from './food/expiry';
import { ActionEngine } from './actions/engine';
import { migrateActionQueues } from './actions/migration';
import { ActionPlanCache } from './actions/derived-cache';
import { ActionSequencePlanner, type ActionSequenceOptions } from './actions/sequence';
import { SpaceEngine, defaultSpaceLayout, type SpaceExitResult, type SpaceLayoutOptions, type SpaceResult } from './spaces';
import { initializeWater, enableMachineWear, enableBeliefRevision, FORESTRY, initializeSpaces, initializeHouseholds, initializeOrganizations, initializeServices, initializeCare, type HouseholdCommand, type OrganizationCommand } from '@blackwater/core';
import { LifeCycleEngine, initializeLifeCycle } from './lifecycle';
import { isSimulationPresetId, presetFidelityOptions, simulationPreset, type SimulationPresetId } from './preset';
import { CareEngine, type CareResult } from './care';
import { ServiceEngine, defaultServiceDefinitions, type ServiceOptions, type ServiceRequest, type ServiceResult } from './services';

export type SimulationWorkload = 'phase03' | NonNullable<WorldState['simulationConfig']>['workload'];
export const DEFAULT_SIMULATION_WORKLOAD = 'phase04' satisfies SimulationWorkload;
const workloadRank = { phase03: 3, phase04: 4, phase05: 5, phase06: 6, phase09: 9, phase10: 10, phase11: 11, phase12: 12, phase13: 13 } satisfies Record<SimulationWorkload, number>;
export function isSimulationWorkload(value: unknown): value is SimulationWorkload {
  return typeof value === 'string' && Object.hasOwn(workloadRank, value);
}
export interface SimulationOptions {
  /** 17.1 opt-in preset: fixes fidelity for a new world (a conflicting explicit workload throws) and supplies default resource hints. */
  preset?: SimulationPresetId;
  /** 15.8: only new scenarios can opt in; saves keep their existing finite allocation. */
  water?: true; deliberateActionQueue?: true; recovery?: boolean; causal?: CausalTurnOptions; memoryBudget?: MemoryBudgetOptions; seed?: string; population?: number; creation?: CreationOptions; workload?: SimulationWorkload; brainDistances?: { individual: number; batch: number; hysteresis: number }; actionPlanningLimit?: number; actionPlanCache?: ActionPlanCache; actionSequence?: ActionSequenceOptions; personRouteMemo?: PersonRouteMemo;
  /** Phase 15.0 opt-in logical spaces (requires a workload with persistent mobility). */
  spaces?: true | SpaceLayoutOptions; households?: true;
  /** Phase 15.2 opt-in basic life cycle (requires phase04 or newer). */
  lifeCycle?: true; organizations?: true;
  /** Phase 15.4 opt-in timed services; requires logical spaces. */
  services?: true | ServiceOptions;
  /** Phase 15.5 opt-in injuries, rest and clinic care; requires services. */
  care?: true;
  /** Phase 15.6 opt-in wear and scheduled repair of one forestry machine. */
  machineWear?: true;
  /** Phase 15.7 opt-in revisable shop beliefs (requires phase04 or newer). */
  beliefRevision?: true }
export interface SimulationRestoreOptions {
  /** 17.1: supplies resource hints only; the loaded save keeps its own fidelity. */
  preset?: SimulationPresetId;
recovery?: boolean; workload?: SimulationWorkload; memoryBudget?: MemoryBudgetOptions; causal?: CausalTurnOptions; actionPlanCache?: ActionPlanCache; actionPlanningLimit?: number; actionSequence?: ActionSequenceOptions; personRouteMemo?: PersonRouteMemo;
  /** Explicitly adds logical spaces to a save that has none; saves that already have them keep theirs. */
  spaces?: true | SpaceLayoutOptions; households?: true;
  /** Explicitly adds an empty life cycle to a save that has none; saves that already have one keep it. */
  lifeCycle?: true; organizations?: true;
  services?: true | ServiceOptions; care?: true; machineWear?: true; beliefRevision?: true }
function enableCare(world: WorldState): void {
  if (!world.services) throw new Error('Care requires timed services (enable services explicitly).');
  initializeCare(world);
}
function enableServices(world: WorldState, option: true | ServiceOptions): void {
  if (!world.spaces) throw new Error('Services require logical spaces (enable spaces explicitly).');
  initializeServices(world, defaultServiceDefinitions(world, option === true ? {} : option));
}
function enableSpaces(world: WorldState, option: true | SpaceLayoutOptions): void {
  if (!world.mobility) throw new Error('Logical spaces require a workload with persistent mobility (phase06 or newer).');
  initializeSpaces(world, defaultSpaceLayout(world, option === true ? {} : option));
}
function applyCreatePreset(options: SimulationOptions): SimulationOptions {
  if (!isSimulationPresetId(options.preset)) throw new Error(`Unsupported simulation preset: ${String(options.preset)}`);
  const preset = simulationPreset(options.preset), fidelity = presetFidelityOptions(preset);
  if (options.workload !== undefined && options.workload !== fidelity.workload) throw new Error(`Preset ${preset.id} fixes workload ${fidelity.workload}.`);
  const { preset: _preset, ...rest } = options;
  // An explicitly undefined option counts as omitted, so it cannot erase the preset's value.
  for (const key of Object.keys(rest) as (keyof typeof rest)[]) if (rest[key] === undefined) delete rest[key];
  return { ...fidelity, ...rest, workload: fidelity.workload, memoryBudget: presetMemoryBudget(preset, options.memoryBudget) };
}
function applyRestorePreset(options: SimulationRestoreOptions): SimulationRestoreOptions {
  if (!isSimulationPresetId(options.preset)) throw new Error(`Unsupported simulation preset: ${String(options.preset)}`);
  const { preset: _preset, ...rest } = options;
  return { ...rest, memoryBudget: presetMemoryBudget(simulationPreset(options.preset), options.memoryBudget) };
}
/** Caller-defined budget fields win; omitted or undefined ones take the preset default. */
function presetMemoryBudget(preset: ReturnType<typeof simulationPreset>, given?: MemoryBudgetOptions): MemoryBudgetOptions {
  const budget: Record<string, unknown> = { ...preset.resources.memoryBudget };
  if (given) for (const [key, value] of Object.entries(given)) if (value !== undefined) budget[key] = value;
  return budget as unknown as MemoryBudgetOptions;
}
function initializePhase04(world: WorldState, brainDistances?: SimulationOptions['brainDistances']): void {
  initializeSociety(world); initializeAutonomy(world); initializeEcology(world); initializeTransport(world);
  world.simulationConfig = { version: 1, workload: 'phase04', ...(brainDistances ? { brainDistances: { ...brainDistances } } : {}) };
}

function initializePhase05(world: WorldState): void {
  initializeEconomics(world); initializeEconomicTransport(world); initializeDemography(world);
  world.simulationConfig = { ...world.simulationConfig!, version: 1, workload: 'phase05' };
}

function initializePhase06(world: WorldState): void {
  initializeMobility(world); initializeIndustry(world); initializeProperty(world);
  world.simulationConfig = { ...world.simulationConfig!, version: 1, workload: 'phase06' };
}

export class Simulation {
  readonly actions?: ActionEngine;
  readonly actionPlans?: ActionPlanCache;
  readonly actionPlanDepth?: number;
  readonly actionSequence?: ActionSequencePlanner;
  readonly recovery: AdaptiveRecoveryEngine;
  readonly causal?: CausalTurnScheduler;
  readonly memory: MemoryBudgetManager;
  readonly industry?: IndustryEngine;
  readonly property?: PropertyEngine;
  readonly mobility?: MobilityEngine;
  readonly spaces?: SpaceEngine;
  readonly lifeCycle?: LifeCycleEngine;
  readonly services?: ServiceEngine;
  readonly care?: CareEngine;
  warmArchive?: WarmArchiveStore;
  private readonly cacheReleases = new Map<object, () => void>();
  private operationSequence = 0;
  private pendingPersistence = 0;
  readonly bus = new EventBus<WorldEventMap>();
  readonly resolver: StateResolver;
  readonly population: PopulationEngine;
  readonly environment: EnvironmentEngine;
  readonly narrative: NarrativeEngine;
  readonly economy: EconomyEngine;
  readonly employment: EmploymentEngine;
  readonly objects: ObjectEngine;
  readonly challenges: ChallengeEngine;
  readonly development: CharacterDevelopmentEngine;
  readonly social?: SocialEngine;
  readonly autonomy?: AutonomyEngine;
  readonly ecology?: EcologicalEngine;
  readonly transport?: TransportEngine;
  readonly demography?: DemographyEngine;
  readonly urban?: UrbanContextIndex;
  private readonly householdBudget?: HouseholdBudgetPlanner;
  private readonly foodExpiry?: FoodExpiryEngine;
  history?: HistoryController;
  private readonly playerNeeds: PlayerNeedsEngine;
  private advancing = false;
  private interruptReason: string | undefined;
  private disposed = false;
  private writingCheckpoint = false;

  private constructor(readonly world: WorldState, readonly rng: RandomStreams, readonly scheduler: WorldScheduler, bootstrap = false,
    memoryBudget?: MemoryBudgetOptions, causalOptions?: CausalTurnOptions, actionPlanCache?: ActionPlanCache, actionPlanningDepth?: number,
    actionSequenceOptions?: ActionSequenceOptions, personRouteMemo?: PersonRouteMemo) {
    if (world.recovery?.settings.enabled && (!world.mobility || !world.economics || !world.society)) throw new Error('Adaptive recovery requires the phase06 urban systems; explicitly upgrade with workload: phase09.');
    if (actionSequenceOptions && world.simulationConfig?.workload !== 'phase13') throw new Error('Heterogeneous action sequencing requires Phase13.');
    this.memory = new MemoryBudgetManager(memoryBudget ?? { maxBytes: 1024 * 1024 * 1024, maxConcurrent: 1, maxQueued: 32 });
    if (this.memory.maxConcurrent !== 1) throw new Error('A simulation serializes persistence operations; maxConcurrent must be 1');
    this.resolver = new StateResolver(world, this.bus, () => !this.writingCheckpoint);
    if (causalOptions) {
      this.causal = new CausalTurnScheduler({ world, scheduler }, { ...causalOptions,
        ...(world.simulationConfig?.brainDistances ? { brainDistances: world.simulationConfig.brainDistances } : {}) });
      this.registerMemoryCache(this.causal, 'causal');
      const cache = causalOptions.cache as (NonNullable<CausalTurnOptions['cache']> & { cacheBytes?: number; clearCache?: () => void }) | undefined;
      if (cache) this.registerMemoryCache(cache, 'computational');
    }
    if (world.economics) this.urban = new UrbanContextIndex(world,this.bus);
    const context = { world, rng, scheduler, resolver: this.resolver, bus: this.bus, urban: this.urban, causal: this.causal };
    if (world.life?.foodShelfLife) {
      this.householdBudget = new HouseholdBudgetPlanner(world, this.bus);
      this.foodExpiry = new FoodExpiryEngine(context);
    }
    if (world.mobility) this.mobility = new MobilityEngine(context);
    if (world.spaces) this.spaces = new SpaceEngine(context);
    if (world.services) this.services = new ServiceEngine(context);
    if (world.care) this.care = new CareEngine(context, request => this.services!.book(request));
    if (world.industry) this.industry = new IndustryEngine(context);
    if (world.property) this.property = new PropertyEngine(context, {
      procure: (owner, good, quantity) => this.industry!.procure(owner, good, quantity),
      release: actorId => this.employment.quit(actorId),
      expand: (facility, project, units) => this.industry!.expand(facility, project, units),
    });
    this.environment = new EnvironmentEngine(context);
    this.population = new PopulationEngine(context, { brainDistances: world.simulationConfig?.brainDistances, causal: this.causal, householdBudget: this.householdBudget });
    this.narrative = new NarrativeEngine(context);
    this.economy = new EconomyEngine(context);
    this.employment = new EmploymentEngine(context);
    this.objects = new ObjectEngine(context);
    if (world.simulationConfig?.workload === 'phase13') {
      const depth = actionPlanningDepth ?? 3;
      if (!Number.isInteger(depth) || depth < 1 || depth > 5) throw new RangeError('Action planning depth must be 1 to 5.');
      this.actionPlanDepth = depth;
      this.actionPlans = actionSequenceOptions?.cacheMode === 'disabled'
        ? new ActionPlanCache({ maxBytes: 0, maxEntries: 0 })
        : actionPlanCache ?? new ActionPlanCache();
      this.registerMemoryCache(this.actionPlans, 'action-plans');
      // A BCCS given only to the plan memo also holds hot and pending bytes.
      const storage = this.actionPlans.storageResidency();
      if (storage) this.registerMemoryCache(storage, 'action-plan-storage');
      if (actionSequenceOptions) {
        this.actionSequence = new ActionSequencePlanner(actionSequenceOptions);
        this.registerMemoryCache(this.actionSequence, 'action-sequence');
      }
    }
    if (hasActionFoundation(world.simulationConfig?.workload)) {
      if (personRouteMemo) this.registerMemoryCache(personRouteMemo, 'person-route');
      this.actions = new ActionEngine(context, this.householdBudget!, this.objects, this.actionSequence, personRouteMemo);
      this.population.setActions(this.actions, this.actionPlans, this.actionPlanDepth, this.actionSequence);
    }
    this.challenges = new ChallengeEngine(context);
    this.development = new CharacterDevelopmentEngine(context);
    this.playerNeeds = new PlayerNeedsEngine(context);
    if (world.society) this.social = new SocialEngine(context, { seedEmploymentKnowledge: bootstrap });
    if (world.autonomy && this.social) this.autonomy = new AutonomyEngine(context, { society: this.social, objects: this.objects, employment: this.employment, economy: this.economy, actionRequests: this.actions });
    this.recovery = new AdaptiveRecoveryEngine(context, { employment: this.employment, society: this.social, householdBudget: this.householdBudget, actionRequests: this.actions });
    this.actions?.setFailureObserver(failure => this.recovery.recordFailure(failure));
    if (this.actionPlans) this.actions?.setFailurePlanner(failure => this.recovery.prepareFailure(failure));
    this.population.setRecovery(this.recovery);
    if (world.ecology) this.ecology = new EcologicalEngine(context);
    if (world.transport) this.transport = new TransportEngine(context);
    if (world.demography) this.demography = new DemographyEngine(context);
    if (world.lifeCycle) this.lifeCycle = new LifeCycleEngine(context);
    this.bus.on('simulation.interrupt', event => { if (this.advancing) this.interruptReason = event.reason; });
    this.mobility?.install();
    this.spaces?.install();
    this.services?.install();
    this.care?.install();
    this.foodExpiry?.install();
    this.environment.install();
    this.population.install();
    this.narrative.install();
    this.economy.install(); this.employment.install(); this.playerNeeds.install();
    this.objects.install(); this.challenges.install();
    this.development.install();
    this.actions?.install();
    this.social?.install(); this.autonomy?.install(); this.ecology?.install(); this.transport?.install(); this.demography?.install(); this.industry?.install(); this.property?.install(); this.recovery.install();
    this.lifeCycle?.install();
  }

  foodMetrics() { return this.population.foodMetrics(); }

  foodReserves() { return this.population.foodReserves(); }

  householdFoodMetrics() {
    const metrics = this.population.householdFoodMetrics(), sales = this.actions?.householdMetrics();
    if (sales) for (const key of Object.keys(sales) as (keyof typeof sales)[]) metrics[key] += sales[key];
    return metrics;
  }

  foodExpiryMetrics() { return this.foodExpiry?.metrics(); }

  /** Explicit household commands share the ordinary atomic proposal path. */
  household(command: HouseholdCommand): LifeResult {
    this.ensureActive();
    if (!this.world.households) return { ok: false, reason: 'Households are not enabled' };
    const result = this.resolver.resolve([{ id: `household:${this.world.revision}`, source: 'households', priority: 40, commands: [command] }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }

  static create(requested: SimulationOptions = {}): Simulation {
    const options = requested.preset === undefined ? requested : applyCreatePreset(requested);
    const workload = options.workload === undefined ? DEFAULT_SIMULATION_WORKLOAD : options.workload;
    if (!isSimulationWorkload(workload)) throw new Error(`Unsupported workload: ${String(workload)}`);
    const seed = options.seed ?? 'blackwater-bay';
    const rng = new RandomStreams(seed);
    const world = createWorld(seed, options.population ?? 100, rng);
    initializeLife(world, options.creation);
    migrateDevelopment(world);
    const urbanRecovery = workload === 'phase09' || workload !== 'phase03' && isPredictiveFoodWorkload(workload);
    if (workload !== 'phase03') initializePhase04(world, options.brainDistances);
    else if (options.brainDistances) throw new Error('Custom brain distances require an expanded workload so they persist.');
    if (options.workload === 'phase05' || options.workload === 'phase06' || urbanRecovery) initializePhase05(world);
    if (options.workload === 'phase06' || urbanRecovery) initializePhase06(world);
    if (urbanRecovery) world.simulationConfig!.workload = workload;
    if (options.deliberateActionQueue) {
      if (workload !== 'phase13') throw new Error('Deliberate action queues require Phase13');
      world.simulationConfig!.deliberateActionQueue = true;
    }
    if (urbanRecovery || options.recovery !== undefined) world.recovery = createRecoveryState(world.time, { enabled: options.recovery ?? true });
    if (workload !== 'phase03' && hasHouseholdFoodPlanning(workload)) initializeFoodShelfLife(world);
    if (options.actionPlanningLimit !== undefined) {
      if (workload !== 'phase12' && workload !== 'phase13') throw new Error('Action planning limits require Phase12 or Phase13.');
      if (workload === 'phase12') world.simulationConfig!.actionPlanningLimit = options.actionPlanningLimit;
    }
    if (options.spaces) enableSpaces(world, options.spaces);
    if (options.households) initializeHouseholds(world);
    if (options.lifeCycle) initializeLifeCycle(world);
    if (options.organizations) initializeOrganizations(world);
    if (options.services) enableServices(world, options.services);
    if (options.care) enableCare(world);
    if (options.machineWear) enableMachineWear(world);
    if (options.beliefRevision) enableBeliefRevision(world);
    if (options.water) initializeWater(world);
    assertWorldIntegrity(world);
    return new Simulation(world, rng, new WorldScheduler(world.time), true, options.memoryBudget, options.causal,
      options.actionPlanCache, options.actionPlanningLimit, options.actionSequence, options.personRouteMemo);
  }

  static fromSave(save: SaveSnapshot, options: SimulationRestoreOptions = {}): Simulation {
    const copy = structuredClone(save);
    return Simulation.restoreOwned(copy,options);
  }

  private static restoreOwned(copy: SaveSnapshot, requested: SimulationRestoreOptions, allowCold = false): Simulation {
    const options = requested.preset === undefined ? requested : applyRestorePreset(requested);
    if ((copy.world.coldHistory || copy.world.warmArchive) && !allowCold) throw new Error('Cold history requires its storage adapter; use fromCheckpoint/fromJournal or a hydrated portable save.');
    validateSave(copy);
    const needsLifeMigration = copy.world.life?.version !== 2;
    const current = copy.world.simulationConfig?.workload ?? 'phase03';
    const target = options.workload === undefined ? current : options.workload;
    if (!isSimulationWorkload(target)) throw new Error(`Unsupported workload: ${String(target)}`);
    if (workloadRank[target] < workloadRank[current]) throw new Error('Expanded saves cannot silently discard their simulation systems.');
    const bootstrapSocial = workloadRank[target] >= 4 && !copy.world.society;
    migrateDevelopment(copy.world);
    initializeLife(copy.world, undefined, true);
    migrateDevelopment(copy.world);
    if (workloadRank[target] >= 4 && !copy.world.simulationConfig) initializePhase04(copy.world);
    if (workloadRank[target] >= 5 && !copy.world.economics) initializePhase05(copy.world);
    if (workloadRank[target] >= 6 && !copy.world.industry) initializePhase06(copy.world);
    if (target === 'phase09' || target !== 'phase03' && isPredictiveFoodWorkload(target)) {
      copy.world.simulationConfig!.workload = target; copy.world.recovery ??= createRecoveryState(copy.world.time);
    }
    if (target !== 'phase03' && hasHouseholdFoodPlanning(target) && !copy.world.life?.foodShelfLife) initializeFoodShelfLife(copy.world);
    if ((target === 'phase12' || target === 'phase13') && current !== 'phase12' && current !== 'phase13') migrateActionQueues(copy.world);
    if (target === 'phase13' && current !== target) {
      delete copy.world.simulationConfig!.actionPlanningLimit;
      for (const actor of Object.values(copy.world.citizens)) {
        if (actor.actionQueue) actor.actionQueue = pruneActionHistory(copy.world, actor.id, actor.actionQueue);
      }
    }
    if (options.recovery !== undefined) {
      copy.world.recovery ??= createRecoveryState(copy.world.time);
      copy.world.recovery.settings.enabled = options.recovery;
    }
    const addSpaces = !!options.spaces && !copy.world.spaces;
    if (addSpaces) enableSpaces(copy.world, options.spaces!);
    const addHouseholds = !!options.households && !copy.world.households;
    if (addHouseholds) initializeHouseholds(copy.world);
    const addLifeCycle = !!options.lifeCycle && !copy.world.lifeCycle;
    if (addLifeCycle) initializeLifeCycle(copy.world);
    const addOrganizations = !!options.organizations && !copy.world.organizations;
    if (addOrganizations) initializeOrganizations(copy.world);
    const addServices = !!options.services && !copy.world.services;
    if (addServices) enableServices(copy.world, options.services!);
    const addCare = !!options.care && !copy.world.care;
    if (addCare) enableCare(copy.world);
    const upgradeWear = copy.world.industry?.facilities[FORESTRY]?.machineWear;
    if (options.machineWear || (upgradeWear && upgradeWear.preparedSlots === undefined)) enableMachineWear(copy.world);
    const addBeliefRevision = !!options.beliefRevision && !copy.world.society?.beliefRevision;
    if (addBeliefRevision) enableBeliefRevision(copy.world);
    if (needsLifeMigration || target !== current || options.recovery !== undefined || addSpaces || addHouseholds || addLifeCycle || addOrganizations || addServices || addCare || options.machineWear || addBeliefRevision) validateSave(copy);
    if (copy.world.time !== copy.scheduler.now) throw new Error('Save world/scheduler clock mismatch.');
    return new Simulation(copy.world, RandomStreams.fromSnapshot(copy.rng), WorldScheduler.fromSnapshot(copy.scheduler),
      bootstrapSocial, options.memoryBudget, options.causal, options.actionPlanCache, options.actionPlanningLimit, options.actionSequence, options.personRouteMemo);
  }

  /** Load into detached ownership without a second world clone. Dependencies are verified before activation. */
  static async fromCheckpoint(store: CheckpointStore, slot: string, options: SimulationRestoreOptions = {}): Promise<Simulation | undefined> {
    const save = await store.load(slot); if (!save) return undefined;
    return Simulation.restoreStored(save, store, options);
  }
  private static async restoreStored(save: SaveSnapshot, store: CheckpointStore, options: SimulationRestoreOptions): Promise<Simulation> {
    const history = new ColdHistoryStore(store.storage, store.contentDigest, { maxPageBytes: save.world.coldHistory?.maxPageBytes ?? 262144 });
    const warm = new WarmArchiveStore(store.storage, store.contentDigest, { maxPageBytes: save.world.warmArchive?.maxPageBytes ?? 262144 });
    if (save.world.coldHistory) await history.validate(save.world);
    if (save.world.warmArchive) await warm.validate(save.world);
    const simulation = Simulation.restoreOwned(save, options, true);
    simulation.history = new HistoryController(simulation, history); simulation.warmArchive = warm;
    simulation.registerMemoryCache(history, 'history'); simulation.registerMemoryCache(warm, 'warm');
    return simulation;
  }
  private registerMemoryCache(store: { readonly cacheBytes?: number; clearCache?(): void }, category: string): void {
    if (typeof store.cacheBytes !== 'number' || typeof store.clearCache !== 'function') return;
    if (!this.cacheReleases.has(store)) this.cacheReleases.set(store, this.memory.registerCache({
      id: `${category}:${++this.operationSequence}`, bytes: () => store.cacheBytes ?? 0, clear: () => store.clearCache?.(),
    }));
  }
  /** Queue persistence requests with byte admission and keep gameplay paused until all requests settle. */
  private persistenceOperation<T>(kind: string, estimatedBytes: number, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.disposed || this.advancing || this.bus.isDispatching) return Promise.reject(new Error('Persistence requires an active, completed simulation/event boundary'));
    // Pause synchronously, including the first microtask before the lease callback.
    // Further persistence calls may queue; gameplay stays paused until the queue drains.
    this.pendingPersistence++; this.writingCheckpoint = true;
    return this.memory.run({ id: `${kind}:${++this.operationSequence}`, estimatedBytes, signal }, async () => {
      if (this.disposed) throw new Error('Simulation has been disposed.');
      return operation();
    }).finally(() => { this.pendingPersistence--; if (!this.pendingPersistence) this.writingCheckpoint = false; });
  }
  private portableEstimate(): number {
    return Math.ceil(3 * (jsonByteLength(this.world) + (this.world.coldHistory?.segments.reduce((n, p) => n + p.bytes, 0) ?? 0)
      + (this.world.warmArchive?.entries.reduce((n, p) => n + p.bytes, 0) ?? 0)));
  }
  private async copyArchiveDependencies(store: CheckpointStore): Promise<void> {
    if (this.world.coldHistory) { if (!this.history) throw new Error('Cold history storage is not attached'); await this.history.store.copyTo(this.world, store.storage); }
    if (this.world.warmArchive) { if (!this.warmArchive) throw new Error('Warm archive storage is not attached'); await this.warmArchive.copyTo(this.world, store.storage); }
  }
  async checkpoint(store: CheckpointStore, slot: string, options: CheckpointWriteOptions & { compact?: boolean } = {}): Promise<CheckpointWriteResult> {
    this.registerMemoryCache(store, 'checkpoint');
    return this.persistenceOperation('checkpoint', options.compact ? this.portableEstimate() : store.maxSegmentBytes * 8 + store.maxManifestBytes * 2, async () => {
      const source = options.compact ? compactSave(this.persistenceView()).save : this.persistenceView();
      await this.copyArchiveDependencies(store); return store.save(slot, source, options);
    }, options.signal);
  }
  async useHistoryStore(store: ColdHistoryStore): Promise<void> {
    await this.persistenceOperation('attach-history', store.maxPageBytes * 4, async () => {
      await store.validate(this.world);
      if (this.history?.store !== store && this.history) { this.cacheReleases.get(this.history.store)?.(); this.cacheReleases.delete(this.history.store); }
      this.history = new HistoryController(this, store); this.registerMemoryCache(store, 'history');
    });
  }
  async useWarmArchiveStore(store: WarmArchiveStore): Promise<void> {
    await this.persistenceOperation('attach-warm', store.maxValueBytes * 2, async () => {
      await store.validate(this.world);
      if (this.warmArchive !== store && this.warmArchive) { this.cacheReleases.get(this.warmArchive)?.(); this.cacheReleases.delete(this.warmArchive); }
      this.warmArchive = store; this.registerMemoryCache(store, 'warm');
    });
  }
  async archiveHistory(options: ColdArchiveOptions = {}) {
    if (!this.history) throw new Error('Attach a history store before archiving');
    const store = this.history.store;
    // Retained references/ordinal indices and validation sets also cost memory; they are not JSON clones.
    return this.persistenceOperation('archive-history', store.maxPageBytes * 8 + this.world.transactions.length * 256, async () => {
      if (this.history?.store !== store) throw new Error('History store changed while the archive request was queued');
      const plan = await store.prepare(this.world, options);
      // The resolver authorizes representation changes only after I/O completed.
      this.writingCheckpoint = false; try { return this.resolver.archiveHistory(plan); } finally { this.writingCheckpoint = true; }
    }, options.signal);
  }
  async archiveWarmData(options: WarmArchiveSelection = {}) {
    if (!this.warmArchive) throw new Error('Attach a warm archive store before archiving');
    const store = this.warmArchive;
    return this.persistenceOperation('archive-warm', store.maxPageBytes * 8 + store.maxValueBytes * 2, async () => {
      if (this.warmArchive !== store) throw new Error('Warm store changed while the archive request was queued');
      const plan = await store.prepare(this.world, options);
      this.writingCheckpoint = false; try { return this.resolver.archiveWarm(plan); } finally { this.writingCheckpoint = true; }
    }, options.signal);
  }
  async snapshotAsync(options: { compact?: boolean } = {}): Promise<SaveSnapshot> {
    return this.persistenceOperation('snapshot', this.portableEstimate(), async () => {
      let save = this.world.coldHistory ? await this.historyRequired().hydrateSnapshot(this.persistenceView()) : structuredClone(this.persistenceView());
      if (this.world.warmArchive) { if (!this.warmArchive) throw new Error('Warm archive storage is not attached'); save = await this.warmArchive.hydrateOwnedSnapshot(save); }
      validateSave(save); return options.compact ? compactSave(save).save : save;
    });
  }
  private historyRequired(): ColdHistoryStore { if (!this.history) throw new Error('Cold history storage is not attached'); return this.history.store; }
  /** Complete portable JSON with bounded writes; archived fields are read on demand, never fully hydrated. */
  async exportSave(sink: JsonSink, options: { signal?: AbortSignal; chunkBytes?: number } = {}): Promise<{ bytes: number; chunks: number }> {
    const pageBytes = Math.max(this.history?.store.maxPageBytes ?? 0, this.warmArchive?.maxPageBytes ?? 0, options.chunkBytes ?? 16384);
    return this.persistenceOperation('portable-export', pageBytes * 8, () => writePortableSave(this.persistenceView(), sink,
      { history: this.history?.store, warm: this.warmArchive, ...options }), options.signal);
  }
  private persistenceView(): SaveSnapshot { return { formatVersion: 1, world: this.world, rng: this.rng.snapshot(), scheduler: this.scheduler.snapshot() }; }
  async initializeJournal(store: JournalStore, slot: string) {
    this.registerMemoryCache(store.checkpoints, 'journal');
    return this.persistenceOperation('journal-initialize', store.checkpoints.maxSegmentBytes * 8 + store.checkpoints.maxManifestBytes * 2,
      async () => { await this.copyArchiveDependencies(store.checkpoints); return store.initialize(slot, this.persistenceView()); });
  }
  async commitJournal(store: JournalStore, slot: string, transactionId: string) {
    this.registerMemoryCache(store.checkpoints, 'journal');
    return this.persistenceOperation('journal-commit', store.checkpoints.maxSegmentBytes * 8 + store.checkpoints.maxManifestBytes * 2,
      async () => { await this.copyArchiveDependencies(store.checkpoints); return store.append(slot, transactionId, this.persistenceView()); });
  }
  static async fromJournal(store: JournalStore, slot: string, options: SimulationRestoreOptions = {}): Promise<Simulation | undefined> {
    const save = await store.load(slot); if (!save) return undefined;
    return Simulation.restoreStored(save, store.checkpoints, options);
  }

  advance(minutes: number, options: { interruptible?: boolean; maxSameTimeTasks?: number } = {}): AdvanceResult {
    this.ensureActive();
    if (!Number.isSafeInteger(minutes) || minutes < 0) throw new RangeError('Advance requires nonnegative integer minutes.');
    if (this.advancing) throw new Error('Simulation advance cannot be nested.');
    this.causal?.cancelPreparation();
    this.advancing = true;
    this.interruptReason = undefined;
    try {
      return this.scheduler.advanceTo(this.world.time + minutes, {
        onTime: at => { this.world.time = at; },
        shouldInterrupt: options.interruptible === false ? undefined : () => this.interruptReason,
        maxTasks: 1_000_000,
        // A large city can legitimately collect more than ten thousand rents
        // at one instant. Scale this operational guard with the pending queue,
        // while retaining a finite ceiling and the independent total-work cap.
        maxSameTimeTasks: options.maxSameTimeTasks ?? Math.max(10_000, Math.min(1_000_000, this.scheduler.pendingCount * 2)),
      });
    } finally { this.advancing = false; }
  }

  /** Optional cooperative work while the logical world remains at a confirmed boundary. */
  async prepareCausalTurns(options: CausalPreparationOptions = {}) {
    this.ensureActive();
    if (!this.causal) throw new Error('Causal preparation is not enabled for this session.');
    if (this.advancing || this.bus.isDispatching) throw new Error('Causal preparation requires a completed event boundary.');
    return this.memory.run({ id: `causal:${++this.operationSequence}`, estimatedBytes: this.causal.estimatedPreparationBytes, signal: options.signal }, () => this.causal!.prepare(options));
  }

  movePlayer(destination: Position): { ok: boolean; reason?: string } {
    this.ensureActive();
    if (isInTransit(this.world, this.world.player.id)) return { ok: false, reason: 'Espera pela chegada da viagem em curso antes de caminhar.' };
    if (this.world.life?.activeActions[this.world.player.id]) return { ok: false, reason: 'Interrompe a ação em curso antes de caminhar.' };
    const to = { ...destination, regionId: nearestRegion(this.world, destination.x, destination.y) };
    const route = findWalkingRoute(this.world, this.world.player.position, to);
    if (!route) return { ok: false, reason: 'O destino está bloqueado ou fora da área acessível.' };
    const length = routeLength(route);
    if (length === 0) return { ok: true };
    if (this.world.simulationConfig?.workload === 'phase13') {
      const journey = this.commitPlayerJourney(to);
      if (!journey.ok) return journey;
      const outcome = this.advance(journey.durationMinutes ?? 0);
      return { ok: true, ...(outcome.interrupted ? { reason: outcome.reason } : {}) };
    }
    const duration = Math.max(1, Math.ceil(length / WALK_METRES_PER_MINUTE));
    const result = this.advance(duration);
    const distance = result.interrupted ? length * ((result.to - result.from) / duration) : length;
    const arrived = positionAlongRoute(route, distance);
    arrived.regionId = nearestRegion(this.world, arrived.x, arrived.y);
    const id = `player-move:${this.world.time}:${this.world.revision}`;
    const resolution = this.resolver.resolve([{ id, source: 'player', priority: 100, commands: [{ type: 'entity.move', actorId: this.world.player.id, to: arrived, reason: 'walking' }] }]);
    return resolution.accepted.includes(id) ? { ok: true, ...(result.interrupted ? { reason: result.reason } : {}) } : { ok: false, reason: resolution.rejected[0]?.reason };
  }

  /** The explicit order becomes an accepted, resumable mobility journey. */
  commitPlayerJourney(destination: Position): LifeResult {
    this.ensureActive();
    if (!this.mobility) return { ok: false, reason: 'Este mundo não tem viagens persistentes.' };
    const to = { ...destination, regionId: nearestRegion(this.world, destination.x, destination.y) };
    if (!findWalkingRoute(this.world, this.world.player.position, to)) return { ok: false, reason: 'O destino está bloqueado ou fora da área acessível.' };
    return this.mobility.travel(this.world.player.id, to);
  }

  /** Player passage through a logical-space entrance, via the same resolver rule as NPCs. No movement or UI. */
  passSpace(entranceId: string): SpaceResult {
    this.ensureActive();
    if (!this.spaces) throw new Error('Logical spaces are not enabled for this world.');
    return this.spaces.request([{ actorId: this.world.player.id, entranceId }])[0]!;
  }

  /** Player egress from inside a building to its exterior along the deterministic route, even past closed inner doors or full rooms. */
  exitSpace(): SpaceExitResult {
    this.ensureActive();
    if (!this.spaces) throw new Error('Logical spaces are not enabled for this world.');
    return this.spaces.exit(this.world.player.id);
  }

  setSpaceDoor(entranceId: string, open: boolean): { ok: boolean; reason?: string } {
    this.ensureActive();
    if (!this.spaces) throw new Error('Logical spaces are not enabled for this world.');
    return this.spaces.setDoor(entranceId, open);
  }

  interact(citizenId: string): { ok: boolean; occurrenceId?: string; reason?: string } {
    this.ensureActive();
    const npc = this.world.citizens[citizenId];
    if (!npc?.alive || !isUrbanResident(this.world, citizenId)) return { ok: false, reason: 'Este cidadão não está disponível.' };
    if (Math.hypot(npc.position.x - this.world.player.position.x, npc.position.y - this.world.player.position.y) > 100) {
      return { ok: false, reason: 'Aproxima-te do cidadão (até 100 m).' };
    }
    const queued = this.playerConversation(citizenId, 'greeting');
    if (queued === false) return { ok: false, reason: 'Outra ação ocupa a fila do jogador.' };
    const result = this.narrative.trigger('neighbour-greeting', citizenId, queued);
    if (result.occurred && npc.origin === 'procedural') {
      this.resolver.resolve([{
        id: `interaction-promotion:${result.occurrenceId}`, source: 'player', priority: 100,
        commands: [
          { type: 'citizen.update', citizenId, patch: { brain: 'individual', promotedUntil: Math.max(npc.promotedUntil, this.world.time + 60) } },
          ...(npc.brain !== 'individual' ? [{ type: 'stats.add' as const, key: 'brainTransitions' as const, value: 1 }] : []),
        ],
      }]);
    }
    return { ok: result.occurred, occurrenceId: result.occurrenceId, reason: result.reason };
  }

  choose(occurrenceId: string, choiceId: string): { ok: boolean; reason?: string } {
    this.ensureActive();
    const queued = this.playerConversation(occurrenceId, choiceId);
    if (queued === false) return { ok: false, reason: 'Outra ação ocupa a fila do jogador.' };
    return this.narrative.choose(occurrenceId, choiceId, queued);
  }

  private playerConversation(targetId: string, purpose: string) {
    if (!this.world.simulationConfig?.deliberateActionQueue) return undefined;
    const action = admitDeliberate(this.world, { actorId: this.world.player.id, type: 'socialize', source: 'player',
      priorityTier: 3, utilityScore: 0, targetId, purpose });
    return action ? action.complete() : false;
  }

  snapshot(options: { compact?: boolean } = {}): SaveSnapshot {
    this.ensureActive();
    if (this.world.coldHistory || this.world.warmArchive) throw new Error('Cold history requires await snapshotAsync() for a portable complete save');
    const save = createSave(this.world, this.rng, this.scheduler);
    return options.compact ? compactSave(save).save : save;
  }

  organization(command: OrganizationCommand): LifeResult & { organizationId?: string; expenseId?: string } {
    this.ensureActive();
    const sequence = this.world.nextId;
    const result = this.resolver.resolve([{ id: `organization:${this.world.revision}`, source: 'organization', priority: 50, commands: [command] }]);
    const rejection = result.rejected[0];
    if (rejection) return { ok: false, reason: rejection.reason };
    if (command.type === 'organization.create') return { ok: true, organizationId: `organization:${sequence}` };
    if (command.type === 'organization.register-expense') return { ok: true, expenseId: `organization-expense:${sequence}` };
    return { ok: true };
  }

  /** Phase 15.4 timed services (opt-in). The customer pays the establishment's account once, on completion. */
  bookService(request: ServiceRequest): ServiceResult {
    this.ensureActive();
    return this.services ? this.services.book(request) : { ok: false, reason: 'Services are not enabled.' };
  }
  startService(bookingId: string): ServiceResult {
    this.ensureActive();
    return this.services ? this.services.start(bookingId) : { ok: false, reason: 'Services are not enabled.' };
  }
  cancelService(bookingId: string, reason: 'customer' | 'worker' = 'customer'): ServiceResult {
    this.ensureActive();
    return this.services ? this.services.cancel(bookingId, reason) : { ok: false, reason: 'Services are not enabled.' };
  }

  /** Phase 15.5 care (opt-in). Injury, then a real 15.4 clinic booking; the injury is treated only when that booking completes. */
  injure(actorId: string, severity: 1 | 2 | 3 = 1): CareResult {
    this.ensureActive();
    return this.care ? this.care.injure(actorId, severity) : { ok: false, reason: 'Care is not enabled.' };
  }
  requestCare(actorId: string, workerId?: string): CareResult {
    this.ensureActive();
    return this.care ? this.care.requestCare(actorId, workerId) : { ok: false, reason: 'Care is not enabled.' };
  }

  useObject(objectId: string, affordanceId: string): LifeResult {
    this.ensureActive();
    const result = this.objects.use(this.world.player.id, objectId, affordanceId);
    if (!result.ok) return result;
    const outcome = this.advance(result.durationMinutes ?? 0);
    if (outcome.interrupted && this.world.life?.activeActions[this.world.player.id]) {
      const cancelled = this.objects.cancel(this.world.player.id, outcome.reason?.toLowerCase().includes('storm') || outcome.reason?.toLowerCase().includes('weather') ? 'weather' : 'system');
      return { ...cancelled, reason: outcome.reason, durationMinutes: outcome.to - outcome.from };
    }
    return result;
  }

  buyGoods(buildingId: string, goodId: string, quantity = 1): LifeResult {
    this.ensureActive();
    return this.economy.buy(this.world.player.id, buildingId, goodId, quantity);
  }
  applyForJob(workplaceId: string, roleId = 'entry-service'): LifeResult { this.ensureActive(); return this.employment.apply(this.world.player.id, workplaceId, roleId); }
  quitJob(): LifeResult { this.ensureActive(); return this.employment.quit(this.world.player.id); }
  cancelAction(): LifeResult {
    this.ensureActive();
    const { world } = this, actorId = world.player.id;
    if (world.player.actionQueue?.intents.some(intent => intent.type === 'travel' && intent.state === 'active') && this.mobility) {
      return this.mobility.command({ type: 'mobility.cancel', actorId, at: world.time });
    }
    return this.objects.cancel(actorId, 'voluntary');
  }

  dispose(): void {
    if (this.disposed) return;
    this.recovery.dispose(); this.causal?.dispose(); this.actions?.dispose();
    this.foodExpiry?.dispose(); this.householdBudget?.dispose();
    this.environment.dispose(); this.population.dispose(); this.narrative.dispose();
    this.economy.dispose(); this.employment.dispose(); this.objects.dispose(); this.challenges.dispose(); this.playerNeeds.dispose();
    this.development.dispose();
    this.social?.dispose(); this.autonomy?.dispose(); this.ecology?.dispose(); this.transport?.dispose(); this.demography?.dispose(); this.urban?.dispose(); this.industry?.dispose(); this.property?.dispose(); this.mobility?.dispose(); this.spaces?.dispose(); this.lifeCycle?.dispose(); this.services?.dispose(); this.care?.dispose();
    for (const release of this.cacheReleases.values()) release(); this.cacheReleases.clear();
    this.disposed = true;
  }

  private ensureActive(): void { if (this.disposed) throw new Error('Simulation has been disposed.'); if (this.writingCheckpoint) throw new Error('Simulation is paused for checkpoint persistence'); }
}

export const createSimulation = (options: SimulationOptions = {}): Simulation => Simulation.create(options);
