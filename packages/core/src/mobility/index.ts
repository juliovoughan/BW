import type { Citizen, Player, WorldCommand, WorldState } from '../model';
import { foodCargoHold, foodShelfLifeMinutes } from '../food-shelf-life';
import { hasHouseholdFoodPlanning } from '../household-food';
import { finite, invariant, tick, validatePosition } from '../validation';
import type { MobilityCommand, MobilityRoute, MobilityState, PersonJourney, RegionalShipment } from './model';
import { FOOD_STOP_SERVICE_MINUTES, isMobilityRouteBlocked, journeyPosition, planJourney, quoteShipment, remainingRoadCapacity } from './routes';
export * from './model';
export * from './routes';

const positiveInteger = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
/** A transaction-local direct-lookup view. It never escapes into persisted state. */
function shadowRecord<T>(base: Record<string, T>, id: string, value: T): Record<string, T> {
  const view = Object.create(base) as Record<string, T>;
  Object.defineProperty(view, id, { value, enumerable: true, writable: false, configurable: false });
  return view;
}
function validateRoute(route: MobilityRoute, world: WorldState): void {
  invariant(route && Array.isArray(route.linkIds) && Array.isArray(route.regionIds) && Array.isArray(route.path), 'Missing mobility route');
  invariant(new Set(route.linkIds).size === route.linkIds.length && route.regionIds.length === route.linkIds.length + 1 && route.regionIds.every(id => !!world.regions[id]), 'Invalid route connectivity');
  invariant(route.path.length >= 2 && route.path.length <= Object.keys(world.regions).length + 2, 'Invalid mobility path');
  for (const point of route.path) validatePosition(point, world);
  for (const [index, id] of route.linkIds.entries()) {
    const link = world.mobility?.links[id];
    invariant(link && [link.fromRegionId, link.toRegionId].includes(route.regionIds[index]!) && [link.fromRegionId, link.toRegionId].includes(route.regionIds[index + 1]!), 'Mobility route references missing/nonconnecting road');
  }
  finite(route.distanceMeters, 'route distance');
  invariant(route.distanceMeters >= 0 && positiveInteger(route.durationMinutes) && Number.isSafeInteger(route.feeCents) && route.feeCents >= 0, 'Invalid mobility cost');
}
function validateJourney(journey: PersonJourney, world: WorldState): void {
  invariant(typeof journey.id === 'string' && positiveInteger(journey.sequence) && (journey.actorId === world.player.id || world.citizens[journey.actorId]), 'Invalid journey identity');
  invariant(['home', 'work', 'shop', 'training', 'social', 'other'].includes(journey.purpose) && ['in-transit', 'arrived', 'cancelled'].includes(journey.status), 'Invalid journey purpose/status');
  validatePosition(journey.origin, world); validatePosition(journey.destination, world); validateRoute(journey.route, world);
  for (const [name, value] of Object.entries({ startedAt: journey.startedAt, eta: journey.eta, lastProgressAt: journey.lastProgressAt, delayMinutes: journey.delayMinutes, resumeAt: journey.resumeAt })) tick(value, name);
  invariant(journey.startedAt <= world.time && journey.eta >= journey.startedAt + journey.route.durationMinutes && journey.lastProgressAt >= journey.startedAt && journey.lastProgressAt <= world.time && journey.resumeAt <= journey.eta, 'Invalid journey timing');
  finite(journey.progressMeters, 'journey progress'); invariant(journey.progressMeters >= 0 && journey.progressMeters <= journey.route.distanceMeters + 0.000001, 'Invalid journey progress');
  invariant(journey.route.regionIds[0] === journey.origin.regionId && journey.route.regionIds.at(-1) === journey.destination.regionId, 'Journey endpoint mismatch');
  if (journey.status === 'arrived') { tick(journey.arrivedAt, 'journey arrival'); invariant(journey.arrivedAt! >= journey.eta && journey.arrivedAt! <= world.time, 'Premature journey arrival'); }
  else invariant(journey.arrivedAt === undefined, 'Transit/cancelled journey has arrival');
  if (journey.status === 'cancelled') { tick(journey.cancelledAt, 'journey cancellation'); invariant(journey.cancelledAt! <= world.time, 'Future cancellation'); }
  else invariant(journey.cancelledAt === undefined, 'Noncancelled journey has cancellation');
  if (journey.foodStop !== undefined) {
    const stop = journey.foodStop;
    invariant(hasHouseholdFoodPlanning(world.simulationConfig?.workload) && world.citizens[journey.actorId] && journey.purpose === 'shop'
      && journey.destinationId && world.life?.markets[journey.destinationId] && stop && world.buildings[stop.destinationId]
      && (stop.purpose === 'home' || stop.purpose === 'work'), 'Invalid food trip continuation');
    tick(stop.latestArrivalAt, 'food stop deadline');
    invariant(stop.latestArrivalAt >= journey.startedAt + journey.route.durationMinutes + FOOD_STOP_SERVICE_MINUTES, 'Food stop deadline precedes shopping');
  }
}
function validateShipment(shipment: RegionalShipment, world: WorldState): void {
  invariant(typeof shipment.id === 'string' && positiveInteger(shipment.sequence) && world.buildings[shipment.fromId] && world.buildings[shipment.toId] && shipment.fromId !== shipment.toId, 'Invalid shipment identity/endpoints');
  invariant(world.life?.goods[shipment.goodId] && world.life.inventories[shipment.fromId] && world.life.inventories[shipment.toId], 'Shipment inventories/good missing');
  invariant(positiveInteger(shipment.quantity) && positiveInteger(shipment.unitPriceCents) && Number.isSafeInteger(shipment.feeCents) && shipment.feeCents >= 0 && ['in-transit', 'delivered'].includes(shipment.status), 'Invalid shipment amount/status');
  invariant(Number.isSafeInteger(shipment.quantity * shipment.unitPriceCents + shipment.feeCents), 'Shipment value overflow');
  validateRoute(shipment.route, world);
  invariant(shipment.route.regionIds[0] === world.buildings[shipment.fromId]!.position.regionId && shipment.route.regionIds.at(-1) === world.buildings[shipment.toId]!.position.regionId, 'Shipment route endpoints mismatch');
  tick(shipment.placedAt, 'shipment placement'); tick(shipment.eta, 'shipment arrival'); tick(shipment.delayMinutes, 'shipment delays');
  invariant(shipment.placedAt <= world.time && shipment.eta >= shipment.placedAt + shipment.route.durationMinutes && shipment.cargoQuantity === (shipment.status === 'in-transit' ? shipment.quantity : 0), 'Cargo duplicated/missing or premature delivery');
  if (shipment.status === 'delivered') { tick(shipment.deliveredAt, 'shipment delivered'); invariant(shipment.deliveredAt! >= shipment.eta && shipment.deliveredAt! <= world.time, 'Invalid delivered timestamp'); }
  else invariant(shipment.deliveredAt === undefined, 'Transit shipment already delivered');
}
export function assertMobilityIntegrity(world: WorldState): void {
  const state = world.mobility; if (!state) return;
  invariant(state.version === 1 && state.links && state.linkLoads && state.journeys && state.shipments && state.stats && state.settings && positiveInteger(state.nextSequence), 'Unsupported mobility state');
  invariant(world.accounts[state.feeAccountId] && state.feeAccountId === world.economics?.registryAccountId, 'Mobility needs the canonical municipal fee counterpart');
  invariant(positiveInteger(state.settings.progressMinutes) && positiveInteger(state.settings.closureRetryMinutes), 'Invalid mobility update settings');
  for (const [id, link] of Object.entries(state.links)) {
    invariant(id === link.id && link.fromRegionId !== link.toRegionId && world.regions[link.fromRegionId] && world.regions[link.toRegionId], 'Invalid road identity');
    invariant(positiveInteger(link.capacityUnits) && Number.isSafeInteger(link.feeCents) && link.feeCents >= 0, 'Invalid road capacity/fee');
    finite(link.distanceMeters, 'road distance'); finite(link.personSpeedMetersPerMinute, 'walking speed'); finite(link.cargoSpeedMetersPerMinute, 'cargo speed'); tick(link.closedUntil, 'road closure');
    invariant(link.distanceMeters > 0 && link.personSpeedMetersPerMinute > 0 && link.cargoSpeedMetersPerMinute > 0, 'Invalid road distance/speed');
    invariant(remainingRoadCapacity(world, id) >= 0, 'Road capacity exceeded');
    let used = 0;
    for (const journey of Object.values(state.journeys)) if (journey.status === 'in-transit' && journey.route.linkIds.includes(id)) used++;
    for (const shipment of Object.values(state.shipments)) if (shipment.status === 'in-transit' && shipment.route.linkIds.includes(id)) used += shipment.cargoQuantity;
    invariant(used <= link.capacityUnits && state.linkLoads[id] === used, 'Road capacity/load index differs');
  }
  const sequences = new Set<number>();
  for (const [actorId, journey] of Object.entries(state.journeys)) {
    invariant(actorId === journey.actorId && journey.sequence < state.nextSequence && !sequences.has(journey.sequence), 'Duplicate journey sequence'); sequences.add(journey.sequence); validateJourney(journey, world);
  }
  for (const [id, shipment] of Object.entries(state.shipments)) {
    invariant(id === shipment.id && shipment.sequence < state.nextSequence && !sequences.has(shipment.sequence), 'Duplicate shipment sequence'); sequences.add(shipment.sequence); validateShipment(shipment, world);
  }
  for (const count of Object.values(state.stats)) invariant(Number.isSafeInteger(count) && count >= 0, 'Invalid mobility statistic');
  invariant(state.stats.shipmentsStarted === Object.keys(state.shipments).length && state.stats.shipmentsDelivered === Object.values(state.shipments).filter(s => s.status === 'delivered').length, 'Mobility shipment statistics disagree');
  invariant(state.stats.journeysArrived + state.stats.journeysCancelled <= state.stats.journeysStarted, 'Invalid completed journey count');
}

interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; apply(command: WorldCommand): void; account(id: string): { balanceCents: number }; inventory?(id: string): Readonly<Record<string, number>> | undefined; loadFoodCargo(fromId: string, holdId: string, goodId: string, quantity: number, priceCents: number): void; deliverFoodCargo(toId: string, holdId: string, goodId: string): number }
/** Stock, fare/payment, travel and cargo reservations participate in the existing atomic resolver. */
export class MobilityDraft {
  private next?: MobilityState;
  private readonly journeys = new Map<string, PersonJourney>();
  private readonly shipments = new Map<string, RegionalShipment>();
  private journey(id: string): PersonJourney | undefined { return this.journeys.get(id) ?? this.host.world.mobility?.journeys[id]; }
  private shipment(id: string): RegionalShipment | undefined { return this.shipments.get(id) ?? this.host.world.mobility?.shipments[id]; }
  private settleNeeds(actorId: string): void {
    if (actorId === this.host.world.player.id) return;
    const actor = this.host.actor(actorId, false) as Citizen; if (!actor.alive) return;
    const elapsed = Math.max(0, this.host.world.time - actor.lastUpdateAt); if (!elapsed) return;
    const weather = this.host.world.regions[actor.position.regionId]!.weather;
    const storm = weather.condition === 'storm';
    const round = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 1000) / 1000;
    this.host.apply({ type: 'citizen.update', citizenId: actorId, patch: { lastUpdateAt: this.host.world.time,
      needs: { hunger: round(actor.needs.hunger + elapsed * .07), energy: round(actor.needs.energy - elapsed * .09),
        social: round(actor.needs.social - elapsed * .018), safety: round(actor.needs.safety + elapsed * (storm ? -.12 : .08)) } } });
  }
  private reserve(route: MobilityRoute, amount: number): void {
    const state = this.edit();
    for (const id of route.linkIds) { const next = (state.linkLoads[id] ?? 0) + amount; invariant(Number.isSafeInteger(next) && next >= 0 && next <= state.links[id]!.capacityUnits, 'Road capacity unavailable'); state.linkLoads[id] = next; }
  }
  constructor(private readonly host: Host) {}
  inTransit(actorId: string): boolean { return this.journey(actorId)?.status === 'in-transit'; }
  private edit(): MobilityState {
    invariant(this.host.world.mobility, 'Mobility not initialized');
    return this.next ??= { ...this.host.world.mobility, links: { ...this.host.world.mobility.links }, linkLoads: { ...this.host.world.mobility.linkLoads }, stats: { ...this.host.world.mobility.stats } };
  }
  private view(): WorldState {
    const state = this.next ?? this.host.world.mobility; if (!state) return this.host.world;
    const journeys = Object.create(state.journeys) as Record<string, PersonJourney>;
    for (const [id, journey] of this.journeys) Object.defineProperty(journeys, id, { value: journey, enumerable: true });
    // Freight quotes enumerate incoming cargo. Include staged shipments so a
    // multi-order atomic proposal cannot reserve the same warehouse space twice.
    const shipments = this.shipments.size ? { ...state.shipments, ...Object.fromEntries(this.shipments) } : state.shipments;
    return { ...this.host.world, mobility: { ...state, journeys, shipments } };
  }
  private freightView(fromId: string, toId: string): WorldState {
    const world = this.host.world, view = this.view();
    if (!world.life || !this.host.inventory) return view;
    let inventories = world.life.inventories;
    for (const id of new Set([fromId, toId])) {
      const staged = this.host.inventory(id);
      if (staged) inventories = shadowRecord(inventories, id, { ...staged });
    }
    return { ...view, life: { ...world.life, inventories } };
  }
  apply(command: MobilityCommand): void {
    const state = this.edit(), { world } = this.host;
    switch (command.type) {
      case 'mobility.travel': {
        const journey = command.journey, actor = this.host.actor(journey.actorId);
        const view = { ...this.view(), accounts: shadowRecord(world.accounts, actor.accountId, { ...world.accounts[actor.accountId]!, balanceCents: this.host.account(actor.accountId).balanceCents }),
          ...(journey.actorId === world.player.id ? { player: actor as Player } : { citizens: shadowRecord(world.citizens, actor.id, actor as Citizen) }) };
        const planned = planJourney(view, journey.actorId, journey.destination, journey.purpose, journey.destinationId, journey.foodStop);
        invariant(planned.ok && JSON.stringify(planned.journey) === JSON.stringify(journey), planned.reason ?? 'Journey does not match the canonical route/clock/sequence');
        validateJourney(journey, this.view());
        if (journey.route.feeCents > 0) this.host.apply({ type: 'money.transfer', from: actor.accountId, to: state.feeAccountId, amountCents: journey.route.feeCents, reason: `Regional travel: ${journey.id}` });
        this.reserve(journey.route, 1); this.journeys.set(actor.id, structuredClone(journey)); state.nextSequence++; state.stats.journeysStarted++; state.stats.feesCents += journey.route.feeCents;
        if (actor.id !== world.player.id) this.host.apply({ type: 'citizen.update', citizenId: actor.id, patch: { activity: { kind: 'walking', startedAt: world.time, until: journey.eta, destination: journey.destination, ...(journey.destinationId ? { targetId: journey.destinationId } : {}) }, nextDecisionAt: journey.eta } });
        break;
      }
      case 'mobility.progress': {
        const previous = this.journey(command.actorId); invariant(previous?.status === 'in-transit' && command.at === world.time && command.at >= previous.lastProgressAt && command.at < previous.eta && !isMobilityRouteBlocked(this.view(), previous.route), 'Journey progress invalid/blocked');
        this.settleNeeds(command.actorId);
        const journey = { ...previous }; this.journeys.set(command.actorId, journey);
        const elapsed = Math.max(0, command.at - Math.max(journey.lastProgressAt, journey.resumeAt));
        const position = journeyPosition(this.view(), journey.actorId, command.at)!;
        journey.progressMeters = Math.min(journey.route.distanceMeters, journey.progressMeters + elapsed * journey.route.distanceMeters / journey.route.durationMinutes); journey.lastProgressAt = command.at;
        this.host.apply({ type: 'entity.move', actorId: journey.actorId, to: position, reason: 'mobility progress' });
        break;
      }
      case 'mobility.cancel': {
        const previous = this.journey(command.actorId); invariant(previous?.status === 'in-transit' && command.at === world.time, 'Cannot cancel missing/completed journey');
        this.settleNeeds(command.actorId);
        this.journeys.set(command.actorId, { ...previous, status: 'cancelled', cancelledAt: command.at }); this.reserve(previous.route, -1); state.stats.journeysCancelled++;
        const actor = this.host.actor(command.actorId, false);
        if (actor.id !== world.player.id && (actor as Citizen).alive) this.host.apply({ type: 'citizen.update', citizenId: actor.id, patch: { activity: { kind: 'idle', startedAt: world.time, until: world.time }, nextDecisionAt: world.time } });
        break;
      }
      case 'mobility.ship': {
        const shipment = command.shipment, buyer = world.buildings[shipment.toId]; invariant(buyer, 'Unknown shipment customer');
        const view = this.freightView(shipment.fromId, shipment.toId);
        const stagedStock = view.life?.inventories[shipment.fromId]?.[shipment.goodId] ?? 0;
        const quote = quoteShipment({ ...view, accounts: shadowRecord(world.accounts, buyer.accountId, { ...world.accounts[buyer.accountId]!, balanceCents: this.host.account(buyer.accountId).balanceCents }) }, shipment, stagedStock);
        invariant(quote.ok && quote.route && shipment.id === `shipment:${state.nextSequence}` && shipment.sequence === state.nextSequence && !this.shipment(shipment.id), quote.reason ?? 'Duplicate shipment/sequence mismatch');
        invariant(shipment.placedAt === world.time && shipment.eta === world.time + quote.durationMinutes && shipment.status === 'in-transit' && shipment.cargoQuantity === shipment.quantity && shipment.delayMinutes === 0 && shipment.feeCents === quote.feeCents && JSON.stringify(shipment.route) === JSON.stringify(quote.route), 'Shipment quote or timing mismatch');
        validateShipment(shipment, this.view());
        const seller = world.buildings[shipment.fromId]!;
        this.host.apply({ type: 'money.transfer', from: buyer.accountId, to: seller.accountId, amountCents: shipment.quantity * shipment.unitPriceCents, reason: `Regional goods: ${shipment.id}` });
        if (shipment.feeCents > 0) this.host.apply({ type: 'money.transfer', from: buyer.accountId, to: state.feeAccountId, amountCents: shipment.feeCents, reason: `Regional freight: ${shipment.id}` });
        if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, shipment.goodId)) this.host.loadFoodCargo(seller.id, foodCargoHold('regional', shipment.id), shipment.goodId, shipment.quantity, shipment.unitPriceCents);
        else this.host.apply({ type: 'goods.adjust', ownerId: seller.id, goodId: shipment.goodId, delta: -shipment.quantity, reason: `Regional cargo loaded: ${shipment.id}` });
        this.reserve(shipment.route, shipment.quantity); this.shipments.set(shipment.id, structuredClone(shipment)); state.nextSequence++; state.stats.shipmentsStarted++; state.stats.feesCents += shipment.feeCents;
        break;
      }
      case 'mobility.arrive': {
        invariant(command.at === world.time, 'Arrival must use logical time');
        if (command.kind === 'cargo') {
          const previous = this.shipment(command.id); invariant(previous?.status === 'in-transit' && command.at >= previous.eta && !isMobilityRouteBlocked(this.view(), previous.route), 'Cargo cannot arrive early, blocked or twice');
          let delivered = previous.cargoQuantity;
          if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, previous.goodId)) delivered = this.host.deliverFoodCargo(previous.toId, foodCargoHold('regional', previous.id), previous.goodId);
          else this.host.apply({ type: 'goods.adjust', ownerId: previous.toId, goodId: previous.goodId, delta: previous.cargoQuantity, reason: `Regional cargo delivered: ${previous.id}` });
          this.shipments.set(command.id, { ...previous, status: 'delivered', cargoQuantity: 0, deliveredAt: command.at }); this.reserve(previous.route, -previous.quantity); state.stats.shipmentsDelivered++; state.stats.goodsDelivered += delivered;
        } else {
          const previous = this.journey(command.id); invariant(previous?.status === 'in-transit' && command.at >= previous.eta && !isMobilityRouteBlocked(this.view(), previous.route), 'Person cannot arrive early, blocked or twice');
          this.host.actor(previous.actorId); this.settleNeeds(previous.actorId);
          this.journeys.set(command.id, { ...previous, status: 'arrived', arrivedAt: command.at, progressMeters: previous.route.distanceMeters, lastProgressAt: command.at }); this.reserve(previous.route, -1); state.stats.journeysArrived++;
          this.host.apply({ type: 'entity.move', actorId: previous.actorId, to: previous.destination, reason: 'mobility arrival' });
          if (previous.actorId !== world.player.id) this.host.apply({ type: 'citizen.update', citizenId: previous.actorId, patch: { activity: { kind: 'idle', startedAt: command.at, until: command.at }, nextDecisionAt: command.at } });
        }
        break;
      }
      case 'mobility.delay': {
        tick(command.until, 'mobility delay');
        if (command.kind === 'cargo') {
          const shipment = this.shipment(command.id); invariant(shipment?.status === 'in-transit' && command.until > shipment.eta && command.until > world.time, 'Invalid cargo delay');
          this.shipments.set(command.id, { ...shipment, delayMinutes: shipment.delayMinutes + command.until - shipment.eta, eta: command.until });
        } else {
          const journey = this.journey(command.id); invariant(journey?.status === 'in-transit' && command.until > journey.eta && command.until > world.time, 'Invalid person delay');
          this.settleNeeds(journey.actorId);
          const pauseMinutes = command.until - journey.eta;
          this.journeys.set(command.id, { ...journey, eta: command.until, delayMinutes: journey.delayMinutes + pauseMinutes, lastProgressAt: world.time, resumeAt: world.time + pauseMinutes });
          if (journey.actorId !== world.player.id) this.host.apply({ type: 'citizen.update', citizenId: journey.actorId, patch: { activity: { ...(this.host.actor(journey.actorId) as Citizen).activity, kind: 'walking', startedAt: journey.startedAt, until: command.until }, nextDecisionAt: command.until } });
        }
        state.stats.delays++; break;
      }
      case 'mobility.close': {
        tick(command.until, 'road closure'); invariant(state.links[command.linkId], 'Unknown road');
        state.links[command.linkId] = { ...state.links[command.linkId]!, closedUntil: command.until }; break;
      }
    }
  }
  prepare(): void {
    if (!this.next) return;
    const view = this.view();
    for (const journey of this.journeys.values()) validateJourney(journey, view);
    for (const shipment of this.shipments.values()) validateShipment(shipment, view);
    for (const value of Object.values(this.next.stats)) invariant(Number.isSafeInteger(value) && value >= 0, 'Mobility statistic overflow');
  }
  commit(): void {
    if (!this.next) return;
    if (this.journeys.size) this.next.journeys = { ...this.next.journeys, ...Object.fromEntries(this.journeys) };
    if (this.shipments.size) this.next.shipments = { ...this.next.shipments, ...Object.fromEntries(this.shipments) };
    this.host.world.mobility = this.next;
  }
}
export function mobilityResources(command: MobilityCommand): string[] {
  switch (command.type) {
    case 'mobility.travel': return ['mobility:sequence', `mobility:person:${command.journey.actorId}`, `citizen:${command.journey.actorId}:*`, ...command.journey.route.linkIds.map(id => `mobility:road-capacity:${id}`)];
    case 'mobility.ship': return ['mobility:sequence', `goods:${command.shipment.fromId}:${command.shipment.goodId}`, ...command.shipment.route.linkIds.map(id => `mobility:road-capacity:${id}`)];
    case 'mobility.progress': case 'mobility.cancel': return [`mobility:person:${command.actorId}`, `citizen:${command.actorId}:*`];
    case 'mobility.arrive': case 'mobility.delay': return [`mobility:${command.kind}:${command.id}`, ...(command.kind === 'person' ? [`citizen:${command.id}:*`] : [])];
    case 'mobility.close': return [`mobility:road:${command.linkId}`];
  }
}
export * from './initialize';
