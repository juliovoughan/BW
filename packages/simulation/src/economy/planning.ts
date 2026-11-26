import { FOOD_STOP_REACH_METERS, earliestOwnedFood, foodShelfLifeMinutes, freshFoodQuantity, isInTransit, isUrbanResident, type FoodStrategyLabel, type LifeResult, type Needs, type WorldCommand, type WorldState } from '@blackwater/core';
import type { FailureReason } from '../../../core/src/recovery/model';

export function actorFor(world: WorldState, id: string) {
  if (id === world.player.id) return world.player;
  const citizen = world.citizens[id];
  return citizen?.alive && isUrbanResident(world,id) ? citizen : undefined;
}
export function isMarketOpen(world: WorldState, buildingId: string): boolean {
  const market = world.life?.markets[buildingId];
  if (!market || world.economics?.businesses[buildingId]?.status === 'closed') return false;
  const minute = world.time % 1440;
  return market.opensAt < market.closesAt ? minute >= market.opensAt && minute < market.closesAt : minute >= market.opensAt || minute < market.closesAt;
}
function clamp(value: number) { return Math.max(0, Math.min(100, Math.round(value * 1000) / 1000)); }
export function consumptionNeeds(needs: Needs, nutrition: number): Needs { return { ...needs, hunger: clamp(needs.hunger - nutrition) }; }
export function needCommand(world: WorldState, actorId: string, needs: Needs): WorldCommand {
  return actorId === world.player.id ? { type: 'player.needs', needs } : { type: 'citizen.update', citizenId: actorId, patch: { needs } };
}

export interface TradeFailure {
  trueReason: FailureReason;
  perceivedReason: FailureReason;
  observableByActor: boolean;
  perceivedTargetId?: string;
}
export interface TradePlan extends LifeResult { commands: WorldCommand[]; failure?: TradeFailure }
export function planPurchase(world: WorldState, actorId: string, buildingId: string, goodId: string, quantity: number, strategy?: FoodStrategyLabel): TradePlan {
  const life = world.life, actor = actorFor(world, actorId), building = world.buildings[buildingId];
  const fail = (reason: string, trueReason: FailureReason, privateObservation = false): TradePlan => {
    const visible = !!actor && !!building && actor.position.regionId === building.position.regionId
      && Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) <= (world.society?.settings.interactionRadius ?? 80)
      && !isInTransit(world, actorId) && !life?.activeActions[actorId]
      && world.citizens[actorId]?.activity.kind !== 'sleeping';
    const observableByActor = visible || privateObservation;
    return { ok: false, reason, commands: [], failure: {
      trueReason, perceivedReason: observableByActor ? trueReason : 'UNKNOWN_FAILURE', observableByActor,
      ...(visible ? { perceivedTargetId: buildingId } : {}),
    } };
  };
  if (!life || !actor || !building || !life.markets[buildingId]) return fail('Unknown living actor or market.', 'TARGET_UNAVAILABLE');
  if (life.activeActions[actorId]) return fail('Actor is busy.', 'RESOURCE_RESERVED', true);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) return fail('Quantity must be an integer between 1 and 1000.', 'PRECONDITION_CHANGED', true);
  if (!life.goods[goodId]) return fail('Unknown good.', 'PRECONDITION_CHANGED', true);
  if (!isMarketOpen(world, buildingId)) return fail('Market is closed.', 'SHOP_CLOSED');
  if (actorId === world.player.id) {
    const dx = Math.max(0, Math.abs(actor.position.x - building.position.x) - building.width / 2);
    const dy = Math.max(0, Math.abs(actor.position.y - building.position.y) - building.height / 2);
    if (actor.position.regionId !== building.position.regionId || Math.hypot(dx, dy) > 80) return fail('Approach the market (80m).', 'ACCESS_DENIED', true);
  } else if (actor.position.regionId !== building.position.regionId) return fail('NPC market must be in the same region.', 'ACCESS_DENIED', true);
  else if (life.foodShelfLife && (isInTransit(world, actorId) || Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) > FOOD_STOP_REACH_METERS)) return fail('Approach the market counter.', 'ACCESS_DENIED', true);
  if (freshFoodQuantity(world, buildingId, goodId) < quantity) return fail('Out of stock.', 'ITEM_UNAVAILABLE');
  const price = life.markets[buildingId]!.prices[goodId];
  if (!Number.isSafeInteger(price) || price! < 1 || !Number.isSafeInteger(price! * quantity)) return fail('Invalid market price.', 'PRECONDITION_CHANGED');
  const total = price! * quantity;
  if ((world.accounts[actor.accountId]?.balanceCents ?? 0) < total) return fail('Insufficient funds.', 'INSUFFICIENT_FUNDS', (world.accounts[actor.accountId]?.balanceCents ?? 0) === 0);
  if (actor.accountId === building.accountId) return fail('Cannot trade with the same account.', 'ACCESS_DENIED', true);
  const strategyTag = life.foodShelfLife && strategy !== undefined ? { strategy } : {};
  if (world.economics?.businesses[buildingId]) return { ok: true, commands: [{ type: 'economic.purchase', actorId, businessId: buildingId, goodId, quantity, sequence: world.economics.businesses[buildingId]!.saleSequence, ...strategyTag }] };
  const transfer: WorldCommand[] = life.foodShelfLife && foodShelfLifeMinutes(world, goodId)
    ? [{ type: 'food.transfer', fromId: building.id, toId: actor.id, goodId, quantity, priceCents: price!, ...strategyTag }]
    : [{ type: 'goods.adjust', ownerId: building.id, goodId, delta: -quantity, reason: 'retail sale' },
      { type: 'goods.adjust', ownerId: actor.id, goodId, delta: quantity, reason: 'retail purchase' }];
  return { ok: true, commands: [
    { type: 'money.transfer', from: actor.accountId, to: building.accountId, amountCents: total, reason: `Purchase: ${goodId} ×${quantity} from ${building.id}` },
    ...transfer,
    { type: 'life.stats', key: 'trades', delta: 1 },
  ] };
}

/** Atomic meal plan, without needs mutations. Callers may cache market IDs by region. */
export function planMeal(world: WorldState, actorId: string, marketIds?: readonly string[]): { commands: WorldCommand[]; fed: boolean; nutrition?: number } {
  const life = world.life, actor = actorFor(world, actorId);
  if (!life || !actor || !life.goods.bread) return { fed: false, commands: [] };
  if (world.economics) {
    if (life.foodShelfLife) {
      const owned = earliestOwnedFood(world, actorId);
      if (owned) return { fed: true, nutrition: life.goods[owned.goodId]!.nutrition, commands: [{ type: 'economic.consume', actorId, goodId: owned.goodId, quantity: 1 }] };
    }
    const ids = marketIds ?? Object.keys(life.markets).sort();
    const foods = Object.values(life.goods).filter(g => g.nutrition >= 10).sort((a,b) => (life.inventories[actorId]?.[b.id] ?? 0) - (life.inventories[actorId]?.[a.id] ?? 0) || a.basePriceCents / a.nutrition - b.basePriceCents / b.nutrition || (a.id < b.id ? -1 : 1));
    for (const good of foods) {
      let purchase: TradePlan | undefined;
      if (freshFoodQuantity(world, actorId, good.id) < 1) {
        const offers = ids.filter(id => (life.inventories[id]?.[good.id] ?? 0) > 0).sort((a,b) => (life.markets[a]?.prices[good.id] ?? Infinity) - (life.markets[b]?.prices[good.id] ?? Infinity) || (a < b ? -1 : 1));
        for (const id of offers) { const plan = planPurchase(world, actorId, id, good.id, 1); if (plan.ok) { purchase = plan; break; } }
        if (!purchase) continue;
      }
      return { fed: true, nutrition: good.nutrition, commands: [...(purchase?.commands ?? []), { type: 'economic.consume', actorId, goodId: good.id, quantity: 1 }] };
    }
    return { fed: false, commands: [] };
  }
  let commands: WorldCommand[] = [];
  if ((life.inventories[actorId]?.bread ?? 0) < 1) {
    const ids = marketIds ?? Object.keys(life.markets).sort();
    let purchase: TradePlan | undefined;
    for (const id of ids) {
      const candidate = planPurchase(world, actorId, id, 'bread', 1);
      if (candidate.ok) { purchase = candidate; break; }
    }
    if (!purchase) return { fed: false, commands: [] };
    commands = purchase.commands;
  }
  return { fed: true, commands: [...commands,
    { type: 'goods.adjust', ownerId: actorId, goodId: 'bread', delta: -1, reason: 'meal consumption' },
    { type: 'life.stats', key: 'consumed', delta: 1 },
  ] };
}

/** Actual shift-overlap minutes. A completed action ID supplies payment idempotency in its enclosing transaction. */
export function planWorkPayment(world: WorldState, actorId: string, start: number, end: number): WorldCommand[] {
  const contract = world.life?.jobs[actorId], actor = actorFor(world, actorId);
  if (!contract || !actor || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > world.time || end - start > 525600) return [];
  const building = world.buildings[contract.workplaceId];
  if (!building || building.accountId === actor.accountId) return [];
  let minutes = 0;
  for (let day = Math.floor(start / 1440); day <= Math.floor(end / 1440); day++) {
    const base = day * 1440;
    if (contract.startMinute < contract.endMinute) minutes += Math.max(0, Math.min(end, base + contract.endMinute) - Math.max(start, base + contract.startMinute));
    else {
      minutes += Math.max(0, Math.min(end, base + 1440) - Math.max(start, base + contract.startMinute));
      minutes += Math.max(0, Math.min(end, base + contract.endMinute) - Math.max(start, base));
    }
  }
  if (world.economics?.businesses[building.id]) return [{ type: 'economic.payroll', businessId: building.id, actorId, from: start, to: end, workedMinutes: minutes, wageCentsPerMinute: contract.wageCentsPerMinute }];
  const amount = Math.min(minutes * contract.wageCentsPerMinute, world.accounts[building.accountId]?.balanceCents ?? 0);
  if (!Number.isSafeInteger(amount) || amount <= 0) return [];
  return [
    { type: 'money.transfer', from: building.accountId, to: actor.accountId, amountCents: amount, reason: `Wage: ${actorId} ${start}–${end}` },
    { type: 'life.stats', key: 'wagesCents', delta: amount },
    { type: 'stats.add', key: 'wagesPaidCents', value: amount },
  ];
}

/** A failed physical retail attempt is information for the visitor. This does
 * not broadcast stock changes or correct distant plans. Global availability
 * queries and remote same-region API calls produce no observation.
 */
export function observePurchaseFailure(world: WorldState, actorId: string, buildingId: string, goodId: string): WorldCommand[] {
  if (!world.mobility || !world.society || !world.life?.markets[buildingId] || !world.life.goods[goodId]) return [];
  const actor = actorFor(world, actorId), building = world.buildings[buildingId], social = world.society.actors[actorId];
  if (!actor || !building || !social || world.life.activeActions[actorId] || world.mobility?.journeys[actorId]?.status === 'in-transit') return [];
  if (actor.position.regionId !== building.position.regionId || Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) > world.society.settings.interactionRadius) return [];
  if (freshFoodQuantity(world, buildingId, goodId) > 0 || !isMarketOpen(world, buildingId)) return [];
  const id = `stockout:${actorId}:${buildingId}:${goodId}:${world.time}`;
  if (world.society.facts[id] || Object.keys(social.knowledge).length >= world.society.settings.maxKnowledge) return [];
  return [{ type: 'social.fact', fact: { id, at: world.time, regionId: building.position.regionId, entityIds: [actorId, buildingId],
    claim: { type: 'incident', subjectId: actorId, label: `market-stockout:${buildingId}:${goodId}` }, origin: 'observation',
    importance: .45, disclosure: 'public', transmissions: 0 }, witnessIds: [actorId] }];
}
