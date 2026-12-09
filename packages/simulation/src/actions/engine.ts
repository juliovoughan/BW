import {
  actionEligible, actionNeedsExpiry, actionTerminal, canInterruptAction, expireActions, findMobilityRoute, foodTripDestination, isInTransit, isUrbanResident, PANTRY_MIN_NUTRITION,
  requestAction, selectAction, transitionAction,
  type ActionDependency, type ActionFailure, type ActionIntent, type ActionQueue, type ActionRequest,
  type ActionSuspensionReason, type Citizen, type JourneyPlan, type PersonRouteMemo, type ScheduledTask, type TaskOutcome, type WorldCommand,
} from '@blackwater/core';
import type { EngineContext } from '../context';
import { observePurchaseFailure } from '../economy/planning';
import type { HouseholdBudgetPlanner } from '../food/budget';
import { createHouseholdFoodMetrics } from '../food/household-provision';
import { pendingFoodTripStop, planFoodTripStop } from '../food/trips';
import type { ObjectEngine } from '../objects';
import { CHECKOUT_MINUTES, planFoodPurchase } from './buy-food';
import { currentScheduledAction, planScheduledActions, scheduledActionInputs } from './derived-plan';
import { approachRequest, interactionTarget, planActionApproach, withinInteractionRange } from './interaction';
import { KnowledgeView, phase12FoodProductionOpportunity } from './knowledge';
import type { ActorActionRequests, SubmittedAction } from './requests';
import { activityForIntent, harmfulWeather, hasMealHere, mealDestination, routineActivity } from './routine';
import type { ActionSequencePlanner } from './sequence';

const KIND = 'actions.cohort';
const BUCKETS = 64;
// A cohort dispatch processes one queue transition per actor.
const QUEUE_DISPATCH_INTERVAL = 1;

function deferredShift(intent: ActionIntent | undefined): intent is ActionIntent & { type: 'work'; earliestStart: number; deadline: number } {
  return intent?.type === 'work' && intent.source === 'routine' && intent.earliestStart !== undefined
    && intent.earliestStart > intent.createdAt && intent.deadline !== undefined;
}

function bucket(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
  return hash % BUCKETS;
}

export class ActionEngine implements ActorActionRequests {
  private readonly groups = new Map<number, Set<string>>();
  private readonly marketActors = new Map<string, Set<string>>();
  private readonly actorMarkets = new Map<string, Set<string>>();
  private readonly disposeCallbacks: (() => void)[] = [];
  private readonly processing = new Set<number>();
  private retentionAdmissions = 0;
  storedUnits = 0;
  private readonly retainedExamples: { actorId: string; resultId: string; at: number }[] = [];
  private readonly tradeMetrics = createHouseholdFoodMetrics();
  private failureObserver?: (failure: ActionFailure) => void;
  private failurePlanner?: (failure: ActionFailure) => { commands: WorldCommand[]; retryAt?: number; onCommitted?: () => void };
  private readonly counters = {
    intentsCreated: 0, intentsDeduplicated: 0, intentsCompleted: 0, intentsFailed: 0, intentsSuspended: 0,
    intentsResumed: 0, intentsCancelled: 0, intentsSuperseded: 0, fullReplans: 0, partialReplans: 0,
    dependencyWakeups: 0, irrelevantEventsIgnored: 0, optionsEvaluated: 0, routesEvaluated: 0,
    tripsPlanned: 0, tripsAccepted: 0, tripsStartedMovement: 0, tripsCompleted: 0, tripsCancelled: 0,
    replans: 0, generationMs: 0, validationMs: 0, queueMs: 0, interactionMs: 0, movementMs: 0,
  };

  constructor(private readonly ctx: EngineContext, private readonly budget: HouseholdBudgetPlanner,
    private readonly objects: ObjectEngine, private readonly sequence?: ActionSequencePlanner, private readonly routeMemo?: PersonRouteMemo) {}

  retentionMetrics() {
    return { admissions: this.retentionAdmissions, examples: structuredClone(this.retainedExamples) };
  }

  private recordRetention(actorId: string, resultId: string | undefined): void {
    if (resultId === undefined) return;
    this.retentionAdmissions++;
    if (this.retainedExamples.length < 8) this.retainedExamples.push({ actorId, resultId, at: this.ctx.world.time });
  }

  setFailureObserver(observer: (failure: ActionFailure) => void): void { this.failureObserver = observer; }
  setFailurePlanner(planner: NonNullable<ActionEngine['failurePlanner']>): void { this.failurePlanner = planner; }
  metrics() { return { ...this.counters }; }
  householdMetrics() { return { ...this.tradeMetrics }; }
  recordPlanningPass(): void { this.counters.fullReplans++; }

  inspect(id: string): ActionQueue | undefined {
    const queue = this.ctx.world.citizens[id]?.actionQueue;
    return queue ? structuredClone(queue) : undefined;
  }

  install(): void {
    const { world, scheduler, bus } = this.ctx;
    scheduler.register(KIND, task => this.run(task));
    for (const id of Object.keys(world.citizens).sort()) {
      if (world.citizens[id]!.actionQueue) this.sync(id, true);
    }
    for (const [group, ids] of this.groups) {
      if (scheduler.hasTask(this.taskId(group))) continue;
      for (const id of ids) this.arm(group, this.nextAt(world.citizens[id]!), world.time);
    }
    this.disposeCallbacks.push(bus.on('world.changed', event => {
      if (event.commands.includes('action.queue')) for (const id of event.actorIds ?? []) this.sync(id);
      if (event.commands.some(command => command.startsWith('demography.'))) {
        for (const id of event.actorIds ?? []) this.removeInactive(id);
      }
      if (event.commands.includes('social.fact') || event.commands.includes('social.encounter')) {
        for (const id of event.actorIds ?? []) this.checkEvidence(id, undefined, true);
      }
      for (const id of event.inventoryOwners ?? []) {
        for (const citizen of [...(this.marketActors.get(id) ?? [])].sort()) this.checkEvidence(citizen, id);
        if (world.citizens[id]?.actionQueue) this.checkEvidence(id);
      }
      if (event.commands.includes('money.transfer') || event.commands.includes('economic.payroll')) {
        for (const id of event.actorIds ?? []) this.checkFunds(id);
      }
    }));
    this.disposeCallbacks.push(bus.on('entity.moved', event => {
      const previous = world.mobility?.journeys[event.actorId];
      const active = world.citizens[event.actorId]?.actionQueue?.intents.find(intent => intent.state === 'active' && intent.type === 'travel');
      if (active && previous && previous.startedAt === active.startedAt && previous.lastProgressAt === event.at &&
        (event.from.x !== event.to.x || event.from.y !== event.to.y || event.from.regionId !== event.to.regionId)
        && event.from.x === previous.origin.x && event.from.y === previous.origin.y && event.from.regionId === previous.origin.regionId) this.counters.tripsStartedMovement++;
      this.checkEvidence(event.actorId);
      if (active) this.sync(event.actorId);
    }));
    const sequence = this.sequence;
    if (sequence?.options.computationalPolicy === 'lod') {
      this.disposeCallbacks.push(bus.on('brain.changed', event => { sequence.invalidate(event.citizenId); }));
    }
    this.disposeCallbacks.push(bus.on('citizen.died', event => this.removeInactive(event.citizenId)));
  }

  dispose(): void { for (const unsubscribe of this.disposeCallbacks.splice(0)) unsubscribe(); }

  request(input: ActionRequest): SubmittedAction {
    return this.requestMany(input.actorId, [input])[0] ?? { outcome: 'rejected' };
  }

  cancelPending(actorId: string, intentId: string): boolean {
    const { world } = this.ctx;
    const queue = world.citizens[actorId]?.actionQueue;
    const intent = queue?.intents.find(item => item.id === intentId);
    if (!queue || !intent || intent.state === 'active' || actionTerminal(intent)) return false;
    const cancelled = this.commit(actorId, transitionAction(queue, intentId, { state: 'cancelled' }, world.time));
    if (cancelled) this.counters.intentsCancelled++;
    return cancelled;
  }

  requestMany(actorId: string, inputs: readonly ActionRequest[]): SubmittedAction[] {
    const { world } = this.ctx, citizen = world.citizens[actorId];
    if (!citizen?.alive || !isUrbanResident(world, actorId)) return [];
    const started = performance.now();
    let queue = citizen.actionQueue;
    let superseded = 0;
    let retained: string[] | undefined;
    const outcomes = inputs.map(input => {
      if (input.actorId !== actorId) return { outcome: 'rejected' as const };
      const normalized = input.type === 'buy-food' && !input.targetId ? this.withMarket(citizen, input) : input;
      if (!normalized) return { outcome: 'rejected' as const };
      const result = requestAction(queue, normalized, world.time, world);
      // Future provisioning is optional at admission. Its eventual urgency
      // cannot evict or raise the priority of an existing intent early.
      const deferredProvision = this.sequence && this.sequence.options.behavioralDepth > 1
        && normalized.source === 'pns' && normalized.type === 'buy-food' && (normalized.earliestStart ?? world.time) > world.time;
      if (deferredProvision && result.superseded) return { outcome: 'full' as const };
      if (result.superseded) superseded++;
      if (result.retainedResultId !== undefined) (retained ??= []).push(result.retainedResultId);
      if (!deferredProvision || result.outcome !== 'deduplicated') queue = result.queue;
      return { outcome: result.outcome, ...(result.intent ? { intentId: result.intent.id } : {}) };
    });
    this.counters.generationMs += performance.now() - started;
    if (queue && queue !== citizen.actionQueue && !this.commit(actorId, queue)) return outcomes.map(() => ({ outcome: 'rejected' }));
    if (retained) for (const resultId of retained) this.recordRetention(actorId, resultId);
    this.counters.intentsSuperseded += superseded;
    for (const outcome of outcomes) {
      if (outcome.outcome === 'created') this.counters.intentsCreated++;
      if (outcome.outcome === 'deduplicated') this.counters.intentsDeduplicated++;
    }
    return outcomes;
  }

  private withMarket(citizen: Citizen, input: ActionRequest): ActionRequest | undefined {
    const candidates = new KnowledgeView(this.ctx.world, citizen).knownFoodMarkets();
    this.counters.optionsEvaluated += candidates.length;
    const first = candidates.sort((a, b) => Math.hypot(a.position.x - citizen.position.x, a.position.y - citizen.position.y)
      - Math.hypot(b.position.x - citizen.position.x, b.position.y - citizen.position.y))[0];
    return first && { ...input, targetId: first.id };
  }

  private taskId(group: number): string { return `actions:${String(group).padStart(2, '0')}`; }

  private sync(id: string, installing = false): void {
    const { world } = this.ctx, citizen = world.citizens[id];
    const group = bucket(id), ids = this.groups.get(group) ?? new Set<string>();
    const live = !!citizen?.alive && isUrbanResident(world, id) && citizen.actionQueue?.intents.some(intent => !actionTerminal(intent));
    if (live) { ids.add(id); this.groups.set(group, ids); }
    else ids.delete(id);
    const targets = new Set<string>();
    if (live) for (const intent of citizen.actionQueue!.intents) {
      for (const dependency of intent.suspension?.dependencies ?? []) {
        if (dependency.kind === 'market-stock' || dependency.kind === 'market-open') targets.add(dependency.targetId);
      }
    }
    const previous = this.actorMarkets.get(id);
    for (const target of previous ?? []) if (!targets.has(target)) {
      const waiting = this.marketActors.get(target);
      waiting?.delete(id);
      if (!waiting?.size) this.marketActors.delete(target);
    }
    for (const target of targets) if (!previous?.has(target)) {
      const waiting = this.marketActors.get(target) ?? new Set<string>();
      waiting.add(id); this.marketActors.set(target, waiting);
    }
    if (targets.size) this.actorMarkets.set(id, targets);
    else this.actorMarkets.delete(id);
    if (live && !installing && !this.processing.has(group)) this.arm(group, this.nextAt(citizen));
  }

  private arm(group: number, at: number, minimum = this.ctx.world.time + QUEUE_DISPATCH_INTERVAL): void {
    if (!Number.isFinite(at)) return;
    const { scheduler } = this.ctx, id = this.taskId(group), dueAt = Math.max(at, minimum);
    if (scheduler.hasTask(id)) {
      if (scheduler.getTask(id)!.dueAt > dueAt) scheduler.reschedule(id, dueAt);
    } else scheduler.schedule({ id, kind: KIND, dueAt, priority: 25, payload: group, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: this.groups.get(group)?.size ?? 1 });
  }

  private nextAt(citizen: Citizen): number {
    const { world } = this.ctx, queue = citizen.actionQueue;
    if (!queue) return Infinity;
    const now = world.time, active = queue.intents.find(intent => intent.state === 'active');
    const journey = isInTransit(world, citizen.id) ? world.mobility!.journeys[citizen.id] : undefined;
    const object = world.life?.activeActions[citizen.id];
    const busyUntil = Math.max(journey?.eta ?? 0, object?.endsAt ?? 0, citizen.activity.kind === 'idle' ? 0 : citizen.activity.until);
    if (active) {
      let dispatch = Math.max(busyUntil, active.endsAt ?? now);
      const challenger = selectAction(queue, now);
      if (!journey && !object && challenger && canInterruptAction(active, challenger)) dispatch = now;
      return dispatch;
    }
    let next = Infinity;
    for (const intent of queue.intents) {
      if (actionNeedsExpiry(queue, intent, now)) return now;
      const start = Math.max(now, busyUntil, intent.earliestStart ?? now, intent.suspension?.retryAt ?? now);
      if (actionEligible(queue, intent, start)) next = Math.min(next, start);
      if (!actionTerminal(intent) && intent.deadline !== undefined) next = Math.min(next, intent.deadline + 1);
    }
    return next;
  }

  private run(task: Readonly<ScheduledTask>): TaskOutcome | void {
    const group = task.payload;
    if (typeof group !== 'number' || !Number.isInteger(group) || group < 0 || group >= BUCKETS) throw new Error('Invalid action cohort');
    const { world } = this.ctx, start = performance.now();
    const ids = [...(this.groups.get(group) ?? [])].sort();
    this.processing.add(group);
    try {
      for (const id of ids) {
        const citizen = world.citizens[id];
        if (!citizen?.alive || !isUrbanResident(world, id)) this.removeInactive(id);
        else if (this.nextAt(citizen) <= world.time) this.dispatch(citizen);
      }
      let next = Infinity;
      for (const id of this.groups.get(group) ?? []) next = Math.min(next, this.nextAt(world.citizens[id]!));
      if (Number.isFinite(next)) return { nextAt: Math.max(world.time + QUEUE_DISPATCH_INTERVAL, next) };
    } finally {
      this.processing.delete(group);
      this.counters.queueMs += performance.now() - start;
    }
  }

  private dispatch(citizen: Citizen): void {
    const { world } = this.ctx, now = world.time, id = citizen.id, original = citizen.actionQueue!;
    const queue = expireActions(original, now);
    if (queue !== original) {
      if (this.commit(id, queue)) this.counters.intentsCancelled += queue.intents.filter((intent, i) => intent.state === 'cancelled' && original.intents[i]?.state !== 'cancelled').length;
      return;
    }
    const active = queue.intents.find(intent => intent.state === 'active');
    const next = selectAction(queue, now);
    if (active) {
      if (isInTransit(world, id) || world.life?.activeActions[id]) return;
      if (next && citizen.activity.until > now && canInterruptAction(active, next)) {
        const cancelled = transitionAction(queue, active.id, { state: 'cancelled' }, now);
        if (this.commit(id, cancelled, [this.activityCommand(id, { kind: 'idle', startedAt: now, until: now })])) this.counters.intentsCancelled++;
      } else if (active.type === 'travel') {
        const journey = world.mobility?.journeys[id];
        if (journey && journey.startedAt === active.startedAt && journey.status === 'arrived') {
          if (this.finish(id, queue, active)) this.counters.tripsCompleted++;
        } else {
          if (this.suspend(citizen, queue, active, 'ROUTE_BLOCKED')) this.counters.tripsCancelled++;
        }
      } else if (citizen.activity.startedAt !== active.startedAt || citizen.activity.kind === 'idle') {
        if (this.commit(id, transitionAction(queue, active.id, { state: 'cancelled' }, now))) this.counters.intentsCancelled++;
      }
      return;
    }
    if (!next || isInTransit(world, id) || world.life?.activeActions[id] || citizen.activity.kind !== 'idle' && citizen.activity.until > now) return;
    if (next.state === 'suspended') this.counters.intentsResumed++;
    const stop = pendingFoodTripStop(world, citizen);
    const checkout = stop && queue.intents.find(intent => intent.type === 'buy-food'
      && intent.targetId === world.mobility?.journeys[id]?.destinationId
      && intent.priorityTier >= next.priorityTier && actionEligible(queue, intent, now));
    this.execute(citizen, queue, checkout || next);
  }

  private execute(citizen: Citizen, queue: ActionQueue, intent: ActionIntent): void {
    const { world } = this.ctx, now = world.time, id = citizen.id, checkStart = performance.now();
    const plannedShift = this.sequence && this.sequence.options.behavioralDepth > 1
      ? intent.type === 'travel' ? queue.intents.find(candidate => candidate.id === intent.parentIntentId) : intent
      : undefined;
    if (deferredShift(plannedShift) && !this.canStartDeferredShift(citizen, plannedShift)) {
      // Check the contract before starting an approach (including one already
      // admitted). The canonical cancellation also expires any planned child.
      if (intent.id !== plannedShift.id) {
        const cancelled = transitionAction(queue, plannedShift.id, { state: 'cancelled' }, now);
        if (this.commit(id, cancelled)) this.counters.intentsCancelled++;
      } else this.fail(id, queue, intent);
      return;
    }
    if (intent.type === 'buy-food' && (!intent.targetId || !new KnowledgeView(world, citizen).knowsMarket(intent.targetId))) {
      this.suspend(citizen, queue, intent, 'TARGET_UNAVAILABLE'); return;
    }
    if (intent.type === 'work' && world.life?.jobs[id]?.workplaceId !== intent.targetId) {
      this.fail(id, queue, intent); return;
    }
    if (intent.type === 'eat' && citizen.needs.hunger < 20) { this.finish(id, queue, intent); return; }
    const mealTarget = intent.type === 'eat' ? mealDestination(world, citizen) : undefined;
    const target = intent.type === 'eat' ? mealTarget ? interactionTarget(world, citizen, { ...intent, targetId: mealTarget }) : undefined
      : interactionTarget(world, citizen, intent);
    this.counters.validationMs += performance.now() - checkStart;
    if (intent.type === 'travel') {
      if (!target) { this.fail(id, queue, intent); return; }
      if (withinInteractionRange(citizen.position, target)) { this.finish(id, queue, intent); return; }
      if (harmfulWeather(world, citizen) && intent.purpose === 'shop') { this.suspend(citizen, queue, intent, 'WEATHER_UNSAFE'); return; }
      const started = performance.now(), journey = planActionApproach(world, citizen, intent, target, undefined, this.routeMemo);
      this.counters.movementMs += performance.now() - started;
      this.counters.routesEvaluated++;
      if (!journey.ok || !journey.journey) {
        this.suspend(citizen, queue, intent, journey.reason === 'Insufficient travel funds' ? 'INSUFFICIENT_FUNDS' : 'ROUTE_BLOCKED'); return;
      }
      const previous = world.mobility?.journeys[id];
      const onward = previous?.foodStop && previous.status === 'arrived' && previous.foodStop.destinationId === intent.targetId
        && (citizen.householdFood?.lastPurchaseAt ?? -1) >= previous.arrivedAt! && now <= previous.foodStop.latestArrivalAt;
      if (!this.startJourney(id, queue, intent, journey)) this.suspend(citizen, queue, intent, 'ROUTE_BLOCKED');
      else if (onward) this.tradeMetrics.consolidatedCompleted++;
      return;
    }
    if (!target && ['buy-food', 'work', 'rest', 'shelter', 'use-object'].includes(intent.type)) {
      this.fail(id, queue, intent); return;
    }
    if (target && !withinInteractionRange(citizen.position, target)) {
      if (intent.type === 'buy-food' && this.budget.plan(citizen, {
        knownMealPriceCents: 0, mealNutrition: 40, ownedNutrition: 0,
      }).disposableCents < 1) {
        this.suspend(citizen, queue, intent, 'INSUFFICIENT_FUNDS', undefined, 1);
        return;
      }
      if (this.consolidate(citizen, queue, intent, target)) return;
      const approach = this.sequence?.approach(citizen, intent, target, now) ?? approachRequest(intent, target);
      const request = requestAction(queue, approach, now, world);
      if (request.outcome === 'full') this.suspend(citizen, queue, intent, 'RESOURCE_RESERVED');
      else if (request.queue !== queue && this.commit(id, request.queue)) {
        this.recordRetention(id, request.retainedResultId);
        this.counters.intentsCreated++;
      }
      return;
    }
    if (intent.type === 'buy-food') { this.buy(citizen, queue, intent); return; }
    if (intent.type === 'store-food') {
      if (!world.simulationConfig?.deliberateActionQueue || intent.targetId !== citizen.homeId || !intent.goodId || !intent.quantity ||
        !this.finish(id, queue, intent, [{ type: 'pantry.store', actorId: id, goodId: intent.goodId, quantity: intent.quantity }])) this.fail(id, queue, intent);
      else this.storedUnits += intent.quantity;
      return;
    }
    if (intent.type === 'use-object') {
      if (!intent.targetId || !intent.affordanceId) { this.fail(id, queue, intent); return; }
      const result = this.objects.use(id, intent.targetId, intent.affordanceId, end => ({ type: 'action.queue', actorId: id,
        queue: transitionAction(queue, intent.id, { state: 'active', endsAt: end }, now) }));
      if (!result.ok) this.suspend(citizen, queue, intent, 'RESOURCE_RESERVED');
      return;
    }
    const socialTarget = intent.type === 'socialize' ? interactionTarget(world, citizen, { ...intent, destination: undefined }) : undefined;
    if (intent.type === 'socialize' && !socialTarget || intent.type === 'eat' && !hasMealHere(world, citizen)) {
      this.fail(id, queue, intent); return;
    }
    const work = deferredShift(plannedShift) && intent.id === plannedShift.id
      && phase12FoodProductionOpportunity(world, citizen, { minuteOfDay: now % 1440, storm: false, isNight: false });
    const activity = routineActivity(world, citizen, work ? { ...intent, expectedDuration: 10 } : intent);
    if (!activity) { this.fail(id, queue, intent); return; }
    const active = transitionAction(queue, intent.id, { state: 'active', endsAt: activity.until }, now);
    this.commit(id, active, [this.activityCommand(id, activity)]);
  }

  private buy(citizen: Citizen, queue: ActionQueue, intent: ActionIntent): void {
    const { world } = this.ctx, started = performance.now(), market = intent.targetId!;
    const previous = world.mobility?.journeys[citizen.id];
    const stop = previous?.destinationId === market ? pendingFoodTripStop(world, citizen) : undefined;
    const onward = stop && foodTripDestination(world, citizen, stop);
    const plan = planFoodPurchase(world, citizen, market, this.budget, { goodId: intent.goodId, quantity: intent.quantity,
      ...(intent.priorityTier === 5 ? { needsMealNow: true } : {}), metrics: this.tradeMetrics,
      ...(world.simulationConfig?.workload === 'phase13' && intent.source === 'pns' ? { revalidateForecast: true } : {}),
      ...(onward ? { onwardFareCents: findMobilityRoute(world, citizen.position, onward.position, 'person')?.feeCents } : {}) });
    this.counters.interactionMs += performance.now() - started;
    if (plan.ok) {
      if (!this.finish(citizen.id, queue, intent, plan.commands)) this.suspend(citizen, queue, intent, 'PRECONDITION_CHANGED');
      return;
    }
    if (plan.reason === 'NO_CAPACITY' || plan.reason === 'NO_PROVISIONING_NEEDED') { this.finish(citizen.id, queue, intent); return; }
    if (stop) this.tradeMetrics.consolidatedAbandoned++;
    const observed = plan.reason === 'ITEM_UNAVAILABLE'
      ? (intent.goodId ? [intent.goodId] : Object.keys(world.life!.markets[market]!.prices).filter(good => (world.life!.goods[good]?.nutrition ?? 0) >= PANTRY_MIN_NUTRITION).slice(0, 4))
        .flatMap(good => observePurchaseFailure(world, citizen.id, market, good)) : [];
    if (this.alternative(citizen, queue, intent, plan.reason, observed)) return;
    const recoverable = intent.priorityTier >= 4 && (plan.reason === 'ITEM_UNAVAILABLE' || plan.reason === 'INSUFFICIENT_FUNDS' || plan.reason === 'SHOP_CLOSED');
    const failure: ActionFailure | undefined = recoverable
      ? { id: `${intent.id}:failure:${intent.attempts + 1}`, actorId: citizen.id, at: world.time,
        action: 'eat', level: intent.priorityTier, priority: intent.priorityTier === 5 ? 'CRITICAL' : 'HIGH',
        perceivedTargetId: market, trueReason: plan.reason, perceivedReason: plan.reason, observableByActor: true }
      : undefined;
    const recovery = failure && this.failurePlanner?.(failure);
    if (recovery) observed.push(...recovery.commands);
    const retryAt = recovery?.retryAt === undefined ? plan.retryAt : Math.max(plan.retryAt ?? 0, recovery.retryAt);
    if (this.suspend(citizen, queue, intent, plan.reason, retryAt, plan.requiredCents, observed) && failure) {
      if (recovery) recovery.onCommitted?.();
      else this.failureObserver?.(failure);
    }
  }

  private startJourney(id: string, queue: ActionQueue, intent: ActionIntent, plan: JourneyPlan): boolean {
    if (!plan.ok || !plan.journey) return false;
    const active = transitionAction(queue, intent.id, { state: 'active', endsAt: plan.journey.eta }, this.ctx.world.time);
    if (active === queue) return false;
    this.counters.tripsPlanned++;
    if (!this.commit(id, active, plan.commands)) return false;
    this.counters.tripsAccepted++;
    return true;
  }

  private consolidate(citizen: Citizen, queue: ActionQueue, selected: ActionIntent, target: NonNullable<ReturnType<typeof interactionTarget>>): boolean {
    const { world } = this.ctx, now = world.time;
    if (citizen.needs.hunger >= 90 || harmfulWeather(world, citizen)) return false;
    if (selected.type !== 'buy-food' && selected.type !== 'work' && selected.type !== 'rest') return false;
    const buy = selected.type === 'buy-food' ? selected : queue.intents.find(intent => intent.type === 'buy-food'
      && intent.priorityTier === selected.priorityTier && actionEligible(queue, intent, now));
    const commitment = selected.type !== 'buy-food' ? selected : queue.intents.find(intent => (intent.type === 'work' || intent.type === 'rest')
      && intent.priorityTier === selected.priorityTier && actionEligible(queue, intent, now));
    if (!buy?.targetId || !commitment?.targetId || buy.attempts || commitment.attempts) return false;
    if (this.sequence && this.sequence.options.behavioralDepth > 1
      && deferredShift(commitment) && !this.canStartDeferredShift(citizen, commitment)) return false;
    const view = new KnowledgeView(world, citizen);
    if (!view.knowsMarket(buy.targetId) || view.observedFoodAvailable(buy.targetId, buy.goodId) === false) return false;
    if (this.budget.plan(citizen, { knownMealPriceCents: 0, mealNutrition: 40, ownedNutrition: 0 }).disposableCents < 1) return false;
    const started = performance.now();
    const detour = planFoodTripStop(world, citizen, { buildingId: commitment.targetId,
      purpose: commitment.type === 'work' ? 'work' : 'home', latestArrivalAt: commitment.deadline }, buy.targetId);
    this.tradeMetrics.tripCalls++;
    this.tradeMetrics.tripMs += performance.now() - started;
    this.counters.routesEvaluated++;
    if (!detour) return false;
    const final = foodTripDestination(world, citizen, detour.stop)!;
    const onward = findMobilityRoute(world, detour.firstLeg.journey.destination, final.position, 'person');
    // The queue settles the first leg and checks out before dispatching the next leg.
    if (!onward || detour.firstLeg.journey.eta + 3 + onward.durationMinutes > detour.stop.latestArrivalAt) return false;
    // On arrival, the travel intent settles in one dispatch; work starts in the next.
    if (commitment.type === 'work' && commitment.deadline !== undefined
      && detour.firstLeg.journey.eta + 3 + onward.durationMinutes + QUEUE_DISPATCH_INTERVAL > commitment.deadline) return false;
    const shop = selected.type === 'buy-food' ? target : interactionTarget(world, citizen, buy);
    if (!shop) return false;
    const approach = this.sequence?.approach(citizen, buy, shop, now) ?? approachRequest(buy, shop);
    const child = requestAction(queue, approach, now, world);
    if (child.outcome !== 'created' || !child.intent || !this.startJourney(citizen.id, child.queue, child.intent, detour.firstLeg)) return false;
    this.recordRetention(citizen.id, child.retainedResultId);
    this.counters.intentsCreated++;
    this.tradeMetrics.consolidatedStarted++;
    this.tradeMetrics.detourMetres += detour.extraMeters;
    this.tradeMetrics.detourMinutes += detour.extraMinutes;
    return true;
  }

  private canStartDeferredShift(citizen: Citizen, intent: ActionIntent): boolean {
    const { world } = this.ctx;
    if (harmfulWeather(world, citizen)) return false;
    const inputs = scheduledActionInputs(world, citizen, 1);
    const window = inputs && currentScheduledAction(planScheduledActions(inputs), world.time);
    return !!window && window.targetId === intent.targetId
      && window.earliestStart === intent.earliestStart && window.deadline === intent.deadline;
  }

  private alternative(citizen: Citizen, queue: ActionQueue, intent: ActionIntent, reason: ActionSuspensionReason, observations: WorldCommand[]): boolean {
    if (intent.attempts > 2 || (reason !== 'ITEM_UNAVAILABLE' && reason !== 'SHOP_CLOSED')) return false;
    const { world } = this.ctx, view = new KnowledgeView(world, citizen);
    const known = view.knownFoodMarkets();
    this.counters.optionsEvaluated += known.length;
    const alternate = known.find(market => market.id !== intent.targetId && !queue.intents.some(prior =>
      prior.type === 'buy-food' && prior.targetId === market.id && (prior.state === 'superseded' || !actionTerminal(prior)))
      && view.restockEvidence(market.id, intent.goodId, intent.createdAt - 1));
    if (!alternate) return false;
    const superseded = transitionAction(queue, intent.id, { state: 'superseded', attempted: true }, world.time);
    const request = requestAction(superseded, { actorId: citizen.id, type: intent.type, source: intent.source, priorityTier: intent.priorityTier,
      utilityScore: intent.utilityScore, targetId: alternate.id, goodId: intent.goodId, quantity: intent.quantity, deadline: intent.deadline }, world.time, world);
    if (!request.intent || !this.commit(citizen.id, request.queue, observations)) return false;
    this.recordRetention(citizen.id, request.retainedResultId);
    this.counters.intentsSuperseded++; this.counters.intentsCreated++; this.counters.partialReplans++; this.counters.replans++;
    return true;
  }

  private suspend(citizen: Citizen, queue: ActionQueue, intent: ActionIntent, reason: ActionSuspensionReason, retryAt?: number, requiredCents?: number, observations: WorldCommand[] = []): boolean {
    const { world } = this.ctx, now = world.time, target = intent.targetId;
    const dependencies: ActionDependency[] = reason === 'INSUFFICIENT_FUNDS' ? [{ kind: 'funds', targetId: citizen.id }]
      : target && reason === 'ITEM_UNAVAILABLE' ? [{ kind: 'market-stock', targetId: target, ...(intent.goodId ? { goodId: intent.goodId } : {}) }]
      : target && reason === 'SHOP_CLOSED' ? [{ kind: 'market-open', targetId: target }] : [];
    const backoff = Math.min(360, (reason === 'INSUFFICIENT_FUNDS' ? 180 : 30) * 2 ** Math.min(4, intent.attempts));
    const suspended = transitionAction(queue, intent.id, { state: 'suspended', attempted: true,
      suspension: { reason, retryAt: Math.max(now + 1, retryAt ?? now + backoff), evidenceAfter: now,
        ...(requiredCents === undefined ? {} : { requiredCents }), ...(dependencies.length ? { dependencies } : {}) } }, now);
    if (suspended === queue || !this.commit(citizen.id, suspended, observations)) return false;
    this.counters.intentsSuspended++;
    return true;
  }

  private checkEvidence(id: string, market?: string, social = false): void {
    if (!this.actorMarkets.has(id)) return;
    const { world } = this.ctx, citizen = world.citizens[id];
    if (!citizen?.actionQueue || !citizen.alive || !isUrbanResident(world, id)) return;
    const view = new KnowledgeView(world, citizen);
    let queue = citizen.actionQueue;
    for (const intent of citizen.actionQueue.intents) for (const dependency of intent.suspension?.dependencies ?? []) {
      if (dependency.kind !== 'market-stock' && dependency.kind !== 'market-open' || market && dependency.targetId !== market) continue;
      // To count a local refill as evidence, the FEFO head must survive at
      // least an immediate checkout and meal. Travel or delayed execution
      // still requires revalidation, and distant reports stay beliefs.
      const checkoutMinutes = dependency.kind === 'market-stock' && world.simulationConfig?.workload === 'phase13' ? CHECKOUT_MINUTES : 0;
      if ((intent.deadline ?? Infinity) >= world.time
        && view.restockEvidence(dependency.targetId, dependency.goodId, intent.suspension!.evidenceAfter ?? intent.createdAt - 1, checkoutMinutes)) {
        queue = transitionAction(queue, intent.id, { state: 'planned' }, world.time);
      }
    }
    if (queue !== citizen.actionQueue) this.applyWake(id, queue, citizen.actionQueue);
    else if (social) this.counters.irrelevantEventsIgnored++;
  }

  private checkFunds(id: string): void {
    const { world } = this.ctx, citizen = world.citizens[id], queue = citizen?.actionQueue;
    if (!citizen || !queue) return;
    const affected = queue.intents.filter(intent => intent.suspension?.reason === 'INSUFFICIENT_FUNDS'
      && intent.suspension.requiredCents !== undefined && (intent.deadline ?? Infinity) >= world.time);
    if (!affected.length) return;
    const cash = world.accounts[citizen.accountId]?.balanceCents ?? 0;
    if (cash < Math.min(...affected.map(intent => intent.suspension!.requiredCents!))) return;
    const disposable = this.budget.plan(citizen, { knownMealPriceCents: 0, mealNutrition: 40, ownedNutrition: 0 }).disposableCents;
    let next = queue;
    for (const intent of affected) {
      if (Math.min(cash, disposable) >= intent.suspension!.requiredCents!) next = transitionAction(next, intent.id, { state: 'planned' }, world.time);
    }
    if (next !== queue) this.applyWake(id, next, queue);
  }

  private applyWake(id: string, queue: ActionQueue, previous: ActionQueue): void {
    if (!this.commit(id, queue)) return;
    this.counters.dependencyWakeups++;
    this.counters.intentsResumed += queue.intents.filter((intent, index) => intent.state === 'planned' && previous.intents[index]?.state === 'suspended').length;
  }

  private removeInactive(id: string): void {
    const { world } = this.ctx, citizen = world.citizens[id];
    if (!citizen?.actionQueue || citizen.alive && isUrbanResident(world, id)) return;
    this.counters.intentsCancelled += citizen.actionQueue.intents.filter(intent => !actionTerminal(intent)).length;
    this.commit(id, null);
    this.sync(id);
  }

  private activityCommand(actorId: string, activity: Citizen['activity']): WorldCommand {
    return { type: 'citizen.update', citizenId: actorId, patch: { activity, nextDecisionAt: activity.until } };
  }

  settleRoutine(citizen: Citizen, succeeded: boolean): WorldCommand | undefined {
    const queue = citizen.actionQueue, active = queue?.intents.find(intent => intent.state === 'active');
    if (!queue || !active || !(active.type in activityForIntent) || active.startedAt !== citizen.activity.startedAt
      || activityForIntent[active.type as keyof typeof activityForIntent] !== citizen.activity.kind) return undefined;
    const finished = transitionAction(queue, active.id, { state: succeeded ? 'completed' : 'failed' }, this.ctx.world.time);
    if (succeeded) this.counters.intentsCompleted++;
    else this.counters.intentsFailed++;
    return { type: 'action.queue', actorId: citizen.id, queue: finished };
  }

  private finish(id: string, queue: ActionQueue, intent: ActionIntent, commands: WorldCommand[] = []): boolean {
    if (!this.commit(id, transitionAction(queue, intent.id, { state: 'completed', attempted: intent.state !== 'active' }, this.ctx.world.time), commands)) return false;
    this.counters.intentsCompleted++;
    return true;
  }

  private fail(id: string, queue: ActionQueue, intent: ActionIntent): void {
    if (this.commit(id, transitionAction(queue, intent.id, { state: 'failed', attempted: true }, this.ctx.world.time))) this.counters.intentsFailed++;
  }

  private commit(actorId: string, queue: ActionQueue | null, commands: WorldCommand[] = []): boolean {
    const { world, resolver } = this.ctx;
    return !resolver.resolve([{ id: `actions:${actorId}:${world.time}:${world.revision}`, source: 'action-foundation', priority: 25,
      commands: [...commands, { type: 'action.queue', actorId, queue }] }]).rejected.length;
  }
}
