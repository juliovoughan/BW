import { z } from 'zod';
import { assertTransportIntegrity, externalUnitPrice, incomingShipments, isFreightRouteBlocked, type FreightOrder, type LifeResult, type TransportCommand, type WorldCommand, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';
import raw from './routes.json';
import { externalFreightQuote, nextExternalPrices } from './economic-logistics';
export * from './economic-logistics';

export const freightConfiguration = z.strictObject({ version: z.literal(1), outsideDistanceMeters: z.number().positive(), speedMetersPerMinute: z.number().positive(), freightBaseFeeCents: z.number().int().nonnegative(), freightUnitFeeCents: z.number().int().nonnegative(), reorderIntervalMinutes: z.number().int().positive(), closureRetryMinutes: z.number().int().positive() }).parse(raw);
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** The pre-existing finite world pantry is the exterior supplier; its account starts empty. */
export function initializeTransport(world: WorldState): void {
  if (world.transport) { assertTransportIntegrity(world); return; }
  if (!world.life) throw new Error('Freight requires the real life/economy extension.');
  const outsideAccountId = 'account:outside';
  if (world.accounts[outsideAccountId]) throw new Error('Outside account collision.');
  world.accounts[outsideAccountId] = { id: outsideAccountId, ownerId: 'world', balanceCents: 0 };
  const coast = world.regions.coast ?? Object.values(world.regions)[0]!;
  const routes = Object.fromEntries(Object.values(world.regions).map(region => {
    const id = `route:outside:${region.id}`;
    return [id, { id, destinationRegionId: region.id, regionIds: region.id === coast.id ? [region.id] : [coast.id, region.id], distanceMeters: freightConfiguration.outsideDistanceMeters + Math.hypot(region.center.x - coast.center.x, region.center.y - coast.center.y), speedMetersPerMinute: freightConfiguration.speedMetersPerMinute, closedUntil: 0 }];
  }));
  world.transport = { version: 1, routes, orders: {}, nextOrderSequence: 1, outsideAccountId, outsideInventoryOwnerId: 'world', externalDemand: { bread: Math.max(24, Object.keys(world.citizens).length * 4) }, nextDispatchAt: world.time + 30, stats: { ordersPlaced: 0, ordersDelivered: 0, imported: 0, exported: 0, feesCents: 0, delays: 0 } };
  assertTransportIntegrity(world);
}

export function inTransitGoods(world: WorldState): Record<string, number> {
  const goods: Record<string, number> = {};
  for (const order of Object.values(world.transport?.orders ?? {})) goods[order.goodId] = (goods[order.goodId] ?? 0) + order.cargoQuantity;
  return goods;
}

/** Persistent abstract freight trips use the same clock, resolver, funds, inventory and scheduler. */
export class TransportEngine {
  private installed = false;
  constructor(private readonly ctx: EngineContext, private readonly options: { automaticReorder?: boolean } = {}) {}
  install(): void {
    const { world, scheduler } = this.ctx;
    if (this.installed || !world.transport) return; this.installed = true;
    scheduler.register('transport.reorder', () => this.reorder());
    scheduler.register('transport.delivery', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid freight task.');
      return this.deliver(task.payload);
    });
    if (this.options.automaticReorder !== false && !scheduler.hasTask('transport:reorder')) scheduler.schedule({ id: 'transport:reorder', kind: 'transport.reorder', dueAt: Math.max(world.time, world.transport.nextDispatchAt), priority: 24, maxInterval: freightConfiguration.reorderIntervalMinutes });
    for (const order of Object.values(world.transport.orders)) if (order.status === 'in-transit') this.schedule(order);
  }
  dispose(): void { this.installed = false; }
  inspect() { return this.ctx.world.transport ? structuredClone({ ...this.ctx.world.transport, cargo: inTransitGoods(this.ctx.world) }) : undefined; }
  import(marketId: string, goodId: string, quantity: number): LifeResult { return this.order('import', marketId, goodId, quantity); }
  export(marketId: string, goodId: string, quantity: number): LifeResult { return this.order('export', marketId, goodId, quantity); }
  closeRoute(routeId: string, until: number): LifeResult {
    const route = this.ctx.world.transport?.routes[routeId];
    if (!route || !Number.isSafeInteger(until) || until < this.ctx.world.time) return { ok: false, reason: 'Invalid route or closure time.' };
    return this.commit('route', [{ type: 'transport.route', route: { ...route, closedUntil: until } }]);
  }
  private order(direction: FreightOrder['direction'], marketId: string, goodId: string, quantity: number): LifeResult {
    const { world } = this.ctx, state = world.transport, life = world.life, market = life?.markets[marketId], building = world.buildings[marketId];
    if (!state || !life || !market || !building || !life.goods[goodId] || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return { ok: false, reason: 'Invalid freight request.' };
    if (Object.values(state.orders).some(order => order.status === 'in-transit' && order.marketId === marketId && order.goodId === goodId && order.direction === direction)) return { ok: false, reason: 'Equivalent shipment already in transit.' };
    const route = state.routes[`route:outside:${building.position.regionId}`]; if (!route) return { ok: false, reason: 'No freight route.' };
    const source = direction === 'import' ? 'world' : marketId;
    if ((life.inventories[source]?.[goodId] ?? 0) < quantity) return { ok: false, reason: 'Finite source stock exhausted.' };
    if (direction === 'export' && (state.externalDemand[goodId] ?? 0) < quantity) return { ok: false, reason: 'No remaining external demand.' };
    const unitPriceCents = externalUnitPrice(world, goodId), price = quantity * unitPriceCents;
    const quote = state.externalMarket ? externalFreightQuote(world, marketId, goodId, quantity, direction) : undefined;
    if (quote && !quote.ok) return { ok: false, reason: quote.reason };
    const fee = quote?.feeCents ?? freightConfiguration.freightBaseFeeCents + quantity * freightConfiguration.freightUnitFeeCents;
    if (!Number.isSafeInteger(price + fee)) return { ok: false, reason: 'Freight payment overflow.' };
    const payer = direction === 'import' ? building.accountId : state.outsideAccountId;
    if ((world.accounts[payer]?.balanceCents ?? 0) < price + (direction === 'import' ? fee : 0)) return { ok: false, reason: 'Buyer cannot fund shipment.' };
    if (direction === 'export' && world.accounts[building.accountId]!.balanceCents + price < fee) return { ok: false, reason: 'Seller cannot pay freight.' };
    const order: FreightOrder = { id: `freight:${state.nextOrderSequence}`, sequence: state.nextOrderSequence, direction, marketId, goodId, quantity, unitPriceCents, transportFeeCents: fee,
      placedAt: world.time, eta: world.time + Math.max(1, Math.ceil(route.distanceMeters / route.speedMetersPerMinute)), routeId: route.id, status: 'in-transit', cargoQuantity: quantity, delayMinutes: 0 };
    const commands: WorldCommand[] = [{ type: 'transport.order', order }];
    const result = this.commit('order', commands); if (result.ok) this.schedule(world.transport!.orders[order.id]!);
    return result;
  }
  private schedule(order: FreightOrder): void {
    const { scheduler, world } = this.ctx, id = `transport:delivery:${order.id}`;
    if (!scheduler.hasTask(id)) scheduler.schedule({ id, kind: 'transport.delivery', dueAt: Math.max(world.time, order.eta), priority: 26, payload: order.id, maxInterval: 1000000 });
  }
  private deliver(id: string): { nextAt: number } | void {
    const { world } = this.ctx, state = world.transport!, order = state.orders[id];
    if (!order || order.status === 'delivered') return;
    const route = state.routes[order.routeId]!;
    const blocked = isFreightRouteBlocked(world, route);
    if (blocked) {
      const nextAt = Math.max(world.time + freightConfiguration.closureRetryMinutes, route.closedUntil);
      const result = this.commit('delay', [{ type: 'transport.delay', orderId: id, until: nextAt }]);
      if (!result.ok) throw new Error(`Freight delay rejected: ${result.reason}`);
      return { nextAt };
    }
    const result = this.commit('arrival', [{ type: 'transport.arrive', orderId: order.id, at: world.time }]);
    if (!result.ok) throw new Error(`Freight arrival rejected: ${result.reason}`);
  }
  private reorder(): { nextAt: number } {
    const { world } = this.ctx, life = world.life!, state = world.transport!;
    if (world.economics) return this.reorderEconomic();
    for (const marketId of Object.keys(life.markets).sort(lexical)) {
      const building = world.buildings[marketId]!, inventory = life.inventories[marketId] ?? {}, target = Math.max(12, building.employees.length * 6);
      for (const goodId of ['flour', 'water']) {
        const missing = target - (inventory[goodId] ?? 0);
        if (missing <= target / 2) continue;
        const affordable = Math.floor(Math.max(0, world.accounts[building.accountId]!.balanceCents - freightConfiguration.freightBaseFeeCents) / (life.goods[goodId]!.basePriceCents + freightConfiguration.freightUnitFeeCents));
        const quantity = Math.min(32, missing, life.inventories.world?.[goodId] ?? 0, affordable);
        if (quantity > 0) this.import(marketId, goodId, quantity);
      }
      const surplus = (inventory.bread ?? 0) - target * 2;
      const quantity = Math.min(16, surplus, state.externalDemand.bread ?? 0, Math.floor(world.accounts[state.outsideAccountId]!.balanceCents / life.goods.bread!.basePriceCents));
      if (quantity > 0) this.export(marketId, 'bread', quantity);
    }
    const nextAt = world.time + freightConfiguration.reorderIntervalMinutes;
    const result = this.commit('dispatch', [{ type: 'transport.dispatch', nextAt }]);
    if (!result.ok) throw new Error(`Freight dispatch rejected: ${result.reason}`);
    return { nextAt };
  }
  private reorderEconomic(): { nextAt: number } {
    const { world } = this.ctx, life = world.life!, state = world.transport!;
    if (!state.externalMarket) throw new Error('Phase05 economic freight metadata is missing.');
    const prices = nextExternalPrices(world)!;
    const priceResult = this.commit('external-prices', [{ type: 'transport.external-prices', prices, at: world.time }]);
    if (!priceResult.ok) throw new Error(`External price update rejected: ${priceResult.reason}`);
    for (const marketId of Object.keys(life.markets).sort(lexical)) {
      const business = world.economics!.businesses[marketId];
      if (!business || business.status !== 'operating') continue;
      const inventory = life.inventories[marketId] ?? {};
      const incoming = (goodId: string) => incomingShipments(world, marketId, goodId) + Object.values(state.orders).reduce((n, order) => n + (order.marketId === marketId && order.goodId === goodId && order.direction === 'import' && order.status === 'in-transit' ? order.cargoQuantity : 0), 0);
      const target = Math.max(1, Math.ceil(business.inputTarget));
      const missing = Math.max(0, target - (inventory.flour ?? 0) - incoming('flour'));
      // Installed local machinery is not proof that its inputs/output can meet
      // demand. Existing paid local cargo is counted first; the finite exterior
      // may fund the remaining shortfall through the ordinary freight rules.
      if (missing > target / 3) {
        const first = externalFreightQuote(world, marketId, 'flour', 1);
        const quantity = Math.min(10000, missing, first.availableQuantity, first.capacityQuantity, first.affordableQuantity);
        if (quantity > 0) {
          const quote = externalFreightQuote(world, marketId, 'flour', quantity);
          // Flour yields two loaves. Do not buy inputs whose landed cost alone exceeds expected output revenue.
          if (quote.ok && quote.landedUnitCents < business.expectedPriceCents * 2) this.import(marketId, 'flour', quantity);
        }
      }
      if (business.effectiveDemand > business.potentialFoodPerDay * 1.08 && business.ovens < world.economics!.settings.maxOvens && business.project?.status !== 'building') {
        for (const [goodId, needed] of [['oven', 1], ['building-material', world.economics!.settings.materialsPerOven]] as const) {
          const missingCapital = Math.max(0, needed - (inventory[goodId] ?? 0) - incoming(goodId));
          if (!missingCapital) continue;
          const quote = externalFreightQuote(world, marketId, goodId, missingCapital);
          if (quote.ok && world.accounts[world.buildings[marketId]!.accountId]!.balanceCents > quote.unitPriceCents * missingCapital + quote.feeCents + 480 * 25) this.import(marketId, goodId, missingCapital);
        }
      }
      // Emergency finished-food purchases compete with local production when exterior food actually exists.
      const reserve = Math.max(1, Math.ceil(business.desiredFoodPerDay / 4));
      const breadMissing = Math.max(0, reserve - (inventory.bread ?? 0) - incoming('bread'));
      if (breadMissing > 0) {
        const first = externalFreightQuote(world, marketId, 'bread', 1);
        const quantity = Math.min(10000, breadMissing, first.availableQuantity, first.capacityQuantity, first.affordableQuantity);
        if (quantity > 0) { const quote = externalFreightQuote(world, marketId, 'bread', quantity); if (quote.ok && quote.landedUnitCents <= business.expectedPriceCents) this.import(marketId, 'bread', quantity); }
      }
      const surplus = Math.max(0, (inventory.bread ?? 0) - Math.ceil(business.desiredFoodPerDay * 1.5));
      if (surplus > 0) {
        const first = externalFreightQuote(world, marketId, 'bread', 1, 'export');
        const quantity = Math.min(10000, surplus, first.availableQuantity, first.capacityQuantity, first.affordableQuantity);
        if (quantity > 0) {
          const quote = externalFreightQuote(world, marketId, 'bread', quantity, 'export');
          if (quote.ok && quote.landedUnitCents > business.unitCostCents && quote.landedUnitCents >= Math.min(business.expectedPriceCents, life.markets[marketId]!.prices.bread ?? business.expectedPriceCents)) this.export(marketId, 'bread', quantity);
        }
      }
    }
    const nextAt = world.time + freightConfiguration.reorderIntervalMinutes;
    const result = this.commit('dispatch', [{ type: 'transport.dispatch', nextAt }]);
    if (!result.ok) throw new Error(`Economic freight dispatch rejected: ${result.reason}`);
    return { nextAt };
  }
  private commit(label: string, commands: (WorldCommand | TransportCommand)[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `transport:${label}:${world.time}:${world.revision}`, source: 'transport', priority: 26, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}
