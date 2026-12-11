import type { WorldState } from '../model';
import { lifeCycleHousing } from '../lifecycle/selectors';

/** Urban eligibility never changes identity, biological life or the selected brain. */
export function isUrbanResident(world: WorldState, actorId: string): boolean {
  if (actorId === world.player.id) return true;
  const status = world.demography?.residency[actorId]?.status;
  return status === undefined || status === 'resident';
}
export function activeUrbanCitizens(world: WorldState): string[] {
  return Object.keys(world.citizens).filter(id => world.citizens[id]!.alive && isUrbanResident(world, id)).sort();
}
/** The player's housing contract also occupies capacity although the legacy residents list contains NPCs only. */
export function availableHousingCapacity(world: WorldState, homeId: string): number {
  const home = world.buildings[homeId];
  if (home?.kind !== 'home') return 0;
  const playerOccupancy = Number(world.life?.profiles[world.player.id]?.homeId === homeId);
  return Math.max(0, home.capacity - home.residents.length - playerOccupancy - (world.demography?.housingReservations[homeId]?.length ?? 0) - lifeCycleHousing(world.lifeCycle, homeId));
}

/** Incoming adults reserve real vacancies but do not work or earn wages in transit. */
export function reservedImmigrationJobs(world: WorldState, workplaceId: string, excludingActorId?: string): number {
  return Object.values(world.demography?.admissions ?? {}).filter(admission => admission.workplaceId === workplaceId && admission.actorId !== excludingActorId && admission.arrivedAt === undefined && admission.cancelledAt === undefined && world.citizens[admission.actorId]?.alive).length;
}
/** Real funded productive slots, including the player's contract and pending arrivals. */
export function fundedImmigrationVacancies(world: WorldState, workplaceId: string): number {
  const building = world.buildings[workplaceId]; if (!building || building.kind === 'home') return 0;
  const occupied = building.employees.length + Number(world.life?.jobs[world.player.id]?.workplaceId === workplaceId) + reservedImmigrationJobs(world, workplaceId);
  const business = world.economics?.businesses[workplaceId], settings = world.economics?.settings;
  if (business && business.status !== 'operating') return 0;
  const needed = business && settings ? Math.max(1, Math.ceil(Math.min(business.effectiveDemand, business.ovens * settings.machineBatchesPerHour * 8 * 2) * settings.workerMinutesPerBatch / (480 * 2))) : building.jobs;
  const funds = world.accounts[building.accountId]?.balanceCents ?? 0;
  const funded = Math.floor(funds / ((settings?.hiringReserveDays ?? 3) * 480 * 25));
  return Math.max(0, Math.min(building.jobs, needed, funded) - occupied);
}
