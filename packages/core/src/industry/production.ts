import type { WorldState } from '../model';
import { getActorSkillLevel } from '../development';
import { isUrbanResident } from '../demography/selectors';
import { nextClockBoundary, shiftOverlap } from '../economics/production';
import { isInTransit } from '../mobility/routes';
import { industryStoredUnits, industryStoragePerBatch } from './selectors';
import { waterBudget } from './water';
import type { IndustryFacility } from './model';

/** A contract is not labor. Only living resident actors currently working at the premises count. */
export function industryWorkers(world: WorldState, facility: IndustryFacility): { actorId: string; until: number; skill: number }[] {
  const building = world.buildings[facility.buildingId]!, now = world.time, life = world.life!;
  const ids = [...building.employees];
  if (life.jobs[world.player.id]?.workplaceId === building.id) ids.push(world.player.id);
  const workers: { actorId: string; until: number; skill: number }[] = [];
  for (const actorId of ids) {
    const actor = actorId === world.player.id ? world.player : world.citizens[actorId], job = life.jobs[actorId];
    if (!actor || ('alive' in actor && !actor.alive) || !isUrbanResident(world, actorId) || isInTransit(world, actorId) || !job || job.workplaceId !== building.id ||
      actor.position.regionId !== building.position.regionId || Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) > 100 ||
      shiftOverlap(now, now + 1, job.startMinute, job.endMinute) !== 1) continue;
    const citizen = world.citizens[actorId];
    const routine = citizen?.activity.kind === 'working' && citizen.activity.targetId === building.id && citizen.activity.startedAt <= now && citizen.activity.until > now ? citizen.activity : undefined;
    const action = life.activeActions[actorId];
    const use = action?.kind === 'work' && action.startedAt <= now && action.endsAt > now && life.objects[action.objectId]?.buildingId === building.id ? action : undefined;
    if (!routine && !use) continue;
    workers.push({ actorId, until: Math.min(routine?.until ?? Infinity, use?.endsAt ?? Infinity, nextClockBoundary(now, job.endMinute)), skill: getActorSkillLevel(world, actorId, 'service') });
  }
  return workers;
}

/** Inputs and valid work windows are locked at preparation; later deliveries earn no retroactive output. */
export function prepareIndustryProduction(world: WorldState, facility: IndustryFacility, stock: Record<string, number>): void {
  const state = world.industry!, recipe = state.recipes[facility.recipeId]!, now = world.time;
  const workers = industryWorkers(world, facility), installed = Math.min(facility.machineryLimit, stock[recipe.equipmentGoodId] ?? 0);
  if (facility.machineWear) facility.machineWear.preparedSlots = installed;
  const machinery = Math.max(0, installed - (facility.machineWear?.condition === 0 ? 1 : 0));
  facility.productionWorkerIds = workers.map(w => w.actorId);
  const inputLimit = Math.min(...Object.entries(recipe.inputs).map(([goodId, n]) => Math.floor((stock[goodId] ?? 0) / n)));
  const storageDelta = industryStoragePerBatch(recipe);
  const storageLimit = storageDelta > 0 ? Math.floor(Math.max(0, facility.storageCapacity - industryStoredUnits(world, facility, stock)) / storageDelta) : Number.MAX_SAFE_INTEGER;
  const water = waterBudget(state, facility.id);
  facility.inputBudget = Math.max(0, Math.min(inputLimit, storageLimit, water));
  facility.bottleneck = facility.status === 'closed' ? 'closed' : !water ? 'water' : !machinery ? 'equipment' : !workers.length ? 'labor' : !inputLimit ? 'inputs' : !storageLimit ? 'storage' : 'none';
  const labor = workers.reduce((n, w) => n + 1 + Math.min(10, w.skill) * 0.05, 0);
  facility.rateMilliBatches = facility.bottleneck === 'none' ? Math.floor(Math.min(machinery * recipe.machineBatchesPerHour / 60, labor / recipe.workerMinutesPerBatch) * 1000) : 0;
  let end = now + state.settings.productionIntervalMinutes;
  for (const worker of workers) end = Math.min(end, worker.until);
  // Wake exactly at stock exhaustion/storage capacity when earlier than the normal safety horizon.
  if (facility.rateMilliBatches > 0) end = Math.min(end, now + Math.max(1, Math.ceil((facility.inputBudget * 1000 - facility.productionCredit) / facility.rateMilliBatches)));
  // Never project the whole bank at its old rate beyond the pilot unit's breakdown.
  if (facility.machineWear?.condition && facility.rateMilliBatches > 0) {
    const nextPilot = (machinery - facility.totalBatches % machinery) % machinery;
    const untilFailure = nextPilot + 1 + (facility.machineWear.condition - 1) * machinery;
    end = Math.min(end, now + Math.ceil((untilFailure * 1000 - facility.productionCredit) / facility.rateMilliBatches));
  }
  facility.rateValidUntil = Math.max(now + 1, end); facility.lastProductionAt = now;
}
