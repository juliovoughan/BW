import { HistoryController } from './history';
import { ColdHistoryStore, JournalStore, type ColdArchiveOptions } from '../../core/src/storage';
import { UrbanContextIndex } from './context/urban-index';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, validateSave,
  migrateDevelopment, initializeSociety, compactSave, isUrbanResident,
  type AdvanceResult, type Position, type SaveSnapshot, type WorldEventMap, type WorldState, type LifeResult,
  type CheckpointStore, type CheckpointWriteOptions, type CheckpointWriteResult,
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

export type SimulationWorkload = 'phase03' | 'phase04' | 'phase05';
export interface SimulationOptions { seed?: string; population?: number; creation?: CreationOptions; workload?: SimulationWorkload; brainDistances?: { individual: number; batch: number; hysteresis: number } }
function initializePhase04(world: WorldState, brainDistances?: SimulationOptions['brainDistances']): void {
  initializeSociety(world); initializeAutonomy(world); initializeEcology(world); initializeTransport(world);
  world.simulationConfig = { version: 1, workload: 'phase04', ...(brainDistances ? { brainDistances: { ...brainDistances } } : {}) };
}

function initializePhase05(world: WorldState): void {
  initializeEconomics(world); initializeEconomicTransport(world); initializeDemography(world);
  world.simulationConfig = { ...world.simulationConfig!, version: 1, workload: 'phase05' };
}

export class Simulation {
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
  history?: HistoryController;
  private readonly playerNeeds: PlayerNeedsEngine;
  private advancing = false;
  private interruptReason: string | undefined;
  private disposed = false;
  private writingCheckpoint = false;

  private constructor(readonly world: WorldState, readonly rng: RandomStreams, readonly scheduler: WorldScheduler, bootstrap = false) {
    this.resolver = new StateResolver(world, this.bus, () => !this.writingCheckpoint);
    if (world.economics) this.urban = new UrbanContextIndex(world,this.bus);
    const context = { world, rng, scheduler, resolver: this.resolver, bus: this.bus, urban: this.urban };
    this.environment = new EnvironmentEngine(context);
    this.population = new PopulationEngine(context, { brainDistances: world.simulationConfig?.brainDistances });
    this.narrative = new NarrativeEngine(context);
    this.economy = new EconomyEngine(context);
    this.employment = new EmploymentEngine(context);
    this.objects = new ObjectEngine(context);
    this.challenges = new ChallengeEngine(context);
    this.development = new CharacterDevelopmentEngine(context);
    this.playerNeeds = new PlayerNeedsEngine(context);
    if (world.society) this.social = new SocialEngine(context, { seedEmploymentKnowledge: bootstrap });
    if (world.autonomy && this.social) this.autonomy = new AutonomyEngine(context, { society: this.social, objects: this.objects, employment: this.employment, economy: this.economy });
    if (world.ecology) this.ecology = new EcologicalEngine(context);
    if (world.transport) this.transport = new TransportEngine(context);
    if (world.demography) this.demography = new DemographyEngine(context);
    this.bus.on('simulation.interrupt', event => { if (this.advancing) this.interruptReason = event.reason; });
    this.environment.install();
    this.population.install();
    this.narrative.install();
    this.economy.install(); this.employment.install(); this.playerNeeds.install();
    this.objects.install(); this.challenges.install();
    this.development.install();
    this.social?.install(); this.autonomy?.install(); this.ecology?.install(); this.transport?.install(); this.demography?.install();
  }

  static create(options: SimulationOptions = {}): Simulation {
    const seed = options.seed ?? 'blackwater-bay';
    const rng = new RandomStreams(seed);
    const world = createWorld(seed, options.population ?? 100, rng);
    initializeLife(world, options.creation);
    migrateDevelopment(world);
    if ((options.workload ?? 'phase04') !== 'phase03') initializePhase04(world, options.brainDistances);
    else if (options.brainDistances) throw new Error('Custom brain distances require an expanded workload so they persist.');
    if (options.workload === 'phase05') initializePhase05(world);
    assertWorldIntegrity(world);
    return new Simulation(world, rng, new WorldScheduler(world.time), true);
  }

  static fromSave(save: SaveSnapshot, options: { workload?: SimulationWorkload } = {}): Simulation {
    const copy = structuredClone(save);
    return Simulation.restoreOwned(copy,options);
  }

  private static restoreOwned(copy: SaveSnapshot, options: { workload?: SimulationWorkload }, allowCold = false): Simulation {
    if (copy.world.coldHistory && !allowCold) throw new Error('Cold history requires its storage adapter; use fromCheckpoint/fromJournal or a hydrated portable save.');
    validateSave(copy);
    const rank = { phase03: 3, phase04: 4, phase05: 5 } as const;
    const needsLifeMigration = copy.world.life?.version !== 2;
    const current = copy.world.simulationConfig?.workload ?? 'phase03';
    const target = options.workload ?? current;
    if (rank[target] < rank[current]) throw new Error('Expanded saves cannot silently discard their simulation systems.');
    const bootstrapSocial = rank[target] >= 4 && !copy.world.society;
    migrateDevelopment(copy.world);
    initializeLife(copy.world, undefined, true);
    migrateDevelopment(copy.world);
    if (rank[target] >= 4 && !copy.world.simulationConfig) initializePhase04(copy.world);
    if (target === 'phase05' && !copy.world.economics) initializePhase05(copy.world);
    if (needsLifeMigration || target !== current) validateSave(copy);
    if (copy.world.time !== copy.scheduler.now) throw new Error('Save world/scheduler clock mismatch.');
    return new Simulation(copy.world, RandomStreams.fromSnapshot(copy.rng), WorldScheduler.fromSnapshot(copy.scheduler), bootstrapSocial);
  }

  /** The checkpoint loader creates detached records; private ownership avoids another complete world clone. */
  static async fromCheckpoint(store: CheckpointStore, slot: string, options: { workload?: SimulationWorkload } = {}): Promise<Simulation | undefined> {
    const save = await store.load(slot); if (!save) return undefined;
    const history = new ColdHistoryStore(store.storage, store.contentDigest,{maxPageBytes:save.world.coldHistory?.maxPageBytes??262144});
    if (save.world.coldHistory) await history.validate(save.world);
    const simulation = Simulation.restoreOwned(save,options,true);
    simulation.history = new HistoryController(simulation, history); return simulation;
  }

  /** Pause command submission while bounded pages are persisted; no detached whole-world snapshot is needed. */
  async checkpoint(store: CheckpointStore, slot: string, options: CheckpointWriteOptions & {compact?: boolean} = {}): Promise<CheckpointWriteResult> {
    this.ensurePersistenceBoundary();
    const source = options.compact ? (this.world.coldHistory ? compactSave(this.persistenceView()).save : this.snapshot({compact:true})) : this.persistenceView();
    this.writingCheckpoint = true;
    try { if (this.world.coldHistory) { if (!this.history) throw new Error('Cold history storage is not attached'); await this.history.store.copyTo(this.world,store.storage); } return await store.save(slot,source,options); }
    finally { this.writingCheckpoint = false; }
  }

  async useHistoryStore(store: ColdHistoryStore): Promise<void> {
    this.ensurePersistenceBoundary(); this.writingCheckpoint = true;
    try { await store.validate(this.world); this.history = new HistoryController(this,store); }
    finally { this.writingCheckpoint = false; }
  }
  async archiveHistory(options: ColdArchiveOptions = {}) {
    this.ensurePersistenceBoundary(); if (!this.history) throw new Error('Attach a history store before archiving');
    this.writingCheckpoint = true;
    let plan;
    try { plan = await this.history.store.prepare(this.world, options); }
    finally { this.writingCheckpoint = false; }
    return this.resolver.archiveHistory(plan);
  }
  async snapshotAsync(options: {compact?: boolean} = {}): Promise<SaveSnapshot> {
    this.ensurePersistenceBoundary(); if (!this.world.coldHistory) return this.snapshot(options);
    if (!this.history) throw new Error('Cold history storage is not attached');
    this.writingCheckpoint = true;
    try { const save = await this.history.snapshot(this.persistenceView()); return options.compact ? compactSave(save).save : save; }
    finally { this.writingCheckpoint = false; }
  }
  private persistenceView(): SaveSnapshot { return {formatVersion:1,world:this.world,rng:this.rng.snapshot(),scheduler:this.scheduler.snapshot()}; }
  async initializeJournal(store: JournalStore, slot: string) {
    this.ensurePersistenceBoundary(); this.writingCheckpoint = true;
    try { if (this.world.coldHistory) { if (!this.history) throw new Error('Cold history storage is not attached'); await this.history.store.copyTo(this.world,store.checkpoints.storage); } return await store.initialize(slot,this.persistenceView()); }
    finally { this.writingCheckpoint = false; }
  }
  async commitJournal(store: JournalStore, slot: string, transactionId: string) {
    this.ensurePersistenceBoundary(); this.writingCheckpoint = true;
    try { if (this.world.coldHistory) { if (!this.history) throw new Error('Cold history storage is not attached'); await this.history.store.copyTo(this.world,store.checkpoints.storage); } return await store.append(slot,transactionId,this.persistenceView()); }
    finally { this.writingCheckpoint = false; }
  }
  static async fromJournal(store: JournalStore, slot: string, options: {workload?: SimulationWorkload} = {}): Promise<Simulation | undefined> {
    const save = await store.load(slot); if (!save) return undefined;
    const history = new ColdHistoryStore(store.checkpoints.storage,store.checkpoints.contentDigest,{maxPageBytes:save.world.coldHistory?.maxPageBytes??262144});
    if (save.world.coldHistory) await history.validate(save.world);
    const simulation = Simulation.restoreOwned(save,options,true); simulation.history = new HistoryController(simulation,history); return simulation;
  }

  advance(minutes: number, options: { interruptible?: boolean } = {}): AdvanceResult {
    this.ensureActive();
    if (!Number.isSafeInteger(minutes) || minutes < 0) throw new RangeError('Advance requires nonnegative integer minutes.');
    if (this.advancing) throw new Error('Simulation advance cannot be nested.');
    this.advancing = true;
    this.interruptReason = undefined;
    try {
      return this.scheduler.advanceTo(this.world.time + minutes, {
        onTime: at => { this.world.time = at; },
        shouldInterrupt: options.interruptible === false ? undefined : () => this.interruptReason,
        maxTasks: 1_000_000,
      });
    } finally { this.advancing = false; }
  }

  movePlayer(destination: Position): { ok: boolean; reason?: string } {
    this.ensureActive();
    if (this.world.life?.activeActions[this.world.player.id]) return { ok: false, reason: 'Interrompe a ação em curso antes de caminhar.' };
    const to = { ...destination, regionId: nearestRegion(this.world, destination.x, destination.y) };
    const route = findWalkingRoute(this.world, this.world.player.position, to);
    if (!route) return { ok: false, reason: 'O destino está bloqueado ou fora da área acessível.' };
    const length = routeLength(route);
    if (length === 0) return { ok: true };
    const duration = Math.max(1, Math.ceil(length / WALK_METRES_PER_MINUTE));
    const result = this.advance(duration);
    const distance = result.interrupted ? length * ((result.to - result.from) / duration) : length;
    const arrived = positionAlongRoute(route, distance);
    arrived.regionId = nearestRegion(this.world, arrived.x, arrived.y);
    const id = `player-move:${this.world.time}:${this.world.revision}`;
    const resolution = this.resolver.resolve([{ id, source: 'player', priority: 100, commands: [{ type: 'entity.move', actorId: this.world.player.id, to: arrived, reason: 'walking' }] }]);
    return resolution.accepted.includes(id) ? { ok: true, ...(result.interrupted ? { reason: result.reason } : {}) } : { ok: false, reason: resolution.rejected[0]?.reason };
  }

  interact(citizenId: string): { ok: boolean; occurrenceId?: string; reason?: string } {
    this.ensureActive();
    const npc = this.world.citizens[citizenId];
    if (!npc?.alive || !isUrbanResident(this.world, citizenId)) return { ok: false, reason: 'Este cidadão não está disponível.' };
    if (Math.hypot(npc.position.x - this.world.player.position.x, npc.position.y - this.world.player.position.y) > 100) {
      return { ok: false, reason: 'Aproxima-te do cidadão (até 100 m).' };
    }
    const result = this.narrative.trigger('neighbour-greeting', citizenId);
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
    return this.narrative.choose(occurrenceId, choiceId);
  }

  snapshot(options: { compact?: boolean } = {}): SaveSnapshot {
    this.ensureActive();
    if (this.world.coldHistory) throw new Error('Cold history requires await snapshotAsync() for a portable complete save');
    const save = createSave(this.world, this.rng, this.scheduler);
    return options.compact ? compactSave(save).save : save;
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
  cancelAction(): LifeResult { this.ensureActive(); return this.objects.cancel(this.world.player.id, 'voluntary'); }

  dispose(): void {
    if (this.disposed) return;
    this.environment.dispose(); this.population.dispose(); this.narrative.dispose();
    this.economy.dispose(); this.employment.dispose(); this.objects.dispose(); this.challenges.dispose(); this.playerNeeds.dispose();
    this.development.dispose();
    this.social?.dispose(); this.autonomy?.dispose(); this.ecology?.dispose(); this.transport?.dispose(); this.demography?.dispose(); this.urban?.dispose();
    this.disposed = true;
  }

  private ensurePersistenceBoundary(): void { this.ensureActive(); if (this.advancing || this.bus.isDispatching) throw new Error('Persistence requires a completed simulation/event boundary'); }
  private ensureActive(): void { if (this.disposed) throw new Error('Simulation has been disposed.'); if (this.writingCheckpoint) throw new Error('Simulation is paused for checkpoint persistence'); }
}

export const createSimulation = (options: SimulationOptions = {}): Simulation => Simulation.create(options);
