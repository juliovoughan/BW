import { describe, expect, it } from 'vitest';
import { ceilingGate, HISTORICAL_GATES, recoveryWindow } from '../tools/audit/phase142-report';
import { buyerConcentration, reportEvents, type ReportEvent } from '../tools/audit/phase142-report-events';

describe('Phase 14.2 comparison denominators', () => {
  it('accepts the exact historical control at the rounded threshold and rejects one excess observation', () => {
    const [critical, residents] = HISTORICAL_GATES.day4City;
    expect(ceilingGate('day4', { critical, residents, rate: critical / residents }, critical, residents).status).toBe('PASS');
    expect(ceilingGate('day4', { critical: critical + 1, residents, rate: (critical + 1) / residents }, critical, residents).status).toBe('FAILED');
    expect(ceilingGate('day4', null, critical, residents).status).toBe('NOT_VERIFIED');
  });

  it('requires a complete 24-hour post-peak window strictly below 10%', () => {
    const sample = (hour: number, critical: number, residents = 10) => ({ at: hour * 60, critical, residents });
    const observations = [sample(0, 9), ...Array.from({ length: 24 }, (_, i) => sample(i + 1, 1))];
    expect(recoveryWindow(observations)).toMatchObject({ status: 'NOT_REACHED', eligibleSamplesAfterPeak: 24 });
    const restored = [...observations, sample(25, 0)];
    expect(recoveryWindow(restored)).toMatchObject({ status: 'RECOVERED', fromHourEndpoint: 120,
      toHourEndpoint: 1500, hoursFromPeakToWindowEnd: 25, critical: 23, residents: 240 });
    expect(recoveryWindow(restored.filter(point => point.at !== 120))).toMatchObject({ status: 'NOT_REACHED' });
    expect(recoveryWindow([sample(0, 0), sample(1, 0)]).status).toBe('NO_CRITICAL_SAMPLE');
  });

  it('measures the top ceil of 10% of active buyers and leaves the ratio undefined on zero purchase', () => {
    const buyers = new Map(Array.from({ length: 11 }, (_, i) => [`npc-${i}`, i + 1]));
    expect(buyerConcentration(buyers)).toEqual({ buyerCount: 11, topBuyerCount: 2, purchasedUnits: 66, topPurchasedUnits: 21, share: 21 / 66 });
    expect(buyerConcentration(new Map()).share).toBeNull();
  });

  it('separates exact and temporal purchase links from candidate routes without physical departures', async () => {
    const tag = { actorRegionId: 'town', urbanResident: true, facilityRegionId: 'town', edible: true };
    const actorId = 'a', marketId = 'market';
    const leg = (observedAt: number, journeyId: string, stage: string, parentIntentId: string) => ({ channel: 'travel', observedAt,
      at: observedAt, actorId, targetId: marketId, stage, journeyId, parentIntentId, purpose: 'shop', parentSource: 'pns', destination: { regionId: 'town' } });
    const events = [leg(1, 'quoted', 'quoted-leg-resolution', 'never-admitted'),
      leg(2, 'leg-1', 'accepted-leg', 'buy-1'), leg(3, 'leg-1', 'first-positive-progress', 'buy-1'),
      { channel: 'food-purchase', observedAt: 4, at: 4, actorId, marketId, intentId: 'buy-1', quantity: 10, populationObservation: tag },
      leg(5, 'leg-1', 'arrived', 'buy-1'),
      { channel: 'food-purchase', observedAt: 5, at: 5, actorId, marketId, intentId: 'buy-1', quantity: 2, populationObservation: tag },
      leg(6, 'leg-2', 'accepted-leg', 'buy-2'), leg(7, 'leg-2', 'first-positive-progress', 'buy-2'), leg(8, 'leg-2', 'arrived', 'buy-2'),
      { channel: 'food-purchase', observedAt: 8, at: 8, actorId, marketId, quantity: 1, populationObservation: tag },
      leg(9, 'leg-3', 'accepted-leg', 'buy-3'), leg(10, 'leg-3', 'cancelled', 'buy-3'),
    ] as const satisfies readonly ReportEvent[];
    const input = { manifest: { startTime: 0, boundary: { time: 1440 }, config: { durationMinutes: 1440 } },
      async *rows() { yield* events; } } as unknown as Parameters<typeof reportEvents>[0];
    const report = await reportEvents(input);
    expect(report.groups.full?.totals).toMatchObject({ acceptedLegs: 3, physicalPnsShopLegs: 2, cancelledBeforePhysicalMovement: 1,
      pnsShopLegsWithExactPurchaseLink: 1, pnsShopExactLinkedPurchasedUnits: 2, shopLegsWithTemporalPurchaseLink: 1, edibleUnitsPurchased: 13 });
    expect(report.groups['full|town']?.buyerConcentration.purchasedUnits).toBe(13);
  });

  it('links real eat recovery receipts to one uniquely matching failed purchase checkout', async () => {
    const actorId = 'a', marketId = 'market', reason = 'ITEM_UNAVAILABLE';
    const fail = (at: number, intentId: string, failureId: string, targetId = marketId) => ({
      channel: 'arp-failure', at, observedAt: at, actorId, intentId, failureId, action: 'eat', reason, targetId,
    });
    const checkout = (at: number, intentId: string, suspensionReason = reason) => ({
      channel: 'food-checkout-summary', at, observedAt: at, actorId, intentId, suspensionReason, marketId,
    });
    const events = [
      fail(1, 'buy-1', 'failure-1'), checkout(1, 'buy-1'),
      fail(2, 'buy-2', 'failure-2', 'other-market'), checkout(2, 'buy-2'),
      fail(3, 'buy-3', 'failure-3'), checkout(3, 'buy-3', 'SHOP_CLOSED'),
      fail(4, 'buy-4', 'failure-4'), checkout(4, 'buy-4'), checkout(4, 'buy-4'),
      fail(5, 'buy-5', 'failure-5'), fail(5, 'buy-5', 'failure-6'), checkout(5, 'buy-5'),
    ] as const satisfies readonly ReportEvent[];
    const input = { manifest: { startTime: 0, boundary: { time: 1440 }, config: { durationMinutes: 1440 } },
      async *rows() { yield* events; } } as unknown as Parameters<typeof reportEvents>[0];
    const report = await reportEvents(input);
    expect(report.groups.full?.totals).toMatchObject({ arpFailures: 6, checkoutCalls: 6, arpFailuresLinkedToUniqueCheckout: 1 });
  });
});
