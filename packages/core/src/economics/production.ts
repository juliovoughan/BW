import type { WorldState } from '../model';
import { getActorSkillLevel } from '../development';
import { isUrbanResident } from '../demography/selectors';
import type { BusinessState } from './model';

export function shiftOverlap(start: number, end: number, opens: number, closes: number): number {
  let minutes = 0;
  for (let day = Math.floor(start / 1440); day <= Math.floor(end / 1440); day++) {
    const base = day * 1440;
    if (opens < closes) minutes += Math.max(0, Math.min(end, base + closes) - Math.max(start, base + opens));
    else { minutes += Math.max(0, Math.min(end, base + closes) - Math.max(start, base)); minutes += Math.max(0, Math.min(end, base + 1440) - Math.max(start, base + opens)); }
  }
  return minutes;
}
export function nextClockBoundary(now: number, minute: number): number { const at = Math.floor(now / 1440) * 1440 + minute; return at > now ? at : at + 1440; }
/** Finite setup budget, leaving wage/holding reserves after actual cargo and installation are paid. */
export function openingCapitalRequirement(world: WorldState, premisesId: string): number {
  const settings = world.economics!.settings, transport = world.transport!, market = transport.externalMarket;
  const route = transport.routes[`route:outside:${world.buildings[premisesId]!.position.regionId}`];
  if (!market || !route) return Infinity;
  const materials = settings.materialsPerOven;
  const equipment = market.prices.oven ?? world.life!.goods.oven!.basePriceCents;
  const material = market.prices['building-material'] ?? world.life!.goods['building-material']!.basePriceCents;
  const shipping = 2 * market.routeBaseFeeCents[route.id]! + market.unitFeeCents * ((market.goodCapacityUnits.oven ?? 1) + materials * (market.goodCapacityUnits['building-material'] ?? 1));
  const holdingDays = Math.ceil((settings.projectMinutes + Math.ceil(route.distanceMeters / route.speedMetersPerMinute) + 2 * settings.businessIntervalMinutes) / 1440) + 1;
  return Math.ceil(equipment + materials * material + shipping + materials * settings.materialPriceCents + holdingDays * settings.fixedCostPerDayCents + settings.hiringReserveDays * 480 * 25);
}
/** A contract alone is not labor: the adult must actually be doing work at these premises. */
export function productiveWorkers(world: WorldState, business: BusinessState): { actorId: string; until: number; skill: number }[] {
  const now = world.time, building = world.buildings[business.id]!;
  const ids = [...building.employees];
  if (world.life!.jobs[world.player.id]?.workplaceId === business.id) ids.push(world.player.id);
  const workers: { actorId: string; until: number; skill: number }[] = [];
  for (const id of ids) {
    const c = id === world.player.id ? world.player : world.citizens[id], job = world.life!.jobs[id];
    if (!c || ('alive' in c && !c.alive) || !isUrbanResident(world, id) || !job || job.workplaceId !== business.id || c.position.regionId !== building.position.regionId || Math.hypot(c.position.x - building.position.x, c.position.y - building.position.y) > 100 || shiftOverlap(now, now + 1, job.startMinute, job.endMinute) !== 1) continue;
    const action = world.life!.activeActions[id];
    const citizen = world.citizens[id];
    const routine = citizen?.activity.kind === 'working' && citizen.activity.targetId === business.id && citizen.activity.startedAt <= now && citizen.activity.until > now ? citizen.activity : undefined;
    const objectWork = action?.kind === 'work' && action.startedAt <= now && action.endsAt > now && world.life!.objects[action.objectId]?.buildingId === business.id ? action : undefined;
    if (!routine && !objectWork) continue;
    workers.push({ actorId: id, until: Math.min(routine?.until ?? Infinity, objectWork?.endsAt ?? Infinity, nextClockBoundary(now, job.endMinute)), skill: getActorSkillLevel(world, id, 'service') });
  }
  return workers;
}
/** Prepared rate covers only known valid staff/activity/window and input stock until the next boundary. */
export function prepareProduction(world: WorldState, business: BusinessState, inventory: Record<string, number>): void {
  const now = world.time, settings = world.economics!.settings, market = world.life!.markets[business.id]!;
  let labor = 0, end = now + settings.marketIntervalMinutes;
  const open = shiftOverlap(now, now + 1, market.opensAt, market.closesAt) === 1;
  const workers = productiveWorkers(world, business);
  business.productionWorkerIds = workers.map(worker => worker.actorId);
  for (const worker of workers) {
    labor += 1 + Math.min(10, worker.skill) * 0.05;
    end = Math.min(end, worker.until);
  }
  const outputs = business.productId === 'cracker' ? 4 : 2;
  const target = Math.min(business.storageCapacity, Math.max(4, Math.ceil(business.effectiveDemand * settings.desiredReserveDays * (business.productId === 'cracker' ? 2 : 1))));
  const storageFree = Math.max(0, target - (inventory.bread ?? 0) - (inventory.cracker ?? 0));
  business.inputBudget = Math.max(0, Math.floor(Math.min(inventory.flour ?? 0, storageFree / outputs)));
  business.rateMilliBatches = business.status === 'operating' && open && business.inputBudget > 0
    ? Math.floor(Math.min(business.ovens * settings.machineBatchesPerHour / 60, labor / settings.workerMinutesPerBatch) * 1000) : 0;
  business.rateValidUntil = Math.min(end, nextClockBoundary(now, open ? market.closesAt : market.opensAt));
  business.lastProductionAt = now;
}
