import type { AdaptiveRecoveryEngine } from '../recovery/engine';
import { mealFailure } from '../recovery/failures';
import { actionLevel, compareActionPriority, pantryAtHome, pantryInventoryId, isInTransit, isPredictiveFoodWorkload, findMobilityRoute, foodTripDestination,
  FOOD_STOP_SERVICE_MINUTES, planJourney, type JourneyPurpose, isUrbanResident, memberOrder, changesUrbanMembership, getEffectivePersonality, getSkillLevel, type DevelopmentEvidence, type Activity, type BrainTier, type Citizen, type CitizenPatch, type EventBus, type Memory, type Needs,
  type ActionRequest, type Position, type RandomStreams, type ScheduledTask, type StateResolver, type TaskOutcome,
  type WorldCommand, type WorldEventMap, type WorldScheduler, type WorldState, isIncapacitated } from '@blackwater/core';
import { chooseBrain, CollectiveFullBrain, CollectiveSimpleBrain, IndividualBrain, regionalContext, type Intention, type SharedContext, type BrainDistances, BRAIN_DISTANCE, validateBrainDistances } from './brains';
import { planMeal, planWorkPayment } from '../economy';
import { createFoodMetrics, edibleGood, planOwnedMeal, ROUTINE_MEAL_MINUTES } from '../food/meals';
import { planProvisioning } from '../food/provisioning';
import { PopulationProfiler } from './profiling';
import { ownedMealAvailable, shelterContext } from './shelter-context';
import type { HouseholdBudgetPlanner } from '../food/budget';
import { createHouseholdFoodMetrics } from '../food/household-provision';
import { pendingFoodTripStop, planFoodTripStop, resumeFoodTripStop } from '../food/trips';
import { deferredFoodPurchase, makeFoodPurchaseRetry, observesUsableMeal } from '../food/retry';
import type { ActionEngine } from '../actions/engine';
import type { ActionPlanCache } from '../actions/derived-cache';
import type { ActionSequencePlanner } from '../actions/sequence';
import { currentScheduledAction, matchesScheduledWindow, nextScheduledActionAt, planScheduledActions, scheduledActionInputs, scheduledActionKey } from '../actions/derived-plan';
import { KnowledgeView, phase12FoodProductionOpportunity } from '../actions/knowledge';

export interface PopulationContext { world: WorldState; rng: RandomStreams; scheduler: WorldScheduler; resolver: StateResolver; bus: EventBus<WorldEventMap> }
export interface PopulationOptions { brainDistances?: BrainDistances; causal?: import('../causal').CausalTurnScheduler; householdBudget?: HouseholdBudgetPlanner }
const COHORT_SIZE = 128;
const TASK_KIND = 'population.cohort';
const round = (value: number) => Math.round(Math.max(0, Math.min(100, value)) * 1000) / 1000;
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);

function routeWorld(world: WorldState, previous: Citizen, current: Citizen): WorldState {
  if (current.position === previous.position) return world;
  // Route planning uses direct actor lookups. A staged arrival needs no global copy.
  const citizens = Object.create(world.citizens) as WorldState['citizens'];
  Object.defineProperty(citizens, current.id, { value: current, enumerable: true });
  return { ...world, citizens };
}

/** Three light shared decision engines, one persisted state per citizen, one central temporal queue. */
export class PopulationEngine {
  private recovery?: AdaptiveRecoveryEngine;
  private actions?: ActionEngine;
  private actionPlans?: ActionPlanCache;
  private actionPlanDepth = 3;
  private actionSequence?: ActionSequencePlanner;
  private readonly planning = { queueRebuilds: 0, queueReuses: 0, rebuildMs: 0 };
  setRecovery(recovery: AdaptiveRecoveryEngine): void { this.recovery = recovery; }
  setActions(actions: ActionEngine, plans?: ActionPlanCache, depth = 3, sequence?: ActionSequencePlanner): void {
    this.actions = actions;
    this.actionPlans = plans;
    this.actionPlanDepth = depth;
    this.actionSequence = sequence;
  }
  actionPlanningMetrics() { return { ...this.planning }; }
  readonly profiling = new PopulationProfiler();
  private readonly food = createFoodMetrics();
  private readonly householdFood = createHouseholdFoodMetrics();
  private readonly householdBudget?: HouseholdBudgetPlanner;

  foodMetrics() { return { ...this.food, storedUnits: this.food.storedUnits + (this.actions?.storedUnits ?? 0), failureReasons: { ...this.food.failureReasons } }; }

  householdFoodMetrics() { return { ...this.householdFood }; }

  foodReserves() {
    const { world } = this.ctx;
    let pantryUnits = 0, pantryCompartments = 0, carriedUnits = 0;
    if (!isPredictiveFoodWorkload(world.simulationConfig?.workload) || !world.life) return { pantryUnits, pantryCompartments, carriedUnits };
    for (const [ownerId, inventory] of Object.entries(world.life.inventories)) {
      if (ownerId.startsWith('pantry:')) {
        const units = Object.values(inventory).reduce((sum, n) => sum + n, 0);
        if (units > 0) { pantryCompartments++; pantryUnits += units; }
      } else if (world.citizens[ownerId]?.alive && isUrbanResident(world, ownerId)) {
        for (const [good, units] of Object.entries(inventory)) if ((world.life.goods[good]?.nutrition ?? 0) >= 10) carriedUnits += units;
      }
    }
    return { pantryUnits, pantryCompartments, carriedUnits };
  }
  private readonly individual = new IndividualBrain();
  private readonly collective = new CollectiveFullBrain();
  private readonly simple = new CollectiveSimpleBrain();
  private readonly unsubscribers: (() => void)[] = [];
  private installed = false;
  private readonly ids: string[];
  private readonly regionIds = new Map<string, string[]>();
  private readonly marketIdsByRegion = new Map<string, string[]>();
  private readonly cohortByActor = new Map<string, string>();
  private readonly actorRegions = new Map<string, string>();
  private readonly regionCohorts = new Map<string, Map<string, number>>();
  private readonly brainDistances: Readonly<BrainDistances>;
  private readonly causal?: import('../causal').CausalTurnScheduler;

  constructor(private readonly ctx: PopulationContext, options: PopulationOptions = {}) {
    this.brainDistances = Object.freeze({ ...(options.brainDistances ?? BRAIN_DISTANCE) });
    this.causal = options.causal;
    this.householdBudget = options.householdBudget;
    validateBrainDistances(this.brainDistances);
    this.ids = Object.keys(ctx.world.citizens).sort(memberOrder(ctx.world));
    for (const [index, id] of this.ids.entries()) {
      const citizen = ctx.world.citizens[id]!;
      this.cohortByActor.set(id, `population:${String(Math.floor(index / COHORT_SIZE)).padStart(5, '0')}`);
      if (citizen.alive && isUrbanResident(ctx.world, id)) this.setActorRegion(id, citizen.position.regionId);
      if (ctx.world.demography && (!citizen.alive || !isUrbanResident(ctx.world,id))) continue;
      const ids = this.regionIds.get(citizen.position.regionId) ?? [];
      ids.push(id); this.regionIds.set(citizen.position.regionId, ids);
    }
    for (const id of Object.keys(ctx.world.life?.markets ?? {}).sort()) {
      const regionId = ctx.world.buildings[id]?.position.regionId;
      if (!regionId) continue;
      const ids = this.marketIdsByRegion.get(regionId) ?? [];
      ids.push(id); this.marketIdsByRegion.set(regionId, ids);
    }
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const { scheduler, world, bus } = this.ctx;
    scheduler.register(TASK_KIND, task => this.runCohort(task));
    const pending = new Set(scheduler.pending.map(task => task.id));
    for (let offset = 0; offset < this.ids.length; offset += COHORT_SIZE) {
      const ids = this.ids.slice(offset, offset + COHORT_SIZE);
      const taskId = `population:${String(offset / COHORT_SIZE).padStart(5, '0')}`;
      if (!pending.has(taskId) && ids.some(id => world.citizens[id]?.alive && isUrbanResident(world, id))) {
        scheduler.schedule({ id: taskId, kind: TASK_KIND, dueAt: Math.max(world.time, Math.min(...ids.filter(id => world.citizens[id]?.alive && isUrbanResident(world, id)).map(id => world.citizens[id]!.nextDecisionAt))),
          priority: 30, payload: ids, maxInterval: 120, estimatedCost: ids.length });
      }
    }
    this.unsubscribers.push(bus.on('entity.moved', event => {
      if (event.actorId === world.player.id) scheduler.wake(TASK_KIND, world.time);
      else if (world.society) {
        if (world.demography && this.actorRegions.get(event.actorId) !== (isUrbanResident(world,event.actorId) ? event.to.regionId : undefined)) this.refreshResidency(event.actorId);
        else { this.setActorRegion(event.actorId,isUrbanResident(world,event.actorId) ? event.to.regionId : undefined); this.wakeActors([event.actorId]); }
      }
    }));
    this.unsubscribers.push(bus.on('weather.changed', event => {
      if (world.society) this.wakeCohorts(this.regionCohorts.get(event.regionId)?.keys() ?? []);
      else scheduler.wake(TASK_KIND, world.time);
    }));
    this.unsubscribers.push(bus.on('citizen.died', event => {
      if (world.society) { if (world.demography) this.refreshResidency(event.citizenId); else this.setActorRegion(event.citizenId, undefined); this.wakeActors([event.citizenId]); }
      else scheduler.wake(TASK_KIND, world.time);
    }));
    this.unsubscribers.push(bus.on('world.changed', event => {
      if (event.commands.includes('economic.open')) {
        this.marketIdsByRegion.clear();
        for (const id of Object.keys(world.life?.markets ?? {}).sort()) { const region = world.buildings[id]!.position.regionId; const ids = this.marketIdsByRegion.get(region) ?? []; ids.push(id); this.marketIdsByRegion.set(region, ids); }
      }
      if ((world.demography || world.lifeCycle) && event.commands.some(changesUrbanMembership)) {
        for (const id of event.actorIds ?? []) this.refreshResidency(id);
      }
      // Narrative promotions or external need changes must not wait for a distant routine interval.
      if (event.source !== 'population' && event.commands.some(command => command === 'citizen.update' || command === 'action.finish' || command === 'job.assign')) {
        if (world.society && event.actorIds) this.wakeActors(event.actorIds);
        else scheduler.wake(TASK_KIND, world.time);
      }
    }));
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.installed = false;
  }

  brainCounts(): Record<BrainTier, number> {
    const result: Record<BrainTier, number> = { individual: 0, batch: 0, simple: 0 };
    for (const id of this.ids) { const citizen = this.ctx.world.citizens[id]; if (citizen?.alive && isUrbanResident(this.ctx.world, id)) result[citizen.brain]++; }
    return result;
  }

  private refreshResidency(id: string): void {
    const { world, scheduler } = this.ctx, citizen = world.citizens[id];
    if (!citizen) return;
    if (!this.cohortByActor.has(id)) {
      const index = this.ids.length;
      this.ids.push(id);
      const cohortId = `population:${String(Math.floor(index / COHORT_SIZE)).padStart(5, '0')}`;
      this.cohortByActor.set(id, cohortId);
      const task = scheduler.getTask(cohortId);
      if (task) { const members = [...task.payload as string[], id]; scheduler.cancel(cohortId); scheduler.schedule({ ...task, payload: members, estimatedCost: members.length }); }
    }
    const active = citizen.alive && isUrbanResident(world, id);
    this.setActorRegion(id, active ? citizen.position.regionId : undefined);
    for (const [regionId, ids] of this.regionIds) this.regionIds.set(regionId, ids.filter(actorId => actorId !== id));
    if (!active) return;
    const ids = this.regionIds.get(citizen.position.regionId) ?? [];
    ids.push(id); ids.sort(); this.regionIds.set(citizen.position.regionId, ids);
    const cohort = this.cohortByActor.get(id); if (!cohort) return;
    if (scheduler.hasTask(cohort)) {
      const task = scheduler.getTask(cohort)!;
      if (Array.isArray(task.payload) && !task.payload.includes(id)) {
        const members = this.ids.filter(actorId => this.cohortByActor.get(actorId) === cohort);
        scheduler.cancel(cohort); scheduler.schedule({ ...task, payload: members, estimatedCost: members.length });
      }
      this.wakeActors([id]); return;
    }
    const members = this.ids.filter(actorId => this.cohortByActor.get(actorId) === cohort);
    scheduler.schedule({ id: cohort, kind: TASK_KIND, dueAt: world.time, priority: 30, payload: members, maxInterval: 120, estimatedCost: members.length });
  }

  private setActorRegion(actorId: string, regionId: string | undefined): void {
    const cohort = this.cohortByActor.get(actorId); if (!cohort) return;
    const old = this.actorRegions.get(actorId);
    if (old === regionId) return;
    if (old !== undefined) {
      const counts = this.regionCohorts.get(old), count = (counts?.get(cohort) ?? 0) - 1;
      if (count <= 0) counts?.delete(cohort); else counts?.set(cohort, count);
      this.actorRegions.delete(actorId);
    }
    if (regionId !== undefined) {
      const counts = this.regionCohorts.get(regionId) ?? new Map<string, number>();
      counts.set(cohort, (counts.get(cohort) ?? 0) + 1); this.regionCohorts.set(regionId, counts); this.actorRegions.set(actorId, regionId);
    }
  }
  private wakeActors(actorIds: Iterable<string>): void {
    this.wakeCohorts(new Set([...actorIds].map(id => this.cohortByActor.get(id)).filter((id): id is string => id !== undefined)));
  }
  private wakeCohorts(ids: Iterable<string>): void {
    const { scheduler, world } = this.ctx;
    for (const id of ids) { const task = scheduler.getTask(id); if (task && task.dueAt > world.time) scheduler.reschedule(id, world.time); }
  }

  private contextFor(regionId: string): SharedContext {
    const { world } = this.ctx;
    const region = world.regions[regionId];
    if (!region) throw new Error(`Population references unknown region ${regionId}`);
    const candidates = (this.regionIds.get(regionId) ?? []).slice(0, 24).map(id => world.citizens[id]).filter((citizen): citizen is Citizen => citizen !== undefined && (!world.demography || isUrbanResident(world, citizen.id) && citizen.position.regionId === regionId));
    return regionalContext(world, region, candidates);
  }

  private runCohort(task: Readonly<ScheduledTask>): TaskOutcome | void {
    const { world, resolver } = this.ctx;
    const cohortStart = this.profiling.start();
    if (!Array.isArray(task.payload) || !task.payload.every(id => typeof id === 'string') || task.payload.length > COHORT_SIZE) throw new Error('Invalid population cohort payload');
    const contexts = new Map<string, SharedContext>();
    let nextAt = Infinity;
    let decisions = 0;
    let transitions = 0;
    let wages = 0;
    for (const id of task.payload as string[]) {
      const eligibilityStart = this.profiling.start();
      const citizen = world.citizens[id];
      if (!citizen?.alive || !isUrbanResident(world, id)) { this.profiling.finish('eligibility', eligibilityStart); continue; }
      if (isInTransit(world, id)) {
        // The shared MobilityEngine owns ETA, position and elapsed travel needs.
        // Keep the same cognitive owner but never finish the former instant walk,
        // work at a destination not reached, or consume a second routine action.
        const brain = chooseBrain(citizen, world.player.position, world.time, this.brainDistances);
        if (brain !== citizen.brain) {
          const result = resolver.resolve([{ id: `${task.id}:travel-brain:${id}:${world.time}`, source: 'population', priority: 30, commands: [
            { type: 'citizen.update', citizenId: id, patch: { brain } },
            { type: 'stats.add', key: 'brainTransitions', value: 1 },
          ] }]);
          if (result.rejected.length) throw new Error(result.rejected[0]!.reason);
        }
        nextAt = Math.min(nextAt, Math.max(world.time + 1, world.mobility!.journeys[id]!.eta));
        this.profiling.finish('eligibility', eligibilityStart, brain); continue;
      }
      const externalAction = world.life?.activeActions[id];
      if (externalAction) {
        // ObjectEngine owns effects and elapsed needs until it completes/cancels.
        // Re-running the old routine here would pay wages or consume a meal twice.
        nextAt = Math.min(nextAt, Math.max(world.time + 1, externalAction.endsAt));
        this.profiling.finish('eligibility', eligibilityStart);
        continue;
      }
      const brain = chooseBrain(citizen, world.player.position, world.time, this.brainDistances);
      const region = world.regions[citizen.position.regionId];
      if (!region) throw new Error(`Population references unknown region ${citizen.position.regionId}`);
      const storm = region.weather.condition === 'storm' || region.flood >= 0.6 || region.fire >= 0.25;
      const protectedIndoorAction = storm && citizen.activity.kind === 'eating' && shelterContext(world, citizen).shelteredAtHome;
      const emergency = storm && !protectedIndoorAction && citizen.activity.kind !== 'sheltering' && citizen.activity.kind !== 'sleeping' && !(citizen.activity.kind === 'walking' && citizen.activity.targetId === citizen.homeId);
      const contract = world.life?.jobs[id];
      const jobChanged = !!world.life && (citizen.goals.some(goal => goal.kind === 'work' && goal.targetId !== contract?.workplaceId)
        || !!contract && !citizen.goals.some(goal => goal.kind === 'work'));
      const due = citizen.nextDecisionAt <= world.time || emergency || jobChanged;
      this.profiling.finish('eligibility', eligibilityStart, brain);
      if (brain === citizen.brain && !due) { nextAt = Math.min(nextAt, citizen.nextDecisionAt); continue; }
      // Eligibility depends only on the actor and regional hazard flags. Prepare
      // shared social/development context only when this cohort actually needs
      // a decision, rather than at every unrelated actor wake-up.
      const contextStart = this.profiling.start();
      let context = contexts.get(citizen.position.regionId);
      if (!context) { context = this.contextFor(citizen.position.regionId); contexts.set(citizen.position.regionId, context); }
      this.profiling.finish('context', contextStart, brain);
      const updateStart = this.profiling.start();
      const patch: CitizenPatch = {};
      const commands: WorldCommand[] = [];
      let requests: ActionRequest[] | undefined;
      let paid = 0;
      if (brain !== citizen.brain) {
        patch.brain = brain;
        patch.nextDecisionAt = Math.min(citizen.nextDecisionAt, world.time + (brain === 'individual' ? 20 : brain === 'batch' ? 50 : 120));
      }
      if (due) {
        const calculated = this.updateCitizen(citizen, brain, context, emergency);
        Object.assign(patch, calculated.patch); commands.push(...calculated.commands); paid = calculated.wages;
        requests = calculated.requests;
      }
      commands.push({ type: 'citizen.update', citizenId: id, patch });
      const applyStart = this.profiling.start();
      const resolution = resolver.resolve([{ id: `${task.id}:${id}:${world.time}`, source: 'population', priority: emergency ? 70 : 30, commands }]);
      this.profiling.finish('consequences', applyStart, brain);
      this.profiling.actor(id, this.profiling.enabled ? performance.now() - updateStart : 0, due, patch.brain !== undefined);
      if (resolution.rejected.length) throw new Error(`Population proposal rejected: ${resolution.rejected[0]!.reason}`);
      this.recovery?.observeAccepted(commands);
      if (requests?.length) this.actions!.requestMany(id, requests);
      if (patch.brain !== undefined) transitions++;
      if (due) { decisions++; wages += paid; }
      nextAt = Math.min(nextAt, world.citizens[id]!.nextDecisionAt);
    }
    if (decisions || transitions || wages) {
      const commands: WorldCommand[] = [
        ...(decisions ? [{ type: 'stats.add' as const, key: 'decisions' as const, value: decisions }] : []),
        ...(transitions ? [{ type: 'stats.add' as const, key: 'brainTransitions' as const, value: transitions }] : []),
        ...(wages ? [{ type: 'stats.add' as const, key: 'wagesPaidCents' as const, value: wages }] : []),
      ];
      resolver.resolve([{ id: `${task.id}:stats:${world.time}`, source: 'population', priority: 30, commands }]);
    }
    this.profiling.finish('cohort', cohortStart);
    if (Number.isFinite(nextAt)) return { nextAt: Math.max(world.time + 1, Math.min(world.time + 120, nextAt)) };
  }

  private updateCitizen(citizen: Citizen, brain: BrainTier, context: SharedContext, emergency: boolean): { patch: CitizenPatch; commands: WorldCommand[]; wages: number; requests?: ActionRequest[] } {
    const { world } = this.ctx;
    const now = world.time;
    const predictiveFood = isPredictiveFoodWorkload(world.simulationConfig?.workload);
    let consumed: Extract<WorldCommand, { type: 'economic.consume' }> | undefined;
    if (context.storm) context = { ...context, ...shelterContext(world, citizen) };
    const elapsed = Math.max(0, now - citizen.lastUpdateAt);
    const needsStart = this.profiling.start();
    const needs = this.evolveNeeds(citizen, elapsed, context);
    this.profiling.finish('needs', needsStart, brain);
    const stateStart = this.profiling.start();
    const patch: CitizenPatch = { needs, lastUpdateAt: now };
    const commands: WorldCommand[] = [];
    const development = world.life?.development?.actors[citizen.id];
    const current = { ...citizen, needs, ...(development ? { personality: getEffectivePersonality(world, citizen.id) } : {}) };
    this.profiling.finish('state', stateStart, brain);
    const skillsStart = this.profiling.start();
    if (development) context = {
      ...context, serviceLevel: getSkillLevel(development.skills.service, now),
      communicationLevel: getSkillLevel(development.skills.communication, now),
      selfReliable: world.life!.development!.reputations[citizen.position.regionId]?.[citizen.id]?.reliable?.active ?? false,
    };
    this.profiling.finish('skills', skillsStart, brain);
    let wages = 0;
    const contract = world.life?.jobs[citizen.id];
    if (world.life) {
      const existingWorkGoals = citizen.goals.filter(goal => goal.kind === 'work');
      if (contract ? existingWorkGoals.length !== 1 || existingWorkGoals[0]!.targetId !== contract.workplaceId : existingWorkGoals.length > 0) {
        const goals = citizen.goals.filter(goal => goal.kind !== 'work');
        if (contract) goals.push({ ...(existingWorkGoals[0] ?? { id: `${citizen.id}:work`, kind: 'work' as const, priority: 50 }), targetId: contract.workplaceId });
        patch.goals = goals;
      }
      const workTime = contract ? contract.startMinute < contract.endMinute
        ? context.minuteOfDay >= contract.startMinute && context.minuteOfDay < contract.endMinute
        : context.minuteOfDay >= contract.startMinute || context.minuteOfDay < contract.endMinute : false;
      context = { ...context, isWorkTime: workTime, isNight: context.isNight && !workTime };
    }
    const completed = citizen.activity.until <= now;
    if (!completed && (!emergency || this.actions && citizen.activity.kind !== 'idle')) {
      patch.nextDecisionAt = this.nextDecision(current, brain, context, citizen.activity.until);
      const requests = emergency && this.actions ? [{ actorId: citizen.id, type: 'shelter' as const, source: 'routine' as const,
        priorityTier: 5 as const, utilityScore: 250, targetId: citizen.homeId }] : undefined;
      return { patch, commands, wages, requests };
    }
    if (citizen.activity.kind === 'working') {
      if (world.life) commands.push(...planWorkPayment(world, citizen.id, citizen.activity.startedAt, Math.min(now, citizen.activity.until)));
      else {
        const employer = citizen.workplaceId ? world.buildings[citizen.workplaceId] : undefined;
        const amountCents = Math.max(0, Math.min(now, citizen.activity.until) - citizen.activity.startedAt) * 25;
        if (employer && amountCents > 0 && (world.accounts[employer.accountId]?.balanceCents ?? 0) >= amountCents) {
          commands.push({ type: 'money.transfer', from: employer.accountId, to: citizen.accountId, amountCents, reason: `Salário: ${citizen.id}, turno ${citizen.activity.startedAt}–${Math.min(now, citizen.activity.until)}` });
          wages = amountCents;
        }
      }
      if (development && contract) {
        const end = Math.min(now, citizen.activity.until);
        const minutes = this.workedMinutes(citizen.activity.startedAt, end, contract.startMinute, contract.endMinute);
        if (minutes > 0) {
          const evidenceId = `${citizen.id}:routine:work:${citizen.activity.startedAt}:${citizen.activity.until}`;
          commands.push(this.evidence({ id: `${evidenceId}:practice`, actorId: citizen.id, kind: 'practice', targetId: 'service', at: now, minutes }));
          if (completed) {
            commands.push(this.evidence({ id: `${evidenceId}:diligent`, actorId: citizen.id, kind: 'personality.support', targetId: 'diligent', at: now }));
            const employer = world.buildings[contract.workplaceId];
            if (employer && employer.position.regionId === citizen.position.regionId) commands.push(this.evidence({
              id: `${evidenceId}:reliable`, actorId: citizen.id, kind: 'social.support', targetId: 'reliable', at: now,
              communityId: employer.position.regionId, institutionId: employer.id,
            }));
          }
        }
      }
    }
    if (citizen.activity.kind === 'walking' && completed && citizen.activity.destination) {
      current.position = { ...citizen.activity.destination };
      commands.push({ type: 'entity.move', actorId: citizen.id, to: current.position, reason: 'arrival' });
    } else if (citizen.activity.kind === 'walking' && emergency && citizen.activity.destination) {
      const fraction = Math.max(0, Math.min(1, (now - citizen.activity.startedAt) / Math.max(1, citizen.activity.until - citizen.activity.startedAt)));
      current.position = { x: citizen.position.x + (citizen.activity.destination.x - citizen.position.x) * fraction,
        y: citizen.position.y + (citizen.activity.destination.y - citizen.position.y) * fraction, regionId: citizen.position.regionId };
      commands.push({ type: 'entity.move', actorId: citizen.id, to: current.position, reason: 'journey interrupted by hazard' });
    }
    if (citizen.activity.kind === 'eating' && completed) {
      if (!world.life) current.needs = { ...needs, hunger: round(needs.hunger - 65) };
      else {
        // A meal inside an active shelter can use the private pantry; it cannot
        // turn a sheltered action into a remote retail purchase through danger.
        const markets = context.storm && context.shelteredAtHome ? [] : this.marketIdsByRegion.get(citizen.position.regionId) ?? [];
        const mealStart = predictiveFood ? performance.now() : 0;
        const meal = predictiveFood ? planOwnedMeal(world, current) : planMeal(world, citizen.id, markets);
        if (predictiveFood) this.food.pantryMs += performance.now() - mealStart;
        if (meal.fed) {
          const recoveryCommands = this.recovery?.mealCompletedCommands(citizen.id) ?? [];
          commands.push(...meal.commands, ...recoveryCommands);
          consumed = meal.commands.find((command): command is Extract<WorldCommand, { type: 'economic.consume' }> => command.type === 'economic.consume');
          if (meal.commands.some(command => command.type === 'economic.purchase' || command.type === 'money.transfer')) this.food.immediateMeals++;
          else if (consumed?.pantry) this.food.pantryMeals++;
          else this.food.carriedMeals++;
          if (recoveryCommands.length) this.food.recoveryMeals++;
          current.needs = { ...needs, hunger: round(needs.hunger - (meal.nutrition ?? world.life.goods.bread?.nutrition ?? 0)) };
          if (context.storm && context.shelteredAtHome) {
            context = { ...context, hasOwnedMeal: predictiveFood
              ? !!(edibleGood(world, world.life.inventories[citizen.id], consumed?.pantry ? undefined : consumed?.goodId, citizen.id)
                ?? edibleGood(world, pantryAtHome(world, current), consumed?.pantry ? consumed.goodId : undefined, pantryInventoryId(citizen.id, citizen.homeId)))
              : ownedMealAvailable(world, citizen.id, consumed) };
          }
        } else if (predictiveFood) {
          // A stale meal plan is a stockout, not evidence of failure at a particular shop.
          // Normal procurement below can attempt acquisition and report any real barrier.
          this.food.householdStockouts++;
        } else if (this.recovery?.enabled) {
          commands.push(...this.recovery.failureCommands(mealFailure(world, citizen, current.needs.hunger, context.storm && context.shelteredAtHome, markets)));
        }
      }
    }
    if (citizen.activity.kind === 'sleeping' && completed) commands.push(...(this.recovery?.actionCompletedCommands(citizen.id, 'rest') ?? []));
    const socialStart = this.profiling.start();
    let socialSucceeded = false;
    if (citizen.activity.kind === 'socializing') {
      const partner = citizen.activity.targetId ? world.citizens[citizen.activity.targetId] : undefined;
      if (partner?.alive && isUrbanResident(world, partner.id)
        && (!this.actions || new KnowledgeView(world, citizen).observes(partner.position))) {
        socialSucceeded = completed;
        if (completed) {
          current.needs = { ...current.needs, social: round(current.needs.social + 35) };
          commands.push({ type: 'relationship.change', a: citizen.id, b: partner.id, affinity: 2, trust: 1 });
        }
        if (development) {
          const evidenceId = `${citizen.id}:routine:social:${citizen.activity.startedAt}:${citizen.activity.until}`;
          const minutes = Math.max(0, Math.min(now, citizen.activity.until) - citizen.activity.startedAt);
          if (minutes > 0) commands.push(this.evidence({ id: `${evidenceId}:practice`, actorId: citizen.id, kind: 'practice', targetId: 'communication', at: now, minutes }));
          if (completed) commands.push(this.evidence({ id: `${evidenceId}:outgoing`, actorId: citizen.id, kind: 'personality.support', targetId: 'outgoing', at: now }));
        }
      }
    }
    this.profiling.finish('social', socialStart, brain);
    patch.needs = current.needs;
    if (world.economics) context = { ...context, foodProductionOpportunity: this.actions
      ? phase12FoodProductionOpportunity(world, current, context, this.marketIdsByRegion.get(current.position.regionId) ?? [])
      : this.foodProductionOpportunity(current,context) };
    const utilityStart = this.profiling.start();
    const stagedRecovery = commands.find((command): command is Extract<WorldCommand, { type: 'recovery.actor' }> => command.type === 'recovery.actor')?.actor;
    let provisioning: ReturnType<typeof planProvisioning>;
    let mealHere = false;
    let foodAtHome = false;
    const shopVisit = this.householdBudget && !this.actions ? world.mobility?.journeys[citizen.id] : undefined;
    const stopArrival = shopVisit?.foodStop && shopVisit.status === 'arrived' ? shopVisit.arrivedAt : undefined;
    const shopping = !context.storm && stopArrival === now && pendingFoodTripStop(world, current);
    const leavingStop = stopArrival !== undefined && stopArrival + FOOD_STOP_SERVICE_MINUTES === now;
    const stop = leavingStop && !context.storm ? pendingFoodTripStop(world, current) : undefined;
    const nextLeg = stop ? resumeFoodTripStop(routeWorld(world, citizen, current), current, stop) : undefined;
    const onward = shopping ? foodTripDestination(world, current, shopping) : undefined;
    const work = this.householdBudget && context.isWorkTime && contract ? world.buildings[contract.workplaceId] : undefined;
    const workDeparture = !!work && (work.position.regionId !== current.position.regionId || distance(work.position, current.position) > 4);
    const mealThreshold = brain === 'individual' ? 56 : brain === 'batch' ? 73 : 76;
    const queuedPurchase = this.householdBudget ? deferredFoodPurchase(world, current, undefined, stagedRecovery) : undefined;
    if (this.householdBudget) {
      context = { ...context, prioritizeActionLevels: true };
      if (citizen.foodPurchaseRetry && consumed && current.needs.hunger < mealThreshold) {
        patch.foodPurchaseRetry = null;
        this.food.purchaseDeferralsCleared++;
      }
    }
    if (predictiveFood) {
      const mealAt = this.householdBudget ? now + ROUTINE_MEAL_MINUTES : now;
      const pantryId = pantryInventoryId(citizen.id, citizen.homeId);
      const held = edibleGood(world, world.life!.inventories[citizen.id], consumed?.pantry ? undefined : consumed?.goodId, citizen.id, mealAt);
      const atHome = pantryAtHome(world, current);
      const local = edibleGood(world, atHome, consumed?.pantry ? consumed.goodId : undefined, pantryId, mealAt);
      foodAtHome = !!edibleGood(world, world.life!.inventories[pantryId], consumed?.pantry ? consumed.goodId : undefined, pantryId, mealAt);
      mealHere = !!held || !!local;
      context = { ...context, blockedMeal: !mealHere && !foodAtHome, ...(context.shelteredAtHome ? { hasOwnedMeal: mealHere } : {}) };
    } else if (this.recovery && !this.recovery.mayAttemptMeal(citizen.id, stagedRecovery)) {
      // Preserve the original Phase09 policy for old saves and the control.
      context = { ...context, blockedMeal: true };
      commands.push({ type: 'recovery.stats', key: 'preventedRetries', delta: 1 });
    }
    this.actions?.recordPlanningPass();
    let intention = this.decide(current, brain, context);
    // Opt-in Phase 15.5: an injured resident does not start work, socializing or exploring; they rest (which heals faster).
    if (world.care && (intention.kind === 'work' || intention.kind === 'socialize' || intention.kind === 'explore') && isIncapacitated(world, citizen.id)) {
      intention = { kind: 'rest', targetId: citizen.homeId, priority: intention.priority, reason: 'injured: rest instead of ' + intention.kind };
    }
    if (predictiveFood && intention.kind === 'eat' && mealHere) intention = { kind: 'eat', priority: intention.priority, reason: 'owned food at the present location' };
    if (predictiveFood && intention.kind === 'rest' && mealHere && context.isNight && current.needs.hunger >= (brain === 'simple' ? 76 : 73)) {
      intention = { kind: 'eat', priority: intention.priority, reason: 'use owned food before the longer rest' };
    }
    if (predictiveFood && context.blockedMeal && intention.kind === 'eat') intention = { kind: 'idle', priority: 0, reason: 'no accessible meal' };

    // Existing shop stops retain their service minute. A new preventive visit
    // can be considered after the selected meal has had time to complete.
    const mealFirst = this.householdBudget && (mealHere || queuedPurchase && foodAtHome) && intention.kind === 'eat' && !shopping;
    if (predictiveFood && !leavingStop && !mealFirst) {
      const start = performance.now();
      let forecastWorked = false;
      const marketIds = this.marketIdsByRegion.get(current.position.regionId) ?? [];
      const candidates = this.actions ? new KnowledgeView(world, current).knownFoodMarkets(marketIds).map(market => market.id) : marketIds;
      provisioning = planProvisioning(world, current, candidates, {
        storm: context.storm, isNight: context.isNight, isWorkTime: context.isWorkTime, mealThreshold,
        requestOnly: !!this.actions,
        ...(consumed ? { plannedConsumption: { goodId: consumed.goodId, ...(consumed.pantry ? { pantry: true as const } : {}) } } : {}),
        ...(!this.actions ? { canAttempt: (targetId: string, immediate: boolean) => this.mayProvision(current, targetId, stagedRecovery, intention, immediate,
          !!shopping || workDeparture && intention.kind === 'work') } : {}),
        onForecast: (_forecast, elapsedMs) => { forecastWorked = true; this.food.forecasts++; this.food.forecastMs += elapsedMs; },
        ...(this.householdBudget ? { household: { budget: this.householdBudget, metrics: this.householdFood,
          onPlan: plan => { patch.householdFood = plan; }, workDeparture,
          ...(shopping && shopVisit?.destinationId ? { stopMarketId: shopVisit.destinationId } : {}),
          ...(onward ? { onwardFareCents: findMobilityRoute(world, current.position, onward.position, 'person')?.feeCents } : {}),
        } } : {}),
      });
      this.food.provisionMs += performance.now() - start;
      if (forecastWorked && !provisioning) this.food.forecastsCancelled++;
      if (provisioning?.kind === 'failure') {
        this.food.provisionFailures++;
        const { failure } = provisioning;
        this.food.failureReasons[failure.perceivedReason] = (this.food.failureReasons[failure.perceivedReason] ?? 0) + 1;
        if (provisioning.deferPurchase) {
          const retry = makeFoodPurchaseRetry(world, failure, queuedPurchase);
          if (retry) {
            patch.foodPurchaseRetry = retry;
            this.food.purchaseDeferrals++;
          }
        }
        const recovered = this.recovery?.failureCommands(failure, stagedRecovery) ?? [];
        if (recovered.length) this.food.arpTriggers++;
        commands.push(...recovered);
      } else if (provisioning?.kind === 'store') {
        if (!world.simulationConfig?.deliberateActionQueue) {
          commands.push(...provisioning.commands);
          this.food.storedUnits += provisioning.quantity;
        }
      }
    }
    this.profiling.finish('utility', utilityStart, brain);
    if (this.actions) {
      const succeeded = citizen.activity.kind === 'eating' ? consumed !== undefined
        : citizen.activity.kind !== 'socializing' || socialSucceeded;
      const settlement = completed && this.actions.settleRoutine(citizen, succeeded);
      if (settlement) commands.push(settlement);
      const requests = this.prepareActions(current, intention, provisioning, context);
      // The slot remains open for the ActionEngine. An idle cohort refresh is
      // scheduled normally so ongoing needs still evolve without a new action.
      patch.activity = { kind: 'idle', startedAt: now, until: now };
      patch.nextDecisionAt = this.nextDecision({ ...current, activity: patch.activity }, brain, context, now + 45);
      if (this.actionPlans) patch.nextDecisionAt = Math.min(patch.nextDecisionAt, nextScheduledActionAt(world, current) ?? Infinity,
        provisioning?.kind === 'request' ? provisioning.earliestStart ?? Infinity : Infinity);
      patch.emotion = emergency ? 'alert' : 'calm';
      return { patch, commands, wages, requests };
    }
    const planningStart = this.profiling.start();
    let result: { activity: Activity };
    let detour: ReturnType<typeof planFoodTripStop>;
    if (this.householdBudget && !context.storm && provisioning?.kind === 'travel' && (intention.kind === 'work' || intention.kind === 'rest') && intention.targetId) {
      const start = performance.now();
      detour = planFoodTripStop(routeWorld(world, citizen, current), current, { buildingId: intention.targetId, purpose: intention.kind === 'work' ? 'work' : 'home' }, provisioning.targetId);
      this.householdFood.tripCalls++;
      this.householdFood.tripMs += performance.now() - start;
      if (!detour && workDeparture && intention.kind === 'work' && current.needs.hunger < 90) {
        provisioning = undefined;
        this.householdFood.deferredForWork++;
      }
    }
    const directAfterStop = stop && foodTripDestination(world, current, stop)?.position;
    if (leavingStop) {
      const reached = directAfterStop && current.position.regionId === directAfterStop.regionId && distance(current.position, directAfterStop) <= 4;
      const boughtAtStop = current.householdFood?.lastPurchaseAt === stopArrival;
      if ((reached || nextLeg?.ok) && boughtAtStop) this.householdFood.consolidatedCompleted++;
      else this.householdFood.consolidatedAbandoned++;
    }
    if (nextLeg?.ok && nextLeg.journey) {
      commands.push(...nextLeg.commands);
      const { destination, destinationId, eta } = nextLeg.journey;
      result = { activity: { kind: 'walking', startedAt: now, until: eta, destination, ...(destinationId ? { targetId: destinationId } : {}) } };
    } else if (detour) {
      commands.push(...detour.firstLeg.commands);
      const { destination, destinationId, eta } = detour.firstLeg.journey;
      result = { activity: { kind: 'walking', startedAt: now, until: eta, destination, ...(destinationId ? { targetId: destinationId } : {}) } };
      this.food.raisedPriority++;
      this.householdFood.consolidatedStarted++;
      this.householdFood.detourMetres += detour.extraMeters;
      this.householdFood.detourMinutes += detour.extraMinutes;
    } else if (provisioning?.kind === 'purchase') {
      commands.push(...provisioning.commands);
      if (citizen.foodPurchaseRetry && patch.foodPurchaseRetry !== null) {
        patch.foodPurchaseRetry = null;
        this.food.purchaseDeferralsCleared++;
      }
      if (provisioning.household) {
        patch.householdFood = provisioning.household;
        const kind = provisioning.household.strategy;
        if (kind === 'DAILY') this.householdFood.purchasedDaily++;
        else if (kind === 'SHORT') this.householdFood.purchasedShort++;
        else if (kind === 'WEEKLY') this.householdFood.purchasedWeekly++;
        else if (kind === 'EXTENDED') this.householdFood.purchasedExtended++;
      }
      this.food.raisedPriority++; this.food.purchases++; this.food.purchasedUnits += provisioning.quantity;
      // Acquisition is a real transaction. A later decision may eat, carry
      // the food to work, or store it at home. No hunger effect occurs here.
      result = { activity: { kind: 'idle', startedAt: now, until: now + FOOD_STOP_SERVICE_MINUTES } };
    } else if (shopping) {
      result = { activity: { kind: 'idle', startedAt: now, until: now + FOOD_STOP_SERVICE_MINUTES } };
    } else if (provisioning?.kind === 'travel') {
      this.food.raisedPriority++;
      result = this.activityFor(current, { kind: 'idle', targetId: provisioning.targetId, priority: 0, reason: 'visit a known food seller' }, context);
    } else {
      result = this.activityFor(current, intention, context);
    }
    this.profiling.finish('planning', planningStart, brain);
    if (!detour && !nextLeg?.ok && world.mobility && result.activity.kind === 'walking' && result.activity.destination) {
      const purpose: JourneyPurpose = provisioning?.kind === 'travel' ? 'shop' : predictiveFood && intention.kind === 'eat' ? 'home' : intention.kind === 'work' ? 'work' : intention.kind === 'rest' || intention.kind === 'shelter' ? 'home' : intention.kind === 'eat' ? 'shop' : intention.kind === 'socialize' ? 'social' : 'other';
      const targetId = result.activity.targetId;
      const permitted = this.recovery?.mayAttemptTravel(citizen.id, targetId) ?? true;
      const plan = permitted ? planJourney(routeWorld(world, citizen, current), citizen.id, result.activity.destination, purpose, targetId) : undefined;
      if (plan?.ok && plan.journey) {
        commands.push(...plan.commands);
        result.activity = { ...result.activity, until: plan.journey.eta };
      } else {
        // Inaccessible or unaffordable routes create a bounded retry, never a
        // free teleport or an impossible work/eat action at the destination.
        if (this.recovery?.enabled) {
          if (permitted) {
            const reason = plan?.reason === 'Insufficient travel funds' ? 'INSUFFICIENT_FUNDS' as const : plan?.reason === 'Actor is already travelling or using an object' ? 'RESOURCE_RESERVED' as const : 'ROUTE_BLOCKED' as const;
            const staged = commands.find((command): command is Extract<WorldCommand, { type: 'recovery.actor' }> => command.type === 'recovery.actor')?.actor;
            const parent = staged ?? world.recovery?.actors[citizen.id];
            commands.push(...this.recovery.failureCommands({
              id: `${citizen.id}:travel:${now}:${targetId ?? 'destination'}`, actorId: citizen.id, at: now, action: 'travel', level: 4, priority: 'HIGH',
              trueReason: reason, perceivedReason: reason, observableByActor: true,
              ...(targetId ? { perceivedTargetId: targetId } : {}),
              ...(parent && (!parent.subgoals.length || parent.subgoals.some(goal => goal.status !== 'completed' && goal.status !== 'abandoned')) ? { sourceGoalId: parent.objective?.id ?? parent.failures.at(-1)!.id } : {}),
            }, staged));
          } else commands.push({ type: 'recovery.stats', key: 'preventedRetries', delta: 1 });
        }
        result.activity = { kind: 'idle', startedAt: now, until: now + 15 };
      }
    }
    const retry = patch.foodPurchaseRetry === undefined ? queuedPurchase : patch.foodPurchaseRetry;
    // The deadline may end a free waiting slot early. Completed actions keep
    // their original duration and their effects are settled before retrying.
    if (retry && retry.retryAt > now && retry.retryAt < result.activity.until && result.activity.kind === 'idle'
      && !shopping && provisioning?.kind !== 'purchase') result.activity = { ...result.activity, until: retry.retryAt };
    patch.activity = result.activity;
    patch.emotion = emergency ? 'alert' : intention.kind === 'socialize' ? 'content' : intention.kind === 'rest' ? 'tired' : 'calm';
    patch.nextDecisionAt = this.nextDecision({ ...current, activity: result.activity }, brain, context, result.activity.until);
    if (emergency) {
      patch.memories = this.addMemory(citizen.memories, { id: `${citizen.id}:danger:${now}`, at: now, kind: 'danger', summary: `Procurou abrigo devido às condições em ${context.region.name}.`, importance: 0.4 });
    }
    return { patch, commands, wages };
  }

  private prepareActions(citizen: Citizen, intention: Intention, provision: ReturnType<typeof planProvisioning>, context: SharedContext): ActionRequest[] {
    const { world } = this.ctx, actorId = citizen.id;
    const requests: ActionRequest[] = [];
    if (world.simulationConfig?.deliberateActionQueue && provision?.kind === 'store') {
      for (const command of provision.commands) if (command.type === 'pantry.store') requests.push({ actorId, type: 'store-food',
        source: 'pns', priorityTier: 4, utilityScore: 0, targetId: citizen.homeId, goodId: command.goodId, quantity: command.quantity });
    }
    const workWindow = this.actionPlans ? this.scheduledWork(citizen) : undefined;
    if (intention.kind !== 'idle' && intention.kind !== 'explore' && (intention.kind !== 'socialize' || intention.targetId)) {
      requests.push({ actorId, type: intention.kind, source: 'routine',
        priorityTier: intention.kind === 'eat' && citizen.needs.hunger < 90 ? 4 : actionLevel(intention.kind),
        utilityScore: intention.priority, ...(intention.targetId ? { targetId: intention.targetId } : {}),
        interruptPolicy: intention.kind === 'eat' || intention.kind === 'work' ? 'none' : intention.kind === 'socialize' ? 'immediate' : 'safe',
        ...(intention.kind === 'work' && workWindow ? { earliestStart: workWindow.earliestStart, deadline: workWindow.deadline } : {}),
        ...(intention.kind === 'work' && context.foodProductionOpportunity ? { expectedDuration: 10 } : {}) });
    }
    if (provision?.kind === 'request' && (!this.actionPlans || (provision.earliestStart ?? world.time) <= world.time)) {
      requests.push({ actorId, type: 'buy-food', source: 'pns', targetId: provision.targetId,
        priorityTier: provision.immediate && citizen.needs.hunger >= 90 ? 5 : 4,
        utilityScore: provision.immediate ? 150 : 90, earliestStart: provision.earliestStart });
    }
    requests.sort((a, b) => compareActionPriority({ level: a.priorityTier, priority: a.utilityScore }, { level: b.priorityTier, priority: b.utilityScore }));
    if (this.actionPlans) {
      if (!this.actionSequence) return requests;
      const conditional: ActionRequest[] = [];
      const nextWork = this.nearbyShiftRequest(citizen, intention, context);
      if (nextWork) conditional.push(nextWork);
      if (provision?.kind === 'request' && (provision.earliestStart ?? world.time) > world.time) {
        conditional.push({ actorId, type: 'buy-food', source: 'pns', targetId: provision.targetId,
          priorityTier: provision.immediate && citizen.needs.hunger >= 90 ? 5 : 4,
          utilityScore: provision.immediate ? 150 : 90, earliestStart: provision.earliestStart });
      }
      conditional.sort((a, b) => (a.earliestStart ?? world.time) - (b.earliestStart ?? world.time)
        || compareActionPriority({ level: a.priorityTier, priority: a.utilityScore }, { level: b.priorityTier, priority: b.utilityScore }));
      return this.actionSequence.prepare(world, citizen, requests, conditional);
    }
    const limit = world.simulationConfig?.actionPlanningLimit ?? 3;
    if (limit > 1 && requests.length < limit) {
      const shift = this.nearbyShiftRequest(citizen, intention, context);
      if (shift) requests.push(shift);
    }
    return requests.slice(0, limit);
  }

  private nearbyShiftRequest(citizen: Citizen, intention: Intention, context: SharedContext): ActionRequest | undefined {
    const { world } = this.ctx, job = world.life?.jobs[citizen.id];
    if (!job || intention.kind === 'work' || context.storm) return undefined;
    const untilShift = (job.startMinute - context.minuteOfDay + 1440) % 1440;
    if (!untilShift || untilShift > 120) return undefined;
    const shiftLength = (job.endMinute - job.startMinute + 1440) % 1440 || 1440;
    return { actorId: citizen.id, type: 'work', targetId: job.workplaceId, source: 'routine', priorityTier: 4, utilityScore: 100,
      earliestStart: world.time + untilShift, deadline: world.time + untilShift + shiftLength - 1, interruptPolicy: 'none' };
  }

  private scheduledWork(citizen: Citizen) {
    const { world } = this.ctx;
    const inputs = scheduledActionInputs(world, citizen, this.actionPlanDepth);
    if (!inputs) return undefined;
    const key = scheduledActionKey(inputs), cache = this.actionPlans!;
    const cached = cache.read(citizen.id, key);
    if (cached) {
      const candidate = currentScheduledAction(cached, world.time);
      if (matchesScheduledWindow(inputs, candidate, world.time)) {
        this.planning.queueReuses++;
        return candidate;
      }
      cache.invalidate(citizen.id);
    }
    const started = performance.now();
    const plan = planScheduledActions(inputs);
    cache.write(citizen.id, key, plan);
    this.planning.queueRebuilds++;
    this.planning.rebuildMs += performance.now() - started;
    return currentScheduledAction(plan, world.time);
  }

  /** Only eligible actions enter priority arbitration. Private funds and
   * locally observed stock can justify reconsideration of a suspended visit. */
  private mayProvision(citizen: Citizen, targetId?: string, staged?: import('@blackwater/core').RecoveryActor,
    routine?: Intention, immediate = false, existingTrip = false): boolean {
    const world = this.ctx.world;
    const record = staged ?? world.recovery?.actors[citizen.id];
    const memory = record && [...record.failures].reverse().find(item => item.action === 'eat' && (!item.targetId || !targetId || item.targetId === targetId));
    if (this.householdBudget && targetId) {
      const pending = deferredFoodPurchase(world, citizen, targetId, record);
      const recheck = pending && (pending.retryAt <= world.time ? 'time' : observesUsableMeal(world, citizen, targetId) ? 'observation' : undefined);
      if (pending && !recheck) {
        this.food.blockedChecks++;
        return false;
      }
      const level = pending?.level ?? (immediate ? actionLevel('obtain-meal') : actionLevel('buy-food'));
      const priority = (pending ? pending.priority === 'CRITICAL' : citizen.needs.hunger >= 90) ? 150 : 110;
      // A stop already on a real itinerary keeps its service slot. A new
      // preventive purchase may still be combined with the work journey.
      if (routine && !existingTrip && compareActionPriority(
        { level, priority }, { level: actionLevel(routine.kind), priority: routine.priority },
      ) > 0) {
        if (pending) this.food.purchaseDeferredForPriority++;
        return false;
      }
      if (recheck === 'time') this.food.purchaseRechecksByTime++;
      if (recheck === 'observation') this.food.purchaseRechecksByObservation++;
      if (pending && (!memory || memory.at <= pending.failedAt)) return true;
    }
    if (!memory || memory.retryAt <= world.time) return true;
    if (this.householdBudget && (memory.reason === 'ITEM_UNAVAILABLE' || memory.reason === 'SHOP_CLOSED')) return true;
    if (memory.reason === 'INSUFFICIENT_FUNDS') {
      const cash = world.accounts[citizen.accountId]?.balanceCents ?? 0;
      if (cash >= (memory.requiredCents ?? 1) && (!this.householdBudget || this.householdBudget.plan(citizen, {
        knownMealPriceCents: 0, mealNutrition: 40, ownedNutrition: 0,
      }).disposableCents >= (memory.requiredCents ?? 1))) return true;
    }
    this.food.blockedChecks++;
    return false;
  }

  private decide(citizen: Citizen, brain: BrainTier, context: SharedContext): Intention {
    const execute = (preparedContext: SharedContext): Intention => {
      if (brain === 'individual') return this.individual.decide(citizen, preparedContext);
      if (brain === 'batch') return this.collective.decide(citizen, preparedContext);
      return this.simple.decide(citizen, preparedContext);
    };
    return this.causal && !isPredictiveFoodWorkload(this.ctx.world.simulationConfig?.workload) && !context.blockedMeal ? this.causal.decide(citizen, brain, context, execute) : execute(context);
  }

  private foodProductionOpportunity(citizen: Citizen, context: SharedContext): boolean {
    const { world } = this.ctx, life = world.life!, employer = citizen.workplaceId, contract = life.jobs[citizen.id];
    if (!employer || !contract || citizen.needs.hunger < 73 || citizen.needs.energy < 30 || context.storm || context.isNight) return false;
    const business = world.economics!.businesses[employer];
    if (!business || business.status !== 'operating' || business.ovens < 1 || (life.inventories[employer]?.flour ?? 0) < 1) return false;
    const minute=context.minuteOfDay, onShift=contract.startMinute<contract.endMinute ? minute>=contract.startMinute&&minute<contract.endMinute : minute>=contract.startMinute||minute<contract.endMinute;
    if (!onShift) return false; // The actual employment contract establishes the known workplace.
    if (Object.entries(life.inventories[citizen.id]??{}).some(([id,quantity])=>quantity>0&&(life.goods[id]?.nutrition??0)>=10)) return false;
    const funds=world.accounts[citizen.accountId]!.balanceCents;
    return !(this.marketIdsByRegion.get(citizen.position.regionId)??[]).some(id=>world.economics!.businesses[id]?.status!=='closed' && Object.values(life.goods).some(g=>g.nutrition>=10&&(life.inventories[id]?.[g.id]??0)>0&&(life.markets[id]?.prices[g.id]??Infinity)<=funds));
  }

  private evidence(evidence: DevelopmentEvidence): WorldCommand { return { type: 'development.record', evidence }; }

  private workedMinutes(start: number, end: number, shiftStart: number, shiftEnd: number): number {
    let minutes = 0;
    for (let day = Math.floor(start / 1440); day <= Math.floor(end / 1440); day++) {
      const base = day * 1440;
      if (shiftStart < shiftEnd) minutes += Math.max(0, Math.min(end, base + shiftEnd) - Math.max(start, base + shiftStart));
      else {
        minutes += Math.max(0, Math.min(end, base + 1440) - Math.max(start, base + shiftStart));
        minutes += Math.max(0, Math.min(end, base + shiftEnd) - Math.max(start, base));
      }
    }
    return minutes;
  }

  private evolveNeeds(citizen: Citizen, elapsed: number, context: SharedContext): Needs {
    const activity = citizen.activity.kind;
    const sleeping = activity === 'sleeping';
    const exertion = activity === 'walking' ? 0.09 : activity === 'working' ? 0.055 : 0.025;
    return {
      hunger: round(citizen.needs.hunger + elapsed * (sleeping ? 0.035 : 0.07)),
      energy: round(citizen.needs.energy + elapsed * (sleeping ? 0.18 : -exertion)),
      social: round(citizen.needs.social - elapsed * (sleeping ? 0.006 : 0.018)),
      safety: round(citizen.needs.safety + elapsed * (context.storm && !context.shelteredAtHome && activity !== 'sheltering' && !sleeping ? -0.12 : 0.08)),
    };
  }

  private activityFor(citizen: Citizen, intention: Intention, context: SharedContext): { activity: Activity } {
    const { world } = this.ctx;
    const now = world.time;
    const target = intention.targetId ? world.buildings[intention.targetId] : undefined;
    if (target && distance(citizen.position, target.position) > 4) {
      const speed = context.storm ? 42 : context.region.weather.condition === 'rain' || context.region.weather.condition === 'snow' ? 60 : 78;
      return { activity: { kind: 'walking', startedAt: now, until: now + Math.max(1, Math.ceil(distance(citizen.position, target.position) / speed)), targetId: target.id, destination: { ...target.position } } };
    }
    let kind: Activity['kind'];
    let duration: number;
    switch (intention.kind) {
      case 'work': {
        kind = 'working';
        const endMinute = world.life?.jobs[citizen.id]?.endMinute ?? 960;
        const untilShiftEnd = (endMinute - context.minuteOfDay + 1440) % 1440;
        duration = Math.min(context.foodProductionOpportunity ? 10 : 60, untilShiftEnd || 1440); break;
      }
      case 'rest': kind = 'sleeping'; duration = context.isNight ? context.minuteOfDay >= 1320 ? 1440 - context.minuteOfDay + 390 : 390 - context.minuteOfDay : 90; break;
      case 'eat': kind = 'eating'; duration = ROUTINE_MEAL_MINUTES; break;
      case 'socialize': kind = 'socializing'; duration = 30; break;
      case 'shelter': kind = 'sheltering'; duration = 20; break;
      default: kind = 'idle'; duration = 45;
    }
    // Stop idle actions at routine boundaries instead of skipping an entire shift or night during fast-forward.
    const boundaries = [390, 480, 960, 1320, 1440].filter(minute => minute > context.minuteOfDay);
    if (kind === 'idle' && boundaries[0] !== undefined) duration = Math.min(duration, boundaries[0] - context.minuteOfDay);
    return { activity: { kind, startedAt: now, until: now + Math.max(1, duration), ...(intention.targetId ? { targetId: intention.targetId } : {}) } };
  }

  private nextDecision(citizen: Citizen, brain: BrainTier, context: SharedContext, actionEndsAt: number): number {
    const scheduleStart = this.profiling.start();
    const now = this.ctx.world.time;
    const precision = brain === 'individual' ? 20 : brain === 'batch' ? 50 : 120;
    const hungerThreshold = brain === 'individual' ? 56 : brain === 'batch' ? 73 : 76;
    const hungerAt = citizen.needs.hunger < hungerThreshold ? now + Math.ceil((hungerThreshold - citizen.needs.hunger) / 0.07) : now + precision;
    const energyAt = citizen.needs.energy > 25 && citizen.activity.kind !== 'sleeping' ? now + Math.ceil((citizen.needs.energy - 25) / 0.09) : now + precision;
    const hazardPrecision = context.storm ? 5 : context.region.weather.condition === 'rain' ? Math.min(precision, 25) : precision;
    const nextAt = Math.max(now + 1, Math.min(now + hazardPrecision, actionEndsAt, hungerAt, energyAt));
    this.profiling.finish('scheduling', scheduleStart, brain);
    return nextAt;
  }

  private addMemory(memories: readonly Memory[], entry: Memory): Memory[] {
    const important = memories.filter(memory => memory.importance >= 0.5);
    const routine = [...memories.filter(memory => memory.importance < 0.5), entry].slice(-24);
    return [...important, ...routine].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
