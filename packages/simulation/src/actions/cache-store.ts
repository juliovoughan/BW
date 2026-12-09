import type { ComputationalCacheRequest, ComputationalCacheSystem, ComputationalCacheValidation, ComputationalDependency, WorldState } from '@blackwater/core';
import type { ActionPlanCache } from './derived-cache';
import { scheduledActionInputs, scheduledActionKey } from './derived-plan';
import type { ActionSequenceMemoRecord, ActionSequencePlanner } from './sequence';

/** The parts of a simulation whose action memos are disposable. */
export interface ActionCacheHost {
  readonly world: WorldState;
  readonly actionPlans?: ActionPlanCache;
  readonly actionPlanDepth?: number;
  readonly actionSequence?: ActionSequencePlanner;
}

export type ActionCacheBackend = Pick<ComputationalCacheSystem, 'get' | 'put' | 'flush' | 'validateCache' | 'clearTurnCache' | 'getCacheStats'>;

export interface ActionCacheTransfer {
  /** Work-window plans (BW14 Phase 13 `ActionPlanCache`). */
  plans: number;
  /** Heterogeneous sequence memos, including their prepared approach (route target) steps. */
  sequences: number;
  attempted: number;
  /** No storage error and no dropped entry was reported while this call ran. */
  durable: boolean;
}

interface StoredSequence { version: 1; memoJson: string }

const PLAN_SCOPE = 'action-plan-input';
const SEQUENCE_SCOPE = 'action-sequence';

function readSequence(value: unknown): Partial<ActionSequenceMemoRecord> | undefined {
  const stored = value as Partial<StoredSequence> | undefined;
  if (stored?.version !== 1 || typeof stored.memoJson !== 'string') return undefined;
  try {
    const memo: unknown = JSON.parse(stored.memoJson);
    if (memo !== null && typeof memo === 'object') return memo as Partial<ActionSequenceMemoRecord>;
  } catch { /* An unreadable memo is a miss. */ }
  return undefined;
}

/**
 * Host-driven persistence of the reconstructible action memos through the existing BCCS
 * Turn namespace. Nothing here is read by the deterministic dispatch: a hydrated memo is
 * only used when its own proof matches live inputs, and any miss rebuilds the same result.
 *
 * Give the host's `ActionPlanCache` the same `ComputationalCacheSystem` as `turnCache`, so
 * one identity, budget, rotation and clearance govern both memos. Sequence memos are bound
 * to an exact boundary identifier chosen by the host (e.g. the SHA-256 of the portable save):
 * they hydrate only into that same canonical state.
 */
export class ActionCacheStore {
  private readonly counts = {
    persistedPlans: 0, persistedSequences: 0, hydratedPlans: 0, hydratedSequences: 0, sequenceMisses: 0,
    rejectedSequences: 0, actorInvalidations: 0, dependencyInvalidations: 0, rotations: 0, clears: 0, nonDurableCalls: 0,
  };

  constructor(readonly storage: ActionCacheBackend) {}

  metrics(host?: ActionCacheHost) {
    return { ...this.counts, storage: this.storage.getCacheStats(),
      ...(host?.actionPlans ? { plans: host.actionPlans.metrics() } : {}),
      ...(host?.actionSequence ? { sequence: host.actionSequence.metrics() } : {}) };
  }

  /** Write the resident memos at a completed event boundary, then flush. */
  async persist(host: ActionCacheHost, boundary: string): Promise<ActionCacheTransfer> {
    this.assertBoundary(boundary);
    return this.tracked(async () => {
      let plans = 0, sequences = 0, attempted = 0;
      for (const { id, key, epoch } of this.planCoordinates(host)) {
        attempted++;
        if (await host.actionPlans!.persist(id, key, epoch)) plans++;
      }
      const planner = host.actionSequence;
      if (planner?.options.cacheMode === 'enabled') {
        for (const actorId of planner.residentActors().sort()) {
          const memo = planner.exportMemo(actorId);
          if (!memo) continue;
          attempted++;
          const value: StoredSequence = { version: 1, memoJson: JSON.stringify(memo) };
          const address = this.sequenceAddress(host, actorId, boundary);
          // A full pending queue refuses admission; drain once and retry before giving up.
          if (await this.storage.put('turn', address, value) || (await this.storage.flush(), await this.storage.put('turn', address, value))) sequences++;
        }
      }
      await this.storage.flush();
      this.counts.persistedPlans += plans;
      this.counts.persistedSequences += sequences;
      return { plans, sequences, attempted };
    });
  }

  /** Prewarm a freshly restored simulation before it advances. Misses are harmless. */
  async hydrate(host: ActionCacheHost, boundary: string): Promise<ActionCacheTransfer> {
    this.assertBoundary(boundary);
    return this.tracked(async () => {
      let plans = 0, sequences = 0, attempted = 0;
      for (const { id, key, epoch } of this.planCoordinates(host)) {
        attempted++;
        if (await host.actionPlans!.hydrate(id, key, epoch)) plans++;
      }
      const planner = host.actionSequence;
      if (planner?.options.cacheMode === 'enabled') {
        for (const actorId of Object.keys(host.world.citizens).sort()) {
          attempted++;
          const value = await this.storage.get<unknown>('turn', this.sequenceAddress(host, actorId, boundary));
          if (value === undefined) { this.counts.sequenceMisses++; continue; }
          const memo = readSequence(value);
          if (memo?.actorId === actorId && planner.importMemo(memo)) sequences++;
          else this.counts.rejectedSequences++;
        }
      }
      this.counts.hydratedPlans += plans;
      this.counts.hydratedSequences += sequences;
      return { plans, sequences, attempted };
    });
  }

  /** Retire one actor's memos in RAM and on disk; other actors keep theirs. */
  async invalidateActor(host: ActionCacheHost, actorId: string): Promise<ComputationalCacheValidation> {
    host.actionPlans?.invalidate(actorId);
    host.actionSequence?.invalidate(actorId);
    this.counts.actorInvalidations++;
    return this.storage.validateCache({ namespace: 'turn', dependencyIsObsolete: dependency => this.owns(dependency, [actorId]) });
  }

  /** Retire the sequence memos that used a changed input, e.g. `offer:shop-1` or `target:home-3`. */
  async invalidateDependency(host: ActionCacheHost, changed: (dependency: string) => boolean): Promise<{ actors: string[]; validation: ComputationalCacheValidation }> {
    const actors = new Set(host.actionSequence?.invalidateWhere(changed));
    this.counts.dependencyInvalidations++;
    const validation = await this.storage.validateCache({ namespace: 'turn',
      entryIsObsolete: (request, value) => {
        const owner = request.dependencies.find(dependency => dependency.scope === SEQUENCE_SCOPE);
        if (!owner) return false;
        const memo = readSequence(value);
        if (memo?.actorId !== owner.id || !Array.isArray(memo.steps)) return false;
        const obsolete = memo.steps.some(step => Array.isArray(step?.dependencies)
          && step.dependencies.some(dependency => typeof dependency === 'string' && changed(dependency)));
        if (obsolete) actors.add(owner.id);
        return obsolete;
      } });
    return { actors: [...actors].sort(), validation };
  }

  /** Logical retention: drop memos persisted before a boundary or older than a wall-clock age.
   * The BCCS disk budget then removes the oldest segments beyond its byte limit. */
  async rotate(options: { beforeLogicalAt?: number; olderThanMs?: number }): Promise<ComputationalCacheValidation> {
    this.counts.rotations++;
    return this.storage.validateCache({ namespace: 'turn', ...options });
  }

  /** Drop every action memo of this identity, resident and persisted. */
  async clear(host: ActionCacheHost): Promise<boolean> {
    this.counts.clears++;
    host.actionSequence?.clearCache();
    const before = this.storage.getCacheStats().storageErrors;
    const plans = host.actionPlans ? await host.actionPlans.reset() : true;
    await this.storage.clearTurnCache();
    return plans && this.storage.getCacheStats().storageErrors === before;
  }

  private async tracked(operation: () => Promise<Omit<ActionCacheTransfer, 'durable'>>): Promise<ActionCacheTransfer> {
    const before = this.storage.getCacheStats();
    const result = await operation();
    const after = this.storage.getCacheStats();
    const durable = after.storageErrors === before.storageErrors && after.droppedEntries === before.droppedEntries;
    if (!durable) this.counts.nonDurableCalls++;
    return { ...result, durable };
  }

  private *planCoordinates(host: ActionCacheHost) {
    if (!host.actionPlans || host.actionPlanDepth === undefined) return;
    for (const actorId of Object.keys(host.world.citizens).sort()) {
      const inputs = scheduledActionInputs(host.world, host.world.citizens[actorId]!, host.actionPlanDepth);
      if (inputs) yield { id: actorId, key: scheduledActionKey(inputs), epoch: Math.max(0, inputs.firstShiftAt) };
    }
  }

  private sequenceAddress(host: ActionCacheHost, actorId: string, boundary: string): ComputationalCacheRequest {
    const { behavioralDepth, computationalDepth, computationalPolicy } = host.actionSequence!.options;
    const version = `action-sequence-v1/${behavioralDepth}/${computationalDepth}${computationalPolicy ? '/lod' : ''}/${boundary}`;
    return { operationId: `action-sequence:v1:${actorId}`, sourceVersion: version, logicalAt: host.world.time,
      dependencies: [{ kind: 'derived', scope: SEQUENCE_SCOPE, id: actorId, version }] };
  }

  private owns(dependency: ComputationalDependency, actors: readonly string[]): boolean {
    return (dependency.scope === PLAN_SCOPE || dependency.scope === SEQUENCE_SCOPE) && actors.includes(dependency.id);
  }

  private assertBoundary(boundary: string): void {
    if (typeof boundary !== 'string' || !/^[A-Za-z0-9:._-]{1,256}$/.test(boundary)) throw new RangeError('Action cache boundary must be a short identifier');
  }
}
