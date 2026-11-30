import type { ActionIntent, ActionRequest, Citizen, WorldState } from '@blackwater/core';
import { approachRequest, interactionTarget, withinInteractionRange, type InteractionTarget } from './interaction';
import { mealDestination } from './routine';

export type ActionSequenceDepth = 1 | 3 | 5;

export interface ActionSequenceOptions {
  behavioralDepth: ActionSequenceDepth;
  computationalDepth: ActionSequenceDepth;
  cacheMode: 'enabled' | 'disabled';
}

interface PreparedStep {
  id: string;
  kind: ActionRequest['type'];
  request: ActionRequest;
  dependencies: string[];
  preparedAt: number;
  conditional: boolean;
}

interface MemoStep extends PreparedStep {
  proof: readonly string[];
}

interface ActorSequence {
  lastDecisionAt: number;
  steps: MemoStep[];
  byId: Map<string, MemoStep>;
  reusedStepIds: string[];
  changedStepIds: string[];
  lastApproachReuse?: { at: number; stepId: string; parentIntentId: string };
  bytes: number;
}

const MAX_RESIDENT_PLANS = 4096;

function requestId(request: ActionRequest): string {
  return JSON.stringify([request.actorId, request.source, request.type, request.targetId ?? null, request.purpose ?? null]);
}

function requestDependency(request: ActionRequest): string {
  if (request.type === 'work') return `shift:${request.actorId}`;
  if (request.type === 'buy-food') return `offer:${request.targetId ?? request.actorId}`;
  return `routine:${request.actorId}`;
}

function approachProof(citizen: Citizen, parent: ActionRequest, target: InteractionTarget): readonly string[] {
  return [
    JSON.stringify([parent.priorityTier, parent.utilityScore, parent.deadline]),
    JSON.stringify(citizen.position),
    JSON.stringify([target.position, target.range, target.purpose, target.destinationId]),
  ];
}

function sameProof(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function estimateStepBytes(step: MemoStep): number {
  return 2 * (step.id.length + step.proof.reduce((n, value) => n + value.length, 0)
    + step.dependencies.reduce((n, dependency) => n + dependency.length, 0));
}

function noteChangedDependencies(changed: Set<string>, previous: MemoStep, current: MemoStep): void {
  current.dependencies.forEach((dependency, index) => {
    if (previous.dependencies[index] !== dependency || previous.proof[index] !== current.proof[index]) changed.add(dependency);
  });
}

function targetOf(world: WorldState, citizen: Citizen, request: ActionRequest): InteractionTarget | undefined {
  if (request.type === 'travel') return undefined;
  if (request.type !== 'eat') return interactionTarget(world, citizen, request);
  const home = mealDestination(world, citizen);
  return home ? interactionTarget(world, citizen, { ...request, targetId: home }) : undefined;
}

function proposedApproach(world: WorldState, citizen: Citizen, request: ActionRequest): InteractionTarget | undefined {
  const target = targetOf(world, citizen, request);
  return target && !withinInteractionRange(citizen.position, target) ? target : undefined;
}

function conditionalBids(world: WorldState, citizen: Citizen, depth: ActionSequenceDepth, immediate: readonly ActionRequest[],
  conditional: readonly ActionRequest[]): ActionRequest[] {
  // The current frontier is always submitted in full. A conditional plan
  // consumes room for both a root and any approach it would need.
  if (depth === 1 || !conditional.length) return [];
  const slotsFor = (request: ActionRequest) => proposedApproach(world, citizen, request) ? 2 : 1;
  let remaining = depth - immediate.reduce((slots, request) => slots + slotsFor(request), 0);
  const result: ActionRequest[] = [];
  for (const request of conditional) {
    if (remaining <= 0) break;
    const required = slotsFor(request);
    if (required > remaining) continue;
    result.push(request);
    remaining -= required;
  }
  return result;
}

/** Session-only requests. The canonical queue retains all admission, resolution
 * and scheduling decisions when this memo is absent or has been cleared. */
export class ActionSequencePlanner {
  private readonly plans = new Map<string, ActorSequence>();
  private readonly counters = {
    decisions: 0, decisionsReusing: 0, nonWorkReusingDecisions: 0, conditionalBids: 0, conditionalBidReuses: 0,
    stepsPrepared: 0, stepsReused: 0, stepsRevalidated: 0, dependencyChanges: 0, stepsInChangedSequences: 0,
    approachDecisions: 0, approachReuses: 0, evictions: 0, clears: 0,
  };
  private bytes = 0;
  readonly options: Readonly<ActionSequenceOptions>;

  constructor(options: ActionSequenceOptions) {
    if (![1, 3, 5].includes(options.behavioralDepth) || ![1, 3, 5].includes(options.computationalDepth)
      || options.cacheMode !== 'enabled' && options.cacheMode !== 'disabled') {
      throw new RangeError('Invalid action sequence options');
    }
    this.options = Object.freeze({ ...options });
  }

  /** Retained UTF-16 proof/key payload estimate rather than a JS heap measurement. */
  get cacheBytes(): number { return this.bytes; }

  metrics() {
    return { ...this.counters, residentPlans: this.plans.size, cacheBytes: this.bytes };
  }

  inspect(actorId: string) {
    const plan = this.plans.get(actorId);
    if (!plan) return undefined;
    return {
      lastDecisionAt: plan.lastDecisionAt,
      steps: plan.steps.map(({ proof: _proof, ...step }) => structuredClone(step)),
      reusedStepIds: [...plan.reusedStepIds],
      changedStepIds: [...plan.changedStepIds],
      ...(plan.lastApproachReuse ? { lastApproachReuse: { ...plan.lastApproachReuse } } : {}),
    };
  }

  clearCache(): void {
    this.plans.clear();
    this.bytes = 0;
    this.counters.clears++;
  }

  prepare(world: WorldState, citizen: Citizen, immediate: ActionRequest[], conditional: readonly ActionRequest[]): ActionRequest[] {
    this.counters.decisions++;
    const selected = conditionalBids(world, citizen, this.options.behavioralDepth, immediate, conditional);
    this.counters.conditionalBids += selected.length;
    if (this.options.cacheMode === 'disabled') return selected.length ? [...immediate, ...selected] : immediate;

    const previous = this.plans.get(citizen.id);
    const steps: MemoStep[] = [], byId = new Map<string, MemoStep>();
    const reusedStepIds: string[] = [], changedStepIds: string[] = [];
    const changedDependencies = new Set<string>();
    let bytes = 0;
    const prime = (id: string, proof: readonly string[], dependencies: string[], request: () => ActionRequest, future: boolean) => {
      if (steps.length >= this.options.computationalDepth || byId.has(id)) return;
      const old = previous?.byId.get(id);
      let step: MemoStep;
      if (old && sameProof(old.proof, proof)) {
        step = old;
        reusedStepIds.push(id);
        this.counters.stepsReused++;
      } else {
        const prepared = request();
        step = { id, kind: prepared.type, request: prepared, dependencies,
          preparedAt: world.time, conditional: future, proof };
        if (old) {
          changedStepIds.push(id);
          noteChangedDependencies(changedDependencies, old, step);
          this.counters.stepsRevalidated++;
        } else this.counters.stepsPrepared++;
      }
      steps.push(step);
      byId.set(id, step);
      bytes += estimateStepBytes(step);
    };
    const scan = (requests: readonly ActionRequest[], future: boolean) => {
      for (const offer of requests) {
        if (steps.length >= this.options.computationalDepth) break;
        const id = requestId(offer), dependency = requestDependency(offer);
        const target = proposedApproach(world, citizen, offer);
        if (target) {
          const travelId = `${id}:approach`;
          prime(travelId, approachProof(citizen, offer, target),
            [dependency, `position:${citizen.id}`, `target:${target.destinationId ?? offer.targetId ?? citizen.homeId}`],
            () => approachRequest({ ...offer, id: travelId, state: 'planned', createdAt: world.time,
              attempts: 0, interruptPolicy: offer.interruptPolicy ?? 'safe' }, target), future);
        }
        prime(id, [JSON.stringify([future, offer])], [dependency], () => structuredClone(offer), future);
      }
    };
    scan(immediate, false);
    scan(conditional, true);
    if (changedStepIds.length) {
      this.counters.dependencyChanges += changedDependencies.size;
      this.counters.stepsInChangedSequences += previous!.steps.length;
    }
    this.remember(citizen.id, { lastDecisionAt: world.time, steps, byId, reusedStepIds, changedStepIds, bytes });

    let reused = 0, nonWork = false;
    const ready = selected.map(request => {
      const id = requestId(request);
      const step = byId.get(id);
      if (!step?.conditional || !reusedStepIds.includes(id)) return request;
      reused++;
      if (step.kind !== 'work') nonWork = true;
      return step.request;
    });
    if (reused) {
      this.counters.decisionsReusing++;
      this.counters.conditionalBidReuses += reused;
    }
    if (nonWork) this.counters.nonWorkReusingDecisions++;
    return ready.length ? [...immediate, ...ready] : immediate;
  }

  /** The caller has already checked the live target and approach guards. */
  approach(citizen: Citizen, intent: ActionIntent, target: InteractionTarget, at: number): ActionRequest {
    this.counters.approachDecisions++;
    const plan = this.plans.get(citizen.id);
    const step = plan?.byId.get(`${requestId(intent)}:approach`);
    if (!plan || !step) return approachRequest(intent, target);
    const proof = approachProof(citizen, intent, target);
    if (sameProof(step.proof, proof)) {
      this.counters.approachReuses++;
      plan.lastApproachReuse = { at, parentIntentId: intent.id, stepId: step.id };
      return { ...step.request, parentIntentId: intent.id, destination: { ...step.request.destination! } };
    }
    const request = approachRequest(intent, target);
    const changed = { ...step, proof, preparedAt: at, request: { ...request, parentIntentId: step.id } };
    const changedDependencies = new Set<string>();
    noteChangedDependencies(changedDependencies, step, changed);
    plan.byId.set(changed.id, changed);
    plan.steps[plan.steps.indexOf(step)] = changed;
    plan.changedStepIds = [changed.id];
    this.counters.stepsRevalidated++;
    this.counters.stepsInChangedSequences += plan.steps.length;
    this.counters.dependencyChanges += changedDependencies.size;
    const delta = estimateStepBytes(changed) - estimateStepBytes(step);
    plan.bytes += delta;
    this.bytes += delta;
    return request;
  }

  private remember(id: string, plan: ActorSequence): void {
    this.bytes -= this.plans.get(id)?.bytes ?? 0;
    this.plans.delete(id);
    if (!plan.steps.length) return;
    if (this.plans.size >= MAX_RESIDENT_PLANS) {
      const oldest = this.plans.keys().next().value!;
      this.bytes -= this.plans.get(oldest)!.bytes;
      this.plans.delete(oldest);
      this.counters.evictions++;
    }
    this.plans.set(id, plan);
    this.bytes += plan.bytes;
  }
}
