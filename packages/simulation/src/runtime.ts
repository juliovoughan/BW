import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, validateSave,
  migrateDevelopment,
  type AdvanceResult, type Position, type SaveSnapshot, type WorldEventMap, type WorldState, type LifeResult,
} from '@blackwater/core';
import { NarrativeEngine } from '@blackwater/content';
import { EnvironmentEngine } from './environment';
import { PopulationEngine } from './population';
import { createWorld } from './world';
import { initializeLife } from './life';
import { EconomyEngine, EmploymentEngine } from './economy';
import { ObjectEngine } from './objects';
import { ChallengeEngine, type CreationOptions } from './creation';
import { PlayerNeedsEngine } from './player-needs';
import { CharacterDevelopmentEngine } from './development';
import { findWalkingRoute, nearestRegion, positionAlongRoute, routeLength, WALK_METRES_PER_MINUTE } from './navigation';

export interface SimulationOptions { seed?: string; population?: number; creation?: CreationOptions }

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
  private readonly playerNeeds: PlayerNeedsEngine;
  private advancing = false;
  private interruptReason: string | undefined;
  private disposed = false;

  private constructor(readonly world: WorldState, readonly rng: RandomStreams, readonly scheduler: WorldScheduler) {
    this.resolver = new StateResolver(world, this.bus);
    const context = { world, rng, scheduler, resolver: this.resolver, bus: this.bus };
    this.environment = new EnvironmentEngine(context);
    this.population = new PopulationEngine(context);
    this.narrative = new NarrativeEngine(context);
    this.economy = new EconomyEngine(context);
    this.employment = new EmploymentEngine(context);
    this.objects = new ObjectEngine(context);
    this.challenges = new ChallengeEngine(context);
    this.development = new CharacterDevelopmentEngine(context);
    this.playerNeeds = new PlayerNeedsEngine(context);
    this.bus.on('simulation.interrupt', event => { if (this.advancing) this.interruptReason = event.reason; });
    this.environment.install();
    this.population.install();
    this.narrative.install();
    this.economy.install(); this.employment.install(); this.playerNeeds.install();
    this.objects.install(); this.challenges.install();
    this.development.install();
  }

  static create(options: SimulationOptions = {}): Simulation {
    const seed = options.seed ?? 'blackwater-bay';
    const rng = new RandomStreams(seed);
    const world = createWorld(seed, options.population ?? 100, rng);
    initializeLife(world, options.creation);
    migrateDevelopment(world);
    assertWorldIntegrity(world);
    return new Simulation(world, rng, new WorldScheduler(world.time));
  }

  static fromSave(save: SaveSnapshot): Simulation {
    const copy = structuredClone(save);
    validateSave(copy);
    migrateDevelopment(copy.world);
    validateSave(copy);
    initializeLife(copy.world, undefined, true);
    migrateDevelopment(copy.world);
    assertWorldIntegrity(copy.world);
    if (copy.world.time !== copy.scheduler.now) throw new Error('Save world/scheduler clock mismatch.');
    return new Simulation(copy.world, RandomStreams.fromSnapshot(copy.rng), WorldScheduler.fromSnapshot(copy.scheduler));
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
    if (!npc?.alive) return { ok: false, reason: 'Este cidadão não está disponível.' };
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

  snapshot(): SaveSnapshot {
    this.ensureActive();
    return createSave(this.world, this.rng, this.scheduler);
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
    this.disposed = true;
  }

  private ensureActive(): void { if (this.disposed) throw new Error('Simulation has been disposed.'); }
}

export const createSimulation = (options: SimulationOptions = {}): Simulation => Simulation.create(options);
