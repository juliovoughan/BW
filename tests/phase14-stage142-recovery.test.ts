import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, freshFoodQuantity, newBusiness, nextFoodExpiry, parseSave, serializeSave, type ActionLevel, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { marketRestockLabel } from '../packages/simulation/src/actions/knowledge';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

const actorId = 'npc-00003';
const marketId = 'work-coast-0001';
const bread = (simulation: Simulation, ownerId: string) => freshFoodQuantity(simulation.world, ownerId, 'bread');
const buyerBalance = ({ world }: Simulation) => world.accounts[world.citizens[actorId]!.accountId]!.balanceCents;
const marketPosition = ({ world }: Simulation) => world.buildings[marketId]!.position;
const serialize = (simulation: Simulation) => serializeSave(simulation.snapshot());
const advance = (simulation: Simulation, minutes = 1) => simulation.advance(minutes, { interruptible: false });
const transfer = (fromId: string, toId: string, quantity: number): WorldCommand => ({ type: 'food.transfer', fromId, toId, goodId: 'bread', quantity });

function commit(simulation: Simulation, ...commands: WorldCommand[]) {
  const id = `stage14.2-recovery-fixture:${simulation.world.revision}`;
  expect(simulation.resolver.resolve([{ id, source: 'test', priority: 100, commands }])).toEqual({ accepted: [id], rejected: [] });
}

function prepareCounter(simulation: Simulation) {
  const now = simulation.world.time;
  expect(bread(simulation, marketId)).toBeGreaterThan(0);
  commit(simulation,
    { type: 'entity.move', actorId, to: marketPosition(simulation), reason: 'Prepare the controlled checkout' },
    { type: 'citizen.update', citizenId: actorId, patch: { activity: { kind: 'idle', startedAt: now, until: now }, nextDecisionAt: now + 720 } },
    transfer(marketId, 'world', bread(simulation, marketId)),
    ...(bread(simulation, actorId) ? [transfer(actorId, 'world', bread(simulation, actorId))] : []),
  );
}

function requestPurchase(simulation: Simulation, priorityTier: ActionLevel) {
  const request = simulation.actions!.request({ actorId, type: 'buy-food', targetId: marketId, goodId: 'bread', quantity: 1,
    priorityTier, utilityScore: 120, source: 'personal-goal' });
  expect(request.outcome).toBe('created');
  expect(request.intentId).toBeDefined();
  return request.intentId!;
}

const intent = (simulation: Simulation, id: string) => simulation.actions!.inspect(actorId)?.intents.find(entry => entry.id === id);

function recordPriorStockouts(simulation: Simulation) {
  for (let prior = 0; prior < 3; prior++) {
    expect(simulation.recovery.recordFailure({ id: `prior-stockout:${prior}`, actorId, at: simulation.world.time,
      action: 'eat', level: 4, priority: 'HIGH', trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE',
      perceivedTargetId: marketId, observableByActor: true })).toBe(true);
  }
}

describe('Phase 14.2 recovery baseline', () => {
  it('reproduces and isolates the 451/661 split and the coordinated 661/661 deadline', () => {
    const fixture = Simulation.create({ workload: 'phase12', seed: 'personal-goal-action-levels', population: 10 });
    let saved: string;
    try {
      prepareCounter(fixture);
      recordPriorStockouts(fixture);
      saved = serialize(fixture);
    } finally {
      fixture.dispose();
    }
    for (const coordinateDeadline of [false, true]) {
      const branch = Simulation.fromSave(parseSave(saved));
      try {
        expect(serialize(branch)).toBe(saved);
        if (coordinateDeadline) branch.actions!.setFailurePlanner(failure => branch.recovery.prepareFailure(failure));
        const balance = buyerBalance(branch);
        const id = requestPurchase(branch, 5);
        advance(branch);
        expect(branch.world.time).toBe(421);
        expect(intent(branch, id)).toMatchObject({ state: 'suspended', attempts: 1,
          suspension: { retryAt: coordinateDeadline ? 661 : 451, reason: 'ITEM_UNAVAILABLE' } });
        expect(branch.recovery.actor(actorId)?.failures.at(-1)).toMatchObject({ id: `${id}:failure:1`, retryAt: 661, repetitions: 4 });
        expect(buyerBalance(branch)).toBe(balance);
        expect(bread(branch, actorId)).toBe(0);
        assertWorldIntegrity(branch.world);
      } finally {
        branch.dispose();
      }
    }
  });

  it('restores the coordinated suspension and retries once after a causal observation', () => {
    const simulation = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
    const totals = conservedTotals(simulation.world);
    let restored: Simulation | undefined;
    try {
      prepareCounter(simulation);
      recordPriorStockouts(simulation);
      const balance = buyerBalance(simulation);
      const id = requestPurchase(simulation, 5);
      advance(simulation);
      const failure = simulation.recovery.actor(actorId)?.failures.at(-1);
      expect(failure).toMatchObject({ id: `${id}:failure:1`, reason: 'ITEM_UNAVAILABLE', repetitions: 4 });
      const retryAt = failure!.retryAt;
      expect(retryAt).toBeGreaterThan(simulation.world.time + 30);
      expect(intent(simulation, id)).toMatchObject({ attempts: 1, state: 'suspended', suspension: { retryAt } });

      const saved = serialize(simulation);
      restored = Simulation.fromSave(parseSave(saved));
      expect(serialize(restored)).toBe(saved);
      for (const branch of [simulation, restored]) {
        const shop = marketPosition(branch);
        const at = branch.world.time;
        commit(branch, { type: 'entity.move', actorId, to: { ...shop, x: shop.x + 300 }, reason: 'Buyer leaves observation range' });
        commit(branch, transfer('world', marketId, 1), { type: 'social.fact', fact: { id: 'unrelated-weather', at,
          regionId: shop.regionId, entityIds: [actorId], claim: { type: 'incident', subjectId: actorId, label: 'conversation-about-weather' },
          origin: 'observation', importance: 0.5, disclosure: 'public', transmissions: 0 }, witnessIds: [actorId] });
        advance(branch);
        expect(intent(branch, id)).toMatchObject({ state: 'suspended', attempts: 1, suspension: { retryAt } });
        expect(branch.recovery.actor(actorId)?.failures.at(-1)).toEqual(failure);
        expect(buyerBalance(branch)).toBe(balance);

        const price = branch.world.life!.markets[marketId]!.prices.bread!;
        commit(branch, { type: 'entity.move', actorId, to: shop, reason: 'Buyer observes the restocked counter' });
        expect(intent(branch, id)).toMatchObject({ state: 'planned', attempts: 1 });
        advance(branch);
        expect(branch.world.time).toBeLessThan(retryAt);
        expect(bread(branch, actorId)).toBe(1);
        expect(bread(branch, marketId)).toBe(0);
        expect(buyerBalance(branch)).toBe(balance - price);
        expect(branch.recovery.actor(actorId)?.failures.at(-1)).toEqual(failure);
        advance(branch);
        expect(buyerBalance(branch)).toBe(balance - price);
        expect(branch.bus.errors).toEqual([]);
        assertConserved(branch.world, totals);
        assertWorldIntegrity(branch.world);
      }
      expect(serialize(restored)).toBe(serialize(simulation));
    } finally {
      restored?.dispose();
      simulation.dispose();
    }
  });

  it('retains the original retry for a FEFO head that will expire before the earliest checkout and meal', () => {
    const simulation = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
    const expiringDonor = 'npc-00002';
    const freshDonor = 'npc-00004';
    let restored: Simulation | undefined;
    try {
      advance(simulation, 4777 - simulation.world.time);
      const cleared: WorldCommand[] = [actorId, marketId, expiringDonor, freshDonor]
        .flatMap(ownerId => bread(simulation, ownerId) ? [transfer(ownerId, 'world', bread(simulation, ownerId))] : []);
      commit(simulation, ...cleared,
        { type: 'entity.move', actorId, to: marketPosition(simulation), reason: 'Prepare the controlled checkout' },
        { type: 'citizen.update', citizenId: actorId, patch: { activity: { kind: 'idle', startedAt: 4777, until: 4777 }, nextDecisionAt: 5497 } },
        transfer('world', expiringDonor, 1), transfer('world', freshDonor, 1));
      const totals = conservedTotals(simulation.world);
      const id = requestPurchase(simulation, 5);
      advance(simulation);
      expect(intent(simulation, id)).toMatchObject({ state: 'suspended', attempts: 1, suspension: { retryAt: 4808, reason: 'ITEM_UNAVAILABLE' } });

      const save = parseSave(serialize(simulation));
      const lot = save.world.life!.foodShelfLife!.lots[expiringDonor]!.bread!.at(-1)!;
      // Controlled food ages, representing lots produced at minutes 480 and
      // 4,740. Quantity, ownership and book value stay unchanged.
      lot[0] = 4800;
      save.world.life!.foodShelfLife!.lots[freshDonor]!.bread!.at(-1)![0] = 9060;
      restored = Simulation.fromSave(save);
      assertWorldIntegrity(restored.world);
      const usdBeforePurchase = buyerBalance(restored);
      const priorFailure = restored.recovery.actor(actorId)!.failures.at(-1);
      advance(restored);
      expect(restored.world.time).toBe(4779);
      commit(restored, transfer(expiringDonor, marketId, 1), transfer(freshDonor, marketId, 1));
      expect(nextFoodExpiry(restored.world, marketId, 'bread')).toBe(4800);
      expect(intent(restored, id)).toMatchObject({ state: 'suspended', attempts: 1, suspension: { retryAt: 4808 } });
      advance(restored);
      expect(restored.recovery.actor(actorId)!.failures.at(-1)).toEqual(priorFailure);
      expect(bread(restored, actorId)).toBe(0);
      expect(buyerBalance(restored)).toBe(usdBeforePurchase);

      // Remove only the unsellable FEFO head. The same observable counter
      // now has a serving that will last through checkout and the meal.
      const price = restored.world.life!.markets[marketId]!.prices.bread!;
      commit(restored, transfer(marketId, 'world', 1));
      expect(nextFoodExpiry(restored.world, marketId, 'bread')).toBe(9060);
      expect(intent(restored, id)).toMatchObject({ state: 'planned', attempts: 1 });
      advance(restored);
      expect(restored.world.time).toBeLessThan(4808);
      expect(bread(restored, actorId)).toBe(1);
      expect(nextFoodExpiry(restored.world, actorId, 'bread')).toBe(9060);
      expect(buyerBalance(restored)).toBe(usdBeforePurchase - price);
      expect(restored.recovery.actor(actorId)!.failures.at(-1)).toEqual(priorFailure);
      expect(restored.bus.errors).toEqual([]);
      assertConserved(restored.world, totals);
      assertWorldIntegrity(restored.world);
    } finally {
      restored?.dispose();
      simulation.dispose();
    }
  });

  it('visits a known alternative with credible stock evidence and ignores an identical unknown alternative', () => {
    const fixture = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
    const alternateId = 'coast-alternate-market';
    const saved = fixture.snapshot();
    fixture.dispose();
    const shop = saved.world.buildings[marketId]!;
    const position = { ...shop.position, x: shop.position.x + 300 };
    const accountId = 'coast-alternate-account';
    saved.world.buildings[alternateId] = { ...shop, id: alternateId, name: 'Alternate coast market',
      position, accountId, ownerId: 'npc-00002', capacity: 0, residents: [], employees: [], jobs: 1 };
    saved.world.accounts[accountId] = { id: accountId, ownerId: alternateId, balanceCents: 0 };
    saved.world.life!.markets[alternateId] = { ...saved.world.life!.markets[marketId]!, buildingId: alternateId };
    saved.world.life!.inventories[alternateId] = {};
    saved.world.economics!.businesses[alternateId] = newBusiness(saved.world, alternateId);

    for (const known of [false, true]) {
      const branch = Simulation.fromSave(saved);
      const totals = conservedTotals(branch.world);
      try {
        prepareCounter(branch);
        commit(branch, transfer('world', alternateId, 2));
        if (known) {
          commit(branch, { type: 'entity.move', actorId, to: position, reason: 'Buyer observes the alternate market' });
          commit(branch, { type: 'social.fact', fact: { id: 'seen-alternate-market-restock', at: branch.world.time,
            regionId: position.regionId, entityIds: [alternateId], claim: { type: 'incident', subjectId: actorId,
              label: marketRestockLabel(alternateId, 'bread') }, origin: 'observation', importance: 0.5, disclosure: 'public',
            transmissions: 0 }, witnessIds: [actorId] });
          commit(branch, { type: 'entity.move', actorId, to: shop.position, reason: 'Return to the original counter' });
        }
        const id = requestPurchase(branch, 5);
        advance(branch);
        if (known) {
          expect(intent(branch, id)?.state).toBe('superseded');
          expect(branch.actions!.inspect(actorId)?.intents).toContainEqual(expect.objectContaining({ type: 'buy-food',
            targetId: alternateId, source: 'personal-goal', priorityTier: 5 }));
        } else {
          expect(intent(branch, id)).toMatchObject({ state: 'suspended', suspension: { reason: 'ITEM_UNAVAILABLE' } });
        }
        for (let minute = 0; minute < 20 && bread(branch, actorId) === 0; minute++) advance(branch);
        expect(bread(branch, actorId)).toBe(known ? 1 : 0);
        expect(bread(branch, alternateId)).toBe(known ? 1 : 2);
        if (known) expect(branch.world.mobility!.journeys[actorId]).toMatchObject({ status: 'arrived', destinationId: alternateId });
        else expect(branch.world.mobility!.journeys[actorId]).toBeUndefined();
        expect(branch.bus.errors).toEqual([]);
        assertConserved(branch.world, totals);
        assertWorldIntegrity(branch.world);
      } finally {
        branch.dispose();
      }
    }
  });

  it('suspends a failed tier-3 checkout without creating a recovery record', () => {
    const simulation = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
    try {
      prepareCounter(simulation);
      const id = requestPurchase(simulation, 3);
      advance(simulation);
      expect(intent(simulation, id)).toMatchObject({ state: 'suspended', attempts: 1, suspension: { reason: 'ITEM_UNAVAILABLE' } });
      expect(simulation.recovery.actor(actorId)).toBeUndefined();
      expect(simulation.world.recovery!.stats.failures).toBe(0);
    } finally {
      simulation.dispose();
    }
  });
});
