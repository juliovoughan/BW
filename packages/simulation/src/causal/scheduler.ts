import { getEffectivePersonality, getSkillLevel, isUrbanResident, RandomStreams, type BrainTier, type Citizen, type RandomSnapshot, type WorldScheduler, type WorldState } from '@blackwater/core';
import type { ComputationalCacheNamespace, ComputationalCacheRequest } from '../../../core/src/computational-cache/types';
import { calendarAt, type WorldCalendar } from '../environment/calendar';
import { BRAIN_DISTANCE, chooseBrain, CollectiveFullBrain, CollectiveSimpleBrain, IndividualBrain, regionalContext, findNearestFriend, validateBrainDistances, type BrainDistances, type Intention, type SharedContext } from '../population/brains';
import { causalLocator } from './fingerprint';
import { shelterContext } from '../population/shelter-context';

/** Storage is optional. The synchronous confirmation path never waits for disk. */
export interface CausalComputationalCache {
  peek<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest): T | undefined;
  get<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest, options?: { signal?: AbortSignal }): Promise<T | undefined>;
  put<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest, value: T, options?: { signal?: AbortSignal }): Promise<boolean>;
  flush(options?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface CausalTurnOptions {
  cache?: CausalComputationalCache;
  horizons?: 1 | 2 | 3;
  maxResidentBytes?: number;
  maxOperations?: number;
  maxPreparationMs?: number;
  brainDistances?: BrainDistances;
  /** Persist only work whose observed calculation time reaches this threshold. */
  persistMinimumCostMs?: number;
  /** A host can pause preparation while its application is in the background. */
  background?: boolean;
  /** Preparation order only. Confirmation always uses the existing scheduler. */
  preparationPriority?: readonly CausalPreparationGroup[];
}
export type CausalPreparationGroup = 'environment' | BrainTier;
export interface CausalPreparationOptions {
  horizons?: 1 | 2 | 3;
  maxOperations?: number;
  maxMs?: number;
  signal?: AbortSignal;
  /** The host may prioritize actors involved in the current interaction. */
  actorIds?: readonly string[];
}
export interface CausalPreparationResult {
  status: 'COMPLETED' | 'BUDGET_EXHAUSTED' | 'CANCELLED' | 'STATE_CHANGED' | 'PAUSED';
  sourceAt: number;
  sourceRevision: number;
  horizons: number[];
  operations: number;
  elapsedMs: number;
  reused: number;
  stored: number;
}
export interface CausalTurnMetrics {
  preparations: number; preparedOperations: number; preparedIntentions: number;
  reusedIntentions: number; recalculatedIntentions: number; invalidatedIntentions: number;
  worldHits: number; worldMisses: number; calendarHits: number; calendarMisses: number;
  preparationMs: number; confirmationMs: number; computationMs: number; storageMs: number;
  dependencyFingerprintMs: number; validationMs: number; fingerprintInputBytes: number;
  cancelledPreparations: number; stateChangedPreparations: number; storageErrors: number;
  storageTimeouts: number;
  residentBytes: number; maxResidentBytes: number; evictedEntries: number;
}
interface CachedValue { value: unknown; bytes: number; expiresAt?: number; operationId: string; namespace: ComputationalCacheNamespace }
interface Operation { namespace: ComputationalCacheNamespace; request: ComputationalCacheRequest; calculate: () => unknown; type: 'calendar' | 'friend' | 'intention' }
interface PreparedIntention { input: string; intention: Intention }
interface PreparedFriend { input: string; id: string | null }
const round = (value: number): number => Math.round(Math.max(0, Math.min(100, value)) * 1000) / 1000;
const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const validIntention = (value: unknown): value is Intention => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<Intention>;
  return ['work', 'rest', 'eat', 'socialize', 'shelter', 'explore', 'idle'].includes(record.kind ?? '') && Number.isFinite(record.priority)
    && typeof record.reason === 'string' && (record.targetId === undefined || typeof record.targetId === 'string');
};

/**
 * Experimental, discardable preparation above the existing logical scheduler.
 * Only pure brain scoring, social candidate selection and calendars are prepared.
 * Effects, transactions and canonical RNG draws always stay in normal execution.
 */
export class CausalTurnScheduler {
  private readonly entries = new Map<string, CachedValue>();
  private readonly preparedTurns = new Map<string, string>();
  private resident = 0;
  private generation = 0;
  private preparationAbort?: AbortController;
  private paused: boolean;
  private disposed = false;
  private readonly individual = new IndividualBrain();
  private readonly collective = new CollectiveFullBrain();
  private readonly simple = new CollectiveSimpleBrain();
  private readonly options: Required<Omit<CausalTurnOptions, 'cache'>> & Pick<CausalTurnOptions, 'cache'>;
  private readonly counters: CausalTurnMetrics = {
    preparations: 0, preparedOperations: 0, preparedIntentions: 0, reusedIntentions: 0, recalculatedIntentions: 0, invalidatedIntentions: 0,
    worldHits: 0, worldMisses: 0, calendarHits: 0, calendarMisses: 0, preparationMs: 0, confirmationMs: 0, computationMs: 0, storageMs: 0,
    dependencyFingerprintMs: 0, validationMs: 0, fingerprintInputBytes: 0,
    cancelledPreparations: 0, stateChangedPreparations: 0, storageErrors: 0, storageTimeouts: 0, residentBytes: 0, maxResidentBytes: 0, evictedEntries: 0,
  };

  constructor(private readonly ctx: { world: WorldState; scheduler: WorldScheduler }, options: CausalTurnOptions = {}) {
    this.options = { horizons: 1, maxResidentBytes: 1024 * 1024, maxOperations: 64, maxPreparationMs: 8,
      brainDistances: { ...BRAIN_DISTANCE }, persistMinimumCostMs: 0.05, background: false,
      preparationPriority: ['environment', 'individual', 'batch', 'simple'], ...options };
    for (const [key, value] of [['maxResidentBytes', this.options.maxResidentBytes], ['maxOperations', this.options.maxOperations]] as const) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error(`CTS ${key} must be a positive safe integer`);
    }
    if (!Number.isFinite(this.options.maxPreparationMs) || this.options.maxPreparationMs < 0 || !Number.isFinite(this.options.persistMinimumCostMs) || this.options.persistMinimumCostMs < 0) throw new Error('CTS time budgets must be finite and non-negative');
    this.checkHorizons(this.options.horizons);
    validateBrainDistances(this.options.brainDistances);
    const priority = this.options.preparationPriority;
    if (priority.length !== 4 || new Set(priority).size !== 4 || priority.some(group => !['environment', 'individual', 'batch', 'simple'].includes(group))) throw new Error('CTS preparation priority must contain each preparation group exactly once');
    this.options.preparationPriority = Object.freeze([...priority]);
    this.paused = this.options.background;
  }

  get cacheBytes(): number { return this.resident; }
  get estimatedPreparationBytes(): number { return Math.min(this.options.maxResidentBytes, 256 * 1024); }
  metrics(): CausalTurnMetrics { return { ...this.counters, residentBytes: this.resident }; }
  clearCache(): void { this.entries.clear(); this.preparedTurns.clear(); this.resident = 0; }
  pausePreparation(paused = true): void { this.paused = paused; if (paused) this.cancelPreparation(); }
  cancelPreparation(): void { this.generation++; this.preparationAbort?.abort(); }
  dispose(): void { this.disposed = true; this.cancelPreparation(); this.clearCache(); }

  /** A private snapshot can be explored without advancing canonical stream state. */
  static speculativeRandom(snapshot: RandomSnapshot): RandomStreams { return RandomStreams.fromSnapshot(snapshot); }

  /** Called only at the original brain decision point, with its actual inputs. */
  decide(citizen: Citizen, brain: BrainTier, context: SharedContext, compute: (context: SharedContext) => Intention): Intention {
    const started = performance.now();
    // The simple collective brain never searches for a social partner. Preparing
    // or fingerprinting that search would add work absent from its normal path.
    const withFriend = brain === 'simple' ? context : this.friendContext(citizen, context);
    const input = this.intentionInput(citizen, brain, withFriend), request = this.intentionRequest(citizen, input, this.ctx.world.time);
    const cached = this.read<PreparedIntention>('turn', request);
    const valid = this.validate(() => cached?.input === input && validIntention(cached.intention));
    let intention: Intention;
    if (valid && cached) {
      intention = { ...cached.intention }; this.counters.reusedIntentions++;
    } else {
      // A missing exact input match is a miss, not permission to alter beliefs.
      const prepared = this.preparedTurns.get(`${request.operationId}:${request.logicalAt}`);
      if (prepared && prepared !== this.key('turn', request)) this.counters.invalidatedIntentions++;
      intention = compute(withFriend); this.counters.recalculatedIntentions++;
      this.remember('turn', request, { input, intention }, false);
    }
    this.counters.confirmationMs += performance.now() - started;
    return intention;
  }

  /** The environment uses the same pure calendar implementation in either mode. */
  calendarAt(at: number): WorldCalendar {
    const request = this.calendarRequest(at), cached = this.read<WorldCalendar>('world', request);
    if (cached && this.validate(() => this.validCalendar(cached))) { this.counters.calendarHits++; return { ...cached }; }
    this.counters.calendarMisses++;
    const value = calendarAt(at); this.remember('world', request, value, false); return value;
  }

  /**
   * Cooperative bounded preparation. Every await rechecks the committed source
   * boundary. It never confirms work, moves time, writes knowledge or draws RNG.
   */
  async prepare(options: CausalPreparationOptions = {}): Promise<CausalPreparationResult> {
    const maxOperations = options.maxOperations ?? this.options.maxOperations, maxMs = options.maxMs ?? this.options.maxPreparationMs;
    const horizonCount = options.horizons ?? this.options.horizons;
    this.checkHorizons(horizonCount);
    if (!Number.isSafeInteger(maxOperations) || maxOperations < 0 || !Number.isFinite(maxMs) || maxMs < 0) throw new Error('Invalid CTS preparation budget');
    // Starting a fresh request supersedes any unfinished preparation. All results
    // remain disposable and the scheduler's logical order is never touched.
    this.cancelPreparation();
    const controller = new AbortController(); this.preparationAbort = controller;
    const cancel = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', cancel, { once: true });
    const started = performance.now(), world = this.ctx.world, sourceAt = world.time, sourceRevision = world.revision, generation = this.generation;
    const result: CausalPreparationResult = { status: 'COMPLETED', sourceAt, sourceRevision, horizons: [], operations: 0, elapsedMs: 0, reused: 0, stored: 0 };
    const interrupted = (checkOperationLimit = true): CausalPreparationResult['status'] | undefined => {
      if (options.signal?.aborted || controller.signal.aborted || generation !== this.generation || this.disposed) return 'CANCELLED';
      if (world.time !== sourceAt || world.revision !== sourceRevision) return 'STATE_CHANGED';
      if (this.paused) return 'PAUSED';
      if (checkOperationLimit && result.operations >= maxOperations || performance.now() - started >= maxMs) return 'BUDGET_EXHAUSTED';
      return undefined;
    };
    try {
      this.counters.preparations++;
      let state = interrupted(); if (state) { result.status = state; return result; }
      result.horizons = this.horizons(horizonCount);
      for (const operation of this.operations(result.horizons, options.actorIds ?? [], () => !!interrupted())) {
        state = interrupted(); if (state) { result.status = state; break; }
        result.operations++;
        let value = this.read<unknown>(operation.namespace, operation.request);
        if (value === undefined && this.options.cache) {
          const at = performance.now();
          try { value = await this.storageWork(signal => this.options.cache!.get(operation.namespace, operation.request, { signal }), started + maxMs, controller.signal); }
          catch { this.counters.storageErrors++; }
          this.counters.storageMs += performance.now() - at;
          state = interrupted(false); if (state) { result.status = state; break; }
        }
        if (value !== undefined) {
          result.reused++; this.remember(operation.namespace, operation.request, value, true);
          if (result.operations % 16 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          continue;
        }
        const calculateAt = performance.now(); value = operation.calculate(); const cost = performance.now() - calculateAt;
        this.counters.computationMs += cost;
        this.remember(operation.namespace, operation.request, value, true);
        this.counters.preparedOperations++; if (operation.type === 'intention') this.counters.preparedIntentions++;
        if (this.options.cache && cost >= this.options.persistMinimumCostMs) {
          const at = performance.now();
          try { if (await this.storageWork(signal => this.options.cache!.put(operation.namespace, { ...operation.request, rebuildCost: cost }, value, { signal }), started + maxMs, controller.signal)) result.stored++; }
          catch { this.counters.storageErrors++; }
          this.counters.storageMs += performance.now() - at;
          state = interrupted(false); if (state) { result.status = state; break; }
        }
        // Give browser input and Node controllers a macrotask opportunity. A
        // microtask-only loop would postpone the user's action until completion.
        if (result.operations % 16 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      // A lazy candidate generator also stops at its own budget checks.
      const finalState = interrupted(); if (finalState) result.status = finalState;
      return result;
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      if (this.preparationAbort === controller) this.preparationAbort = undefined;
      result.elapsedMs = performance.now() - started; this.counters.preparationMs += result.elapsedMs;
      if (result.status === 'CANCELLED') this.counters.cancelledPreparations++;
      if (result.status === 'STATE_CHANGED') this.counters.stateChangedPreparations++;
    }
  }

  private checkHorizons(value: number): void { if (![1, 2, 3].includes(value)) throw new Error('CTS supports one to three logical event horizons'); }
  private horizons(count: number): number[] {
    const scheduler = this.ctx.scheduler as WorldScheduler & { peekUpcomingTimes?: (limit: number) => number[]; peekUpcoming?: (limit: number) => { dueAt: number }[] };
    if (scheduler.peekUpcomingTimes) return scheduler.peekUpcomingTimes(count);
    const tasks = scheduler.peekUpcoming ? scheduler.peekUpcoming(64) : scheduler.pending;
    const result: number[] = [];
    for (const task of tasks) if (!result.includes(task.dueAt)) { result.push(task.dueAt); if (result.length >= count) break; }
    // There may be no scheduled work. Do not invent a fixed-duration turn.
    return result;
  }
  private *operations(horizons: readonly number[], preferred: readonly string[], stop: () => boolean): Generator<Operation> {
    const world = this.ctx.world;
    const preferredSet = new Set(preferred);
    const regionCandidates = new Map<string, Citizen[]>();
    const candidatesFor = (regionId: string): Citizen[] => {
      let list = regionCandidates.get(regionId); if (list) return list;
      list = [];
      // Keep only a bounded candidate view, never a second population array.
      for (const id in world.citizens) {
        if (stop()) break;
        const candidate = world.citizens[id]!;
        if (candidate.position.regionId === regionId && candidate.alive && isUrbanResident(world, id)) list.push(candidate);
        if (list.length === 24) break;
      }
      regionCandidates.set(regionId, list); return list;
    };
    const ids = function* (distances: BrainDistances, tier: BrainTier, includePreferred: boolean): Generator<string> {
      if (includePreferred) for (const id of preferredSet) if (world.citizens[id]) yield id;
      for (const id in world.citizens) {
        if (stop()) return;
        const citizen = world.citizens[id]!;
        if (!preferredSet.has(id) && chooseBrain(citizen, world.player.position, world.time, distances) === tier) yield id;
      }
    };
    let preferredPrepared = false;
    for (const group of this.options.preparationPriority) {
      if (group === 'environment') {
        // Calendars are predictable; weather RNG and physical effects are not.
        for (const at of horizons) yield { namespace: 'world', request: this.calendarRequest(at), calculate: () => calendarAt(at), type: 'calendar' };
        continue;
      }
      const includePreferred = !preferredPrepared; preferredPrepared = true;
      for (const id of ids(this.options.brainDistances, group, includePreferred)) {
        if (stop()) return;
        const citizen = world.citizens[id]!;
        if (!citizen.alive || !isUrbanResident(world, id)) continue;
        const region = world.regions[citizen.position.regionId]; if (!region) continue;
        if (chooseBrain(citizen, world.player.position, world.time, this.options.brainDistances) !== 'simple') {
          const base = regionalContext(world, region, candidatesFor(region.id));
          const input = this.friendInput(citizen, base), request = this.friendRequest(citizen, input);
          yield { namespace: 'world', request, calculate: () => ({ input, id: findNearestFriend(citizen, base)?.id ?? null }), type: 'friend' };
        }
        for (const at of horizons) {
        const current = this.projectCitizen(citizen, at); if (!current) continue;
        const brain = chooseBrain(current, world.player.position, at, this.options.brainDistances);
        const futureWorld = at === world.time ? world : { ...world, time: at };
        let context = regionalContext(futureWorld, region, brain === 'simple' ? [] : candidatesFor(region.id));
        const development = world.life?.development?.actors[id];
        if (development) context = { ...context, serviceLevel: getSkillLevel(development.skills.service, at), communicationLevel: getSkillLevel(development.skills.communication, at), selfReliable: world.life!.development!.reputations[region.id]?.[id]?.reliable?.active ?? false };
        if (world.life) {
          const contract = world.life.jobs[id], minute = context.minuteOfDay;
          const workTime = contract ? contract.startMinute < contract.endMinute ? minute >= contract.startMinute && minute < contract.endMinute : minute >= contract.startMinute || minute < contract.endMinute : false;
          context = { ...context, isWorkTime: workTime, isNight: context.isNight && !workTime };
        }
        if (context.storm) context = { ...context, ...shelterContext(world, current) };
        // Food opportunities are re-read at confirmation; this projection never
        // predicts inventory consumption, purchases, contracts or wages.
        if (brain !== 'simple') context = this.friendContext(current, context, false);
        const ctx = context, input = this.intentionInput(current, brain, ctx);
        yield { namespace: 'turn', request: this.intentionRequest(current, input, at), calculate: () => ({ input, intention: this.compute(current, brain, ctx) }), type: 'intention' };
        }
      }
    }
  }

  /** Bound optional storage waits independently of an adapter's responsiveness. */
  private async storageWork<T>(operation: (signal: AbortSignal) => Promise<T>, deadline: number, parent: AbortSignal): Promise<T | undefined> {
    const remaining = deadline - performance.now();
    if (remaining <= 0 || parent.aborted) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const stopped = new Promise<undefined>(resolve => {
      cancel = () => { controller.abort(); resolve(undefined); };
      parent.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => { this.counters.storageTimeouts++; cancel!(); }, Math.max(1, Math.ceil(remaining)));
    });
    try { return await Promise.race([operation(controller.signal), stopped]); }
    finally { if (timer !== undefined) clearTimeout(timer); if (cancel) parent.removeEventListener('abort', cancel); }
  }

  private projectCitizen(citizen: Citizen, at: number): Citizen | undefined {
    const world = this.ctx.world;
    if (at < world.time || world.life?.activeActions[citizen.id] || world.mobility?.journeys[citizen.id]?.status === 'in-transit' || citizen.activity.until > at) return undefined;
    // Finishing an interaction, meal, trip or paid shift has physical effects.
    // Leave those decisions entirely to the ordinary scheduler/resolver.
    if (!['idle', 'sleeping', 'sheltering'].includes(citizen.activity.kind)) return undefined;
    const elapsed = Math.max(0, at - citizen.lastUpdateAt), sleeping = citizen.activity.kind === 'sleeping';
    const region = world.regions[citizen.position.regionId]!, storm = region.weather.condition === 'storm' || region.flood >= 0.6 || region.fire >= 0.25;
    const sheltered = storm && shelterContext(world, citizen).shelteredAtHome;
    return { ...citizen,
      ...(world.life?.development?.actors[citizen.id] ? { personality: getEffectivePersonality(world, citizen.id) } : {}),
      needs: { hunger: round(citizen.needs.hunger + elapsed * (sleeping ? 0.035 : 0.07)),
        energy: round(citizen.needs.energy + elapsed * (sleeping ? 0.18 : -0.025)),
        social: round(citizen.needs.social - elapsed * (sleeping ? 0.006 : 0.018)),
        safety: round(citizen.needs.safety + elapsed * (storm && !sheltered && citizen.activity.kind !== 'sheltering' && !sleeping ? -0.12 : 0.08)) } };
  }
  private compute(citizen: Citizen, brain: BrainTier, context: SharedContext): Intention { return brain === 'individual' ? this.individual.decide(citizen, context) : brain === 'batch' ? this.collective.decide(citizen, context) : this.simple.decide(citizen, context); }
  private calendarRequest(at: number): ComputationalCacheRequest {
    return { operationId: 'calendar:v1', sourceVersion: String(at), logicalAt: at, dependencies: [{ kind: 'derived', scope: 'calendar-rules', id: 'blackwater-39.6', version: 'epoch-2026-09-01-v1' }] };
  }
  private friendInput(citizen: Citizen, context: SharedContext): string {
    const started = performance.now();
    const contacts = context.socialActors?.[citizen.id]?.contacts;
    const ids = [...new Set([...context.socialCandidates.map(other => other.id), ...Object.keys(contacts ?? {})])].sort(lexical);
    const candidates = ids.map(id => {
      const candidate = context.socialCitizens?.[id] ?? context.socialCandidates.find(other => other.id === id);
      const contact = contacts?.[id], relationship = contact ?? citizen.relationships[id];
      return [id, candidate ? [candidate.alive, candidate.position, candidate.activity.kind, context.isResident ? context.isResident(id) : true] : null,
        relationship?.affinity ?? 0, relationship?.trust ?? 0, contact ? [contact.rivalry, contact.friendship, contact.respect] : null, !!context.reliableCandidates?.[id]];
    });
    // Preserve the candidate order: equal scores deliberately choose the first.
    const result = JSON.stringify([citizen.position, context.socialCandidates.map(other => other.id), !!contacts, candidates]);
    this.counters.dependencyFingerprintMs += performance.now() - started; this.counters.fingerprintInputBytes += result.length * 2;
    return result;
  }
  private friendRequest(citizen: Citizen, input: string): ComputationalCacheRequest {
    const started = performance.now();
    const version = causalLocator(input);
    this.counters.dependencyFingerprintMs += performance.now() - started;
    return { operationId: `social-partner:v1:${citizen.id}`, sourceVersion: version, logicalAt: 0,
      dependencies: [{ kind: 'cognitive', scope: 'perceived-social-context', id: citizen.id, version }] };
  }
  private friendContext(citizen: Citizen, context: SharedContext, count = true): SharedContext {
    const input = this.friendInput(citizen, context), request = this.friendRequest(citizen, input), cached = this.read<PreparedFriend>('world', request);
    let id: string | null;
    if (cached && this.validate(() => cached.input === input && (cached.id === null || typeof cached.id === 'string'))) { id = cached.id; if (count) this.counters.worldHits++; }
    else {
      id = findNearestFriend(citizen, context)?.id ?? null; if (count) this.counters.worldMisses++;
      this.remember('world', request, { input, id }, false);
    }
    return { ...context, preparedFriendId: id };
  }
  private intentionInput(citizen: Citizen, brain: BrainTier, context: SharedContext): string {
    const started = performance.now();
    const result = JSON.stringify([brain, citizen.id, citizen.personality, citizen.needs, citizen.goals, citizen.memories, citizen.lastUpdateAt, citizen.homeId, citizen.workplaceId,
      context.preparedFriendId, context.isWorkTime, context.isNight, context.storm, context.serviceLevel ?? 0, context.communicationLevel ?? 0, !!context.selfReliable, !!context.foodProductionOpportunity,
      !!context.shelteredAtHome, !!context.hasOwnedMeal]);
    this.counters.dependencyFingerprintMs += performance.now() - started; this.counters.fingerprintInputBytes += result.length * 2;
    return result;
  }
  private intentionRequest(citizen: Citizen, input: string, at: number): ComputationalCacheRequest {
    const started = performance.now();
    const cognition = causalLocator(input);
    this.counters.dependencyFingerprintMs += performance.now() - started;
    return { operationId: `brain-intention:v2:${citizen.id}`, sourceVersion: cognition, logicalAt: at, expiresAt: at,
      dependencies: [{ kind: 'cognitive', scope: 'brain-input', id: citizen.id, version: cognition }] };
  }
  private validate(operation: () => boolean): boolean {
    const started = performance.now();
    try { return operation(); } finally { this.counters.validationMs += performance.now() - started; }
  }
  private validCalendar(value: WorldCalendar): boolean {
    return Number.isSafeInteger(value.year) && Number.isInteger(value.month) && value.month >= 1 && value.month <= 12
      && Number.isInteger(value.day) && value.day >= 1 && value.day <= 31 && Number.isInteger(value.hour) && value.hour >= 0 && value.hour < 24
      && Number.isInteger(value.minute) && value.minute >= 0 && value.minute < 60 && Number.isInteger(value.dayOfYear) && value.dayOfYear >= 1 && value.dayOfYear <= 366
      && ['spring', 'summer', 'autumn', 'winter'].includes(value.season) && Number.isFinite(value.seasonProgress) && value.seasonProgress >= 0 && value.seasonProgress <= 1
      && Number.isFinite(value.daylight) && value.daylight >= 0 && value.daylight <= 1 && Number.isFinite(value.dayLength) && value.dayLength > 0 && value.dayLength < 24
      && Number.isFinite(value.sunrise) && Number.isFinite(value.sunset) && value.sunrise < value.sunset;
  }
  private key(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest): string {
    // The locator is compact. Exact input proofs in prepared values are checked
    // before reuse; a locator collision can only cause a miss.
    return `${namespace}:${request.operationId}:${JSON.stringify([request.sourceVersion, request.logicalAt, request.expiresAt ?? null, request.dependencies])}`;
  }
  private read<T>(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest): T | undefined {
    const key = this.key(namespace, request), item = this.entries.get(key);
    if (item) {
      if (item.expiresAt !== undefined && item.expiresAt < this.ctx.world.time) this.forget(key);
      else { this.entries.delete(key); this.entries.set(key, item); return item.value as T; }
    }
    try { return this.options.cache?.peek<T>(namespace, request); }
    catch { this.counters.storageErrors++; return undefined; }
  }
  private remember(namespace: ComputationalCacheNamespace, request: ComputationalCacheRequest, value: unknown, prepared: boolean): void {
    const key = this.key(namespace, request), bytes = (key.length + JSON.stringify(value).length) * 2;
    if (bytes > this.options.maxResidentBytes) return;
    const old = this.entries.get(key); if (old) { this.entries.delete(key); this.resident -= old.bytes; }
    this.entries.set(key, { value: structuredClone(value), bytes, expiresAt: request.expiresAt, operationId: request.operationId, namespace }); this.resident += bytes;
    if (namespace === 'turn' && prepared) this.preparedTurns.set(`${request.operationId}:${request.logicalAt}`, key);
    while (this.resident > this.options.maxResidentBytes) {
      const first = this.entries.keys().next().value as string | undefined; if (first === undefined) break;
      this.forget(first); this.counters.evictedEntries++;
    }
    this.counters.maxResidentBytes = Math.max(this.counters.maxResidentBytes, this.resident);
  }
  private forget(key: string): void {
    const item = this.entries.get(key); if (!item) return;
    this.entries.delete(key); this.resident -= item.bytes;
    if (item.namespace === 'turn') {
      const identity = `${item.operationId}:${item.expiresAt}`;
      if (this.preparedTurns.get(identity) === key) this.preparedTurns.delete(identity);
    }
  }
}
