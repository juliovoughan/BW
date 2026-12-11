import { actionLevel, changesUrbanMembership, freshFoodQuantity, isUrbanResident, getEffectivePersonality, pantryInventoryId, validateActorAutonomy, type ActorAutonomy, type AutonomyCommand, type LifeResult, type PersonalGoal, type PersonalGoalKind, type ScheduledTask, type TaskOutcome, type WorldCommand } from '@blackwater/core';
import type { EngineContext } from '../context';
import { AutonomyActions, type AutonomyServices } from './actions';
import { bucketFor, emptyActorAutonomy, personalGoal, type GoalOptions } from './goals';

const KIND = 'autonomy.cohort';
const BUCKETS = 32;
const activeGoals = (actor: ActorAutonomy) => Object.values(actor.goals).filter(goal => goal.status === 'active');
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Shared utility/short-plan engine. Only citizens with live ambitions participate in its cohorts. */
export class AutonomyEngine {
  private readonly cohorts = new Map<number, Set<string>>();
  private readonly actionExecutor: AutonomyActions;
  private readonly subscriptions: (() => void)[] = [];
  private readonly processing = new Set<string>();
  private readonly decisionTimes = new Map<string, number>();
  private installed = false;
  constructor(private readonly ctx: EngineContext, private readonly services: AutonomyServices) {
    this.actionExecutor = new AutonomyActions(ctx, services);
    for (const id of Object.keys(ctx.world.autonomy?.actors ?? {}).sort(lexical)) this.join(id);
  }
  install(): void {
    if (this.installed || !this.ctx.world.autonomy) return;
    this.installed = true;
    const { scheduler, bus, world } = this.ctx;
    scheduler.register(KIND, task => this.run(task));
    for (const bucket of this.cohorts.keys()) this.schedule(bucket);
    this.subscriptions.push(bus.on('entity.moved', event => { this.actionExecutor.moved(event.actorId); }));
    this.subscriptions.push(bus.on('citizen.died', event => {
      this.actionExecutor.moved(event.citizenId);
      const current = world.autonomy?.actors[event.citizenId]; if (!current || !activeGoals(current).length) return;
      const actor = structuredClone(current);
      for (const goal of activeGoals(actor)) { goal.status = 'suspended'; goal.suspendedAt = world.time; goal.updatedAt = world.time; goal.reason = 'The citizen died; the objective remains archived and inactive.'; }
      delete actor.activeGoalId; actor.events++;
      this.commit(actor, []); this.schedule(bucketFor(actor.actorId));
    }));
    this.subscriptions.push(bus.on('world.changed', event => {
      if (world.economics && event.commands.includes('economic.open')) this.actionExecutor.refreshWorkplaces();
      if (event.commands.some(changesUrbanMembership)) for (const id of event.actorIds ?? []) {
        this.actionExecutor.moved(id);
        if(world.autonomy?.actors[id])this.join(id);
        if (isUrbanResident(world, id)) this.wake(id);
        this.schedule(bucketFor(id));
      }
      if (this.services.actionRequests && event.source === 'action-foundation' && event.commands.includes('action.queue')) {
        for (const id of event.actorIds ?? []) this.wakeAfterIntent(id);
      }
      if (event.source === 'autonomy' || !event.commands.some(command => ['job.assign', 'action.finish', 'development.actor', 'social.actor'].includes(command))) return;
      // Phase04 adds affected identities to events. Missing metadata never means global omniscience.
      const ids = (event as typeof event & { actorIds?: string[] }).actorIds ?? [];
      for (const id of ids) this.wake(id);
    }));
    this.subscriptions.push(bus.on('weather.changed', event => {
      for (const [id, actor] of Object.entries(world.autonomy?.actors ?? {})) if (world.citizens[id]?.position.regionId === event.regionId && activeGoals(actor).length) this.wake(id);
    }));
  }
  dispose(): void { for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe(); this.installed = false; }

  inspect(actorId: string) {
    const original = this.ctx.world.autonomy?.actors[actorId]; if (!original) return undefined;
    const actor = structuredClone(original);
    return { ...actor, currentGoal: actor.activeGoalId ? actor.goals[actor.activeGoalId] : undefined,
      scheduledAt: this.ctx.scheduler.getTask(this.taskId(bucketFor(actorId)))?.dueAt,
      profile: { decisionMs: this.decisionTimes.get(actorId) ?? 0, updates: actor.updates, events: actor.events, brainTransitions: actor.brainTransitions } };
  }
  assignGoal(actorId: string, kind: PersonalGoalKind, options: GoalOptions = {}): LifeResult {
    const { world } = this.ctx, citizen = world.citizens[actorId];
    if (!world.autonomy || !citizen?.alive || !isUrbanResident(world, actorId) || citizen.age < 18) return { ok: false, reason: 'A living adult citizen is required.' };
    if (!['career', 'learn-service', 'maintain-contact', 'provision'].includes(kind)) return { ok: false, reason: 'Unknown personal goal kind.' };
    const actor = structuredClone(world.autonomy.actors[actorId] ?? emptyActorAutonomy(world, actorId));
    if (Object.keys(actor.goals).length >= 8) return { ok: false, reason: 'The persistent personal goal limit has been reached.' };
    if (Object.values(actor.goals).some(goal => goal.kind === kind && goal.status === 'active' && goal.targetId === options.targetId)) return { ok: false, reason: 'This goal is already active.' };
    const goal = personalGoal(actorId, kind, world.time, Object.keys(actor.goals).length, options);
    if (Object.hasOwn(actor.goals, goal.id)) return { ok: false, reason: 'A goal with this identity already exists.' };
    actor.goals[goal.id] = goal; actor.nextAt = world.time;
    try { validateActorAutonomy(actor, world); } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
    const result = this.commit(actor, []);
    if (result.ok) { this.join(actorId); if (this.installed) this.schedule(bucketFor(actorId)); }
    return result;
  }
  suspend(actorId: string, goalId: string): LifeResult { return this.changeStatus(actorId, goalId, 'suspended'); }
  resume(actorId: string, goalId: string): LifeResult { return this.changeStatus(actorId, goalId, 'active'); }
  cancel(actorId: string, goalId: string): LifeResult { return this.changeStatus(actorId, goalId, 'cancelled'); }
  private changeStatus(actorId: string, goalId: string, status: 'active' | 'suspended' | 'cancelled'): LifeResult {
    const { world } = this.ctx, current = world.autonomy?.actors[actorId], citizen = world.citizens[actorId];
    if (!current || !current.goals[goalId]) return { ok: false, reason: 'Unknown personal goal.' };
    if (!citizen?.alive || !isUrbanResident(world, actorId)) return { ok: false, reason: 'A dead citizen cannot resume or alter an objective.' };
    const actor = structuredClone(current), goal = actor.goals[goalId]!;
    if (goal.status === 'completed' || goal.status === 'cancelled') return { ok: false, reason: 'A terminal objective cannot be restarted.' };
    goal.status = status; goal.updatedAt = world.time; goal.reason = status === 'active' ? 'Resumed the persisted objective.' : `Objective ${status}; its plan and progress are retained.`;
    if (status === 'suspended') goal.suspendedAt = world.time;
    if (status === 'active') { delete goal.suspendedAt; goal.retryAt = world.time; }
    if (actor.activeGoalId === goalId && status !== 'active') delete actor.activeGoalId;
    actor.nextAt = world.time;
    const result = this.commit(actor, []); if (result.ok && this.installed) this.schedule(bucketFor(actorId)); return result;
  }
  private join(id: string): void { const bucket = bucketFor(id), cohort = this.cohorts.get(bucket) ?? new Set<string>(); cohort.add(id); this.cohorts.set(bucket, cohort); }
  private taskId(bucket: number): string { return `autonomy:${String(bucket).padStart(2, '0')}`; }
  private nextAt(bucket: number): number | undefined {
    let next = Infinity;
    for (const id of this.cohorts.get(bucket) ?? []) {
      const actor = this.ctx.world.autonomy?.actors[id];
      if (actor && this.ctx.world.citizens[id]?.alive && isUrbanResident(this.ctx.world, id) && activeGoals(actor).length) next = Math.min(next, actor.nextAt);
    }
    return Number.isFinite(next) ? next : undefined;
  }
  private schedule(bucket: number): void {
    const { world, scheduler } = this.ctx, id = this.taskId(bucket), next = this.nextAt(bucket), task = scheduler.getTask(id);
    if (next === undefined) { if (task) scheduler.cancel(id); return; }
    const dueAt = Math.max(world.time, next);
    if (task) { if (task.dueAt !== dueAt) scheduler.reschedule(id, dueAt); return; }
    scheduler.schedule({ id, kind: KIND, dueAt, priority: 55, payload: bucket, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: this.cohorts.get(bucket)?.size ?? 0 });
  }
  private wake(id: string): void {
    const { world } = this.ctx, current = world.autonomy?.actors[id];
    if (!current || !world.citizens[id]?.alive || !isUrbanResident(world, id) || this.processing.has(id) || !activeGoals(current).length || current.nextAt <= world.time) return;
    const actor = structuredClone(current); actor.nextAt = world.time; actor.events++;
    this.commit(actor, []); this.schedule(bucketFor(id));
  }
  private wakeAfterIntent(id: string): void {
    const { world } = this.ctx, current = world.autonomy?.actors[id], citizen = world.citizens[id];
    if (!current || !citizen?.alive || !isUrbanResident(world, id) || this.processing.has(id)) return;
    const settled = activeGoals(current).filter(goal => goal.retryAt !== undefined && goal.retryAt > world.time
      && citizen.actionQueue?.intents.some(intent => intent.id === goal.plan[goal.step]?.referenceId && intent.finishedAt === world.time));
    if (!settled.length) return;
    const actor = structuredClone(current);
    for (const goal of settled) actor.goals[goal.id]!.retryAt = world.time;
    actor.nextAt = world.time; actor.events++;
    if (this.commit(actor, []).ok) this.schedule(bucketFor(id));
  }
  private run(task: Readonly<ScheduledTask>): TaskOutcome | void {
    if (typeof task.payload !== 'number' || !Number.isInteger(task.payload) || task.payload < 0 || task.payload >= BUCKETS) throw new Error('Invalid autonomy cohort.');
    const now = this.ctx.world.time;
    // Stable lexical order also holds after rebuilding the derived membership index on load.
    for (const id of [...(this.cohorts.get(task.payload) ?? [])].sort(lexical)) {
      const actor = this.ctx.world.autonomy?.actors[id];
      if (!actor || !this.ctx.world.citizens[id]?.alive || !isUrbanResident(this.ctx.world, id) || actor.nextAt > now || !activeGoals(actor).length) continue;
      this.processing.add(id); const start = performance.now();
      try { this.update(id); } finally { this.processing.delete(id); this.decisionTimes.set(id, performance.now() - start); }
    }
    const next = this.nextAt(task.payload);
    if (next !== undefined) return { nextAt: Math.max(now + 1, next) };
  }
  private utility(actorId: string, goal: PersonalGoal): number {
    const { world } = this.ctx, citizen = world.citizens[actorId]!, personality = getEffectivePersonality(world, actorId);
    const funds = world.accounts[citizen.accountId]!.balanceCents;
    let score = goal.priority;
    if (goal.kind === 'career') score += personality.diligence * 0.25 + (world.life?.jobs[actorId] ? 0 : 30) + (funds < 10000 ? 20 : 0);
    else if (goal.kind === 'learn-service') score += personality.curiosity * 0.3;
    else if (goal.kind === 'maintain-contact') score += (100 - citizen.needs.social) * (0.4 + personality.sociability / 200);
    else {
      const bread = this.services.actionRequests ? freshFoodQuantity(world, actorId, 'bread') + freshFoodQuantity(world, pantryInventoryId(actorId, citizen.homeId), 'bread')
        : world.life?.inventories[actorId]?.bread ?? 0;
      score += citizen.needs.hunger * 0.5 + Math.max(0, 3 - bread) * 15;
    }
    if (goal.expiresAt !== undefined) score += Math.max(0, 30 - (goal.expiresAt - world.time) / 60);
    return Math.max(0, Math.min(1000, Math.round(score * 1000) / 1000));
  }
  private update(id: string): void {
    const { world } = this.ctx, citizen = world.citizens[id]!, actor = structuredClone(world.autonomy!.actors[id]!);
    const commands: AutonomyCommand[] = [];
    for (const goal of activeGoals(actor)) if (goal.expiresAt !== undefined && goal.expiresAt < world.time) {
      goal.status = 'failed'; goal.failureReason = 'The objective expired before its prerequisites were satisfied.'; goal.reason = goal.failureReason; goal.updatedAt = world.time;
      commands.push({ type: 'autonomy.stats', key: 'failed', delta: 1 });
    }
    const active = activeGoals(actor);
    const commonActions = this.services.actionRequests !== undefined;
    const choices = commonActions ? active.filter(goal => (goal.retryAt ?? 0) <= world.time) : active;
    if (!choices.length) {
      delete actor.activeGoalId;
      actor.nextAt = active.length ? Math.min(...active.map(goal => Math.min(goal.retryAt ?? world.time, (goal.expiresAt ?? Infinity) + 1))) : world.time;
      const result = this.commit(actor, commands);
      if (!result.ok) throw new Error(`Autonomy update rejected: ${result.reason}`);
      return;
    }
    for (const goal of choices) goal.utility = this.utility(id, goal);
    const prioritizeActionLevels = commonActions || world.simulationConfig?.workload === 'phase11';
    choices.sort((a, b) => (prioritizeActionLevels ? actionLevel(b.plan[b.step]?.kind ?? 'idle') - actionLevel(a.plan[a.step]?.kind ?? 'idle') : 0)
      || b.utility - a.utility || lexical(a.id, b.id));
    const goal = choices[0]!;
    actor.activeGoalId = goal.id; actor.updates++;
    if (actor.lastBrain !== citizen.brain) { if (actor.lastBrain !== undefined) actor.brainTransitions++; actor.lastBrain = citizen.brain; }
    let reason: string, outcome: string, nextAt: number, action = goal.plan[goal.step]?.kind;
    const external = world.life?.activeActions[id];
    if (external) { reason = `Preserving active ${external.kind} action ${external.id}.`; outcome = 'action-in-progress'; nextAt = external.endsAt + 1; }
    else if (citizen.activity.kind !== 'idle' && citizen.activity.until > world.time) {
      reason = `Preserving a valid ${citizen.activity.kind} routine until ${citizen.activity.until}.`; outcome = 'routine-in-progress'; nextAt = citizen.activity.until + 1;
    } else if (citizen.needs.hunger > 85 || citizen.needs.energy < 20 || citizen.needs.safety < 25 || world.regions[citizen.position.regionId]!.weather.condition === 'storm') {
      reason = 'Urgent food, rest or safety needs take precedence over personal ambitions.'; outcome = 'urgent-needs'; nextAt = Math.max(world.time + 1, Math.min(world.time + 120, citizen.nextDecisionAt + 1));
    } else {
      const result = this.actionExecutor.execute(citizen, goal);
      ({ reason, outcome, nextAt } = result);
      if (result.started) commands.push({ type: 'autonomy.stats', key: 'actions', delta: 1 });
      if (result.failed) { goal.status = 'failed'; goal.failureReason = reason; commands.push({ type: 'autonomy.stats', key: 'failed', delta: 1 }); }
      if (goal.status === 'completed') commands.push({ type: 'autonomy.stats', key: 'completed', delta: 1 });
    }
    goal.reason = reason; goal.updatedAt = world.time;
    if (goal.status === 'active') goal.retryAt = Math.max(world.time + 1, nextAt);
    if (goal.status !== 'active') delete actor.activeGoalId;
    const exclusiveWait = outcome === 'action-in-progress' || outcome === 'routine-in-progress' || outcome === 'urgent-needs';
    const otherRetry = commonActions && !exclusiveWait
      ? Math.min(...activeGoals(actor).filter(other => other.id !== goal.id).map(other => Math.min(other.retryAt ?? world.time, (other.expiresAt ?? Infinity) + 1))) : Infinity;
    actor.nextAt = Math.max(world.time + 1, commonActions ? Math.min(nextAt, otherRetry, (goal.expiresAt ?? Infinity) + 1) : nextAt);
    actor.lastDecision = { at: world.time, goalId: goal.id, ...(action ? { action } : {}), utility: goal.utility, reason, outcome };
    commands.push({ type: 'autonomy.stats', key: 'decisions', delta: 1 });
    const result = this.commit(actor, commands); if (!result.ok) throw new Error(`Autonomy update rejected: ${result.reason}`);
  }
  private commit(actor: ActorAutonomy, extra: AutonomyCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const commands: WorldCommand[] = [{ type: 'autonomy.actor', actor }, ...extra];
    const result = resolver.resolve([{ id: `autonomy:${actor.actorId}:${world.time}:${world.revision}`, source: 'autonomy', priority: 55, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}
