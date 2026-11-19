import { Buffer } from 'node:buffer';
import type { JourneyPurpose, PersonJourney } from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';
import type { FoodAuditExtension } from '../benchmark/phase10-run';

function newLegCounters() {
  return { started: 0, arrived: 0, cancelled: 0, plannedMeters: 0, plannedMinutes: 0,
    arrivedMeters: 0, recordedCancelledMeters: 0, elapsedMinutesToArrive: 0,
    elapsedMinutesToCancel: 0, feesCents: 0, scheduledDelayMinutesAtTermination: 0 };
}

function newTravelCounters() {
  return { byPurpose: {} as Partial<Record<JourneyPurpose, ReturnType<typeof newLegCounters>>>,
    dedicatedFoodStarts: 0, consolidatedShopStarts: 0, otherOrUnknownShopStarts: 0 };
}

function sumJourneyStarts(byPurpose: ReturnType<typeof newTravelCounters>['byPurpose']) {
  return Object.values(byPurpose).reduce((sum, record) => sum + record.started, 0);
}

function sumJourneyTerminations(byPurpose: ReturnType<typeof newTravelCounters>['byPurpose'], key: 'arrived' | 'cancelled') {
  return Object.values(byPurpose).reduce((sum, record) => sum + record[key], 0);
}

function distribution(values: number[]) {
  if (!values.length) return { count: 0, mean: null, p10: null, median: null, p90: null, max: null };
  values.sort((a, b) => a - b);
  const percentile = (p: number) => values[Math.ceil(values.length * p) - 1]!;
  return { count: values.length, mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    p10: percentile(.1), median: percentile(.5), p90: percentile(.9), max: values.at(-1)! };
}

function compactJsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function observeHouseholdBoundary(sim: Simulation, complete: boolean) {
  const { world } = sim;
  if (world.simulationConfig?.workload !== 'phase11') return null;
  const budgetCents: number[] = [], reserveCents: number[] = [], deficitCents: number[] = [], expectedCostCents: number[] = [];
  const remainingToIncomeMinutes: number[] = [];
  const byStrategy: Record<string, number> = {};
  const employed: Record<string, number> = {}, unemployed: Record<string, number> = {};
  const byCashBand: Record<string, Record<string, number>> = { below1000: {}, '1000To9999': {}, '10000AndAbove': {} };
  let pendingStops = 0, records = 0, purchasedUnitsInRecords = 0, evaluatedMoreThanDayAgo = 0, knownIncomeAtOrBeforeNow = 0;
  let recordJsonBytes = 0, tripStopJsonBytes = 0;

  for (const citizen of Object.values(world.citizens)) {
    const record = citizen.householdFood, trip = world.mobility?.journeys[citizen.id];
    if (trip?.foodStop) {
      pendingStops++;
      if (complete) tripStopJsonBytes += compactJsonBytes(trip.foodStop);
    }
    if (!record) continue;
    records++;
    if (record.evaluatedAt < world.time - 1440) evaluatedMoreThanDayAgo++;
    budgetCents.push(record.foodBudgetCents);
    reserveCents.push(record.essentialReserveCents);
    deficitCents.push(record.anticipatedFoodDeficitCents);
    expectedCostCents.push(record.expectedFoodCostCents);
    purchasedUnitsInRecords += record.purchasedUnits ?? 0;
    if (record.nextIncomeAt !== undefined) {
      if (record.nextIncomeAt > world.time) remainingToIncomeMinutes.push(record.nextIncomeAt - world.time);
      else knownIncomeAtOrBeforeNow++;
    }
    const strategy = record.strategy ?? 'UNEVALUATED';
    const cash = world.accounts[citizen.accountId]?.balanceCents ?? 0;
    const band = byCashBand[cash < 1000 ? 'below1000' : cash < 10000 ? '1000To9999' : '10000AndAbove']!;
    const employment = world.life?.jobs[citizen.id] ? employed : unemployed;
    byStrategy[strategy] = (byStrategy[strategy] ?? 0) + 1;
    band[strategy] = (band[strategy] ?? 0) + 1;
    employment[strategy] = (employment[strategy] ?? 0) + 1;
    if (complete) recordJsonBytes += compactJsonBytes(record);
  }

  const shelf = world.life?.foodShelfLife;
  return {
    budgets: { records, currentDeficitRecords: deficitCents.filter(value => value > 0).length, evaluatedMoreThanDayAgo,
      foodBudgetCents: distribution(budgetCents), essentialReserveCents: distribution(reserveCents),
      expectedFoodCostCents: distribution(expectedCostCents), anticipatedFoodDeficitCents: distribution(deficitCents),
      remainingToIncomeMinutes: distribution(remainingToIncomeMinutes), incomeTimestampAlreadyReached: knownIncomeAtOrBeforeNow },
    strategies: { byStrategy, byCashBand, employed, unemployed, purchasedUnitsInRecords },
    trips: { pendingStopRecords: pendingStops },
    shelfLife: shelf ? { wasteByGood: shelf.wasteByGood, wasteByRegion: shelf.wasteByRegion,
      wasteByStrategy: shelf.wasteByStrategy, consumed: shelf.consumed,
      actorsWithWaste: Object.keys(shelf.wasteByActor).length, ...(complete ? { wasteByActor: shelf.wasteByActor } : {}) } : null,
    componentsJsonBytes: complete ? { householdRecordValues: recordJsonBytes, pendingTripStopValues: tripStopJsonBytes,
      foodShelfLife: shelf ? compactJsonBytes(shelf) : null, foodLots: shelf ? compactJsonBytes(shelf.lots) : null } : null,
  };
}

function counterDelta(current: Readonly<Record<string, number>>, previous: Readonly<Record<string, number>>) {
  return Object.fromEntries(Object.entries(current).map(([key, value]) => [key, value - (previous[key] ?? 0)]));
}

export function attachPhase11Observer(sim: Simulation): ReturnType<FoodAuditExtension['attach']> {
  const { world } = sim;
  const phase11 = world.simulationConfig?.workload === 'phase11';
  let travel = newTravelCounters();
  const firstObservedSequence = world.mobility?.nextSequence ?? 1;
  const startedByActor = new Map<string, number>();
  const terminatedByActor = new Map<string, number>();
  for (const journey of Object.values(world.mobility?.journeys ?? {})) {
    if (journey.status !== 'in-transit') terminatedByActor.set(journey.actorId, journey.sequence);
  }
  const mobilityTotals = () => {
    const stats = world.mobility?.stats;
    return { started: stats?.journeysStarted ?? 0, arrived: stats?.journeysArrived ?? 0, cancelled: stats?.journeysCancelled ?? 0 };
  };
  const plannerMetrics = () => phase11 ? sim.householdFoodMetrics() : {};
  const expiryMetrics = () => phase11 ? sim.foodExpiryMetrics() ?? {} : {};
  let previousMobility = mobilityTotals(), previousPlanner = plannerMetrics();
  let previousExpiry = expiryMetrics();
  const observeStart = (journey: PersonJourney, source: string) => {
    const row = travel.byPurpose[journey.purpose] ??= newLegCounters();
    row.started++; row.plannedMeters += journey.route.distanceMeters; row.plannedMinutes += journey.route.durationMinutes;
    row.feesCents += journey.route.feeCents;
    if (journey.purpose === 'shop') {
      if (journey.foodStop) travel.consolidatedShopStarts++;
      else if (source === 'population' || source === 'recovery') travel.dedicatedFoodStarts++;
      else travel.otherOrUnknownShopStarts++;
    }
  };
  const observeEnd = (journey: PersonJourney) => {
    const row = travel.byPurpose[journey.purpose] ??= newLegCounters();
    if (journey.status === 'arrived') {
      row.arrived++; row.arrivedMeters += journey.route.distanceMeters;
      row.elapsedMinutesToArrive += journey.arrivedAt! - journey.startedAt;
    } else if (journey.status === 'cancelled') {
      row.cancelled++; row.recordedCancelledMeters += journey.progressMeters;
      row.elapsedMinutesToCancel += journey.cancelledAt! - journey.startedAt;
    }
    row.scheduledDelayMinutesAtTermination += journey.delayMinutes;
  };

  // Only accepted world changes are visible. Compare to the authoritative counters
  // each hour so queue/coalescing changes cannot silently undercount attributed legs.
  const off = sim.bus.on('world.changed', event => {
    const started = event.commands.includes('mobility.travel');
    const arrived = event.commands.includes('mobility.arrive');
    const cancelled = event.commands.includes('mobility.cancel');
    if (!started && !arrived && !cancelled) return;
    for (const actorId of event.actorIds ?? []) {
      const journey = world.mobility?.journeys[actorId];
      if (!journey) continue;
      // A world.changed notification can mention other actors as well as the
      // traveller. Count each canonical journey once even at a shared tick.
      if (started && journey.startedAt === event.at && journey.status === 'in-transit' && journey.sequence >= firstObservedSequence
        && journey.sequence > (startedByActor.get(actorId) ?? 0)) {
        startedByActor.set(actorId, journey.sequence);
        observeStart(journey, event.source);
      }
      if (((arrived && journey.arrivedAt === event.at && journey.status === 'arrived')
        || (cancelled && journey.cancelledAt === event.at && journey.status === 'cancelled'))
        && journey.sequence > (terminatedByActor.get(actorId) ?? 0)) {
        terminatedByActor.set(actorId, journey.sequence);
        observeEnd(journey);
      }
    }
  });

  return {
    interval() {
      const mobility = mobilityTotals(), planner = plannerMetrics(), expiry = expiryMetrics();
      const canonical = { started: mobility.started - previousMobility.started, arrived: mobility.arrived - previousMobility.arrived,
        cancelled: mobility.cancelled - previousMobility.cancelled };
      const observed = { started: sumJourneyStarts(travel.byPurpose), arrived: sumJourneyTerminations(travel.byPurpose, 'arrived'),
        cancelled: sumJourneyTerminations(travel.byPurpose, 'cancelled') };
      const result = { travel: { ...travel, canonical, observed, exactCountCoverage: observed.started === canonical.started
        && observed.arrived === canonical.arrived && observed.cancelled === canonical.cancelled },
        planner: phase11 ? counterDelta(planner, previousPlanner) : null,
        expiry: phase11 ? counterDelta(expiry, previousExpiry) : null };
      travel = newTravelCounters(); previousMobility = mobility; previousPlanner = planner; previousExpiry = expiry;
      return result;
    },
    boundary: complete => observeHouseholdBoundary(sim, complete),
    dispose: off,
  };
}
