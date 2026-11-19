import { foodCargoHold, foodShelfLifeMinutes } from '../food-shelf-life';
import type { WorldCommand, WorldState } from '../model';
import { invariant, finite, tick } from '../validation';
import type { FreightOrder, FreightRoute, TransportCommand, TransportState } from './model';
export * from './model';
export function externalUnitPrice(world: WorldState, goodId: string): number {
  return world.transport?.externalMarket?.prices[goodId] ?? world.life?.goods[goodId]?.basePriceCents ?? 0;
}
/** Derived capacity is reconstructed from canonical pending cargo, never a second inventory. */
export function remainingFreightCapacity(world: WorldState, routeId: string, orders = world.transport?.orders): number {
  const market = world.transport?.externalMarket;
  if (!market) return Number.MAX_SAFE_INTEGER;
  const occupied = Object.values(orders ?? {}).reduce((n, order) => n + (order.routeId === routeId && order.status === 'in-transit' ? order.cargoQuantity * (market.goodCapacityUnits[order.goodId] ?? 1) : 0), 0);
  return Math.max(0, (market.routeCapacityUnits[routeId] ?? 0) - occupied);
}
export function isFreightRouteBlocked(world: WorldState, route: FreightRoute): boolean {
  return route.closedUntil > world.time || route.regionIds.some(id => {
    const region = world.regions[id]!;
    return region.weather.condition === 'storm' || region.flood >= 0.65 || region.fire >= 0.4;
  });
}
const positiveInteger = (n: number) => Number.isSafeInteger(n) && n > 0;
function validateRoute(route: FreightRoute, world: WorldState): void {
  invariant(typeof route.id === 'string' && route.id.length > 0 && world.regions[route.destinationRegionId], 'Invalid freight route');
  invariant(Array.isArray(route.regionIds) && route.regionIds.length > 0 && new Set(route.regionIds).size === route.regionIds.length && route.regionIds.every(id => !!world.regions[id]), 'Unknown route region');
  finite(route.distanceMeters, 'route length'); finite(route.speedMetersPerMinute, 'route speed');
  invariant(route.distanceMeters > 0 && route.speedMetersPerMinute > 0, 'Invalid route cost'); tick(route.closedUntil, 'route closure');
}
function validateOrder(order: FreightOrder, world: WorldState, state: TransportState): void {
  invariant(typeof order.id === 'string' && positiveInteger(order.sequence) && ['import', 'export'].includes(order.direction) && ['in-transit', 'delivered'].includes(order.status), 'Invalid freight order identity');
  invariant(world.life?.markets[order.marketId] && world.life.goods[order.goodId] && state.routes[order.routeId], 'Freight references missing');
  invariant(state.routes[order.routeId]!.destinationRegionId === world.buildings[order.marketId]!.position.regionId, 'Freight route destination mismatch');
  invariant(positiveInteger(order.quantity) && positiveInteger(order.unitPriceCents) && Number.isSafeInteger(order.transportFeeCents) && order.transportFeeCents >= 0, 'Invalid freight price or quantity');
  tick(order.placedAt, 'freight placement'); tick(order.eta, 'freight ETA'); tick(order.delayMinutes, 'freight delay');
  invariant(order.placedAt <= world.time && order.eta > order.placedAt, 'Invalid freight timing');
  invariant(order.cargoQuantity === (order.status === 'in-transit' ? order.quantity : 0), 'Cargo is duplicated or missing');
  if (order.status === 'delivered') { tick(order.deliveredAt, 'freight delivered'); invariant(order.deliveredAt! <= world.time && order.deliveredAt! >= order.eta, 'Premature freight delivery'); }
  else invariant(order.deliveredAt === undefined, 'Transit order already delivered');
}
export function assertTransportIntegrity(world: WorldState): void {
  const state = world.transport; if (!state) return;
  invariant(state.version === 1 && state.routes && state.orders && state.stats && state.externalDemand, 'Unsupported/missing transport state');
  invariant(positiveInteger(state.nextOrderSequence), 'Invalid freight sequence');
  invariant(state.outsideInventoryOwnerId === 'world' && world.life?.inventories.world && world.accounts[state.outsideAccountId]?.ownerId === 'world', 'Outside economic counterpart missing');
  if (world.simulationConfig?.workload === 'phase05') invariant(state.externalMarket, 'Phase05 external freight market missing');
  tick(state.nextDispatchAt, 'next freight dispatch');
  if (state.externalMarket) {
    const market = state.externalMarket;
    invariant(market.version === 1 && market.prices && market.initialSupply && market.routeCapacityUnits && market.routeBaseFeeCents && market.goodCapacityUnits, 'Invalid aggregate external market');
    tick(market.lastPriceAt, 'external price observation'); invariant(market.lastPriceAt <= world.time, 'External prices observed in future');
    invariant(Number.isSafeInteger(market.unitFeeCents) && market.unitFeeCents >= 0, 'Invalid external unit transport fee');
    for (const [goodId, price] of Object.entries(market.prices)) invariant(world.life?.goods[goodId] && positiveInteger(price), 'Invalid external good price');
    for (const [goodId, count] of Object.entries(market.initialSupply)) invariant(world.life?.goods[goodId] && Number.isSafeInteger(count) && count >= 0, 'Invalid initial external availability');
    for (const [goodId, weight] of Object.entries(market.goodCapacityUnits)) invariant(world.life?.goods[goodId] && positiveInteger(weight), 'Invalid freight capacity weight');
    for (const [routeId, count] of Object.entries(market.routeCapacityUnits)) invariant(state.routes[routeId] && positiveInteger(count), 'Unknown/invalid capacity route');
    for (const [routeId, fee] of Object.entries(market.routeBaseFeeCents)) invariant(state.routes[routeId] && Number.isSafeInteger(fee) && fee >= 0, 'Unknown/invalid transport fee route');
    for (const routeId of Object.keys(state.routes)) {
      invariant(positiveInteger(market.routeCapacityUnits[routeId]!), 'Invalid route capacity');
      invariant(Number.isSafeInteger(market.routeBaseFeeCents[routeId]) && market.routeBaseFeeCents[routeId]! >= 0, 'Invalid route base transport fee');
      const occupied = Object.values(state.orders).reduce((n, order) => n + (order.routeId === routeId && order.status === 'in-transit' ? order.cargoQuantity * (market.goodCapacityUnits[order.goodId] ?? 1) : 0), 0);
      invariant(occupied <= market.routeCapacityUnits[routeId]!, 'Freight route capacity exceeded');
    }
  }
  for (const [id, route] of Object.entries(state.routes)) { invariant(id === route.id, 'Route key mismatch'); validateRoute(route, world); }
  const sequences = new Set<number>();
  for (const [id, order] of Object.entries(state.orders)) {
    invariant(id === order.id && order.sequence < state.nextOrderSequence && !sequences.has(order.sequence), 'Duplicate freight order'); sequences.add(order.sequence); validateOrder(order, world, state);
  }
  for (const [goodId, count] of Object.entries(state.externalDemand)) invariant(world.life!.goods[goodId] && Number.isSafeInteger(count) && count >= 0, 'Invalid outside demand');
  for (const count of Object.values(state.stats)) invariant(Number.isSafeInteger(count) && count >= 0, 'Invalid transport statistic');
  invariant(state.stats.ordersPlaced === Object.keys(state.orders).length && state.stats.ordersPlaced === state.nextOrderSequence - 1, 'Freight order count mismatch');
  invariant(state.stats.ordersDelivered === Object.values(state.orders).filter(o => o.status === 'delivered').length, 'Freight completion count mismatch');
}

/** Freight state participates in the same atomic proposal as payment and stock movement. */
export class TransportDraft {
  private next?: TransportState;
  private ordersCopied = false;
  constructor(private readonly host: { world: WorldState; apply(command: WorldCommand): void;
    loadFoodCargo?(fromId: string, holdId: string, goodId: string, quantity: number, priceCents: number): void;
    deliverFoodCargo?(toId: string, holdId: string, goodId: string): number;
  }, private readonly diagnosticOptions: { forceDeepCopy?: boolean } = {}) {}
  private get copyOnWrite(): boolean { return !!this.host.world.economics && !this.diagnosticOptions.forceDeepCopy; }
  private edit(): TransportState {
    invariant(this.host.world.transport, 'Transport not initialized');
    if (this.next) return this.next;
    const previous = this.host.world.transport;
    if (!this.copyOnWrite) return this.next = structuredClone(previous);
    // Delivered records and immutable infrastructure remain shared. Only touched records are copied before writes.
    return this.next = { ...previous, orders: previous.orders, routes: { ...previous.routes }, externalDemand: { ...previous.externalDemand }, stats: { ...previous.stats },
      ...(previous.externalMarket ? { externalMarket: { ...previous.externalMarket } } : {}) };
  }
  private writableOrders(): TransportState['orders'] {
    const state = this.edit();
    if (this.copyOnWrite && !this.ordersCopied) { state.orders = { ...state.orders }; this.ordersCopied = true; }
    return state.orders;
  }
  private writableOrder(id: string): FreightOrder | undefined {
    const state = this.edit(), order = state.orders[id];
    if (!order || !this.copyOnWrite) return order;
    return this.writableOrders()[id] = { ...order };
  }
  apply(command: TransportCommand): void {
    const state = this.edit(), { world } = this.host;
    switch (command.type) {
      case 'transport.order': {
        const order = command.order; invariant(!state.orders[order.id] && order.sequence === state.nextOrderSequence && order.placedAt === world.time && order.status === 'in-transit', 'Freight order duplicate/sequence mismatch');
        validateOrder(order, world, state);
        const building = world.buildings[order.marketId]!, route = state.routes[order.routeId]!;
        invariant(order.unitPriceCents === (state.externalMarket?.prices[order.goodId] ?? world.life!.goods[order.goodId]!.basePriceCents), 'Freight must use the configured external price');
        if (state.externalMarket) {
          const weight = state.externalMarket.goodCapacityUnits[order.goodId] ?? 1;
          invariant(order.quantity * weight <= remainingFreightCapacity({ ...world, transport: state }, route.id, state.orders), 'Freight route capacity exceeded');
          invariant(order.transportFeeCents === state.externalMarket.routeBaseFeeCents[route.id]! + order.quantity * weight * state.externalMarket.unitFeeCents, 'Freight fee does not match the quoted route cost');
        }
        invariant(order.eta >= world.time + Math.max(1, Math.ceil(route.distanceMeters / route.speedMetersPerMinute)), 'Freight cannot teleport');
        if (order.direction === 'export') { invariant((state.externalDemand[order.goodId] ?? 0) >= order.quantity, 'Outside demand exhausted'); state.externalDemand[order.goodId]! -= order.quantity; }
        const price = order.unitPriceCents * order.quantity;
        invariant(Number.isSafeInteger(price), 'Freight payment overflow');
        this.host.apply({ type: 'money.transfer', from: order.direction === 'import' ? building.accountId : state.outsideAccountId, to: order.direction === 'import' ? state.outsideAccountId : building.accountId, amountCents: price, reason: `Freight ${order.direction}: ${order.goodId} ×${order.quantity}` });
        if (order.transportFeeCents > 0) this.host.apply({ type: 'money.transfer', from: building.accountId, to: state.outsideAccountId, amountCents: order.transportFeeCents, reason: `Freight transport: ${order.id}` });
        const from = order.direction === 'import' ? 'world' : order.marketId;
        if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, order.goodId)) {
          invariant(this.host.loadFoodCargo, 'Perishable cargo requires transactional food holds');
          this.host.loadFoodCargo(from, foodCargoHold('external', order.id), order.goodId, order.quantity, order.unitPriceCents);
        } else this.host.apply({ type: 'goods.adjust', ownerId: from, goodId: order.goodId, delta: -order.quantity, reason: `Freight cargo loaded: ${order.id}` });
        this.writableOrders()[order.id] = structuredClone(order); state.nextOrderSequence++; state.stats.ordersPlaced++; state.stats.feesCents += order.transportFeeCents; break;
      }
      case 'transport.arrive': {
        const order = this.writableOrder(command.orderId); invariant(order?.status === 'in-transit' && command.at === world.time && command.at >= order.eta, 'Freight cannot arrive yet or twice');
        invariant(!isFreightRouteBlocked(world, state.routes[order.routeId]!), 'Freight route is blocked');
        const to = order.direction === 'import' ? order.marketId : 'world';
        let delivered = order.cargoQuantity;
        if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, order.goodId)) {
          invariant(this.host.deliverFoodCargo, 'Perishable cargo requires transactional food holds');
          delivered = this.host.deliverFoodCargo(to, foodCargoHold('external', order.id), order.goodId);
        } else this.host.apply({ type: 'goods.adjust', ownerId: to, goodId: order.goodId, delta: order.quantity, reason: `Freight delivered: ${order.id}` });
        order.status = 'delivered'; order.cargoQuantity = 0; order.deliveredAt = command.at; state.stats.ordersDelivered++;
        state.stats[order.direction === 'import' ? 'imported' : 'exported'] += delivered; break;
      }
      case 'transport.delay': {
        const order = this.writableOrder(command.orderId); invariant(order?.status === 'in-transit' && command.until > world.time && command.until > order.eta, 'Invalid freight delay');
        tick(command.until, 'delayed arrival'); order.delayMinutes += command.until - order.eta; order.eta = command.until; state.stats.delays++; break;
      }
      case 'transport.route': {
        validateRoute(command.route, world); const previous = state.routes[command.route.id]; invariant(previous, 'Cannot invent a freight route at runtime');
        invariant(previous.destinationRegionId === command.route.destinationRegionId && previous.distanceMeters === command.route.distanceMeters && previous.speedMetersPerMinute === command.route.speedMetersPerMinute && previous.regionIds.join('|') === command.route.regionIds.join('|'), 'Route topology cannot change through a closure command');
        state.routes[command.route.id] = structuredClone(command.route); break;
      }
      case 'transport.dispatch': tick(command.nextAt, 'dispatch horizon'); invariant(command.nextAt > world.time, 'Dispatch must be in the future'); state.nextDispatchAt = command.nextAt; break;
      case 'transport.external-prices': {
        invariant(state.externalMarket && command.at === world.time && command.at >= state.externalMarket.lastPriceAt, 'Invalid external price cursor');
        invariant(Object.keys(command.prices).length === Object.keys(state.externalMarket.prices).length, 'External price catalogue cannot change silently');
        for (const [id, price] of Object.entries(command.prices)) invariant(state.externalMarket.prices[id] !== undefined && positiveInteger(price), 'Invalid external price quote');
        state.externalMarket.prices = { ...command.prices }; state.externalMarket.lastPriceAt = command.at; break;
      }
    }
  }
  prepare(): void { if (this.next) assertTransportIntegrity({ ...this.host.world, transport: this.next }); }
  commit(): void { if (this.next) this.host.world.transport = this.next; }
}
export function transportResources(command: TransportCommand): string[] {
  switch (command.type) {
    case 'transport.order': return ['transport:sequence', ...(command.order.direction === 'export' ? [`transport:demand:${command.order.goodId}`] : [])];
    case 'transport.arrive': case 'transport.delay': return [`transport:order:${command.orderId}`];
    case 'transport.route': return [`transport:route:${command.route.id}`];
    case 'transport.dispatch': return ['transport:dispatch'];
    case 'transport.external-prices': return ['transport:external-prices'];
  }
}
