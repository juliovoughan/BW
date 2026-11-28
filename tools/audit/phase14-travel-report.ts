import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { confirmedPhase14Evidence } from './phase14-read';

interface FoodStop { destinationId: string; purpose: string; latestArrivalAt: number }
interface TravelEvent {
  stage?: string; observedAt: number; at: number; channel: string; kind?: string;
  actorId?: string; journeyId?: string; intentId?: string; intentSource?: string; parentIntentId?: string;
  parentSource?: string; parentType?: string; purpose?: string; source?: string; targetId?: string;
  priorityTier?: number; plannedMetres?: number; progressMetres?: number; consolidated?: boolean;
  foodStop?: FoodStop; positiveCoordinates?: boolean; marketId?: string; businessId?: string; from?: number;
  quotedQuantity?: number; acceptedPurchases?: number; reason?: string; suspensionReason?: string;
  retryAt?: number; beforeRetryAt?: boolean; after?: string;
}
interface Journey {
  acceptance: TravelEvent;
  departure?: TravelEvent;
  arrival?: TravelEvent;
  cancellation?: TravelEvent;
  delays: number;
}
interface Marker {
  at: number; from: number; actorId: string; targetId?: string; intentId?: string;
  kind: 'checkout' | 'purchase' | 'work' | 'resume' | 'failure';
  success?: boolean; reason?: string; retryAt?: number;
}
interface Hour {
  at: number;
  elapsed: number;
  canonicalCounters: { mobility: { journeysStarted: number; journeysArrived: number; journeysCancelled: number } };
  travelAndFood: { observerFaults: unknown[]; counters: Record<string, number> };
}
const increment = (map: Map<string, number>, key: string, delta = 1) => map.set(key, (map.get(key) ?? 0) + delta);
const entries = (map: Map<string, number>) => Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
const byTime = (a: Marker, b: Marker) => a.at - b.at;

export async function analyseTravel(directory: string, pilot = false) {
  const evidence = await confirmedPhase14Evidence(directory), { manifest } = evidence;
  assert.equal(manifest.status, 'PASSED');
  if (!pilot) {
    assert.equal(manifest.config.population, 3000);
    assert(manifest.config.durationMinutes >= 7200);
  }
  const hours: Hour[] = [];
  const totals = new Map<string, number>();
  for await (const hour of evidence.rows<Hour>('hourly')) {
    assert.equal(hour.at, manifest.startTime + 60 * hours.length);
    assert.equal(hour.travelAndFood.observerFaults.length, 0);
    hours.push(hour);
    for (const [key, count] of Object.entries(hour.travelAndFood.counters)) increment(totals, key, count);
  }
  assert.equal(hours.length, 1 + manifest.config.durationMinutes / 60);

  const legs = new Map<string, Journey>(), markersByActor = new Map<string, Marker[]>();
  const allRecords = new Map<string, number>(), unlinked = new Map<string, number>();
  const addMarker = (event: TravelEvent, kind: Marker['kind'], targetId?: string) => {
    if (!event.actorId) { increment(unlinked, kind); return; }
    const record = markersByActor.get(event.actorId) ?? [];
    record.push({ at: event.at, from: typeof event.from === 'number' ? event.from : event.at, actorId: event.actorId,
      targetId, intentId: event.intentId ?? undefined, kind, success: kind === 'checkout' ? (event.acceptedPurchases ?? 0) > 0 : undefined,
      reason: event.suspensionReason ?? event.reason ?? undefined, retryAt: event.retryAt ?? undefined });
    markersByActor.set(event.actorId, record);
  };
  for await (const event of evidence.rows<TravelEvent>('events')) {
    increment(allRecords, event.channel);
    if (event.channel === 'food-purchase') addMarker(event, 'purchase', event.marketId);
    if (event.channel === 'food-checkout-summary') addMarker(event, 'checkout', event.marketId);
    if (event.channel === 'food-work') addMarker(event, 'work', event.businessId);
    if (event.channel === 'arp-wake' && event.kind === 'intent-resumed') addMarker(event, 'resume', event.targetId);
    if (event.channel === 'arp-failure') addMarker(event, 'failure', event.targetId);
    if (event.channel !== 'travel' || !event.stage || !['accepted-leg', 'first-positive-progress', 'arrived', 'cancelled', 'delayed'].includes(event.stage)) continue;
    const id = event.journeyId;
    if (event.stage === 'accepted-leg') {
      assert(id && event.actorId && !legs.has(id), `Invalid or reused journey ID ${id}`);
      legs.set(id, { acceptance: event, delays: 0 });
    } else {
      const leg = id ? legs.get(id) : undefined;
      if (!leg) { increment(unlinked, event.stage); continue; }
      if (event.stage === 'delayed') { leg.delays++; continue; }
      const field = event.stage === 'arrived' ? 'arrival' : event.stage === 'cancelled' ? 'cancellation' : 'departure';
      assert.equal(leg[field], undefined, `Duplicate ${event.stage} for ${id}`);
      assert(event.at >= leg.acceptance.at);
      leg[field] = event;
    }
  }

  const byActor = new Map<string, Journey[]>();
  for (const leg of legs.values()) {
    const who = leg.acceptance.actorId!;
    const group = byActor.get(who) ?? [];
    group.push(leg);
    byActor.set(who, group);
  }
  const starts = new Map<string, number>(), sources = new Map<string, number>(), byDay = new Map<string, number>();
  const statuses = new Map<string, number>(), outcomes = new Map<string, number>(), metres = new Map<string, number>();
  const topActors: { actorId: string; moved: number; byPurpose: Record<string, number> }[] = [];
  const focal: Record<string, object[]> = {};
  const linkedShopIntent = new Map<string, number>();
  let positiveCoordinates = 0, startedMovement = 0, arrivals = 0, cancellations = 0, nonmovingArrivals = 0;
  let confirmedStops = 0, keptContinuations = 0, completedContinuations = 0, multiLegActions = 0, laterLegsOfSameAction = 0;
  const reports = new Map<string, object[]>();

  for (const [actorId, group] of byActor) {
    group.sort((a, b) => a.acceptance.at - b.acceptance.at);
    const marks = (markersByActor.get(actorId) ?? []).sort(byTime);
    const timeline: object[] = [];
    const purposes = new Map<string, number>();
    let actorMoved = 0, markerStart = 0;
    for (let i = 0; i < group.length; i++) {
      const leg = group[i]!, event = leg.acceptance, nextLeg = group[i + 1];
      const target = event.targetId, purpose = event.purpose ?? 'unattributed', source = event.parentSource ?? event.intentSource ?? event.source ?? 'unattributed';
      const start = leg.arrival?.at ?? leg.cancellation?.at ?? event.at;
      const end = Math.min(start + 120, nextLeg?.acceptance.at ?? manifest.targetTime);
      while (markerStart < marks.length && marks[markerStart]!.at < start) markerStart++;
      const linked = [];
      for (let m = markerStart; m < marks.length && marks[m]!.at <= end; m++) {
        const mark = marks[m]!;
        if (mark.intentId && (mark.intentId === event.intentId || mark.intentId === event.parentIntentId)
          || target && mark.targetId === target) linked.push(mark);
      }

      if (leg.arrival) arrivals++;
      if (leg.cancellation) cancellations++;
      if (leg.arrival && !leg.departure) nonmovingArrivals++;
      if (!leg.departure) {
        increment(statuses, leg.arrival ? 'arrived-without-positive-progress' :
          leg.cancellation ? 'cancelled-without-positive-progress' : 'admitted-without-observed-progress');
        continue;
      }
      assert(!leg.arrival || !leg.cancellation, 'Leg cannot both arrive and be cancelled');
      startedMovement++;
      actorMoved++;
      if (leg.departure.positiveCoordinates) positiveCoordinates++;
      const day = Math.max(1, Math.ceil((leg.departure.at - manifest.startTime) / 1440));
      increment(byDay, `${day}|${purpose}`);
      increment(starts, purpose);
      increment(sources, `${purpose}|${source}`);
      increment(purposes, purpose);
      increment(metres, purpose, leg.arrival?.progressMetres ?? leg.cancellation?.progressMetres ?? leg.departure.progressMetres ?? 0);
      if (leg.delays > 0) increment(statuses, 'legs-with-delay');
      const status = leg.arrival ? 'arrived' : leg.cancellation ? 'cancelled' : 'in-flight-or-unresolved';
      increment(statuses, status);
      let outcome = status;
      const purchase = linked.find(mark => mark.kind === 'purchase');
      const attempted = linked.find(mark => mark.kind === 'checkout' && mark.reason);
      const shift = linked.find(mark => mark.kind === 'work' && mark.from >= start);
      if (leg.arrival) {
        if (purpose === 'shop') outcome = purchase ? 'purchase-linked'
          : attempted ? `checkout-suspended:${attempted.reason}` : 'arrival-without-linked-purchase';
        else if (purpose === 'work') outcome = shift ? 'payroll-linked' : 'arrival-without-linked-payroll';
        else if (purpose === 'home') outcome = 'home-arrival';
        else outcome = `${purpose}-arrival-without-traced-activity`;
      }
      increment(outcomes, `${purpose}|${outcome}`);
      if (purpose === 'shop' && event.parentIntentId) {
        increment(linkedShopIntent, event.parentIntentId);
        const resumed = marks.find(mark => mark.kind === 'resume' && mark.intentId === event.parentIntentId && mark.at <= event.at);
        if (resumed) increment(statuses, 'food-leg-following-observed-intent-resume');
      }
      const stop = event.foodStop;
      if (stop) {
        confirmedStops++;
        if (nextLeg?.acceptance.targetId === stop.destinationId && nextLeg?.acceptance.purpose === stop.purpose) {
          keptContinuations++;
          if (nextLeg.arrival) completedContinuations++;
          if (nextLeg.arrival && nextLeg.arrival.at <= stop.latestArrivalAt) increment(statuses, 'consolidated-continuation-within-commitment');
        }
      }
      timeline.push({ at: event.at, firstMovement: leg.departure.at, arrival: leg.arrival?.at ?? null, cancellation: leg.cancellation?.at ?? null,
        journeyId: event.journeyId, source, purpose, parentIntentId: event.parentIntentId, target, outcome, delays: leg.delays,
        consolidation: stop ?? null, linked });
    }
    if (actorMoved) {
      topActors.push({ actorId, moved: actorMoved, byPurpose: entries(purposes) });
      reports.set(actorId, timeline);
    }
  }

  for (const count of linkedShopIntent.values()) if (count > 1) {
    multiLegActions++;
    laterLegsOfSameAction += count - 1;
  }
  topActors.sort((a, b) => b.moved - a.moved || a.actorId.localeCompare(b.actorId));
  for (const value of topActors.slice(0, 8)) focal[value.actorId] = reports.get(value.actorId)!;
  const initial = hours[0]!.canonicalCounters.mobility, final = hours.at(-1)!.canonicalCounters.mobility;
  const canonical = { accepted: final.journeysStarted - initial.journeysStarted, arrived: final.journeysArrived - initial.journeysArrived,
    cancelled: final.journeysCancelled - initial.journeysCancelled };
  assert.equal(legs.size, canonical.accepted);
  assert.equal(arrivals + (unlinked.get('arrived') ?? 0), canonical.arrived);
  assert.equal(cancellations + (unlinked.get('cancelled') ?? 0), canonical.cancelled);
  assert.equal(startedMovement + (unlinked.get('first-positive-progress') ?? 0), totals.get('legsFirstPositiveProgress') ?? 0);
  return {
    runId: manifest.runId, config: manifest.config, source: manifest.source, confirmedHours: hours.length - 1, boundaries: evidence.boundaries,
    observed: { acceptedLegs: legs.size, firstPositiveProgressLegs: startedMovement, legsWithCoordinateChanges: positiveCoordinates,
      fullPhysicalLegArrivals: arrivals, cancelledLegs: cancellations, zeroOrUnobservedMovementArrivals: nonmovingArrivals,
      byPurpose: entries(starts), byPurposeAndSource: entries(sources), byDayAndPurpose: entries(byDay), progressedMetresByPurpose: entries(metres),
      lifecycleStatus: entries(statuses), followup: entries(outcomes), canonical,
      observedConsolidatedShopStops: confirmedStops, observedOnwardLegsFromStops: keptContinuations, observedCompletedOnwardLegs: completedContinuations,
      foodIntentsWithMultipleLegs: multiLegActions, additionalLegsWithSameFoodIntent: laterLegsOfSameAction,
      unlinked: entries(unlinked), telemetryRows: entries(allRecords), observerCounters: entries(totals) },
    topActors: topActors.slice(0, 8), focal,
  };
}

const args = argumentsMap();
const mode12 = args.get('phase12'), mode13 = args.get('phase13'), output = args.get('output');
assert(mode12 && mode13 && output, 'Use --phase12 PATH --phase13 PATH --output NEW_JSON [--pilot true]');
const pilot = args.get('pilot') === 'true';
const phase12 = await analyseTravel(resolve(mode12), pilot), phase13 = await analyseTravel(resolve(mode13), pilot);
assert.equal(phase12.config.seed, phase13.config.seed);
assert.equal(phase12.confirmedHours, phase13.confirmedHours);
const delta = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(
  [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map(key => [key, (b[key] ?? 0) - (a[key] ?? 0)]));
const compare = { firstProgress: phase13.observed.firstPositiveProgressLegs - phase12.observed.firstPositiveProgressLegs,
  purpose: delta(phase12.observed.byPurpose, phase13.observed.byPurpose),
  purposeAndSource: delta(phase12.observed.byPurposeAndSource, phase13.observed.byPurposeAndSource),
  dayAndPurpose: delta(phase12.observed.byDayAndPurpose, phase13.observed.byDayAndPurpose),
  followup: delta(phase12.observed.followup, phase13.observed.followup),
};
assert.equal(Object.values(compare.purpose).reduce((n, value) => n + value, 0), compare.firstProgress);
const result = { status: 'PASSED', pilot, phase12, phase13, compare,
  limitations: {
    journeys: 'An accepted ID represents one physical leg. Positive route progress and coordinate changes are counted separately. A corroborated foodStop and onward leg are a two-leg itinerary.',
    followup: 'Linked outcome uses same actor and parent intent or destination, after arrival and before next leg and at most 120 minutes. Payroll also requires its work segment to start after arrival. No follow-up is not assumed to be a failed or wasted trip.',
    social: 'Social purpose and arrival are observable; this instrument does not attribute a social encounter outcome to every such arrival.',
    retry: 'Multiple legs for the same purchase intent and legs after observed retoma are separate conservative indicators. Dedup, intended route quotes and absence of resolved outcome cannot establish retry waste.',
  } };
await mkdir(join(resolve(output), '..'), { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
