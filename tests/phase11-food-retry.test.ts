import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, CheckpointStore, freshFoodQuantity, MemoryCheckpointStorage, pantryInventoryId, parseSave, serializeSave, type PersonJourney, type Position, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { makeFoodPurchaseRetry } from '../packages/simulation/src/food/retry';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';
import { nodeSha256 } from '../tools/storage/node';

const resident = 'npc-00003';
const marketId = 'work-coast-0001';
const bread = 'bread';

function apply(sim: Simulation, ...commands: WorldCommand[]) {
  const resolution = sim.resolver.resolve([{ id: `food-retry-fixture:${sim.world.revision}`, source: 'food-retry-fixture', priority: 100, commands }]);
  expect(resolution.rejected).toEqual([]);
}

function transfer(fromId: string, toId: string, quantity: number, goodId = bread): WorldCommand {
  return { type: 'food.transfer', fromId, toId, goodId, quantity };
}

function advance(sim: Simulation, minutes: number) {
  sim.advance(minutes, { interruptible: false });
}

function setIdle(sim: Simulation, position: Position, hunger?: number) {
  const now = sim.world.time;
  apply(sim,
    { type: 'entity.move', actorId: resident, to: position, reason: 'Controlled observation position' },
    { type: 'citizen.update', citizenId: resident, patch: {
      activity: { kind: 'idle', startedAt: now, until: now + 1 }, nextDecisionAt: now + 1,
      ...(hunger === undefined ? {} : { lastUpdateAt: now, needs: { hunger, energy: 100, social: 100, safety: 100 } }),
    } });
}

function trace(sim: Simulation) {
  const shopDepartures: PersonJourney[] = [];
  const purchases: number[] = [];
  const meals: number[] = [];
  const account = sim.world.citizens[resident]!.accountId;
  let transactionsRead = sim.world.transactions.length;
  sim.bus.on('world.changed', event => {
    for (; transactionsRead < sim.world.transactions.length; transactionsRead++) {
      const payment = sim.world.transactions[transactionsRead]!;
      if (payment.from === account && payment.reason.startsWith('Purchase:')) purchases.push(payment.at);
    }
    if (!event.actorIds?.includes(resident)) return;
    if (event.commands.includes('economic.consume')) meals.push(event.at);
    const trip = sim.world.mobility?.journeys[resident];
    if (event.commands.includes('mobility.travel') && trip?.purpose === 'shop') shopDepartures.push(structuredClone(trip));
  });
  return { shopDepartures, purchases, meals };
}

function readyAtEmptyCounter(recovery = true) {
  const sim = Simulation.create({ seed: 'phase11-deferred-food-purchase', workload: 'phase11', population: 10, recovery });
  const { world } = sim, citizen = world.citizens[resident]!, market = world.buildings[marketId]!;
  const region = world.regions[market.position.regionId]!;
  const before = conservedTotals(world);
  const withdrawals = [marketId, resident].flatMap(owner => Object.entries(world.life!.inventories[owner] ?? {})
    .filter(([good, quantity]) => quantity > 0 && world.life!.goods[good]!.nutrition >= 10)
    .map(([good, quantity]) => transfer(owner, 'world', quantity, good)));
  const flour = world.life!.inventories[marketId]?.flour ?? 0;
  apply(sim,
    { type: 'job.assign', actorId: resident, contract: null },
    { type: 'region.update', regionId: region.id, patch: { flood: 0, fire: 0, weather: { ...region.weather, condition: 'clear', stormUntil: 0 } } },
    { type: 'money.transfer', from: 'treasury', to: citizen.accountId, amountCents: 50000, reason: 'Control for available funds' },
    ...withdrawals,
    ...(flour ? [{ type: 'goods.adjust' as const, ownerId: marketId, goodId: 'flour', delta: -flour, reason: 'Control production during the retry window' },
      { type: 'goods.adjust' as const, ownerId: 'world', goodId: 'flour', delta: flour, reason: 'Preserve flour in a separate store' }] : []));
  setIdle(sim, market.position, 96);
  expect(freshFoodQuantity(world, marketId, bread)).toBe(0);
  expect(freshFoodQuantity(world, resident, bread)).toBe(0);
  return { sim, market, before, traces: trace(sim) };
}

function pendingPurchase(recovery = true) {
  const fixture = readyAtEmptyCounter(recovery);
  const { sim } = fixture;
  try {
    advance(sim, 1);
    const pending = sim.world.citizens[resident]!.foodPurchaseRetry;
    expect(pending).toMatchObject({ marketId, reason: 'ITEM_UNAVAILABLE', failedAt: sim.world.time, retryAt: sim.world.time + 30, level: 5, priority: 'CRITICAL' });
    expect(fixture.traces.purchases).toEqual([]);
    if (!pending) throw new Error('Expected the observed stockout to defer the real purchase');
    return { ...fixture, pending };
  } catch (error) { sim.dispose(); throw error; }
}

function valid(sim: Simulation, before: ReturnType<typeof conservedTotals>) {
  expect(sim.bus.errors).toEqual([]);
  assertWorldIntegrity(sim.world);
  assertConserved(sim.world, before);
}

describe('Phase 11 deferred food purchase in the scheduled city', () => {
  it('waits for the deadline when replenishment is remote and preserves the single intent across both save formats and split advances', async () => {
    const { sim, market, pending, traces, before } = pendingPurchase();
    let restored: Simulation | undefined, segmented: Simulation | undefined;
    try {
      setIdle(sim, { ...market.position, x: market.position.x + 200 });
      apply(sim, transfer('world', marketId, 8));
      const save = serializeSave(sim.snapshot());
      restored = Simulation.fromSave(parseSave(save));
      expect(restored.world.citizens[resident]!.foodPurchaseRetry).toEqual(pending);
      expect(serializeSave(restored.snapshot())).toBe(save);
      const checkpoints = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await sim.checkpoint(checkpoints, 'deferred-food');
      segmented = (await Simulation.fromCheckpoint(checkpoints, 'deferred-food'))!;
      expect(serializeSave(segmented.snapshot())).toBe(save);
      const replay = trace(restored);
      const beforeDeadline = pending.retryAt - sim.world.time - 1;
      advance(sim, beforeDeadline);
      advance(restored, 7);
      advance(restored, beforeDeadline - 7);
      expect(traces.shopDepartures).toEqual([]);
      expect(replay.shopDepartures).toEqual([]);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toEqual(pending);
      expect(sim.world.citizens[resident]!.activity).toMatchObject({ kind: 'idle', until: pending.retryAt });
      advance(sim, 12);
      advance(restored, 12);
      expect(traces.shopDepartures).toHaveLength(1);
      expect(traces.shopDepartures[0]).toMatchObject({ destinationId: marketId, startedAt: pending.retryAt });
      expect(traces.purchases).toHaveLength(1);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toBeUndefined();
      expect(replay.purchases).toEqual(traces.purchases);
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
      advance(segmented, beforeDeadline + 12);
      expect(serializeSave(segmented.snapshot())).toBe(serializeSave(sim.snapshot()));
      valid(sim, before); valid(restored, before); valid(segmented, before);
    } finally { sim.dispose(); restored?.dispose(); segmented?.dispose(); }
  });

  it('advances an observed eligible retry before its deadline and buys once after the actual journey', () => {
    const { sim, market, pending, traces, before } = pendingPurchase(false);
    try {
      const nearby = { ...market.position, x: market.position.x + 40 };
      setIdle(sim, nearby);
      apply(sim, transfer('world', marketId, 6));
      advance(sim, 1);
      expect(traces.shopDepartures).toHaveLength(1);
      const departure = traces.shopDepartures[0]!;
      expect(departure).toMatchObject({ origin: nearby, destinationId: marketId, purpose: 'shop' });
      expect(departure.startedAt).toBeLessThan(pending.retryAt);
      expect(traces.purchases).toEqual([]);
      advance(sim, 6);
      expect(traces.purchases).toHaveLength(1);
      expect(traces.purchases[0]).toBeGreaterThanOrEqual(departure.eta);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toBeUndefined();
      expect(sim.recovery.actor(resident)).toBeUndefined();
      valid(sim, before);
    } finally { sim.dispose(); }
  });

  it('keeps an in-progress shift through the deadline and retries once, including when ARP is enabled', () => {
    const { sim, pending, traces, before } = pendingPurchase();
    try {
      const now = sim.world.time;
      const endsAt = pending.retryAt + 10;
      apply(sim,
        { type: 'job.assign', actorId: resident, contract: { actorId: resident, workplaceId: marketId,
          startMinute: now % 1440, endMinute: endsAt % 1440, wageCentsPerMinute: 25, experience: 0 } },
        { type: 'citizen.update', citizenId: resident, patch: {
          activity: { kind: 'working', startedAt: now, until: endsAt, targetId: marketId }, nextDecisionAt: endsAt,
        } },
        transfer('world', marketId, 8));
      advance(sim, endsAt - now - 1);
      expect(sim.world.citizens[resident]!.activity).toMatchObject({ kind: 'working', until: endsAt });
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toEqual(pending);
      expect(traces.purchases).toEqual([]);
      advance(sim, 9);
      expect(traces.purchases).toHaveLength(1);
      expect(traces.purchases[0]).toBeGreaterThanOrEqual(endsAt);
      expect(traces.shopDepartures).toEqual([]);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toBeUndefined();
      valid(sim, before);
    } finally { sim.dispose(); }
  });

  it('finishes a sufficient owned meal and clears the pending purchase instead of making another trip', () => {
    const { sim, traces, pending, before } = pendingPurchase();
    try {
      const citizen = sim.world.citizens[resident]!;
      const home = sim.world.buildings[citizen.homeId]!;
      setIdle(sim, home.position, 86);
      apply(sim, transfer('world', resident, 1), { type: 'pantry.store', actorId: resident, goodId: bread, quantity: 1 });
      const pantry = pantryInventoryId(resident, citizen.homeId);
      expect(freshFoodQuantity(sim.world, pantry, bread)).toBe(1);
      advance(sim, 1);
      expect(sim.world.citizens[resident]!.activity.kind).toBe('eating');
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toEqual(pending);
      const mealEndsAt = sim.world.citizens[resident]!.activity.until;
      advance(sim, pending.retryAt - sim.world.time + 1);
      expect(traces.meals).toEqual([mealEndsAt]);
      expect(traces.shopDepartures).toEqual([]);
      expect(traces.purchases).toEqual([]);
      expect(freshFoodQuantity(sim.world, pantry, bread)).toBe(0);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toBeUndefined();
      valid(sim, before);
    } finally { sim.dispose(); }
  });

  it('uses the known opening after a real closed counter failure', () => {
    const { sim: initial, before } = readyAtEmptyCounter(false);
    let sim: Simulation | undefined;
    try {
      const save = initial.snapshot();
      const opensAt = save.world.time + 45;
      save.world.life!.markets[marketId]!.opensAt = opensAt;
      sim = Simulation.fromSave(save);
      const recorded = trace(sim);
      advance(sim, 1);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toMatchObject({ marketId, reason: 'SHOP_CLOSED', retryAt: opensAt });
      apply(sim, transfer('world', marketId, 5));
      advance(sim, opensAt - sim.world.time - 1);
      expect(recorded.purchases).toEqual([]);
      advance(sim, 8);
      expect(recorded.purchases).toEqual([opensAt]);
      expect(sim.world.citizens[resident]!.foodPurchaseRetry).toBeUndefined();
      valid(sim, before);
    } finally { initial.dispose(); sim?.dispose(); }
  });

  it('keeps the assigned priority when the same supply failure repeats and caps the delay at six logical hours', () => {
    const { sim, pending } = pendingPurchase(false);
    try {
      let retry = pending;
      const delays = [30];
      for (let attempt = 0; attempt < 5; attempt++) {
        const at = retry.retryAt;
        const failure = { id: `repeat:${at}`, actorId: resident, at, action: 'eat', level: 4, priority: 'HIGH',
          trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE', observableByActor: true, perceivedTargetId: marketId } as const;
        retry = makeFoodPurchaseRetry(sim.world, failure, retry)!;
        expect(retry).toMatchObject({ marketId, level: pending.level, priority: pending.priority });
        delays.push(retry.retryAt - at);
      }
      expect(delays).toEqual([30, 60, 120, 240, 360, 360]);
    } finally { sim.dispose(); }
  });
});
