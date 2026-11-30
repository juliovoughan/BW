import assert from 'node:assert/strict';
import type { confirmedPhase14Evidence } from './phase14-read';

export type Counts = Record<string, number>;
export const add = (counts: Counts, key: string, amount = 1) => { counts[key] = (counts[key] ?? 0) + amount; };

export interface ReportEvent {
  channel: string; observedAt: number; at: number; stage?: string; kind?: string;
  eventSequence?: number; actorId?: string; marketId?: string; businessId?: string; targetId?: string; goodId?: string;
  intentId?: string; parentIntentId?: string; source?: string; parentSource?: string; intentSource?: string;
  journeyId?: string; purpose?: string; carryIn?: boolean; destination?: { regionId: string };
  foodStop?: { destinationId: string; purpose: string; latestArrivalAt: number };
  quantity?: number; quotedQuantity?: number; acceptedPurchases?: number; suspensionReason?: string;
  actualCostCents?: number | null; receiptMatchStatus?: string; pantry?: boolean;
  from?: number; to?: number; paidCents?: number | null;
  failureId?: string; reason?: string; repetitions?: number; classification?: string; condition?: string;
  retryAt?: number; intentRetryAt?: number; arpRetryAt?: number; beforeRetryAt?: boolean;
  trigger?: { kind: string }; after?: string; action?: string; purchaseTransfers?: unknown[];
  populationObservation?: { actorRegionId: string | null; urbanResident: boolean; facilityRegionId: string | null; edible?: boolean };
}
interface Leg { admitted: ReportEvent; departure?: ReportEvent; arrival?: ReportEvent; cancellation?: ReportEvent; delays: number }

export const runDay = (at: number, start: number) => Math.max(0, Math.ceil((at - start) / 1440));

export function buyerConcentration(buyers: ReadonlyMap<string, number>) {
  const cases = [...buyers].sort(([aId, a], [bId, b]) => b - a || (aId < bId ? -1 : aId === bId ? 0 : 1));
  const buyerCount = cases.length;
  const topBuyerCount = Math.ceil(buyerCount / 10);
  const purchasedUnits = cases.reduce((n, [, units]) => n + units, 0);
  const topPurchasedUnits = cases.slice(0, topBuyerCount).reduce((n, [, units]) => n + units, 0);
  return { buyerCount, topBuyerCount, purchasedUnits, topPurchasedUnits, share: purchasedUnits ? topPurchasedUnits / purchasedUnits : null };
}

const use = <T>(map: Map<string, T>, key: string, create: () => T) => {
  if (!map.has(key)) map.set(key, create());
  return map.get(key)!;
};

function eventAggregation() {
  return { totals: {} as Counts, quotes: {} as Counts, acquired: {} as Counts, byReason: {} as Counts,
    actorIds: new Set<string>(), intentIds: new Set<string>(), conditionIds: new Set<string>(),
    purchaseBuyers: new Map<string, number>() };
}
type EventAggregation = ReturnType<typeof eventAggregation>;

function serialEventGroup(group: EventAggregation) {
  return { totals: group.totals, quotedQuantityDistribution: group.quotes, purchasedQuantityDistribution: group.acquired,
    arpReasons: group.byReason, uniqueFailureActors: group.actorIds.size, uniqueFailureIntents: group.intentIds.size,
    uniqueStoredActorConditions: group.conditionIds.size, buyerConcentration: buyerConcentration(group.purchaseBuyers) };
}

/** Extract transactional effects from accepted commands plus travel lifecycle
 * events. Evidence without an exact chain is kept separate from gate ratios. */
export async function reportEvents(evidence: Awaited<ReturnType<typeof confirmedPhase14Evidence>>) {
  const { startTime: start, boundary, config } = evidence.manifest;
  const groups = new Map<string, EventAggregation>();
  const legs = new Map<string, Leg>(), byActor = new Map<string, Leg[]>(), purchasesByActor = new Map<string, ReportEvent[]>();
  const checkoutsByActor = new Map<string, ReportEvent[]>(), workPaymentsByActor = new Map<string, ReportEvent[]>();
  const failureIds = new Set<string>(), checkoutScopedFailureKeys = new Map<string, ReportEvent[]>();
  const unresolvedTravel: Counts = {};
  const duplicateGuard = new Set<number>();
  let lastEventAt: number | undefined;
  const window = Math.ceil(config.durationMinutes / 1440);
  const scopes = (day: number) => day === 0 ? ['opening'] : [day <= 5 && window >= 5 ? 'first-five-days' : null, 'full', `day-${day}`].filter((key): key is string => key !== null);
  const groupEntries = (day: number, region: string | null | undefined) => scopes(day).flatMap(scope => [
    { scope, group: use(groups, scope, eventAggregation) },
    { scope, group: use(groups, `${scope}|${region ?? 'unattributed'}`, eventAggregation) },
  ]);
  const eventGroups = (day: number, region: string | null | undefined) => groupEntries(day, region).map(entry => entry.group);
  const scopeGroups = (event: ReportEvent, facility = false) => eventGroups(runDay(event.observedAt, start),
    facility ? event.populationObservation?.facilityRegionId : event.populationObservation?.actorRegionId);
  const checkoutKey = (event: ReportEvent, marketId: string, reason: string) =>
    JSON.stringify([event.observedAt, event.actorId, event.intentId, marketId, reason]);

  for await (const event of evidence.rows<ReportEvent>('events')) {
    if (lastEventAt !== event.observedAt) { duplicateGuard.clear(); lastEventAt = event.observedAt; }
    if (event.eventSequence !== undefined) {
      // Resume may restart eventSequence but no turn/event runs at the
      // confirmed opening boundary. A collision within a minute is suspect.
      assert(!duplicateGuard.has(event.eventSequence), 'Duplicate event sequence in an observed minute');
      duplicateGuard.add(event.eventSequence);
    }
    const actor = event.actorId;
    if (event.channel === 'travel') {
      const id = event.journeyId;
      if (event.stage === 'accepted-leg') {
        assert(id && actor && !legs.has(id), `Invalid or reused leg ID ${id}`);
        const leg = { admitted: event, delays: 0 };
        legs.set(id, leg);
        use(byActor, actor, () => []).push(leg);
      } else if (event.stage === 'first-positive-progress' || event.stage === 'arrived' || event.stage === 'cancelled' || event.stage === 'delayed') {
        const leg = id ? legs.get(id) : undefined;
        if (!leg) { add(unresolvedTravel, `${event.stage}:${event.carryIn ? 'carry-in' : 'unlinked'}`); continue; }
        if (event.stage === 'delayed') { leg.delays++; continue; }
        const field = event.stage === 'arrived' ? 'arrival' : event.stage === 'cancelled' ? 'cancellation' : 'departure';
        assert(!leg[field], `Duplicate ${field} for ${id}`);
        leg[field] = event;
      }
    } else if (event.channel === 'food-purchase' && actor) {
      const units = event.quantity ?? 0;
      const edible = event.populationObservation?.edible;
      if (edible === true) use(purchasesByActor, actor, () => []).push(event);
      for (const group of scopeGroups(event, true)) {
        if (edible === undefined) add(group.totals, 'purchasesWithoutEdibilityTag');
        if (edible !== true) continue;
        add(group.totals, 'ediblePurchases');
        add(group.totals, 'edibleUnitsPurchased', units);
        add(group.acquired, `${units}`);
        if (event.populationObservation!.urbanResident) {
          group.purchaseBuyers.set(actor, (group.purchaseBuyers.get(actor) ?? 0) + units);
        }
        if (typeof event.actualCostCents === 'number' && event.receiptMatchStatus === 'UNIQUE') add(group.totals, 'linkedPurchaseCents', event.actualCostCents);
        else add(group.totals, 'purchasesWithoutUniquePaymentLink');
      }
    } else if (event.channel === 'food-checkout-summary' && actor) {
      use(checkoutsByActor, actor, () => []).push(event);
      for (const group of scopeGroups(event, true)) {
        add(group.totals, 'checkoutCalls');
        if (event.quotedQuantity != null) {
          add(group.quotes, `${event.quotedQuantity}`); add(group.totals, 'quotedUnits', event.quotedQuantity);
        } else add(group.totals, 'checkoutCallsWithoutCommittedQuote');
        if (event.suspensionReason) add(group.totals, `checkoutSuspension:${event.suspensionReason}`);
      }
    } else if (event.channel === 'food-consume' || event.channel === 'food-work') {
      if (event.channel === 'food-work' && actor && event.businessId && typeof event.from === 'number') {
        use(workPaymentsByActor, actor, () => []).push(event);
      }
      for (const group of scopeGroups(event, event.channel === 'food-work')) {
        if (event.channel === 'food-consume') {
          add(group.totals, 'edibleUnitsConsumed', event.quantity ?? 0);
          add(group.totals, event.pantry ? 'pantryUnitsConsumed' : 'otherUnitsConsumed', event.quantity ?? 0);
        } else {
          add(group.totals, 'workPaymentCommands');
          if (typeof event.paidCents === 'number') add(group.totals, 'workCents', event.paidCents);
          else add(group.totals, 'workCommandsWithoutPaymentAmount');
        }
      }
    } else if (event.channel === 'arp-failure' && event.failureId && actor) {
      const key = JSON.stringify([actor, event.failureId]);
      assert(!failureIds.has(key), 'Duplicate committed ARP failure receipt');
      failureIds.add(key);
      // The action engine emits a failed purchase as recovery for the eat need.
      if (event.intentId && event.action === 'eat' && event.targetId && event.reason) {
        use(checkoutScopedFailureKeys, checkoutKey(event, event.targetId, event.reason), () => []).push(event);
      }
      for (const group of scopeGroups(event)) {
        group.actorIds.add(actor);
        if (event.intentId) group.intentIds.add(JSON.stringify([actor, event.intentId]));
        if (event.condition) group.conditionIds.add(JSON.stringify([actor, event.condition]));
        add(group.totals, 'arpFailures');
        add(group.totals, event.classification ?? 'arpUnclassified');
        if ((event.repetitions ?? 0) > 1) add(group.totals, 'arpRepeated');
        if (event.arpRetryAt !== undefined && event.intentRetryAt !== undefined) {
          add(group.totals, event.arpRetryAt === event.intentRetryAt ? 'arpAlignedDeadline' : 'arpMismatchedDeadline');
        }
        add(group.byReason, event.reason ?? 'NOT_RECORDED');
      }
    } else if (event.channel === 'arp-wake' || event.channel === 'arp-outcome') {
      for (const group of scopeGroups(event)) {
        add(group.totals, `arp:${event.kind ?? 'untyped'}`);
        if (event.kind === 'intent-resumed') {
          const deadline = event.beforeRetryAt === true ? 'early' : event.beforeRetryAt === false ? 'due' : 'deadline-unknown';
          add(group.totals, `arpResume:${deadline}:${event.trigger?.kind ?? 'unattributed-trigger'}`);
        }
      }
    }
  }

  for (const checkouts of checkoutsByActor.values()) {
    const matching = new Map<string, ReportEvent[]>();
    for (const checkout of checkouts) {
      if (checkout.intentId && checkout.marketId && checkout.suspensionReason) {
        use(matching, checkoutKey(checkout, checkout.marketId, checkout.suspensionReason), () => []).push(checkout);
      }
    }
    for (const [key, observed] of matching) {
      const failures = checkoutScopedFailureKeys.get(key);
      if (failures?.length !== 1 || observed.length !== 1) continue;
      for (const group of scopeGroups(failures[0]!)) add(group.totals, 'arpFailuresLinkedToUniqueCheckout');
    }
  }

  const intentLegs = new Map<string, number>(), usedPurchases = new Set<ReportEvent>();
  for (const [actor, tripLegs] of byActor) {
    const purchases = purchasesByActor.get(actor) ?? [], checkouts = checkoutsByActor.get(actor) ?? [];
    const payments = workPaymentsByActor.get(actor) ?? [];
    let purchaseCursor = 0, checkoutCursor = 0, paymentCursor = 0;
    for (const [index, leg] of tripLegs.entries()) {
      const { admitted, departure, arrival, cancellation } = leg;
      assert(!arrival || !cancellation, 'Travel outcome conflicts');
      const purpose = admitted.purpose ?? 'unattributed';
      const destination = admitted.destination?.regionId;
      const source = admitted.parentSource ?? admitted.intentSource ?? admitted.source ?? 'unattributed';
      const day = runDay(departure?.observedAt ?? admitted.observedAt, start);
      const travelGroups = groupEntries(day, destination);
      for (const { group } of travelGroups) {
        add(group.totals, 'acceptedLegs');
        add(group.totals, cancellation ? 'cancelledLegs' : arrival ? 'arrivedLegs' : 'legsWithoutObservedTerminal');
        if (cancellation && !departure) add(group.totals, 'cancelledBeforePhysicalMovement');
        if (arrival && !departure) add(group.totals, 'arrivedWithoutMovementObservation');
        if (departure) {
          add(group.totals, 'physicalLegs');
          add(group.totals, `physicalLegs:${purpose}:${source}`);
          if (leg.delays) add(group.totals, 'physicalLegsWithDelay');
        }
      }
      const next = tripLegs[index + 1];
      if (departure && arrival && purpose === 'work' && admitted.targetId) {
        while (paymentCursor < payments.length && payments[paymentCursor]!.observedAt < arrival.observedAt) paymentCursor++;
        const end = Math.min(breakAfter(arrival.observedAt, next), boundary.time);
        let linked = false;
        for (let cursor = paymentCursor; cursor < payments.length && payments[cursor]!.observedAt <= end; cursor++) {
          const payment = payments[cursor]!;
          if (payment.businessId === admitted.targetId && payment.from! >= arrival.observedAt) { linked = true; break; }
        }
        for (const { group } of travelGroups) add(group.totals, linked ? 'workArrivalsWithLinkedPayroll' : 'workArrivalsWithoutLinkedPayroll');
      }
      if (!departure || purpose !== 'shop') continue;
      const pns = source === 'pns';
      const parent = admitted.parentIntentId ?? admitted.intentId;
      const key = parent ? JSON.stringify([actor, parent]) : undefined;
      const prior = key ? intentLegs.get(key) ?? 0 : 0;
      if (key) intentLegs.set(key, prior + 1);
      const target = admitted.targetId;
      const afterArrival = arrival?.observedAt;
      const followThrough = afterArrival === undefined ? 0 : Math.min(boundary.time, breakAfter(afterArrival, next));
      const exactPurchases: ReportEvent[] = [], approximatePurchases: ReportEvent[] = [];
      let suspendedCheckout: ReportEvent | undefined;
      if (afterArrival !== undefined && target) {
        while (purchaseCursor < purchases.length && purchases[purchaseCursor]!.observedAt < afterArrival) purchaseCursor++;
        for (let cursor = purchaseCursor; cursor < purchases.length && purchases[cursor]!.observedAt <= followThrough; cursor++) {
          const purchase = purchases[cursor]!;
          if (usedPurchases.has(purchase) || purchase.marketId !== target || before(purchase, arrival!) || next && before(next.admitted, purchase)) continue;
          if (parent && purchase.intentId === parent) exactPurchases.push(purchase);
          else approximatePurchases.push(purchase);
        }
        while (checkoutCursor < checkouts.length && checkouts[checkoutCursor]!.observedAt < afterArrival) checkoutCursor++;
        for (let cursor = checkoutCursor; cursor < checkouts.length && checkouts[cursor]!.observedAt <= followThrough; cursor++) {
          const checkout = checkouts[cursor]!;
          if (checkout.marketId === target && checkout.suspensionReason && !before(checkout, arrival!) && (!next || !before(next.admitted, checkout))) {
            suspendedCheckout = checkout;
            break;
          }
        }
      }
      const approximate = !exactPurchases.length && approximatePurchases.length === 1 ? approximatePurchases[0] : undefined;
      for (const purchase of exactPurchases) usedPurchases.add(purchase);
      if (approximate) usedPurchases.add(approximate);
      for (const { scope, group } of travelGroups) {
        const cutoff = scope === 'first-five-days' ? start + 5 * 1440 : boundary.time;
        const exactUnits = exactPurchases.filter(purchase => purchase.observedAt <= cutoff)
          .reduce((total, purchase) => total + (purchase.quantity ?? 0), 0);
        add(group.totals, 'physicalShopLegs');
        if (pns) {
          add(group.totals, 'physicalPnsShopLegs');
          if (exactUnits > 0) {
            add(group.totals, 'pnsShopLegsWithExactPurchaseLink');
            add(group.totals, 'pnsShopExactLinkedPurchasedUnits', exactUnits);
          }
        }
        if (key) add(group.totals, prior > 0 ? 'additionalLegOfSameShopIntent' : 'firstLegOfShopIntent');
        else add(group.totals, 'shopLegsWithoutIntentForChain');
        if (exactUnits > 0) { add(group.totals, 'shopLegsWithExactPurchaseLink'); add(group.totals, 'shopExactLinkedPurchasedUnits', exactUnits); }
        else if (approximate && approximate.observedAt <= cutoff) add(group.totals, 'shopLegsWithTemporalPurchaseLink');
        else if (suspendedCheckout && suspendedCheckout.observedAt <= cutoff) add(group.totals, 'shopLegsWithCheckoutSuspension');
        else add(group.totals, 'shopLegsWithoutLinkedResult');
        const stop = admitted.foodStop;
        if (stop) {
          add(group.totals, 'consolidatedStops');
          if (next && next.admitted.targetId === stop.destinationId && next.admitted.purpose === stop.purpose) {
            add(group.totals, 'consolidatedOnwardLegs');
            if (next.arrival && next.arrival.observedAt <= stop.latestArrivalAt) add(group.totals, 'consolidatedArrivalsWithinCommitment');
          }
        }
      }
    }
  }

  return { unresolvedTravel, groups: Object.fromEntries([...groups].map(([key, value]) => [key, serialEventGroup(value)])) };
}

function before(first: ReportEvent, second: ReportEvent) {
  return first.observedAt < second.observedAt || first.observedAt === second.observedAt
    && first.eventSequence !== undefined && second.eventSequence !== undefined && first.eventSequence < second.eventSequence;
}

function breakAfter(observedAt: number, next?: Leg) {
  return Math.min(observedAt + 120, next?.admitted.observedAt ?? Infinity);
}
