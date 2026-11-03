import { industryStoredUnits, industryStorageEligible } from '../industry/selectors';
import type { Position, WorldState } from '../model';
import type { JourneyPlan, JourneyPurpose, MobilityRoute, PersonJourney, RegionalShipment, RoadLink, ShipmentPlan, ShipmentQuote, ShipmentRequest } from './model';

const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const distance = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.y - b.y);
export function isRoadBlocked(world: WorldState, link: RoadLink): boolean {
  return link.closedUntil > world.time || [link.fromRegionId, link.toRegionId].some(id => {
    const region = world.regions[id];
    return !region || region.weather.condition === 'storm' || region.flood >= 0.65 || region.fire >= 0.4;
  });
}
export function isMobilityRouteBlocked(world: WorldState, route: MobilityRoute): boolean {
  return route.linkIds.some(id => !world.mobility?.links[id] || isRoadBlocked(world, world.mobility.links[id]!))
    || route.regionIds.some(id => !world.regions[id] || world.regions[id]!.flood >= 0.65 || world.regions[id]!.fire >= 0.4 || world.regions[id]!.weather.condition === 'storm');
}
export function journeyForActor(world: WorldState, actorId: string): PersonJourney | undefined { return world.mobility?.journeys[actorId]; }
export function isInTransit(world: WorldState, actorId: string): boolean { return journeyForActor(world, actorId)?.status === 'in-transit'; }
export function incomingShipments(world: WorldState, toId: string, goodId: string): number {
  return Object.values(world.mobility?.shipments ?? {}).reduce((sum, shipment) => sum + (shipment.toId === toId && shipment.goodId === goodId && shipment.status === 'in-transit' ? shipment.cargoQuantity : 0), 0);
}
export function regionalCargo(world: WorldState): Record<string, number> {
  const cargo: Record<string, number> = {};
  for (const shipment of Object.values(world.mobility?.shipments ?? {})) if (shipment.cargoQuantity) cargo[shipment.goodId] = (cargo[shipment.goodId] ?? 0) + shipment.cargoQuantity;
  return cargo;
}
export function remainingRoadCapacity(world: WorldState, linkId: string): number {
  const state = world.mobility, link = state?.links[linkId]; if (!state || !link) return 0;
  return Math.max(0, link.capacityUnits - (state.linkLoads[linkId] ?? 0));
}

/** Small region graph Dijkstra; ties use stable region/link identifiers and never consume RNG. */
export function findMobilityRoute(world: WorldState, from: Position, to: Position, mode: 'person' | 'cargo', capacity = 1, options: { allowBlocked?: boolean; ignoreCapacity?: boolean } = {}): MobilityRoute | undefined {
  const state = world.mobility;
  if (!state || !world.regions[from.regionId] || !world.regions[to.regionId] || !Number.isSafeInteger(capacity) || capacity <= 0 || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) return undefined;
  if (from.regionId === to.regionId) {
    const meters = distance(from, to);
    return { linkIds: [], regionIds: [from.regionId], path: [{ ...from }, { ...to }], distanceMeters: meters, durationMinutes: Math.max(1, Math.ceil(meters / (mode === 'person' ? 80 : 250))), feeCents: 0 };
  }
  const costs = new Map<string, number>([[from.regionId, 0]]), previous = new Map<string, { regionId: string; linkId: string }>();
  const pending = new Set(Object.keys(world.regions)), links = Object.values(state.links).sort((a, b) => lexical(a.id, b.id));
  while (pending.size) {
    const current = [...pending].filter(id => costs.has(id)).sort((a, b) => costs.get(a)! - costs.get(b)! || lexical(a, b))[0];
    if (!current) break;
    pending.delete(current); if (current === to.regionId) break;
    for (const link of links) {
      const next = link.fromRegionId === current ? link.toRegionId : link.toRegionId === current ? link.fromRegionId : undefined;
      if (!next || !pending.has(next) || !options.allowBlocked && isRoadBlocked(world, link) || !options.ignoreCapacity && remainingRoadCapacity(world, link.id) < capacity) continue;
      const candidate = costs.get(current)! + link.distanceMeters / (mode === 'person' ? link.personSpeedMetersPerMinute : link.cargoSpeedMetersPerMinute);
      if (candidate < (costs.get(next) ?? Infinity)) { costs.set(next, candidate); previous.set(next, { regionId: current, linkId: link.id }); }
    }
  }
  if (!costs.has(to.regionId)) return undefined;
  const regionIds = [to.regionId], linkIds: string[] = [];
  while (regionIds[0] !== from.regionId) {
    const step = previous.get(regionIds[0]!); if (!step) return undefined;
    linkIds.unshift(step.linkId); regionIds.unshift(step.regionId);
  }
  const path = [{ ...from }, ...regionIds.map(id => ({ ...world.regions[id]!.center })), { ...to }];
  const distanceMeters = distance(from, path[1]!) + linkIds.reduce((sum, id) => sum + state.links[id]!.distanceMeters, 0) + distance(path[path.length - 2]!, to);
  const localSpeed = mode === 'person' ? 80 : 250;
  const durationMinutes = Math.max(1, Math.ceil(costs.get(to.regionId)! + (distance(from, path[1]!) + distance(path[path.length - 2]!, to)) / localSpeed));
  return { linkIds, regionIds, path, distanceMeters, durationMinutes, feeCents: linkIds.reduce((sum, id) => sum + state.links[id]!.feeCents, 0) };
}

export function journeyPosition(world: WorldState, actorId: string, at = world.time): Position | undefined {
  const journey = journeyForActor(world, actorId); if (!journey) return undefined;
  if (journey.status === 'arrived') return { ...journey.destination };
  // Confirmed progress is canonical. Closures freeze travel; pauses never rewind a person.
  const additionalMinutes = isMobilityRouteBlocked(world, journey.route) ? 0 : Math.max(0, Math.min(at, journey.eta) - Math.max(journey.lastProgressAt, journey.resumeAt));
  let remaining = Math.min(journey.route.distanceMeters, journey.progressMeters + journey.route.distanceMeters * additionalMinutes / journey.route.durationMinutes);
  const path = journey.route.path;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!, length = distance(a, b);
    if (remaining < length) { const t = length ? remaining / length : 0; return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, regionId: a.regionId }; }
    remaining -= length;
  }
  return { ...journey.destination };
}

export function planJourney(world: WorldState, actorId: string, destination: Position, purpose: JourneyPurpose, destinationId?: string): JourneyPlan {
  const fail = (reason: string): JourneyPlan => ({ ok: false, reason, commands: [], durationMinutes: 0 });
  const state = world.mobility, actor = actorId === world.player.id ? world.player : world.citizens[actorId];
  if (!state || !actor || 'alive' in actor && !actor.alive) return fail('Mobility or living actor missing');
  if (isInTransit(world, actorId) || world.life?.activeActions[actorId]) return fail('Actor is already travelling or using an object');
  const route = findMobilityRoute(world, actor.position, destination, 'person');
  if (!route || isMobilityRouteBlocked(world, route)) return fail('No accessible route');
  if ((world.accounts[actor.accountId]?.balanceCents ?? 0) < route.feeCents) return fail('Insufficient travel funds');
  const journey: PersonJourney = { id: `journey:${state.nextSequence}`, sequence: state.nextSequence, actorId, purpose, ...(destinationId ? { destinationId } : {}),
    origin: { ...actor.position }, destination: { ...destination }, route, startedAt: world.time, eta: world.time + route.durationMinutes,
    lastProgressAt: world.time, progressMeters: 0, resumeAt: world.time, delayMinutes: 0, status: 'in-transit' };
  return { ok: true, journey, commands: [{ type: 'mobility.travel', journey }], durationMinutes: route.durationMinutes };
}
export function quoteShipment(world: WorldState, request: ShipmentRequest): ShipmentQuote {
  const fail = (reason: string): ShipmentQuote => ({ ok: false, reason, feeCents: 0, totalCents: 0, durationMinutes: 0 });
  const from = world.buildings[request.fromId], to = world.buildings[request.toId], state = world.mobility;
  if (!state || !from || !to || from.id === to.id || !world.life?.goods[request.goodId]) return fail('Unknown or identical shipment endpoints/good');
  if (!Number.isSafeInteger(request.quantity) || request.quantity <= 0 || request.quantity > 10000 || !Number.isSafeInteger(request.unitPriceCents) || request.unitPriceCents <= 0) return fail('Invalid shipment quantity or price');
  if ((world.life.inventories[from.id]?.[request.goodId] ?? 0) < request.quantity) return fail('Supplier stock unavailable');
  if (!world.life.inventories[to.id]) return fail('Destination inventory missing');
  const facility = Object.values(world.industry?.facilities ?? {}).find(f => f.buildingId === to.id);
  if (facility && industryStorageEligible(request.goodId, world.industry?.recipes[facility.recipeId]?.equipmentGoodId)) {
    const incoming = Object.values(state.shipments).reduce((n, shipment) => n + (shipment.toId === to.id && shipment.status === 'in-transit' && industryStorageEligible(shipment.goodId, world.industry?.recipes[facility.recipeId]?.equipmentGoodId) ? shipment.cargoQuantity : 0), 0);
    if (industryStoredUnits(world, facility) + incoming + request.quantity > facility.storageCapacity) return fail('Destination warehouse capacity unavailable');
  }

  const route = findMobilityRoute(world, from.position, to.position, 'cargo', request.quantity);
  if (!route || isMobilityRouteBlocked(world, route)) return fail('No accessible freight route/capacity');
  const feeCents = route.feeCents + Math.ceil(route.distanceMeters / 1000) * request.quantity;
  const totalCents = request.quantity * request.unitPriceCents + feeCents;
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return fail('Shipment payment overflow');
  if ((world.accounts[to.accountId]?.balanceCents ?? 0) < totalCents) return { ok: false, reason: 'Insufficient customer funds', route, feeCents, totalCents, durationMinutes: route.durationMinutes };
  return { ok: true, route, feeCents, totalCents, durationMinutes: route.durationMinutes };
}
export function planShipment(world: WorldState, request: ShipmentRequest): ShipmentPlan {
  const quote = quoteShipment(world, request);
  if (!quote.ok || !quote.route || !world.mobility) return { ...quote, commands: [] };
  const shipment: RegionalShipment = { ...request, id: `shipment:${world.mobility.nextSequence}`, sequence: world.mobility.nextSequence,
    route: quote.route, placedAt: world.time, eta: world.time + quote.durationMinutes, feeCents: quote.feeCents,
    cargoQuantity: request.quantity, delayMinutes: 0, status: 'in-transit' };
  return { ...quote, shipment, commands: [{ type: 'mobility.ship', shipment }] };
}
