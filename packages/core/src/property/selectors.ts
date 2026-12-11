import type { WorldState } from '../model';
import { isUrbanResident } from '../demography/selectors';
import { isInTransit } from '../mobility/routes';
import { lifeCycleHousing } from '../lifecycle/selectors';

export function propertyOccupancy(world: WorldState, buildingId: string): number {
  const b = world.buildings[buildingId];
  return b ? b.residents.length + Number(world.life?.profiles[world.player.id]?.homeId === buildingId)
    + (world.demography?.housingReservations[buildingId]?.length ?? 0) + lifeCycleHousing(world.lifeCycle, buildingId) : 0;
}
export function housingPressure(world: WorldState, regionId?: string): number {
  let capacity = 0, occupied = 0;
  for (const b of Object.values(world.buildings)) if (b.kind === 'home' && (!regionId || b.position.regionId === regionId)) {
    capacity += b.capacity; occupied += propertyOccupancy(world, b.id);
  }
  // An uninhabited region without houses is not itself housing demand.
  return capacity ? occupied / capacity : 0;
}
export function propertyAvailableBeds(world: WorldState, buildingId: string): number {
  const b = world.buildings[buildingId]; return b?.kind === 'home' ? Math.max(0, b.capacity - propertyOccupancy(world, buildingId)) : 0;
}
/** Only labor actually scheduled and located at the builder contributes. */
export function constructionWorkers(world: WorldState, builderId: string): { ids: string[]; validUntil: number } {
  const b = world.buildings[builderId]; if (!b) return { ids: [], validUntil: world.time };
  const ids: string[] = []; let validUntil = world.time + (world.property?.settings.constructionTickMinutes ?? 30);
  for (const id of b.employees) {
    const c = world.citizens[id], job = world.life?.jobs[id];
    if (!c?.alive || !isUrbanResident(world, id) || isInTransit(world, id) || job?.workplaceId !== builderId || c.activity.kind !== 'working'
      || c.activity.targetId !== builderId || c.activity.until <= world.time || c.position.regionId !== b.position.regionId
      || Math.hypot(c.position.x - b.position.x, c.position.y - b.position.y) > 100) continue;
    const minute = world.time % 1440;
    if (job.startMinute < job.endMinute ? minute < job.startMinute || minute >= job.endMinute : minute < job.startMinute && minute >= job.endMinute) continue;
    ids.push(id); validUntil = Math.min(validUntil, c.activity.until,
      Math.floor(world.time / 1440) * 1440 + (job.endMinute > minute ? job.endMinute : 1440 + job.endMinute));
  }
  return { ids, validUntil };
}
