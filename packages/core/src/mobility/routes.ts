import { industryStoredUnits, industryStorageEligible } from '../industry/selectors';
import { freshFoodQuantity } from '../food-shelf-life';
import { hasHouseholdFoodPlanning } from '../household-food';
import type { Citizen, Position, WorldState } from '../model';
import type { ComputationalCacheRequest, ComputationalCacheSystem } from '../computational-cache';
import type { FoodTripStop, JourneyPlan, JourneyPurpose, MobilityRoute, PersonJourney, RegionalShipment, RoadLink, ShipmentPlan, ShipmentQuote, ShipmentRequest } from './model';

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

type RoadTopology = { regionIds: string[]; linkIds: string[] };
type TravelMode = 'person' | 'cargo';
type RouteStorage = Pick<ComputationalCacheSystem, 'get' | 'put' | 'flush' | 'getCacheStats'>;
export type PersonRouteEndpoints = { fromRegionId: string; toRegionId: string };
const MAX_PERSON_ROUTES = 64;
const roadMinutes = (link: RoadLink, mode: TravelMode) => link.distanceMeters /
  (mode === 'person' ? link.personSpeedMetersPerMinute : link.cargoSpeedMetersPerMinute);

/** Small region graph Dijkstra; ties use stable region/link identifiers and never consume RNG. */
function selectRoadTopology(regions: readonly string[], links: readonly RoadLink[], from: string, to: string,
  mode: TravelMode, canUse: (link: RoadLink) => boolean): RoadTopology | undefined {
  const costs = new Map<string, number>([[from, 0]]), previous = new Map<string, { regionId: string; linkId: string }>();
  const pending = new Set(regions);
  while (pending.size) {
    const current = [...pending].filter(id => costs.has(id)).sort((a, b) => costs.get(a)! - costs.get(b)! || lexical(a, b))[0];
    if (!current) break;
    pending.delete(current); if (current === to) break;
    for (const link of links) {
      const next = link.fromRegionId === current ? link.toRegionId : link.toRegionId === current ? link.fromRegionId : undefined;
      if (!next || !pending.has(next) || !canUse(link)) continue;
      const candidate = costs.get(current)! + roadMinutes(link, mode);
      if (candidate < (costs.get(next) ?? Infinity)) { costs.set(next, candidate); previous.set(next, { regionId: current, linkId: link.id }); }
    }
  }
  if (!costs.has(to)) return undefined;
  const regionIds = [to], linkIds: string[] = [];
  while (regionIds[0] !== from) {
    const step = previous.get(regionIds[0]!); if (!step) return undefined;
    linkIds.unshift(step.linkId); regionIds.unshift(step.regionId);
  }
  return { regionIds, linkIds };
}

function routeAddress(from: string, to: string): ComputationalCacheRequest {
  return { operationId: 'person-road-topology', sourceVersion: 'path-v1', logicalAt: 0,
    dependencies: [{ kind: 'derived', scope: 'person-route-origin', id: from, version: '1' },
      { kind: 'derived', scope: 'person-route-destination', id: to, version: '1' }] };
}

/** Prove a one-link route is the unique winner without running a graph search. */
function uniquelyShortestDirect(links: readonly RoadLink[], from: string, to: string, linkId: string): boolean {
  const direct = links.find(link => link.id === linkId);
  const otherEnd = (link: RoadLink, region: string) => link.fromRegionId === region ? link.toRegionId
    : link.toRegionId === region ? link.fromRegionId : undefined;
  if (!direct || otherEnd(direct, from) !== to) return false;
  const best = roadMinutes(direct, 'person');
  return Number.isFinite(best) && best > 0 && links.every(first => {
    const intermediate = otherEnd(first, from);
    if (!intermediate || first.id === linkId) return true;
    const cost = roadMinutes(first, 'person');
    if (intermediate === to) return cost > best;
    // A shortest route is simple. Bound every possible second step from below.
    return links.every(second => {
      const onward = otherEnd(second, intermediate);
      return !onward || onward === from || cost + roadMinutes(second, 'person') > best;
    });
  });
}

function sameIds(a: unknown, b: readonly string[]): boolean {
  return Array.isArray(a) && a.length === b.length && b.every((id, index) => a[index] === id);
}

/** Physical topology only. The optional host-managed BCCS store never becomes a source of quotes. */
export class PersonRouteMemo {
  private graph: string | undefined;
  private readonly paths = new Map<string, RoadTopology>();
  private generation = 0;
  private hits = 0;
  private searches = 0;
  private invalidations = 0;

  get cacheBytes(): number {
    let length = this.graph?.length ?? 0;
    for (const [key, path] of this.paths) length += key.length
      + path.linkIds.reduce((sum, id) => sum + id.length, 0) + path.regionIds.reduce((sum, id) => sum + id.length, 0);
    return length * 2;
  }

  metrics() { return { hits: this.hits, searches: this.searches, invalidations: this.invalidations, entries: this.paths.size, cacheBytes: this.cacheBytes }; }

  clearCache(): void { this.generation++; this.graph = undefined; this.paths.clear(); }

  /** Persist successful paths already seen by the runtime. Entries are independently addressable. */
  async persist(storage: RouteStorage) {
    const before = storage.getCacheStats();
    let admitted = 0;
    for (const [key, path] of [...this.paths]) {
      const [from, to] = JSON.parse(key) as [string, string];
      if (await storage.put('world', routeAddress(from, to), path)) admitted++;
    }
    await storage.flush();
    const after = storage.getCacheStats();
    return { admitted, storageErrors: after.storageErrors - before.storageErrors, droppedEntries: after.droppedEntries - before.droppedEntries };
  }

  /** Read only requested pairs at an event boundary. Validate topology against the live graph before use. */
  async hydrate(storage: RouteStorage, world: WorldState, pairs: readonly PersonRouteEndpoints[]) {
    const generation = this.generation;
    const entries = new Map<string, unknown>();
    for (const { fromRegionId: from, toRegionId: to } of pairs.slice(0, MAX_PERSON_ROUTES)) {
      if (from === to || !Object.hasOwn(world.regions, from) || !Object.hasOwn(world.regions, to)) continue;
      const key = JSON.stringify([from, to]);
      if (!entries.has(key)) entries.set(key, await storage.get('world', routeAddress(from, to)));
    }
    const result = { restored: 0, directProofs: 0, validationSearches: 0, rebuilt: 0, misses: 0 };
    if (generation !== this.generation || !world.mobility || entries.size === 0) return result;
    // Take the live view after asynchronous I/O. Use the same eligibility as ordinary pedestrian travel.
    const regions = Object.keys(world.regions);
    const links = Object.values(world.mobility.links).filter(link => !isRoadBlocked(world, link) && remainingRoadCapacity(world, link.id) >= 1)
      .sort((a, b) => lexical(a.id, b.id));
    this.useGraph(regions, links);
    if (this.graph === undefined) return result;
    for (const [key, stored] of entries) {
      if (stored === undefined) { result.misses++; continue; }
      const [from, to] = JSON.parse(key) as [string, string];
      if (!Object.hasOwn(world.regions, from) || !Object.hasOwn(world.regions, to)) continue;
      const path = stored as Partial<RoadTopology> | null;
      if (sameIds(path?.regionIds, [from, to]) && Array.isArray(path?.linkIds) && path.linkIds.length === 1
        && uniquelyShortestDirect(links, from, to, path.linkIds[0]!)) {
        this.remember(key, { regionIds: [from, to], linkIds: [path.linkIds[0]!] });
        result.directProofs++; result.restored++; continue;
      }
      // Reconstruct ambiguous, multi-link or stale entries with the normal tie-breaking rules.
      result.validationSearches++;
      const live = selectRoadTopology(regions, links, from, to, 'person', () => true);
      if (!live || !sameIds(path?.regionIds, live.regionIds) || !sameIds(path?.linkIds, live.linkIds)) result.rebuilt++;
      else result.restored++;
      if (live) this.remember(key, live);
    }
    return result;
  }

  select(regions: string[], openLinks: RoadLink[], from: string, to: string): RoadTopology | undefined {
    this.useGraph(regions, openLinks);
    const key = JSON.stringify([from, to]);
    const path = this.paths.get(key);
    if (path) { this.hits++; return { regionIds: [...path.regionIds], linkIds: [...path.linkIds] }; }
    this.searches++;
    const selected = selectRoadTopology(regions, openLinks, from, to, 'person', () => true);
    if (selected && this.graph !== undefined) this.remember(key, selected);
    return selected;
  }

  private useGraph(regions: string[], openLinks: RoadLink[]): void {
    const graph = JSON.stringify([regions.sort(lexical), openLinks.map(link => [link.id, link.fromRegionId, link.toRegionId, roadMinutes(link, 'person')])]);
    if (this.graph !== graph) {
      if (this.graph !== undefined) this.invalidations++;
      this.clearCache();
      if (graph.length <= 16_384) this.graph = graph;
    }
  }

  private remember(key: string, path: RoadTopology): void {
    if (!this.paths.has(key) && this.paths.size === MAX_PERSON_ROUTES) this.paths.delete(this.paths.keys().next().value!);
    this.paths.set(key, { regionIds: [...path.regionIds], linkIds: [...path.linkIds] });
  }
}

export function findMobilityRoute(world: WorldState, from: Position, to: Position, mode: TravelMode, capacity = 1,
  options: { allowBlocked?: boolean; ignoreCapacity?: boolean; personMemo?: PersonRouteMemo } = {}): MobilityRoute | undefined {
  const state = world.mobility;
  if (!state || !world.regions[from.regionId] || !world.regions[to.regionId] || !Number.isSafeInteger(capacity) || capacity <= 0 || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) return undefined;
  if (from.regionId === to.regionId) {
    const meters = distance(from, to);
    return { linkIds: [], regionIds: [from.regionId], path: [{ ...from }, { ...to }], distanceMeters: meters, durationMinutes: Math.max(1, Math.ceil(meters / (mode === 'person' ? 80 : 250))), feeCents: 0 };
  }
  const regions = Object.keys(world.regions), links = Object.values(state.links).sort((a, b) => lexical(a.id, b.id));
  const canUse = (link: RoadLink) => (options.allowBlocked || !isRoadBlocked(world, link))
    && (options.ignoreCapacity || remainingRoadCapacity(world, link.id) >= capacity);
  const topology = mode === 'person' && options.personMemo
    ? options.personMemo.select(regions, links.filter(canUse), from.regionId, to.regionId)
    : selectRoadTopology(regions, links, from.regionId, to.regionId, mode, canUse);
  if (!topology) return undefined;
  const { regionIds, linkIds } = topology;
  const path = [{ ...from }, ...regionIds.map(id => ({ ...world.regions[id]!.center })), { ...to }];
  const distanceMeters = distance(from, path[1]!) + linkIds.reduce((sum, id) => sum + state.links[id]!.distanceMeters, 0) + distance(path[path.length - 2]!, to);
  const localSpeed = mode === 'person' ? 80 : 250;
  const minutesOnRoad = linkIds.reduce((sum, id) => sum + roadMinutes(state.links[id]!, mode), 0);
  const durationMinutes = Math.max(1, Math.ceil(minutesOnRoad + (distance(from, path[1]!) + distance(path[path.length - 2]!, to)) / localSpeed));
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

export const MAX_FOOD_DETOUR_METERS = 220;
export const MAX_FOOD_DETOUR_MINUTES = 5;
export const FOOD_STOP_SERVICE_MINUTES = 1;
export const FOOD_STOP_REACH_METERS = 4;

export type FoodTripStopRequest = Omit<FoodTripStop, 'latestArrivalAt'> & { latestArrivalAt?: number };

/** The route binds the optional shop stop to a real current commitment. */
export function foodTripDestination(world: WorldState, citizen: Citizen, stop: Pick<FoodTripStop, 'destinationId' | 'purpose'>) {
  if (stop.purpose === 'work' && world.life?.jobs[citizen.id]?.workplaceId !== stop.destinationId) return undefined;
  if (stop.purpose === 'home' && citizen.homeId !== stop.destinationId) return undefined;
  if (stop.purpose !== 'work' && stop.purpose !== 'home') return undefined;
  return world.buildings[stop.destinationId];
}

function quoteFoodDetour(world: WorldState, citizen: Citizen, marketId: string, route: MobilityRoute, stop: FoodTripStopRequest) {
  const market = world.life?.markets[marketId];
  const shop = world.buildings[marketId];
  const final = foodTripDestination(world, citizen, stop);
  if (!market || !shop || !final || shop.position.regionId !== citizen.position.regionId) return undefined;
  const arrival = world.time + route.durationMinutes;
  const minute = arrival % 1440;
  const isOpen = market.opensAt < market.closesAt
    ? minute >= market.opensAt && minute < market.closesAt
    : minute >= market.opensAt || minute < market.closesAt;
  if (!isOpen || distance(citizen.position, shop.position) <= FOOD_STOP_REACH_METERS) return undefined;
  if (final.position.regionId === citizen.position.regionId && distance(citizen.position, final.position) <= FOOD_STOP_REACH_METERS) return undefined;

  const direct = findMobilityRoute(world, citizen.position, final.position, 'person');
  if (!direct || isMobilityRouteBlocked(world, direct)) return undefined;
  const onward = findMobilityRoute(world, shop.position, final.position, 'person');
  if (!onward || isMobilityRouteBlocked(world, onward)) return undefined;
  const atFinalUponStop = shop.position.regionId === final.position.regionId && onward.distanceMeters <= FOOD_STOP_REACH_METERS;
  const onwardMinutes = atFinalUponStop ? 0 : onward.durationMinutes;
  const extraMeters = Math.max(0, route.distanceMeters + (atFinalUponStop ? 0 : onward.distanceMeters) - direct.distanceMeters);
  const extraMinutes = Math.max(0, route.durationMinutes + FOOD_STOP_SERVICE_MINUTES + onwardMinutes - direct.durationMinutes);
  const latestArrivalAt = Math.min(stop.latestArrivalAt ?? Infinity, world.time + direct.durationMinutes + MAX_FOOD_DETOUR_MINUTES);
  if (!Number.isSafeInteger(latestArrivalAt) || arrival + FOOD_STOP_SERVICE_MINUTES + onwardMinutes > latestArrivalAt
    || extraMeters > MAX_FOOD_DETOUR_METERS || extraMinutes > MAX_FOOD_DETOUR_MINUTES
    || route.feeCents + onward.feeCents > (world.accounts[citizen.accountId]?.balanceCents ?? 0)) return undefined;
  return { stop: { destinationId: stop.destinationId, purpose: stop.purpose, latestArrivalAt }, extraMeters, extraMinutes };
}

export function planJourney(world: WorldState, actorId: string, destination: Position, purpose: JourneyPurpose, destinationId?: string,
  foodStop?: FoodTripStopRequest, personMemo?: PersonRouteMemo): JourneyPlan {
  const fail = (reason: string): JourneyPlan => ({ ok: false, reason, commands: [], durationMinutes: 0 });
  const state = world.mobility, actor = actorId === world.player.id ? world.player : world.citizens[actorId];
  if (!state || !actor || 'alive' in actor && !actor.alive) return fail('Mobility or living actor missing');
  if (isInTransit(world, actorId) || world.life?.activeActions[actorId]) return fail('Actor is already travelling or using an object');
  const route = findMobilityRoute(world, actor.position, destination, 'person', 1, personMemo ? { personMemo } : undefined);
  if (!route || isMobilityRouteBlocked(world, route)) return fail('No accessible route');
  if ((world.accounts[actor.accountId]?.balanceCents ?? 0) < route.feeCents) return fail('Insufficient travel funds');
  let detour: ReturnType<typeof quoteFoodDetour>;
  if (foodStop) {
    const shop = destinationId !== undefined ? world.buildings[destinationId] : undefined;
    const citizen = world.citizens[actorId];
    if (!hasHouseholdFoodPlanning(world.simulationConfig?.workload) || purpose !== 'shop' || actorId === world.player.id || !citizen || !destinationId || !shop
      || destination.regionId !== shop.position.regionId || distance(destination, shop.position) !== 0) return fail('Food stop must be at a physical market');
    detour = quoteFoodDetour(world, citizen, destinationId, route, foodStop);
    if (!detour) return fail('Food stop does not fit the existing journey');
  }
  const journey: PersonJourney = { id: `journey:${state.nextSequence}`, sequence: state.nextSequence, actorId, purpose, ...(destinationId ? { destinationId } : {}),
    origin: { ...actor.position }, destination: { ...destination }, route, startedAt: world.time, eta: world.time + route.durationMinutes,
    lastProgressAt: world.time, progressMeters: 0, resumeAt: world.time, delayMinutes: 0, status: 'in-transit', ...(detour ? { foodStop: detour.stop } : {}) };
  return { ok: true, journey, commands: [{ type: 'mobility.travel', journey }], durationMinutes: route.durationMinutes,
    ...(detour ? { foodDetour: { extraMeters: detour.extraMeters, extraMinutes: detour.extraMinutes } } : {}) };
}
/** Draft revalidation may supply staged physical stock. The subsequent cargo debit
 * still enforces freshness against the same transaction's staged lots. */
export function quoteShipment(world: WorldState, request: ShipmentRequest, stagedStock?: number): ShipmentQuote {
  const fail = (reason: string): ShipmentQuote => ({ ok: false, reason, feeCents: 0, totalCents: 0, durationMinutes: 0 });
  const from = world.buildings[request.fromId], to = world.buildings[request.toId], state = world.mobility;
  if (!state || !from || !to || from.id === to.id || !world.life?.goods[request.goodId]) return fail('Unknown or identical shipment endpoints/good');
  if (!Number.isSafeInteger(request.quantity) || request.quantity <= 0 || request.quantity > 10000 || !Number.isSafeInteger(request.unitPriceCents) || request.unitPriceCents <= 0) return fail('Invalid shipment quantity or price');
  if ((stagedStock ?? freshFoodQuantity(world, from.id, request.goodId)) < request.quantity) return fail('Supplier stock unavailable');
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
