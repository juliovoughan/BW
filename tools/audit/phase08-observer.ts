import { isInTransit, isUrbanResident, type Citizen, type WorldEventMap, type WorldState } from '@blackwater/core';
import { isMarketOpen, type Simulation } from '@blackwater/simulation';

export interface Phase08ActorObservation {
  hunger: number; energy: number; lastUpdateAt: number; activity: Citizen['activity']['kind']; activityStartedAt: number;
  activityUntil: number; criticalSinceAt: number | null; endpointCriticalRun: number; maxEndpointCriticalRun: number;
  lastMealAt: number | null; routineMeals: number; mealAttempts: number; failedMeals: number; interruptedMeals: number;
  mealGapSumMinutes: number; mealGaps: number; maximumMealGapMinutes: number; routineUpdates: number;
  mealStoredHungerBeforeTotal: number; mealStoredHungerAfterTotal: number; mealStoredHungerReductionTotal: number;
  activityTransitions: number; sleepingEntries: number; workEntries: number; travelEntries: number;
}
export interface Phase08ObserverState {
  version: 1; at: number; initializedAt: number; sampleIds: string[]; sampleReasons: Record<string, string[]>;
  actors: Record<string, Phase08ActorObservation>; lastSampleAt: number | null; hourlySamples: number;
  eventCounts: Record<string, number>; commandCounts: Record<string, number>; transactionCursor: number;
  foodPurchases: number; foodPurchasedUnits: number; foodPurchaseCents: number; ambiguousConsumeNotifications: number;
  attributedRoutineConsumeNotifications: number; completedRoutineAttempts: number; failedRoutineAttempts: number;
  interruptedRoutineAttempts: number; mealStoredHungerBeforeTotal: number; mealStoredHungerAfterTotal: number; mealStoredHungerReductionTotal: number; sampledFailureContextCounts: Record<string, number>; lastConsumedFoodUnits: number;
  initialConsumedFoodUnits: number; initialProducedUnits: number; lastProducedUnits: number;
  initialTradeCount: number; lastTradeCount: number; initialWagesCents: number; lastWagesCents: number;
  priorCounters: { foodPurchases: number; foodPurchasedUnits: number; foodPurchaseCents: number; attributedRoutineConsumeNotifications: number;
    completedRoutineAttempts: number; failedRoutineAttempts: number; interruptedRoutineAttempts: number; mealStoredHungerBeforeTotal: number; mealStoredHungerAfterTotal: number; mealStoredHungerReductionTotal: number };
  actorTransitionTrace: (string | number)[][]; traceDropped: number; observerEvents: number;
}
export interface Phase08ObserverOptions { state?: Phase08ObserverState; sampleSize?: number }
const clamp = (x: number) => Math.max(0, Math.min(100, x));
const quantile = (sorted: readonly number[], p: number): number | null => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]! : null;
interface RegionalFoodAccess { regionalStock: boolean; openStock: boolean; minimumOpenPriceCents: number }
const total = (numbers: readonly number[]) => numbers.reduce((sum, value) => sum + value, 0);
const mean = (numbers: readonly number[]): number | null => numbers.length ? total(numbers) / numbers.length : null;
function distribution(numbers: number[]) {
  numbers.sort((a, b) => a - b);
  return { count: numbers.length, mean: mean(numbers), median: quantile(numbers, .5), p90: quantile(numbers, .9), p95: quantile(numbers, .95), max: numbers.at(-1) ?? null,
    atLeast50: numbers.filter(x => x >= 50).length, atLeast70: numbers.filter(x => x >= 70).length, atLeast90: numbers.filter(x => x >= 90).length };
}
function projectHunger(citizen: Citizen, at: number): number {
  return clamp(citizen.needs.hunger + Math.max(0, at - citizen.lastUpdateAt) * (citizen.activity.kind === 'sleeping' ? .035 : .07));
}
function nutrition(world: WorldState, actorId: string): number {
  let result = 0;
  for (const [id, quantity] of Object.entries(world.life!.inventories[actorId] ?? {})) {
    const value = world.life!.goods[id]?.nutrition ?? 0; if (value >= 10) result += value * quantity;
  }
  return result;
}
function consumedFoodUnits(world: WorldState): number {
  let result = 0;
  for (const [id, quantity] of Object.entries(world.economics?.consumedGoods ?? {})) if ((world.life!.goods[id]?.nutrition ?? 0) >= 10) result += quantity;
  return result;
}
function freshActor(citizen: Citizen, at: number): Phase08ActorObservation {
  return { hunger: citizen.needs.hunger, energy: citizen.needs.energy, lastUpdateAt: citizen.lastUpdateAt,
    activity: citizen.activity.kind, activityStartedAt: citizen.activity.startedAt, activityUntil: citizen.activity.until,
    criticalSinceAt: citizen.needs.hunger >= 90 ? at : null, endpointCriticalRun: 0, maxEndpointCriticalRun: 0,
    lastMealAt: null, routineMeals: 0, mealAttempts: 0, failedMeals: 0, interruptedMeals: 0,
    mealGapSumMinutes: 0, mealGaps: 0, maximumMealGapMinutes: 0, routineUpdates: 0,
    mealStoredHungerBeforeTotal: 0, mealStoredHungerAfterTotal: 0, mealStoredHungerReductionTotal: 0,
    activityTransitions: 0, sleepingEntries: 0, workEntries: 0, travelEntries: 0 };
}
function selectSample(world: WorldState, sampleSize: number) {
  const citizens = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world, c.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const chosen = new Map<string, string[]>();
  const add = (citizen: Citizen | undefined, reason: string) => {
    if (!citizen) return;
    const reasons = chosen.get(citizen.id);
    if (reasons) { if (!reasons.includes(reason)) reasons.push(reason); }
    else if (chosen.size < sampleSize) chosen.set(citizen.id, [reason]);
  };
  add(citizens.find(c => c.origin === 'manual'), 'manual-origin');
  for (const region of Object.keys(world.regions).sort()) {
    const group = citizens.filter(c => c.position.regionId === region);
    add(group.find(c => world.life!.jobs[c.id]), `${region}:employed`);
    add(group.find(c => !world.life!.jobs[c.id]), `${region}:unemployed`);
    add([...group].sort((a, b) => (world.accounts[a.accountId]?.balanceCents ?? 0) - (world.accounts[b.accountId]?.balanceCents ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0], `${region}:lowest-initial-cash`);
    add([...group].sort((a, b) => b.needs.hunger - a.needs.hunger || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0], `${region}:highest-initial-hunger`);
    add(group.find(c => nutrition(world, c.id) > 0), `${region}:owned-food`);
    add(group.find(c => nutrition(world, c.id) === 0), `${region}:without-owned-food`);
  }
  for (const brain of ['individual', 'batch', 'simple']) add(citizens.find(c => c.brain === brain), `initial-brain:${brain}`);
  for (const citizen of citizens) { if (chosen.size >= sampleSize) break; if (!chosen.has(citizen.id)) add(citizen, 'deterministic-ID-fill'); }
  return { sampleIds: [...chosen.keys()], sampleReasons: Object.fromEntries(chosen) };
}

/** Diagnostic state only: never calls scheduler, resolver, RNG, or a decision method. */
export class Phase08Observer {
  private readonly state: Phase08ObserverState;
  private readonly sampleSet: Set<string>;
  private readonly off: () => void;
  private readonly tracePerActor = new Map<string, number>();
  constructor(private readonly sim: Simulation, options: Phase08ObserverOptions = {}) {
    const world = sim.world;
    if (!world.life || !world.economics) throw new Error('Phase08 observer requires the full urban Life/Economics workload.');
    const size = options.sampleSize ?? 40;
    if (!Number.isSafeInteger(size) || size < 1 || size > 100) throw new Error('Invalid observer sampleSize');
    if (options.state) {
      if (options.state.version !== 1 || options.state.at !== world.time) throw new Error('Observer state does not match the loaded checkpoint time');
      this.state = structuredClone(options.state);
    } else {
      const selected = selectSample(world, size), eaten = consumedFoodUnits(world), life = world.life.stats;
      this.state = { version: 1, at: world.time, initializedAt: world.time, ...selected,
        actors: Object.fromEntries(Object.values(world.citizens).map(c => [c.id, freshActor(c, world.time)])), lastSampleAt: null, hourlySamples: 0,
        eventCounts: {}, commandCounts: {}, transactionCursor: world.transactions.length,
        foodPurchases: 0, foodPurchasedUnits: 0, foodPurchaseCents: 0, ambiguousConsumeNotifications: 0,
        attributedRoutineConsumeNotifications: 0, completedRoutineAttempts: 0, failedRoutineAttempts: 0, interruptedRoutineAttempts: 0,
        mealStoredHungerBeforeTotal: 0, mealStoredHungerAfterTotal: 0, mealStoredHungerReductionTotal: 0,
        sampledFailureContextCounts: {}, initialConsumedFoodUnits: eaten, lastConsumedFoodUnits: eaten,
        initialProducedUnits: life.produced, lastProducedUnits: life.produced, initialTradeCount: life.trades, lastTradeCount: life.trades,
        initialWagesCents: life.wagesCents, lastWagesCents: life.wagesCents,
        priorCounters: { foodPurchases: 0, foodPurchasedUnits: 0, foodPurchaseCents: 0, attributedRoutineConsumeNotifications: 0,
          completedRoutineAttempts: 0, failedRoutineAttempts: 0, interruptedRoutineAttempts: 0, mealStoredHungerBeforeTotal: 0, mealStoredHungerAfterTotal: 0, mealStoredHungerReductionTotal: 0 }, actorTransitionTrace: [], traceDropped: 0, observerEvents: 0 };
    }
    this.sampleSet = new Set(this.state.sampleIds);
    this.off = sim.bus.on('world.changed', event => this.changed(event));
  }
  dispose(): void { this.off(); }
  snapshot(): Phase08ObserverState { this.state.at = this.sim.world.time; return structuredClone(this.state); }

  private regionalFoodAccess(): Record<string, RegionalFoodAccess> {
    const world = this.sim.world, result: Record<string, RegionalFoodAccess> = {};
    for (const [id, market] of Object.entries(world.life!.markets)) {
      const region = world.buildings[id]?.position.regionId;
      if (!region || world.economics?.businesses[id]?.status === 'closed') continue;
      const prepared = result[region] ??= { regionalStock: false, openStock: false, minimumOpenPriceCents: Infinity };
      const open = isMarketOpen(world, id);
      for (const [goodId, quantity] of Object.entries(world.life!.inventories[id] ?? {})) {
        if (quantity <= 0 || (world.life!.goods[goodId]?.nutrition ?? 0) < 10) continue;
        prepared.regionalStock = true;
        if (open) { prepared.openStock = true; prepared.minimumOpenPriceCents = Math.min(prepared.minimumOpenPriceCents, market.prices[goodId] ?? Infinity); }
      }
    }
    return result;
  }
  private access(citizen: Citizen, regional = this.regionalFoodAccess()) {
    const world = this.sim.world, cashCents = world.accounts[citizen.accountId]?.balanceCents ?? 0, prepared = regional[citizen.position.regionId];
    return { ownedNutrition: nutrition(world, citizen.id), regionalStock: prepared?.regionalStock ?? false,
      openStock: prepared?.openStock ?? false, affordableOpenStock: !!prepared?.openStock && prepared.minimumOpenPriceCents <= cashCents, cashCents };
  }
  private changed(event: WorldEventMap['world.changed']): void {
    const { world } = this.sim, state = this.state;
    state.at = world.time; state.observerEvents++;
    state.eventCounts[event.source] = (state.eventCounts[event.source] ?? 0) + 1;
    let consumeCommands = 0;
    for (const command of event.commands) {
      state.commandCounts[command] = (state.commandCounts[command] ?? 0) + 1;
      if (event.source === 'population' && command === 'economic.consume') consumeCommands++;
    }
    // Inspect only newly appended receipts. It is not a repeated scan of the ledger.
    if (world.transactions.length < state.transactionCursor) state.transactionCursor = 0;
    for (let i = state.transactionCursor; i < world.transactions.length; i++) {
      const transaction = world.transactions[i]!, found = /^Purchase: ([^ ]+) ×(\d+) from /.exec(transaction.reason);
      if (found && (world.life!.goods[found[1]!]?.nutrition ?? 0) >= 10) {
        state.foodPurchases++; state.foodPurchasedUnits += Number(found[2]); state.foodPurchaseCents += transaction.amountCents;
      }
    }
    state.transactionCursor = world.transactions.length;
    const soleActor = event.actorIds?.length === 1 ? event.actorIds[0] : undefined;
    if (consumeCommands && !soleActor) state.ambiguousConsumeNotifications += consumeCommands;
    for (const id of event.actorIds ?? []) {
      const citizen = world.citizens[id]; if (!citizen) continue;
      const previous = state.actors[id] ??= freshActor(citizen, world.time);
      const updated = previous.lastUpdateAt !== citizen.lastUpdateAt;
      const transitioned = previous.activity !== citizen.activity.kind || previous.activityStartedAt !== citizen.activity.startedAt;
      const confirmedMeal = consumeCommands > 0 && soleActor === id;
      if (confirmedMeal) {
        state.attributedRoutineConsumeNotifications += consumeCommands; previous.routineMeals += consumeCommands;
        state.mealStoredHungerBeforeTotal += previous.hunger; state.mealStoredHungerAfterTotal += citizen.needs.hunger;
        state.mealStoredHungerReductionTotal += previous.hunger - citizen.needs.hunger;
        previous.mealStoredHungerBeforeTotal += previous.hunger; previous.mealStoredHungerAfterTotal += citizen.needs.hunger;
        previous.mealStoredHungerReductionTotal += previous.hunger - citizen.needs.hunger;
        if (previous.lastMealAt !== null) { const gap = world.time - previous.lastMealAt; previous.mealGaps++; previous.mealGapSumMinutes += gap; previous.maximumMealGapMinutes = Math.max(previous.maximumMealGapMinutes, gap); }
        previous.lastMealAt = world.time;
      }
      if (event.source === 'population' && updated && previous.activity === 'eating') {
        if (previous.activityUntil <= world.time) {
          state.completedRoutineAttempts++; previous.mealAttempts++;
          if (!confirmedMeal) {
            state.failedRoutineAttempts++; previous.failedMeals++;
            if (this.sampleSet.has(id)) {
              const a = this.access(citizen);
              const key = a.ownedNutrition > 0 ? 'owned-food-present' : a.affordableOpenStock ? 'apparently-affordable-open-food' : a.openStock ? 'open-food-unaffordable' : a.regionalStock ? 'food-behind-closed-market' : 'no-regional-retail-food';
              state.sampledFailureContextCounts[key] = (state.sampledFailureContextCounts[key] ?? 0) + 1;
            }
          }
        } else if (transitioned) { state.interruptedRoutineAttempts++; previous.interruptedMeals++; }
      }
      if (transitioned) {
        previous.activityTransitions++;
        if (citizen.activity.kind === 'sleeping') previous.sleepingEntries++;
        if (citizen.activity.kind === 'working') previous.workEntries++;
        if (citizen.activity.kind === 'walking') previous.travelEntries++;
        if (this.sampleSet.has(id)) {
          const count = this.tracePerActor.get(id) ?? 0;
          if (count < 2 && state.actorTransitionTrace.length < 80) {
            state.actorTransitionTrace.push([world.time, id, previous.activity, citizen.activity.kind, previous.hunger, citizen.needs.hunger, previous.energy, citizen.needs.energy, event.source, citizen.activity.startedAt, citizen.activity.until]);
            this.tracePerActor.set(id, count + 1);
          } else state.traceDropped++;
        }
      }
      if (citizen.alive && isUrbanResident(world, id) && citizen.needs.hunger >= 90) previous.criticalSinceAt ??= world.time;
      else previous.criticalSinceAt = null;
      if (updated) previous.routineUpdates++;
      previous.hunger = citizen.needs.hunger; previous.energy = citizen.needs.energy; previous.lastUpdateAt = citizen.lastUpdateAt;
      previous.activity = citizen.activity.kind; previous.activityStartedAt = citizen.activity.startedAt; previous.activityUntil = citizen.activity.until;
    }
  }

  sampleHour() {
    const { world } = this.sim, state = this.state, at = world.time, elapsed = state.lastSampleAt === null ? 0 : at - state.lastSampleAt;
    if (elapsed < 0) throw new Error('Observer clock moved backwards');
    const residents = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world, c.id));
    const activity: Record<string, number> = {}, brains: Record<string, number> = {}, regions: Record<string, { residents: number; hungerAtLeast90: number; meanHunger: number; sleeping: number; working: number; eating: number; householdNutrition: number }> = {};
    const conflicts = { hungryWorking: 0, hungrySleeping: 0, hungryWalking: 0, hungryEating: 0, hungrySheltering: 0, hungryWithOwnedMeal: 0,
      hungryCanAffordOpenFood: 0, hungryWithClosedRetailFood: 0, hungryWithoutRetailFood: 0, hungryCannotAffordOpenFood: 0 };
    const regionalAccess = this.regionalFoodAccess();
    const hunger: number[] = [], projected: number[] = [], energy: number[] = [], observedCriticalMinutes: number[] = [], endpointCriticalHours: number[] = [], mealAges: number[] = [];
    for (const citizen of residents) {
      const record = state.actors[citizen.id] ??= freshActor(citizen, at), a = this.access(citizen, regionalAccess);
      hunger.push(citizen.needs.hunger); projected.push(projectHunger(citizen, at)); energy.push(citizen.needs.energy);
      activity[citizen.activity.kind] = (activity[citizen.activity.kind] ?? 0) + 1; brains[citizen.brain] = (brains[citizen.brain] ?? 0) + 1;
      const regional = regions[citizen.position.regionId] ??= { residents: 0, hungerAtLeast90: 0, meanHunger: 0, sleeping: 0, working: 0, eating: 0, householdNutrition: 0 };
      regional.residents++; regional.meanHunger += citizen.needs.hunger; regional.householdNutrition += a.ownedNutrition;
      if (citizen.activity.kind === 'sleeping') regional.sleeping++;
      if (citizen.activity.kind === 'working') regional.working++;
      if (citizen.activity.kind === 'eating') regional.eating++;
      if (record.lastMealAt !== null) mealAges.push(at - record.lastMealAt);
      if (citizen.needs.hunger >= 90) {
        regional.hungerAtLeast90++; record.criticalSinceAt ??= at;
        if (state.lastSampleAt !== at) record.endpointCriticalRun += elapsed / 60;
        record.maxEndpointCriticalRun = Math.max(record.maxEndpointCriticalRun, record.endpointCriticalRun);
        observedCriticalMinutes.push(at - record.criticalSinceAt); endpointCriticalHours.push(record.endpointCriticalRun);
        if (citizen.activity.kind === 'working') conflicts.hungryWorking++;
        if (citizen.activity.kind === 'sleeping') conflicts.hungrySleeping++;
        if (citizen.activity.kind === 'walking') conflicts.hungryWalking++;
        if (citizen.activity.kind === 'eating') conflicts.hungryEating++;
        if (citizen.activity.kind === 'sheltering') conflicts.hungrySheltering++;
        if (a.ownedNutrition > 0) conflicts.hungryWithOwnedMeal++;
        if (a.affordableOpenStock) conflicts.hungryCanAffordOpenFood++;
        else if (a.openStock) conflicts.hungryCannotAffordOpenFood++;
        else if (a.regionalStock) conflicts.hungryWithClosedRetailFood++;
        else conflicts.hungryWithoutRetailFood++;
      } else { record.criticalSinceAt = null; record.endpointCriticalRun = 0; }
    }
    for (const region of Object.values(regions)) region.meanHunger /= Math.max(1, region.residents);
    const eaten = consumedFoodUnits(world), life = world.life!.stats;
    const currentCounters = { foodPurchases: state.foodPurchases, foodPurchasedUnits: state.foodPurchasedUnits, foodPurchaseCents: state.foodPurchaseCents,
      attributedRoutineConsumeNotifications: state.attributedRoutineConsumeNotifications, completedRoutineAttempts: state.completedRoutineAttempts,
      failedRoutineAttempts: state.failedRoutineAttempts, interruptedRoutineAttempts: state.interruptedRoutineAttempts,
      mealStoredHungerBeforeTotal: state.mealStoredHungerBeforeTotal, mealStoredHungerAfterTotal: state.mealStoredHungerAfterTotal, mealStoredHungerReductionTotal: state.mealStoredHungerReductionTotal };
    const eventDeltas = Object.fromEntries(Object.entries(currentCounters).map(([key, value]) => [key, value - state.priorCounters[key as keyof typeof currentCounters]])) as Record<keyof typeof currentCounters, number>;
    const next = this.sim.scheduler.peekUpcoming(1)[0];
    const output = { at, minuteOfDay: at % 1440, elapsedMinutes: elapsed, residents: residents.length, allCitizens: Object.keys(world.citizens).length,
      needs: { storedHunger: distribution(hunger), projectedHunger: distribution(projected), energy: distribution(energy),
        observedStoredCriticalMinutes: distribution(observedCriticalMinutes), consecutiveHourlyEndpointCriticalHours: distribution(endpointCriticalHours),
        minutesSinceObservedRoutineMeal: distribution(mealAges), actorsWithoutObservedRoutineMeal: residents.filter(c => state.actors[c.id]!.lastMealAt === null).length },
      activity, brains, regions, conflicts,
      interval: { ...eventDeltas, consumedFoodUnits: eaten - state.lastConsumedFoodUnits, producedFoodUnits: life.produced - state.lastProducedUnits,
        retailTrades: life.trades - state.lastTradeCount, wagesPaidCents: life.wagesCents - state.lastWagesCents },
      cumulative: { ...currentCounters, consumedFoodUnitsSinceAttachment: eaten - state.initialConsumedFoodUnits,
        producedFoodUnitsSinceAttachment: life.produced - state.initialProducedUnits, ambiguousConsumeNotifications: state.ambiguousConsumeNotifications,
        sampledFailureContextCounts: { ...state.sampledFailureContextCounts }, eventCounts: { ...state.eventCounts }, commandCounts: { ...state.commandCounts }, observerEvents: state.observerEvents },
      sampled: state.sampleIds.map(id => {
        const citizen = world.citizens[id], tracked = state.actors[id];
        if (!citizen) return { id, present: false as const, archived: !!world.archives[id] };
        const actor = world.autonomy?.actors[id], goal = actor?.activeGoalId ? actor.goals[actor.activeGoalId] : undefined;
        return { id, present: true as const, resident: isUrbanResident(world, id), alive: citizen.alive, origin: citizen.origin,
          regionId: citizen.position.regionId, brain: citizen.brain, activity: { ...citizen.activity, ...(citizen.activity.destination ? { destination: { ...citizen.activity.destination } } : {}) }, lastUpdateAt: citizen.lastUpdateAt,
          nextDecisionAt: citizen.nextDecisionAt, needs: { ...citizen.needs }, projectedHunger: projectHunger(citizen, at),
          ...this.access(citizen, regionalAccess), job: world.life!.jobs[id] ? { workplaceId: world.life!.jobs[id]!.workplaceId, wageCentsPerMinute: world.life!.jobs[id]!.wageCentsPerMinute,
            startMinute: world.life!.jobs[id]!.startMinute, endMinute: world.life!.jobs[id]!.endMinute } : null,
          inTransit: isInTransit(world, id), journey: world.mobility?.journeys[id] ? { purpose: world.mobility.journeys[id]!.purpose, eta: world.mobility.journeys[id]!.eta, delayMinutes: world.mobility.journeys[id]!.delayMinutes } : null,
          activeObjectAction: world.life!.activeActions[id] ? { kind: world.life!.activeActions[id]!.kind, endsAt: world.life!.activeActions[id]!.endsAt } : null,
          personalGoal: goal ? { id: goal.id, kind: goal.kind, status: goal.status, utility: goal.utility, priority: goal.priority, step: goal.step, progress: goal.progress,
            nextAction: goal.plan[goal.step]?.kind ?? null, reason: goal.reason, failureReason: goal.failureReason ?? null } : null,
          lastAutonomyDecision: actor?.lastDecision ? { ...actor.lastDecision } : null, routineDecisionReason: null,
          observed: tracked ? { ...tracked } : null };
      }),
      sampleTransitionTrace: state.actorTransitionTrace.map(entry => [...entry]), sampleTransitionTraceDropped: state.traceDropped,
      scheduler: { pending: this.sim.scheduler.pendingCount, next: next ? { id: next.id, dueAt: next.dueAt, kind: next.kind } : null },
      canonicalCounters: { world: { ...world.stats }, life: { ...life }, economics: { ...world.economics!.stats }, society: { ...world.society?.stats }, autonomy: { ...world.autonomy?.stats }, mobility: { ...world.mobility?.stats }, demography: { ...world.demography?.stats } },
      weather: Object.values(world.regions).map(region => ({ id: region.id, condition: region.weather.condition, temperature: region.weather.temperature, flood: region.flood, fire: region.fire })),
    };
    state.at = at; state.lastSampleAt = at; state.hourlySamples++; state.priorCounters = currentCounters;
    state.lastConsumedFoodUnits = eaten; state.lastProducedUnits = life.produced; state.lastTradeCount = life.trades; state.lastWagesCents = life.wagesCents;
    state.actorTransitionTrace = []; state.traceDropped = 0; this.tracePerActor.clear();
    return output;
  }
}
export type Phase08HourObservation = ReturnType<Phase08Observer['sampleHour']>;

/** Recorded once by the controller, rather than repeated in every hourly row. */
export const PHASE08_OBSERVER_LIMITATIONS = [
  'The observer does not modify canonical state, RNG, scheduler or decisions. Its persisted state is diagnostic only.',
  'Projected hunger repeats the existing FoodSupplyChainDiagnostics linear .035 sleeping/.07 other rate; it is not a canonical update or complete simulation of object/travel effects.',
  'Routine meal attribution uses confirmed population-source economic.consume notification types with one actor; generic multi-actor/object quantities are not falsely attributed. Actual total edible units use canonical consumedGoods counters with nutrition>=10.',
  'Stored hunger before/after a meal is the last observed stored value and new stored value. Their difference includes materialised elapsed needs; it is not the food nutrition coefficient.',
  'Global purchase counts parse newly appended canonical financial receipts. They include only known edible goods and do not reconstruct transactions archived before observer attachment.',
  'A purchase and consumption can occur atomically; no intermediate positive pantry inventory is required. No unobserved pathfinding/shop visit or purchase attempt is invented.',
  'The deterministic initial longitudinal sample covers explicit strata and extreme cases; it is not a probability sample. Population means use the complete resident census. Sample IDs remain when citizens leave/die instead of being silently replaced.',
  'Critical minutes refer to observed canonical stored-need transitions; hourly endpoint critical runs do not prove absence of relief between samples. Hours before attachment and the first unobserved meal remain unknown.',
  'Regional retail availability is a physical engineer diagnostic, not a change in character knowledge. Affordable regional food does not by itself prove a valid safe reachable individual transaction.',
  'Sample traces are limited to two transitions per actor and80 per hour; dropped transitions are counted. Routine decision reasons are not stored by the current engine and remain null.',
  'Observer state is persisted after an hourly sample at a confirmed canonical checkpoint. On resume, continue to the next hour instead of adding a duplicate boundary sample.',
] as const;
