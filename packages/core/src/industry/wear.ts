import type { WorldState } from '../model';

/** Pilot: first installed forestry machine only. Other slots remain ordinary machinery. */
export const FORESTRY = 'industry:forestry';
export const SERVICE_LIFE = 12;
export const REPAIR_MINUTES = 60;
export const REPAIR_PART = 'building-material';

export function enableMachineWear(world: WorldState): void {
  const facility = world.industry?.facilities[FORESTRY];
  if (!facility || facility.recipeId !== 'timber-harvest') throw new Error('Machine wear requires the forestry industry (phase06 or newer)');
  const wear = facility.machineWear ??= { condition: SERVICE_LIFE, attempts: 0, repairs: 0 };
  // An old pilot save has no prepared allocation. Capture it before any stock change,
  // not in the stock-change callback that closes the previous production window.
  const equipment = world.industry!.recipes[facility.recipeId]!.equipmentGoodId;
  wear.preparedSlots ??= Math.min(facility.machineryLimit, world.life!.inventories[facility.buildingId]?.[equipment] ?? 0);
}
