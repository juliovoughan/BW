import { externalUnitPrice, freshFoodQuantity, isFreightRouteBlocked, remainingFreightCapacity, type LifeResult, type WorldState } from '@blackwater/core';

/** Called only during explicit Phase05 creation/upgrade, after the economic catalogue is installed. */
export function initializeEconomicTransport(world: WorldState): void {
  const state = world.transport, life = world.life;
  if (!state || !life || !world.economics) throw new Error('Economic freight requires initialized economic and transport states.');
  if (state.externalMarket) return;
  const goodCapacityUnits = Object.fromEntries(Object.keys(life.goods).map(id => [id, id === 'oven' ? 8 : id === 'building-material' ? 2 : 1]));
  const countByRegion = new Map<string, number>();
  for (const citizen of Object.values(world.citizens)) if (citizen.alive) countByRegion.set(citizen.position.regionId, (countByRegion.get(citizen.position.regionId) ?? 0) + 1);
  const routeCapacityUnits: Record<string, number> = {}, routeBaseFeeCents: Record<string, number> = {};
  for (const route of Object.values(state.routes)) {
    // Explicit initial infrastructure, finite and shared by all simultaneous cargo on the route.
    routeCapacityUnits[route.id] = Math.max(128, (countByRegion.get(route.destinationRegionId) ?? 0) * 3);
    const occupied = Object.values(state.orders).reduce((n, order) => n + (order.routeId === route.id && order.status === 'in-transit' ? order.cargoQuantity * (goodCapacityUnits[order.goodId] ?? 1) : 0), 0);
    routeCapacityUnits[route.id] = Math.max(routeCapacityUnits[route.id]!, occupied);
    routeBaseFeeCents[route.id] = 25 + Math.ceil(route.distanceMeters / 1000) * 10;
  }
  state.externalMarket = { version: 1, prices: Object.fromEntries(Object.values(life.goods).map(g => [g.id, g.basePriceCents])), initialSupply: { ...life.inventories.world },
    routeCapacityUnits, routeBaseFeeCents, goodCapacityUnits, unitFeeCents: 2, lastPriceAt: world.time };
}

export interface FreightQuote extends LifeResult {
  unitPriceCents: number; feeCents: number; landedUnitCents: number; quantity: number; availableQuantity: number; capacityQuantity: number;
  affordableQuantity: number; eta: number; blocked: boolean; routeId?: string;
}
/** Pure quote. Produces no orders, random draws or state invalidations. */
export function externalFreightQuote(world: WorldState, marketId: string, goodId: string, quantity: number, direction: 'import' | 'export' = 'import'): FreightQuote {
  const state = world.transport, life = world.life, building = world.buildings[marketId], unitPriceCents = externalUnitPrice(world, goodId);
  const invalid: FreightQuote = { ok: false, reason: 'Invalid freight quote.', unitPriceCents, feeCents: 0, landedUnitCents: 0, quantity, availableQuantity: 0, capacityQuantity: 0, affordableQuantity: 0, eta: world.time, blocked: true };
  if (!state || !life?.markets[marketId] || !building || !life.goods[goodId] || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return invalid;
  const route = state.routes[`route:outside:${building.position.regionId}`], market = state.externalMarket;
  if (!route || !market) return { ...invalid, reason: 'Phase05 freight market unavailable.' };
  const weight = market.goodCapacityUnits[goodId] ?? 1, baseFee = market.routeBaseFeeCents[route.id]!, unitFee = weight * market.unitFeeCents;
  const feeCents = baseFee + quantity * unitFee;
  const sourceQuantity = freshFoodQuantity(world, direction === 'import' ? 'world' : marketId, goodId);
  const availableQuantity = Math.max(0, direction === 'import' ? sourceQuantity : Math.min(sourceQuantity, state.externalDemand[goodId] ?? 0));
  const capacityQuantity = Math.floor(remainingFreightCapacity(world, route.id) / weight);
  const balance = world.accounts[direction === 'import' ? building.accountId : state.outsideAccountId]?.balanceCents ?? 0;
  const affordableQuantity = direction === 'import' ? Math.max(0, Math.floor((balance - baseFee) / (unitPriceCents + unitFee))) : Math.max(0, Math.floor(balance / unitPriceCents));
  const eta = world.time + Math.max(1, Math.ceil(route.distanceMeters / route.speedMetersPerMinute));
  const result: FreightQuote = { ok: quantity <= availableQuantity && quantity <= capacityQuantity && quantity <= affordableQuantity,
    unitPriceCents, feeCents, landedUnitCents: direction === 'import' ? unitPriceCents + feeCents / quantity : unitPriceCents - feeCents / quantity,
    quantity, availableQuantity, capacityQuantity, affordableQuantity, eta, blocked: isFreightRouteBlocked(world, route), routeId: route.id };
  if (!result.ok) result.reason = quantity > availableQuantity ? 'Finite source stock/demand exhausted.' : quantity > capacityQuantity ? 'Freight route capacity exceeded.' : 'Buyer cannot fund shipment.';
  if (direction === 'export' && (world.accounts[building.accountId]?.balanceCents ?? 0) + unitPriceCents * quantity < feeCents) return { ...result, ok: false, reason: 'Seller cannot pay freight.' };
  return result;
}

/** Finite supplier availability influences prices smoothly; existing cargo retains its dispatch price. */
export function nextExternalPrices(world: WorldState): Record<string, number> | undefined {
  const market = world.transport?.externalMarket;
  if (!market || !world.life) return;
  const elapsed = Math.max(0, world.time - market.lastPriceAt), adjustment = Math.min(0.25, elapsed / 1440);
  const prices: Record<string, number> = {};
  for (const [id, current] of Object.entries(market.prices)) {
    const initial = market.initialSupply[id] ?? 0, remaining = world.life.inventories.world?.[id] ?? 0;
    const scarcity = initial > 0 ? Math.max(-0.25, Math.min(1, 1 - remaining / initial)) : 0;
    const target = world.life.goods[id]!.basePriceCents * (1 + scarcity * 0.6);
    prices[id] = Math.max(1, Math.round(current + (target - current) * adjustment));
  }
  return prices;
}
