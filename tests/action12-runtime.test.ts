import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, CheckpointStore, freshFoodQuantity, MemoryCheckpointStorage, newBusiness, parseSave, serializeSave,
  type ActionIntent, type ActionRequest, type Position, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { marketRestockLabel } from '../packages/simulation/src/actions/knowledge';
import { nodeSha256 } from '../tools/storage/node';

const buyerId = 'npc-00003';
const marketId = 'work-coast-0001';
const farmId = 'industry:farm';

function commit(sim: Simulation, commands: WorldCommand[]) {
  expect(sim.resolver.resolve([{ id: `phase12-runtime-test:${sim.world.revision}`, source: 'test', priority: 100, commands }]).rejected).toEqual([]);
}

const move = (id: string, to: Position): WorldCommand => ({ type: 'entity.move', actorId: id, to, reason: 'Controlled action fixture' });
const transfer = (fromId: string, toId: string, quantity: number): WorldCommand => ({ type: 'food.transfer', fromId, toId, quantity, goodId: 'bread' });
const advance = (sim: Simulation, minutes: number) => sim.advance(minutes, { interruptible: false });
const actor = (sim: Simulation) => sim.world.citizens[buyerId]!;
const market = (sim: Simulation) => sim.world.buildings[marketId]!.position;
const balance = (sim: Simulation) => sim.world.accounts[actor(sim).accountId]!.balanceCents;
const queue = (sim: Simulation): ActionIntent[] => actor(sim).actionQueue?.intents ?? [];

function requestBuy(sim: Simulation, source: ActionRequest['source'] = 'personal-goal', extra: Partial<ActionRequest> = {}) {
  return sim.actions!.request({ actorId: buyerId, type: 'buy-food', targetId: marketId,
    source, priorityTier: 5, utilityScore: 120, goodId: 'bread', quantity: 1, ...extra });
}

function fixture(distance: number, workload: 'phase11' | 'phase12' = 'phase12') {
  const sim = Simulation.create({ seed: 'personal-goal-action-levels', workload, population: 10, recovery: false });
  const shop = market(sim);
  const owned = freshFoodQuantity(sim.world, buyerId, 'bread');
  const setup = [move(buyerId, { ...shop, x: shop.x + distance })];
  if (owned) setup.push(transfer(buyerId, 'world', owned));
  commit(sim, setup);
  return sim;
}

function blankShelf(sim: Simulation): number {
  const quantity = freshFoodQuantity(sim.world, marketId, 'bread');
  expect(quantity).toBeGreaterThan(1);
  commit(sim, [transfer(marketId, 'world', quantity)]);
  return quantity;
}

function awaitState(sim: Simulation, intentId: string, expected: ActionIntent['state'], limit = 12): ActionIntent {
  for (let step = 0; step <= limit; step++) {
    const intent = queue(sim).find(entry => entry.id === intentId);
    if (intent?.state === expected) return intent;
    if (step < limit) advance(sim, 1);
  }
  throw new Error(`Expected intent ${intentId} ${expected} by minute ${sim.world.time}. Queue: ${JSON.stringify(queue(sim))}`);
}

function buyId(sim: Simulation, source: ActionRequest['source'] = 'personal-goal'): string {
  const submitted = requestBuy(sim, source);
  expect(submitted.outcome).toBe('created');
  expect(submitted.intentId).toBeTypeOf('string');
  return submitted.intentId!;
}

function requestAction(sim: Simulation, action: Omit<ActionRequest, 'actorId' | 'source' | 'utilityScore'>): string {
  const submitted = sim.actions!.request({ actorId: buyerId, source: 'personal-goal', utilityScore: 120, ...action });
  expect(submitted.outcome).toBe('created');
  return submitted.intentId!;
}

function commitAllCash(sim: Simulation): number {
  const initial = balance(sim);
  commit(sim, [{ type: 'expense.update', expense: { id: `action12-runtime-obligation:${buyerId}`, actorId: buyerId,
    payeeAccountId: 'treasury', amountCents: initial, periodMinutes: 30 * 1440, nextDueAt: sim.world.time + 60, arrearsCents: 0 } }]);
  return initial;
}

function controlledShift(sim: Simulation, startMinute = sim.world.time + 90, workplaceId = farmId): WorldCommand[] {
  const citizen = actor(sim);
  return [
    { type: 'job.assign', actorId: buyerId, contract: { actorId: buyerId, workplaceId,
      wageCentsPerMinute: 25, startMinute, endMinute: startMinute + 120, experience: 0, roleId: 'entry-service' } },
    { type: 'citizen.update', citizenId: buyerId, patch: { nextDecisionAt: startMinute,
      goals: [...citizen.goals.filter(goal => goal.kind !== 'work'),
        { id: `${buyerId}:work`, kind: 'work', targetId: workplaceId, priority: 50 }] } },
  ];
}

function makeStorm(sim: Simulation) {
  const region = sim.world.regions[actor(sim).position.regionId]!;
  commit(sim, [{ type: 'region.update', regionId: region.id, patch: { weather: {
    ...region.weather, condition: 'storm', stormUntil: sim.world.time + 120,
  } } }]);
}

describe('Phase 12 action foundation in the live runtime', () => {
  it('deduplicates three sources and approaches a counter at twenty metres before paying once', () => {
    const sim = fixture(20);
    try {
      const initial = balance(sim);
      const id = buyId(sim);
      expect(requestBuy(sim, 'pns')).toMatchObject({ outcome: 'deduplicated', intentId: id });
      expect(requestBuy(sim, 'arp')).toMatchObject({ outcome: 'deduplicated', intentId: id });
      expect(queue(sim).filter(intent => intent.type === 'buy-food')).toHaveLength(1);
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(0);
      expect(sim.world.mobility!.journeys[buyerId]).toBeUndefined();
      awaitState(sim, id, 'completed');

      const child = queue(sim).find(intent => intent.parentIntentId === id);
      expect(child).toMatchObject({ type: 'travel', state: 'completed', priorityTier: 5, targetId: marketId });
      expect(sim.world.mobility!.journeys[buyerId]).toMatchObject({ status: 'arrived', purpose: 'shop', destinationId: marketId,
        route: { distanceMeters: 20 } });
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(1);
      expect(actor(sim).householdFood?.purchasedUnits).toBe(1);
      expect(initial - balance(sim)).toBe(actor(sim).householdFood?.spentCents);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('keeps a zero-budget purchase suspended without transferring a loaf or spending committed cash', () => {
    const sim = fixture(2);
    try {
      const initial = commitAllCash(sim);
      expect(sim.autonomy!.assignGoal(buyerId, 'provision').ok).toBe(true);
      for (let minute = 0; !queue(sim).some(intent => intent.type === 'buy-food') && minute < 5; minute++) advance(sim, 1);
      const purchase = queue(sim).find(intent => intent.type === 'buy-food');
      expect(purchase?.source).toBe('personal-goal');
      const id = purchase!.id;
      const suspended = awaitState(sim, id, 'suspended');
      expect(suspended.suspension?.reason).toBe('INSUFFICIENT_FUNDS');
      expect(balance(sim)).toBe(initial);
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(0);
      expect(actor(sim).householdFood?.lastPurchaseAt).toBeUndefined();
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('checks committed money before launching an approach to a shop', () => {
    const sim = fixture(20);
    try {
      const initial = commitAllCash(sim);
      const origin = { ...actor(sim).position };
      const id = buyId(sim);
      expect(awaitState(sim, id, 'suspended').suspension?.reason).toBe('INSUFFICIENT_FUNDS');
      expect(queue(sim).some(intent => intent.parentIntentId === id)).toBe(false);
      expect(sim.world.mobility!.journeys[buyerId]).toBeUndefined();
      expect(actor(sim).position).toEqual(origin);
      expect(balance(sim)).toBe(initial);
      assertWorldIntegrity(sim.world);
    } finally { sim.dispose(); }
  });

  it('chooses an eligible personal goal without starting the visit suspended from minute 420 to 780', () => {
    const sim = Simulation.create({ seed: 'personal-goal-action-levels', workload: 'phase12', population: 10, recovery: false });
    try {
      const now = sim.world.time;
      expect(now).toBe(420);
      expect(sim.autonomy!.assignGoal(buyerId, 'maintain-contact', { id: 'eligible-social', priority: 100 }).ok).toBe(true);
      expect(sim.autonomy!.assignGoal(buyerId, 'learn-service', { id: 'deferred-workplace', priority: 1 }).ok).toBe(true);
      const goals = structuredClone(sim.world.autonomy!.actors[buyerId]!);
      goals.goals['deferred-workplace']!.retryAt = 780;
      goals.nextAt = now;
      commit(sim, [{ type: 'autonomy.actor', actor: goals }]);
      advance(sim, 1);
      expect(sim.autonomy!.inspect(buyerId)?.lastDecision).toMatchObject({ goalId: 'eligible-social' });
      expect(sim.world.autonomy!.actors[buyerId]!.goals['deferred-workplace']!.retryAt).toBe(780);
      expect(queue(sim).some(intent => intent.source === 'personal-goal' && intent.type === 'travel')).toBe(false);
      assertWorldIntegrity(sim.world);
    } finally { sim.dispose(); }
  });

  it('ignores unrelated news and a distant refill and can wake after the actor observes the available stock', () => {
    const sim = fixture(2);
    try {
      blankShelf(sim);
      const id = buyId(sim);
      const suspended = awaitState(sim, id, 'suspended');
      expect(suspended.suspension?.reason).toBe('ITEM_UNAVAILABLE');
      const retryAt = suspended.suspension!.retryAt;
      const shop = market(sim);
      commit(sim, [move(buyerId, { ...shop, x: shop.x + 300 })]);
      const fact: WorldCommand = { type: 'social.fact', fact: { id: 'action12-irrelevant-weather-chat', at: sim.world.time,
        regionId: shop.regionId, entityIds: [buyerId], claim: { type: 'incident', subjectId: buyerId, label: 'conversation-about-weather' },
        origin: 'observation', importance: .5, disclosure: 'public', transmissions: 0 }, witnessIds: [buyerId] };
      commit(sim, [fact, transfer('world', marketId, 1)]);
      advance(sim, 1);
      expect(queue(sim).find(queued => queued.id === id)).toMatchObject({ state: 'suspended', suspension: { retryAt } });
      expect(sim.world.time).toBeLessThan(retryAt);
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(0);

      commit(sim, [move(buyerId, { ...shop, x: shop.x + 2 }), transfer('world', marketId, 1)]);
      awaitState(sim, id, 'completed', 5);
      expect(sim.world.time).toBeLessThan(retryAt);
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(1);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('takes the known alternative after a stockout and ignores the same distant seller without evidence', () => {
    const base = fixture(2);
    const alternateId = 'coast-alternate-market';
    const original = { ...actor(base).position };
    const alternatePosition = { ...original, x: original.x + 300 };
    const save = base.snapshot();
    base.dispose();
    save.world.buildings[alternateId] = { ...save.world.buildings[marketId]!, id: alternateId, name: 'Alternate coast market',
      position: alternatePosition, accountId: 'coast-alternate-account', ownerId: 'npc-00002', capacity: 0, residents: [], employees: [], jobs: 1 };
    save.world.accounts['coast-alternate-account'] = { id: 'coast-alternate-account', ownerId: alternateId, balanceCents: 0 };
    save.world.life!.markets[alternateId] = { ...save.world.life!.markets[marketId]!, buildingId: alternateId };
    save.world.life!.inventories[alternateId] = {};
    save.world.economics!.businesses[alternateId] = newBusiness(save.world, alternateId);
    const unknown = Simulation.fromSave(save);
    const known = Simulation.fromSave(save);
    try {
      for (const sim of [unknown, known]) {
        blankShelf(sim);
        commit(sim, [transfer('world', alternateId, 2), ...controlledShift(sim)]);
      }
      commit(known, [move(buyerId, alternatePosition)]);
      commit(known, [{ type: 'social.fact', fact: { id: 'seen-alternate-market-restock', at: known.world.time,
        regionId: alternatePosition.regionId, entityIds: [alternateId],
        claim: { type: 'incident', subjectId: buyerId, label: marketRestockLabel(alternateId, 'bread') },
        origin: 'observation', importance: .5, disclosure: 'public', transmissions: 0 }, witnessIds: [buyerId] }]);
      commit(known, [move(buyerId, original)]);
      const unknownPurchase = buyId(unknown), knownPurchase = buyId(known);
      expect(awaitState(unknown, unknownPurchase, 'suspended').suspension?.reason).toBe('ITEM_UNAVAILABLE');
      awaitState(known, knownPurchase, 'superseded');
      const replacement = queue(known).find(intent => intent.type === 'buy-food' && intent.targetId === alternateId);
      expect(replacement).toMatchObject({ source: 'personal-goal', priorityTier: 5 });
      awaitState(known, replacement!.id, 'completed', 20);
      advance(unknown, known.world.time - unknown.world.time);
      expect(queue(unknown).some(intent => intent.targetId === alternateId)).toBe(false);
      expect(freshFoodQuantity(unknown.world, alternateId, 'bread')).toBe(2);
      expect(freshFoodQuantity(known.world, alternateId, 'bread')).toBe(1);
      expect(known.world.mobility!.journeys[buyerId]).toMatchObject({ status: 'arrived', destinationId: alternateId });
      for (const sim of [unknown, known]) {
        assertWorldIntegrity(sim.world);
        expect(sim.bus.errors).toEqual([]);
      }
    } finally { unknown.dispose(); known.dispose(); }
  });

  it('approaches an existing object, reserves it during use and completes the same read intent', () => {
    const sim = fixture(2);
    try {
      const objectId = 'object:public:bookshelf';
      const object = sim.world.life!.objects[objectId]!;
      commit(sim, [move(buyerId, { ...object.position, x: object.position.x + 55 }),
        ...controlledShift(sim)]);
      const id = requestAction(sim, { type: 'use-object', targetId: objectId, affordanceId: 'read', priorityTier: 1 });
      expect(sim.world.life!.activeActions[buyerId]).toBeUndefined();
      const active = awaitState(sim, id, 'active');
      expect(queue(sim)).toEqual(expect.arrayContaining([expect.objectContaining({ parentIntentId: id,
        type: 'travel', state: 'completed', priorityTier: 1 })]));
      expect(sim.world.life!.activeActions[buyerId]).toMatchObject({ objectId, kind: 'read', startedAt: active.startedAt });
      expect(sim.world.life!.objects[objectId]!.reservedBy).toBe(buyerId);
      expect(Math.hypot(actor(sim).position.x - object.position.x, actor(sim).position.y - object.position.y)).toBeLessThanOrEqual(35);
      advance(sim, active.endsAt! - sim.world.time);
      expect(queue(sim).find(intent => intent.id === id)?.state).toBe('completed');
      expect(sim.world.life!.activeActions[buyerId]).toBeUndefined();
      expect(sim.world.life!.objects[objectId]!.reservedBy).toBeUndefined();
      expect(sim.world.log.some(log => log.type === 'object.action.completed' && log.entityIds.includes(objectId))).toBe(true);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('uses a nearby contact for a timed social interaction', () => {
    const sim = fixture(2);
    try {
      const contactId = 'npc-00004';
      const now = sim.world.time;
      commit(sim, [move(contactId, { ...market(sim), x: market(sim).x + 10 }),
        { type: 'citizen.update', citizenId: contactId, patch: { nextDecisionAt: now + 90 } }]);
      const id = requestAction(sim, { type: 'socialize', targetId: contactId, priorityTier: 2 });
      const active = awaitState(sim, id, 'active');
      expect(actor(sim).activity).toMatchObject({ kind: 'socializing', targetId: contactId });
      expect(queue(sim).some(intent => intent.parentIntentId === id)).toBe(false);
      advance(sim, active.endsAt! - sim.world.time);
      expect(queue(sim).find(intent => intent.id === id)?.state).toBe('completed');
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('cannot socialize at a remembered location after the contact has moved out of range', () => {
    const sim = fixture(2);
    try {
      const contactId = 'npc-00004';
      const remembered = { ...market(sim), x: market(sim).x + 5 };
      commit(sim, [move(contactId, { ...remembered, x: remembered.x + 300 }),
        { type: 'citizen.update', citizenId: contactId, patch: { nextDecisionAt: sim.world.time + 90 } }]);
      const id = requestAction(sim, { type: 'socialize', targetId: contactId, destination: remembered, priorityTier: 2 });
      advance(sim, 4);
      expect(queue(sim).find(intent => intent.id === id)?.state).toMatch(/^(failed|suspended|cancelled)$/);
      expect(actor(sim).activity).not.toMatchObject({ kind: 'socializing', targetId: contactId });
      expect(sim.world.mobility?.journeys[buyerId]?.destinationId).not.toBe(contactId);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('fails a started conversation if the peer leaves the interaction range before it settles', () => {
    const sim = fixture(2);
    try {
      const contactId = 'npc-00004';
      const near = { ...market(sim), x: market(sim).x + 8 };
      commit(sim, [move(contactId, near), ...controlledShift(sim)]);
      const id = requestAction(sim, { type: 'socialize', targetId: contactId, priorityTier: 2 });
      const end = awaitState(sim, id, 'active').endsAt!;
      commit(sim, [move(contactId, { ...near, x: near.x + 700 }),
        { type: 'citizen.update', citizenId: contactId, patch: { nextDecisionAt: end + 30 } }]);
      const settlements: number[] = [];
      sim.bus.on('world.changed', event => {
        if (event.source === 'population' && event.actorIds?.includes(buyerId) && event.commands.includes('relationship.change')) settlements.push(event.at);
      });
      advance(sim, end - sim.world.time);
      expect(queue(sim).find(intent => intent.id === id)).toMatchObject({ state: 'failed', finishedAt: end });
      expect(settlements).toEqual([]);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('realizes a planned meal, shift, shop purchase and return home from the same queue', () => {
    const sim = fixture(2);
    try {
      const citizen = actor(sim);
      const home = sim.world.buildings[citizen.homeId]!;
      const shiftStart = sim.world.time + 45;
      commit(sim, [move(buyerId, home.position), transfer(marketId, buyerId, 1),
        { type: 'citizen.update', citizenId: buyerId, patch: { knowledge: [...citizen.knowledge, marketId],
          needs: { ...citizen.needs, hunger: 94 } } },
        ...controlledShift(sim, shiftStart)]);
      const eat = requestAction(sim, { type: 'eat', priorityTier: 5, interruptPolicy: 'none' });
      const work = requestAction(sim, { type: 'work', targetId: farmId, priorityTier: 4, interruptPolicy: 'none',
        expectedDuration: 10, earliestStart: shiftStart, deadline: shiftStart + 119, dependsOn: [eat] });
      const purchase = requestAction(sim, { type: 'buy-food', targetId: marketId, goodId: 'bread', quantity: 1,
        priorityTier: 4, dependsOn: [work] });
      const travel = requestAction(sim, { type: 'travel', targetId: home.id, purpose: 'home', priorityTier: 4,
        dependsOn: [purchase] });
      expect(queue(sim).map(intent => intent.state)).toEqual(['planned', 'planned', 'planned', 'planned']);
      const settled = awaitState(sim, travel, 'completed', 150);
      const meal = queue(sim).find(intent => intent.id === eat)!;
      const shift = queue(sim).find(intent => intent.id === work)!;
      const shop = queue(sim).find(intent => intent.id === purchase)!;
      expect(meal.state).toBe('completed');
      expect(shift.state).toBe('completed');
      expect(shop.state).toBe('completed');
      expect(meal.finishedAt!).toBeLessThan(shift.finishedAt!);
      expect(shift.finishedAt!).toBeLessThan(shop.finishedAt!);
      expect(shop.finishedAt!).toBeLessThan(settled.finishedAt!);
      expect(actor(sim).position).toEqual(home.position);
      expect(sim.world.mobility!.journeys[buyerId]).toMatchObject({ status: 'arrived', origin: market(sim), destinationId: home.id });
      expect(actor(sim).householdFood?.purchasedUnits).toBe(1);
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(1);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('consolidates a food purchase into two physical legs of the same work itinerary', () => {
    const sim = Simulation.create({ population: 30, seed: 'phase11-trips', workload: 'phase12', recovery: false });
    try {
      const workerId = 'npc-00026', shopId = 'work-town-0001';
      const worker = sim.world.citizens[workerId]!;
      const shop = sim.world.buildings[shopId]!.position, farm = sim.world.buildings[farmId]!.position;
      const origin = { ...shop, x: shop.x + (shop.x - farm.x) * .28, y: shop.y + (shop.y - farm.y) * .28 };
      const now = sim.world.time, carried = freshFoodQuantity(sim.world, workerId, 'bread');
      commit(sim, [move(workerId, origin),
        { type: 'job.assign', actorId: workerId, contract: { actorId: workerId, workplaceId: farmId,
          wageCentsPerMinute: 25, startMinute: now, endMinute: now + 120, experience: 0, roleId: 'entry-service' } },
        { type: 'citizen.update', citizenId: workerId, patch: { nextDecisionAt: now + 90,
          goals: [...worker.goals.filter(goal => goal.kind !== 'work'), { id: `${workerId}:work`, kind: 'work', targetId: farmId, priority: 50 }],
          needs: { ...worker.needs, hunger: 50 } } },
        ...(carried ? [transfer(workerId, 'world', carried)] : [])]);
      const submissions = sim.actions!.requestMany(workerId, [
        { actorId: workerId, type: 'work', source: 'routine', targetId: farmId, priorityTier: 4, utilityScore: 120 },
        { actorId: workerId, type: 'buy-food', source: 'pns', targetId: shopId, goodId: 'bread', quantity: 1, priorityTier: 4, utilityScore: 115 },
      ]);
      expect(submissions.map(result => result.outcome)).toEqual(['created', 'created']);
      const work = submissions[0]!.intentId!;
      const buy = submissions[1]!.intentId!;
      const started: { purpose: string; destinationId?: string; origin: Position; startedAt: number }[] = [];
      sim.bus.on('world.changed', event => {
        if (event.actorIds?.includes(workerId) && event.commands.includes('mobility.travel')) {
          started.push(structuredClone(sim.world.mobility!.journeys[workerId]!));
        }
      });
      advance(sim, 1);
      expect(sim.world.mobility!.journeys[workerId]).toMatchObject({ purpose: 'shop', origin, destinationId: shopId,
        foodStop: { purpose: 'work', destinationId: farmId } });
      expect(sim.world.citizens[workerId]!.position).toEqual(origin);
      expect(freshFoodQuantity(sim.world, workerId, 'bread')).toBe(0);
      const inspect = (id: string) => sim.actions!.inspect(workerId)?.intents.find(intent => intent.id === id);
      for (let minute = 0; inspect(work)?.state !== 'active' && minute < 25; minute++) advance(sim, 1);
      expect(inspect(work)?.state).toBe('active');
      expect(inspect(buy)?.state).toBe('completed');
      expect(started).toHaveLength(2);
      expect(started[0]).toMatchObject({ purpose: 'shop', origin, destinationId: shopId });
      expect(started[1]).toMatchObject({ purpose: 'work', origin: shop, destinationId: farmId });
      expect(inspect(buy)!.finishedAt!).toBeLessThanOrEqual(started[1]!.startedAt);
      expect(sim.world.citizens[workerId]!.position).toEqual(farm);
      expect(sim.world.citizens[workerId]!.householdFood?.purchasedUnits).toBe(1);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('starts work by its deadline when considering a consolidated food stop', () => {
    const workerId = 'npc-00026', shopId = 'work-town-0001';
    const run = (offset: number, withBuy: boolean) => {
      const sim = Simulation.create({ population: 30, seed: 'phase11-trips', workload: 'phase12', recovery: false });
      try {
        const worker = sim.world.citizens[workerId]!;
        const shop = sim.world.buildings[shopId]!.position, farm = sim.world.buildings[farmId]!.position;
        const origin = { ...shop, x: shop.x + (shop.x - farm.x) * .28, y: shop.y + (shop.y - farm.y) * .28 };
        const now = sim.world.time, carried = freshFoodQuantity(sim.world, workerId, 'bread');
        commit(sim, [move(workerId, origin),
          { type: 'job.assign', actorId: workerId, contract: { actorId: workerId, workplaceId: farmId,
            wageCentsPerMinute: 25, startMinute: now, endMinute: now + 120, experience: 0, roleId: 'entry-service' } },
          { type: 'citizen.update', citizenId: workerId, patch: { nextDecisionAt: now + 90,
            goals: [...worker.goals.filter(goal => goal.kind !== 'work'), { id: `${workerId}:work`, kind: 'work', targetId: farmId, priority: 50 }],
            needs: { ...worker.needs, hunger: 50 } } },
          ...(carried ? [transfer(workerId, 'world', carried)] : [])]);
        const initialPurchases = worker.householdFood?.purchasedUnits ?? 0;
        const requests: ActionRequest[] = [
          { actorId: workerId, type: 'work', source: 'routine', targetId: farmId, priorityTier: 4, utilityScore: 120, deadline: now + offset },
          ...(withBuy ? [{ actorId: workerId, type: 'buy-food' as const, source: 'pns' as const, targetId: shopId,
            goodId: 'bread', quantity: 1, priorityTier: 4 as const, utilityScore: 115 }] : []),
        ];
        const submissions = sim.actions!.requestMany(workerId, requests);
        expect(submissions.every(result => result.outcome === 'created')).toBe(true);
        const legs: { destinationId?: string; consolidated: boolean }[] = [];
        sim.bus.on('world.changed', event => {
          if (event.actorIds?.includes(workerId) && event.commands.includes('mobility.travel')) {
            const journey = sim.world.mobility!.journeys[workerId]!;
            legs.push({ destinationId: journey.destinationId, consolidated: !!journey.foodStop });
          }
        });
        const inspect = (id: string) => sim.actions!.inspect(workerId)?.intents.find(intent => intent.id === id);
        for (let minute = 0; minute < 30 && inspect(submissions[0]!.intentId!)?.state !== 'active'; minute++) advance(sim, 1);
        const work = inspect(submissions[0]!.intentId!);
        const result = { state: work?.state, start: work?.startedAt, legs,
          purchases: (sim.world.citizens[workerId]!.householdFood?.purchasedUnits ?? 0) - initialPurchases,
          buyState: withBuy ? inspect(submissions[1]!.intentId!)?.state : undefined };
        assertWorldIntegrity(sim.world);
        expect(sim.bus.errors).toEqual([]);
        return result;
      } finally { sim.dispose(); }
    };
    const direct = run(13, false), tight = run(13, true), boundary = run(14, true), earlier = run(12, true);
    expect(direct).toMatchObject({ state: 'active', start: 432, purchases: 0 });
    expect(tight).toMatchObject({ state: 'active', start: 432, purchases: 0 });
    expect(tight.legs.map(leg => leg.destinationId)).toEqual([farmId]);
    expect(earlier).toMatchObject({ state: 'active', start: 432, purchases: 0 });
    expect(earlier.legs.map(leg => leg.destinationId)).toEqual([farmId]);
    expect(boundary).toMatchObject({ state: 'active', start: 434, purchases: 1, buyState: 'completed' });
    expect(boundary.legs.map(leg => leg.destinationId)).toEqual([shopId, farmId]);
    expect(boundary.legs[0]!.consolidated).toBe(true);
  });

  it('retires a dependent without a deadline when its prerequisite has failed', () => {
    const sim = fixture(2);
    try {
      commit(sim, controlledShift(sim));
      const work = requestAction(sim, { type: 'work', targetId: marketId, priorityTier: 4 });
      const onward = requestAction(sim, { type: 'travel', targetId: actor(sim).homeId, priorityTier: 4, dependsOn: [work] });
      expect(awaitState(sim, work, 'failed', 6).finishedAt).toBeDefined();
      expect(awaitState(sim, onward, 'cancelled', 6).finishedAt).toBeDefined();
      expect(sim.world.mobility!.journeys[buyerId]).toBeUndefined();
      assertWorldIntegrity(sim.world);
    } finally { sim.dispose(); }
  });

  it('interrupts a casual conversation for a vital shelter intent', () => {
    const sim = fixture(2);
    try {
      const contactId = 'npc-00004';
      const home = sim.world.buildings[actor(sim).homeId]!;
      commit(sim, [move(buyerId, home.position), move(contactId, home.position), ...controlledShift(sim)]);
      const conversation = requestAction(sim, { type: 'socialize', targetId: contactId, priorityTier: 2, interruptPolicy: 'immediate' });
      const originalEnd = awaitState(sim, conversation, 'active').endsAt!;
      makeStorm(sim);
      const shelter = requestAction(sim, { type: 'shelter', targetId: home.id, priorityTier: 5 });
      awaitState(sim, shelter, 'active');
      expect(queue(sim).find(intent => intent.id === conversation)).toMatchObject({ state: 'cancelled' });
      expect(actor(sim).activity.kind).toBe('sheltering');
      expect(sim.world.time).toBeLessThan(originalEnd);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('lets a started atomic meal settle once before executing a vital shelter intent', () => {
    const sim = fixture(2);
    try {
      const citizen = actor(sim);
      const home = sim.world.buildings[citizen.homeId]!;
      commit(sim, [move(buyerId, home.position), transfer(marketId, buyerId, 1),
        { type: 'citizen.update', citizenId: buyerId, patch: { needs: { ...citizen.needs, hunger: 80 } } }, ...controlledShift(sim)]);
      const meal = requestAction(sim, { type: 'eat', priorityTier: 4, interruptPolicy: 'none' });
      const scheduledEnd = awaitState(sim, meal, 'active').endsAt!;
      makeStorm(sim);
      const shelter = requestAction(sim, { type: 'shelter', targetId: home.id, priorityTier: 5 });
      advance(sim, scheduledEnd - sim.world.time - 1);
      expect(queue(sim).find(intent => intent.id === meal)?.state).toBe('active');
      expect(queue(sim).find(intent => intent.id === shelter)?.state).toBe('planned');
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(1);
      awaitState(sim, shelter, 'active', 6);
      expect(queue(sim).find(intent => intent.id === meal)).toMatchObject({ state: 'completed', finishedAt: scheduledEnd, attempts: 1 });
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(0);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('preserves a started meal if its actor is dismissed by business review', () => {
    const sim = fixture(2);
    try {
      const citizen = actor(sim);
      const home = sim.world.buildings[citizen.homeId]!;
      let dismissedAt: number | undefined;
      sim.bus.on('world.changed', event => {
        if (event.actorIds?.includes(buyerId) && event.commands.includes('economic.dismiss')) dismissedAt = event.at;
      });
      commit(sim, [move(buyerId, home.position), transfer(marketId, buyerId, 1),
        { type: 'citizen.update', citizenId: buyerId, patch: { needs: { ...citizen.needs, hunger: 80 } } },
        ...controlledShift(sim, sim.world.time + 90, marketId)]);
      const meal = requestAction(sim, { type: 'eat', priorityTier: 4, interruptPolicy: 'none' });
      const active = awaitState(sim, meal, 'active');
      expect(dismissedAt).toBe(active.startedAt);
      expect(sim.world.life!.jobs[buyerId]).toBeUndefined();
      expect(actor(sim).activity).toMatchObject({ kind: 'eating', until: active.endsAt });
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(1);
      advance(sim, active.endsAt! - sim.world.time);
      expect(queue(sim).find(intent => intent.id === meal)).toMatchObject({ state: 'completed', finishedAt: active.endsAt });
      expect(freshFoodQuantity(sim.world, buyerId, 'bread')).toBe(0);
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    } finally { sim.dispose(); }
  });

  it('resumes the same intent and journey through portable and checkpoint saves', async () => {
    const live = fixture(320);
    let portable: Simulation | undefined, checkpoint: Simulation | undefined;
    try {
      const id = buyId(live);
      for (let minutes = 0; !live.world.mobility!.journeys[buyerId] && minutes < 6; minutes++) advance(live, 1);
      expect(live.world.mobility!.journeys[buyerId]?.status).toBe('in-transit');
      expect(queue(live)).toEqual(expect.arrayContaining([expect.objectContaining({ id, type: 'buy-food' }),
        expect.objectContaining({ parentIntentId: id, type: 'travel', state: 'active' })]));

      const snapshot = serializeSave(live.snapshot());
      portable = Simulation.fromSave(parseSave(snapshot));
      const store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256, { maxSegmentBytes: 4096 });
      await live.checkpoint(store, 'phase12-active-approach');
      checkpoint = (await Simulation.fromCheckpoint(store, 'phase12-active-approach'))!;
      expect(serializeSave(portable.snapshot())).toBe(snapshot);
      expect(serializeSave(checkpoint.snapshot())).toBe(snapshot);
      advance(live, 12);
      advance(portable, 2);
      advance(portable, 10);
      advance(checkpoint, 12);
      expect(queue(live).find(intent => intent.id === id)?.state).toBe('completed');
      expect(serializeSave(portable.snapshot())).toBe(serializeSave(live.snapshot()));
      expect(serializeSave(checkpoint.snapshot())).toBe(serializeSave(live.snapshot()));
      assertWorldIntegrity(live.world);
      expect(live.bus.errors).toEqual([]);
    } finally { checkpoint?.dispose(); portable?.dispose(); live.dispose(); }
  });

  it('migrates a Phase 11 suspended restock without paying or losing its deadline', () => {
    const legacy = fixture(20, 'phase11');
    let migrated: Simulation | undefined;
    try {
      const failedAt = legacy.world.time, retryAt = failedAt + 360;
      commit(legacy, [{ type: 'citizen.update', citizenId: buyerId, patch: { foodPurchaseRetry: {
        marketId, reason: 'ITEM_UNAVAILABLE', level: 5, priority: 'CRITICAL', failedAt, retryAt,
      } } }]);
      migrated = Simulation.fromSave(legacy.snapshot(), { workload: 'phase12' });
      expect(migrated.world.time).toBe(failedAt);
      expect(balance(migrated)).toBe(balance(legacy));
      expect(freshFoodQuantity(migrated.world, buyerId, 'bread')).toBe(0);
      expect(queue(migrated)).toEqual(expect.arrayContaining([expect.objectContaining({ actorId: buyerId, type: 'buy-food',
        targetId: marketId, state: 'suspended', priorityTier: 5, suspension: expect.objectContaining({ retryAt }) })]));
      assertWorldIntegrity(migrated.world);
    } finally { migrated?.dispose(); legacy.dispose(); }
  });
});
