import { invariant } from '../validation';
import type { WorldState } from '../model';
import type { IndustryState } from './model';
import { FORESTRY } from './wear';

/** One abstract source, with finite delivery balances earmarked at the source.
 * A cut suspends access, it neither destroys nor replenishes those balances. */
export const WATER_CLIENTS = Object.freeze([FORESTRY, 'industry:materials'] as const);
export const WATER_ENDOWMENT = 4096;
const INITIAL_DELIVERY = 8;
export interface WaterService {
  version: 1;
  online: boolean;
  sequence: number;
  reserve: number;
  available: Record<string, number>;
}
export type WaterCommand =
  | { type: 'industry.water-switch'; online: boolean; sequence: number }
  | { type: 'industry.water-refill'; facilityId: string; units: number; sequence: number };

export function waterClient(id: string): boolean {
  return WATER_CLIENTS.some(client => client === id);
}

/** New scenarios only: one unit per connected batch, from the first batch. */
export function initializeWater(world: WorldState): void {
  const industry = world.industry;
  invariant(industry && !industry.water && !industry.stats.productionUpdates && WATER_CLIENTS.every(id => industry.facilities[id]?.totalBatches === 0),
    'Water requires a new industrial scenario (phase06 or newer)');
  industry.water = {
    version: 1, online: true, sequence: 0,
    reserve: WATER_ENDOWMENT - INITIAL_DELIVERY * WATER_CLIENTS.length,
    available: Object.fromEntries(WATER_CLIENTS.map(id => [id, INITIAL_DELIVERY])),
  };
}

export function waterBudget(state: IndustryState, id: string): number {
  const water = state.water;
  if (!water || !waterClient(id)) return Number.MAX_SAFE_INTEGER;
  return water.online ? water.available[id]! : 0;
}

/** Consumption is derived from completed recipes, not a second mutable counter. */
export function validateWater(state: IndustryState): void {
  const water = state.water;
  if (water === undefined) return;
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  invariant(water && water.version === 1 && typeof water.online === 'boolean' &&
    valid(water.reserve) && valid(water.sequence) && water.available && !Array.isArray(water.available) &&
    Object.keys(water.available).length === WATER_CLIENTS.length, 'Invalid water service');
  let accounted = water.reserve;
  for (const id of WATER_CLIENTS) {
    const facility = state.facilities[id], available = water.available[id]!;
    invariant(facility && facility.buildingId === id && Object.hasOwn(water.available, id) && valid(available),
      'Invalid water connection or balance');
    const budget = waterBudget(state, id);
    invariant(facility.inputBudget <= budget && (budget > 0 || !facility.rateMilliBatches),
      'Invalid prepared water budget');
    accounted += available + facility.totalBatches;
  }
  invariant(accounted === WATER_ENDOWMENT, 'Water stock and production do not balance');
}
