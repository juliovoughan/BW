import {
  actionTerminal, FOOD_STOP_SERVICE_MINUTES, isInTransit, isPredictiveFoodWorkload, isRecoveryActionLevel, isUrbanResident, mayRetryRecoveryAction, planRecovery, reactivateRecovery, recordRecoveryFailure,
  type ActionFailure, type RecoveryActionKind, type RecoveryActor, type RecoveryContext, type RecoveryResult, type RecoveryStats,
  type ScheduledTask, type TaskOutcome, type WorldCommand,
} from '@blackwater/core';
import type { EngineContext } from '../context';
import { deferredFoodPurchase, makeFoodPurchaseRetry } from '../food/retry';
import { createRecoveryContext } from './context';
import { executeRecoveryRoute, type RecoveryActionServices } from './actions';
import { RecoveryDiagnostics } from './diagnostics';

const KIND = 'recovery.cohort';
const BUCKETS = 32;
const bucket = (id: string): number => { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return h % BUCKETS; };
const active = (actor: RecoveryActor): boolean => !actor.subgoals.length || actor.subgoals.some(goal => goal.status !== 'completed' && goal.status !== 'abandoned');
const foodSupplyFailure = (failure: RecoveryActor['objective']): boolean => failure?.action === 'eat'
  && (failure.reason === 'ITEM_UNAVAILABLE' || failure.reason === 'SHOP_CLOSED' || failure.reason === 'TARGET_UNAVAILABLE');

/** Recovery follows actual failure. Utility AI and all physical services remain
 * authoritative. Derived cohorts/profile data can be rebuilt without RNG. */
export class AdaptiveRecoveryEngine {
  private readonly cohorts = new Map<number, Set<string>>();
  private readonly subscriptions: (() => void)[] = [];
  private readonly processing = new Set<string>();
  private installed = false;
  private decisionMs = 0;
  private maxDecisionMs = 0;
  private executions = 0;
  private readonly unpaid = new Map<string, number>();
  private diagnostics?: RecoveryDiagnostics;
  constructor(private readonly ctx: EngineContext, private readonly services: RecoveryActionServices) {}
  get enabled(): boolean { return this.ctx.world.recovery?.settings.enabled ?? false; }
  actor(id: string): RecoveryActor | undefined {
    const actor = this.ctx.world.recovery?.actors[id]; return actor ? structuredClone(actor) : undefined;
  }
  metrics() {
    const state = this.ctx.world.recovery;
    return { enabled: this.enabled, actors: Object.keys(state?.actors ?? {}).length, ...(state?.stats ?? {}),
      decisionMs: this.decisionMs, maxDecisionMs: this.maxDecisionMs, executions: this.executions,
      scheduledCohorts: [...this.cohorts.keys()].filter(key => this.ctx.scheduler.getTask(this.taskId(key))).length };
  }
  /** Profile only the observed run. CPU is optional and injected by a headless caller. */
  observeDiagnostics(cpuClockMs?: () => number) {
    if (this.diagnostics) throw new Error('ARP diagnostics are already attached');
    const diagnostics = new RecoveryDiagnostics(cpuClockMs);
    this.diagnostics = diagnostics;
    return { snapshot: () => diagnostics.snapshot(), close: () => { if (this.diagnostics === diagnostics) this.diagnostics = undefined; } };
  }
  /** Diagnostics may read committed transaction commands, never proposals or cache decisions. */
  observeAccepted(commands: readonly WorldCommand[]): void { this.diagnostics?.observeAccepted(commands); }
  private context(id: string, failure?: ActionFailure, actor = this.ctx.world.recovery?.actors[id]): RecoveryContext | undefined {
    const { world } = this.ctx, citizen = world.citizens[id];
    const foodCash = citizen && this.services.householdBudget && (failure?.action ?? actor?.objective?.action ?? actor?.failures.at(-1)?.action) === 'eat'
      ? this.services.householdBudget.plan(citizen, { knownMealPriceCents: 0, mealNutrition: 40, ownedNutrition: 0 }).disposableCents : undefined;
    return createRecoveryContext(world, id, failure, {
      rememberedOptions: actor?.subgoals.flatMap(goal => goal.route ? [goal.route] : []),
      maxOptions: this.ctx.world.recovery?.settings.maxOptions,
      ...(foodCash !== undefined ? { foodCashCents: foodCash } : {}),
    });
  }
  /** Commands let a failed routine and its recovery memory commit atomically. */
  failureCommands(failure: ActionFailure, previous?: RecoveryActor): WorldCommand[] {
    return this.prepareFailure(failure, previous).commands;
  }
  /** Quote a perceived failure before committing the physical suspension.
   * The retry is the clock of the newly recorded observation, not a separate
   * planner prediction. Both commands must commit in the caller's proposal. */
  prepareFailure(failure: ActionFailure, previous?: RecoveryActor): { commands: WorldCommand[]; retryAt?: number; onCommitted?: () => void } {
    if (!this.enabled || !isRecoveryActionLevel(failure.level)) return { commands: [] };
    const state = this.ctx.world.recovery!, context = this.context(failure.actorId, failure);
    if (!context) return { commands: [] };
    const result = recordRecoveryFailure(previous ?? state.actors[failure.actorId], failure, context, state.settings);
    if (!result?.changed) return { commands: [] };
    const observation = result.actor.failures.at(-1);
    const commands = this.commands(result), diagnostics = this.diagnostics;
    const quote = { commands, ...(observation?.id === failure.id ? { retryAt: observation.retryAt } : {}) };
    if (!diagnostics) return quote;
    let observed = false;
    return { ...quote, onCommitted: () => {
      if (!observed && this.diagnostics === diagnostics) { observed = true; diagnostics.observeAccepted(commands); }
    } };
  }
  recordFailure(failure: ActionFailure): boolean {
    const commands = this.failureCommands(failure); if (!commands.length) return false;
    this.commit(commands); return true;
  }
  /** Only a real consumed meal can finish food recovery. */
  mealCompletedCommands(id: string): WorldCommand[] { return this.actionCompletedCommands(id, 'eat'); }
  actionCompletedCommands(id: string, action: RecoveryActionKind): WorldCommand[] {
    const actor = this.ctx.world.recovery?.actors[id];
    if (!this.enabled || !actor || !active(actor) || (actor.objective ?? actor.failures.at(-1))?.action !== action) return [];
    const next = structuredClone(actor), now = this.ctx.world.time;
    for (const goal of next.subgoals) { goal.status = goal.purpose === 'income' && !this.ctx.world.life?.jobs[id] ? 'abandoned' : 'completed'; goal.updatedAt = now; goal.reason = `The real ${action} action succeeded; its recovery objective is resolved.`; }
    next.updatedAt = now; next.nextAt = now;
    // A failure recorded before its first planning task has no subgoals yet.
    if (!next.subgoals.length) next.subgoals.push({ id: `${next.failures.at(-1)!.id}:resolved`, horizon: 'immediate', purpose: action === 'eat' ? 'food' : action === 'income' ? 'income' : action === 'travel' ? 'travel' : action === 'rest' ? 'rest' : 'safety', status: 'completed', reason: `The real ${action} action succeeded.`, createdAt: now, updatedAt: now, retryAt: now });
    return [{ type: 'recovery.actor', actor: next }, { type: 'recovery.stats', key: 'completed', delta: 1 }];
  }
  mayAttemptMeal(id: string, staged?: RecoveryActor): boolean {
    const actor = staged ?? this.ctx.world.recovery?.actors[id];
    if (!this.enabled || !actor || !active(actor)) return true;
    const context = this.context(id, undefined, actor); return !context || mayRetryRecoveryAction(actor, context, 'eat');
  }
  mayAttemptTravel(id: string, targetId?: string): boolean {
    const actor = this.ctx.world.recovery?.actors[id];
    if (!this.enabled || !actor || !active(actor)) return true;
    const context = this.context(id); return !context || mayRetryRecoveryAction(actor, context, 'travel', targetId);
  }
  install(): void {
    if (this.installed || !this.ctx.world.recovery) return;
    this.installed = true;
    const { world, scheduler, bus } = this.ctx;
    scheduler.register(KIND, task => this.enabled ? this.run(task) : undefined);
    if (!this.enabled) return;
    for (const id of Object.keys(world.life?.jobs ?? {})) this.unpaid.set(id, this.unpaidAmount(id));
    for (const id of Object.keys(world.recovery!.actors).sort()) this.join(id);
    // Loading is not a new wake-up: an interrupted round may legitimately
    // retain a task due exactly now. Preserve its timestamp and queue sequence.
    for (const key of this.cohorts.keys()) if (!scheduler.hasTask(this.taskId(key))) this.schedule(key);
    this.subscriptions.push(bus.on('world.changed', event => {
      if (event.commands.includes('recovery.actor')) {
        for (const id of event.actorIds ?? []) if (world.recovery!.actors[id]) { this.join(id); this.schedule(bucket(id)); }
      }
      if (event.source === 'recovery') return;
      if (this.services.actionRequests && event.source === 'action-foundation' && event.commands.includes('action.queue')) {
        for (const id of event.actorIds ?? []) this.wakeAfterPurchase(id);
      }
      if (event.commands.includes('economic.payroll')) for (const id of event.actorIds ?? []) this.observePayroll(id);
      if (!event.commands.some(command => ['money.transfer', 'goods.adjust', 'pantry.store', 'economic.purchase', 'economic.payroll', 'economic.tick', 'job.assign', 'social.encounter', 'social.fact', 'social.discover-job', 'social.advice', 'action.finish', 'demography.arrive'].includes(command))) return;
      for (const id of event.actorIds ?? []) this.wake(id);
      if (event.commands.includes('demography.arrive')) {
        // An outbound trip can leave a cohort without any runnable members.
        // On return, rearm the existing recovery even if its evidence did not
        // change, so restoring a save does not introduce a new wake-up.
        const returnedBuckets = new Set<number>();
        for (const id of event.actorIds ?? []) {
          const actor = world.recovery!.actors[id];
          if (!actor || !active(actor) || !this.runnable(id) || world.demography?.residency[id]?.lastMoveAt !== world.time) continue;
          returnedBuckets.add(bucket(id));
        }
        for (const key of returnedBuckets) this.schedule(key);
      }
    }));
    this.subscriptions.push(bus.on('entity.moved', event => {
      const actor = world.recovery!.actors[event.actorId], objective = actor?.objective ?? actor?.failures.at(-1);
      const destination = objective?.targetId ? world.buildings[objective.targetId]?.position : undefined;
      if (objective?.action === 'travel' && destination && event.to.regionId === destination.regionId && Math.hypot(event.to.x - destination.x, event.to.y - destination.y) <= 80) {
        const commands = this.actionCompletedCommands(event.actorId, 'travel'); if (commands.length) this.commit(commands);
      } else this.wake(event.actorId);
    }));
    this.subscriptions.push(bus.on('weather.changed', event => {
      for (const [id, actor] of Object.entries(world.recovery!.actors)) if (world.citizens[id]?.position.regionId === event.regionId && actor.failures.at(-1)?.blocker === 'safety') this.wake(id);
    }));
    this.subscriptions.push(bus.on('citizen.died', event => this.schedule(bucket(event.citizenId))));
  }
  dispose(): void { for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe(); this.installed = false; this.diagnostics = undefined; }
  private unpaidAmount(id: string): number {
    const { world } = this.ctx, contract = world.life?.jobs[id];
    return contract ? world.economics?.businesses[contract.workplaceId]?.wageArrears[id] ?? 0 : 0;
  }
  private observePayroll(id: string): void {
    if (!this.runnable(id)) return;
    const { world } = this.ctx, before = this.unpaid.get(id) ?? 0, after = this.unpaidAmount(id);
    this.unpaid.set(id, after);
    const actor = world.recovery!.actors[id];
    if (after > before && (before === 0 || !actor || !active(actor))) {
      this.recordFailure({ id: `${id}:unpaid:${world.time}:${after}`, actorId: id, at: world.time, action: 'income', level: 4, priority: 'HIGH',
        trueReason: 'PAYMENT_UNPAID', perceivedReason: 'PAYMENT_UNPAID', observableByActor: true,
        ...(world.life?.jobs[id] ? { perceivedTargetId: world.life.jobs[id]!.workplaceId } : {}),
        ...(actor && active(actor) ? { sourceGoalId: actor.objective?.id ?? actor.failures.at(-1)!.id } : {}),
      });
    } else if (before > 0 && after === 0) {
      const commands = this.actionCompletedCommands(id, 'income'); if (commands.length) this.commit(commands);
    }
  }
  private commands(result: RecoveryResult): WorldCommand[] {
    return [{ type: 'recovery.actor', actor: result.actor }, ...Object.entries(result.stats).filter(([, value]) => value).map(([key, delta]) => ({ type: 'recovery.stats' as const, key: key as keyof RecoveryStats, delta: delta! }))];
  }
  private commit(commands: WorldCommand[]): void {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `recovery:${world.time}:${world.revision}`, source: 'recovery', priority: 65, commands }]);
    if (result.rejected.length) throw new Error(`Recovery transaction rejected: ${result.rejected[0]!.reason}`);
    this.observeAccepted(commands);
  }
  private join(id: string): void { const key = bucket(id), ids = this.cohorts.get(key) ?? new Set<string>(); ids.add(id); this.cohorts.set(key, ids); }
  private taskId(key: number): string { return `recovery:${String(key).padStart(2, '0')}`; }
  private runnable(id: string): boolean { const { world } = this.ctx; return !!world.citizens[id]?.alive && isUrbanResident(world, id); }
  private next(key: number): number | undefined {
    let at = Infinity;
    for (const id of this.cohorts.get(key) ?? []) { const actor = this.ctx.world.recovery!.actors[id]; if (actor && this.runnable(id) && active(actor)) at = Math.min(at, actor.nextAt); }
    return Number.isFinite(at) ? at : undefined;
  }
  private schedule(key: number): void {
    if (!this.installed) return;
    const { scheduler, world } = this.ctx, id = this.taskId(key), next = this.next(key), task = scheduler.getTask(id);
    if (next === undefined) { if (task) scheduler.cancel(id); return; }
    const dueAt = Math.max(world.time + 1, next);
    if (task) { if (task.dueAt !== dueAt) scheduler.reschedule(id, dueAt); }
    else scheduler.schedule({ id, kind: KIND, dueAt, priority: 65, payload: key, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: this.cohorts.get(key)?.size ?? 1 });
  }
  private wake(id: string): void {
    const state = this.ctx.world.recovery!, actor = state.actors[id];
    if (!actor || !this.runnable(id) || !active(actor) || this.processing.has(id)) return;
    // Supply wakeups use evidence scoped to a particular pending action. The
    // legacy fingerprint includes unrelated social information.
    if (this.services.actionRequests && (foodSupplyFailure(actor.objective) || foodSupplyFailure(actor.failures.at(-1)))) return;
    const context = this.context(id); if (!context) return;
    const result = reactivateRecovery(actor, context, state.settings);
    if (result.changed) { this.commit(this.commands(result)); this.schedule(bucket(id)); }
  }
  private wakeAfterPurchase(id: string): void {
    const { world } = this.ctx, actor = world.recovery!.actors[id], citizen = world.citizens[id];
    const purchaseConfirmed = world.simulationConfig?.workload === 'phase13'
      ? citizen?.householdFood?.lastPurchaseAt === world.time
      : citizen?.actionQueue?.intents.some(intent => intent.type === 'buy-food' && intent.state === 'completed' && intent.finishedAt === world.time);
    if (!actor || !this.runnable(id) || !active(actor) || this.processing.has(id) || actor.nextAt <= world.time
      || (actor.objective ?? actor.failures.at(-1))?.action !== 'eat'
      || !purchaseConfirmed) return;
    this.commit([{ type: 'recovery.actor', actor: { ...actor, nextAt: world.time, updatedAt: world.time } }]);
  }
  private run(task: Readonly<ScheduledTask>): TaskOutcome | void {
    if (typeof task.payload !== 'number' || !Number.isInteger(task.payload) || task.payload < 0 || task.payload >= BUCKETS) throw new Error('Invalid recovery cohort');
    const { world } = this.ctx;
    for (const id of [...(this.cohorts.get(task.payload) ?? [])].sort()) {
      const actor = world.recovery!.actors[id]; if (!actor || actor.nextAt > world.time || !this.runnable(id) || !active(actor)) continue;
      this.processing.add(id); const start = performance.now();
      const diagnostics = this.diagnostics, cpuStart = diagnostics?.cpuClockMs?.();
      const reason = diagnostics ? (actor.objective ?? actor.failures.at(-1))?.reason : undefined;
      try { this.update(id); } finally {
        const elapsed = performance.now() - start; this.decisionMs += elapsed; this.maxDecisionMs = Math.max(this.maxDecisionMs, elapsed); this.processing.delete(id);
        const cpuEnd = diagnostics?.cpuClockMs?.();
        if (diagnostics && reason) diagnostics.observeDecision(reason, elapsed, cpuEnd === undefined || cpuStart === undefined ? undefined : cpuEnd - cpuStart);
      }
    }
    const next = this.next(task.payload); if (next !== undefined) return { nextAt: Math.max(world.time + 1, next) };
  }
  private update(id: string): void {
    const { world } = this.ctx, citizen = world.citizens[id]!, original = world.recovery!.actors[id]!, now = world.time;
    // In Phase10 the population task owns the pending outcome of a routine.
    // Recovery has higher scheduler priority, so replacing an activity right
    // on its completion minute can drop the meal, wage or other effect.
    const completionDue = isPredictiveFoodWorkload(world.simulationConfig?.workload) && citizen.activity.until === now;
    const routinePending = citizen.activity.kind !== 'idle' && (citizen.activity.until > now || completionDue);
    const journey = world.mobility?.journeys[id];
    const shopping = journey?.foodStop && journey.status === 'arrived' && journey.arrivedAt !== undefined && now <= journey.arrivedAt + FOOD_STOP_SERVICE_MINUTES;
    const ongoing = world.life?.activeActions[id]?.endsAt
      ?? (isInTransit(world, id) ? journey!.eta : routinePending ? citizen.activity.until : shopping ? journey!.arrivedAt! + FOOD_STOP_SERVICE_MINUTES : undefined);
    if (ongoing !== undefined) {
      this.commit([{ type: 'recovery.actor', actor: { ...original, updatedAt: now, nextAt: Math.max(now + 1, ongoing + 1) } }]); return;
    }
    const context = this.context(id); if (!context) return;
    const pendingPurchase = this.services.actionRequests ? undefined : deferredFoodPurchase(world, citizen, undefined, original);
    const sharedPurchase = this.services.actionRequests && citizen.actionQueue?.intents.some(intent => intent.type === 'buy-food' && !actionTerminal(intent));
    // The routine owns this deferred market visit even once it becomes
    // eligible. ARP can still eat owned food or use a different known seller.
    const eligibleContext = pendingPurchase || sharedPurchase ? { ...context, options: context.options.filter(option =>
      option.kind !== 'buy-known' || !sharedPurchase && option.targetId !== pendingPurchase?.marketId) } : context;
    const plan = planRecovery(original, eligibleContext, world.recovery!.settings);
    if (!plan.changed) return;
    const selected = plan.actor.subgoals.find(goal => goal.status === 'ready' && goal.route) ?? plan.actor.subgoals.find(goal => goal.status === 'waiting' && goal.purpose === 'income' && goal.route) ?? plan.actor.subgoals.find(goal => goal.status === 'waiting' && goal.route);
    if (selected?.route) {
      const route = selected.route;
      const execution = executeRecoveryRoute(this.ctx, id, route, this.services); this.executions++;
      plan.actor.nextAt = Math.max(now + 1, execution.nextAt);
      selected.retryAt = plan.actor.nextAt; selected.updatedAt = now; selected.reason = execution.reason ?? selected.reason;
      if (execution.state === 'completed') selected.status = 'completed';
      if (execution.state === 'started') selected.status = 'waiting';
      if (!execution.ok) {
        selected.status = 'blocked';
        const failure: ActionFailure = { id: `${id}:recovery:${route.id}:${now}`, actorId: id, at: now,
          action: execution.failedAction ?? (selected.purpose === 'food' ? 'eat' : selected.purpose === 'income' ? 'income' : 'travel'),
          level: execution.failedLevel ?? (selected.purpose === 'food' ? 5 : 4), priority: selected.purpose === 'food' && citizen.needs.hunger >= 90 ? 'CRITICAL' : 'HIGH',
          sourceGoalId: selected.id,
          trueReason: execution.failureReason ?? 'UNKNOWN_FAILURE', perceivedReason: execution.failureReason ?? 'UNKNOWN_FAILURE', observableByActor: true,
          ...(route.targetId ? { perceivedTargetId: route.targetId } : {}),
        };
        // A buy route reports a stock or closing-hours failure only after
        // reaching the counter. Travel failures retain their own handling.
        if (!this.services.actionRequests && route.kind === 'buy-known' && failure.action === 'eat' && (!pendingPurchase || pendingPurchase.marketId === route.targetId)) {
          const retry = makeFoodPurchaseRetry(world, failure, pendingPurchase);
          if (retry) execution.commands.push({ type: 'citizen.update', citizenId: id, patch: { foodPurchaseRetry: retry } });
        }
        const failed = recordRecoveryFailure(plan.actor, failure, this.context(id, failure, plan.actor)!, world.recovery!.settings);
        if (failed?.changed) {
          plan.actor = failed.actor;
          for (const [key, value] of Object.entries(failed.stats)) plan.stats[key as keyof RecoveryStats] = (plan.stats[key as keyof RecoveryStats] ?? 0) + value!;
          // Reconsider bounded alternatives; the denied target keeps its backoff.
          plan.actor.nextAt = now + 1;
        }
      } else if (citizen.foodPurchaseRetry && route.kind === 'buy-known' && execution.commands.some(command =>
        command.type === 'economic.purchase' || command.type === 'food.transfer' && command.toId === id && command.fromId === route.targetId)) {
        execution.commands.push({ type: 'citizen.update', citizenId: id, patch: { foodPurchaseRetry: null } });
      }
      this.commit([...execution.commands, ...this.commands(plan)]);
    } else this.commit(this.commands(plan));
  }
}
