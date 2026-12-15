import type { WorldState } from '../model';
import { validateWater, waterClient } from './water';
import { FORESTRY, SERVICE_LIFE, REPAIR_MINUTES, REPAIR_PART } from './wear';
import { invariant, tick } from '../validation';
import { industrySettingsSchema, validateIndustryRecipes } from './catalog';
import type { IndustryFacility, IndustryState } from './model';

const counters = ['machineryLimit', 'storageCapacity', 'expectedPriceCents', 'lastProductionAt', 'rateValidUntil', 'rateMilliBatches', 'productionCredit', 'inputBudget', 'lastReviewAt', 'nextReviewAt', 'totalBatches', 'totalProduced', 'observedDemand'] as const;
export function validateIndustryFacility(facility: IndustryFacility, state: IndustryState, world: WorldState): void {
  invariant(facility && world.buildings[facility.buildingId]?.kind === 'workplace' && state.recipes[facility.recipeId], 'Industry premises/recipe missing');
  invariant(['operating', 'closed'].includes(facility.status), 'Invalid industry status');
  const bottlenecks = ['none', 'labor', 'inputs', 'equipment', 'storage', 'closed'];
  if (state.water && waterClient(facility.id)) bottlenecks.push('water');
  invariant(bottlenecks.includes(facility.bottleneck), 'Invalid industry bottleneck');
  for (const key of counters) invariant(Number.isSafeInteger(facility[key]) && facility[key] >= 0, `Invalid industry ${key}`);
  invariant(facility.machineryLimit > 0 && facility.storageCapacity > 0 && facility.expectedPriceCents > 0 && facility.productionCredit < 1000, 'Invalid industry capacity/credit/price');
  invariant(facility.lastProductionAt <= world.time && facility.lastReviewAt <= world.time && facility.rateValidUntil >= facility.lastProductionAt, 'Invalid industry temporal cursor');
  invariant(Array.isArray(facility.productionWorkerIds) && new Set(facility.productionWorkerIds).size === facility.productionWorkerIds.length && facility.productionWorkerIds.every(id => id === world.player.id || !!world.citizens[id]), 'Invalid industry prepared workers');
  invariant(Array.isArray(facility.history) && facility.history.length <= 32, 'Industry history exceeds bound');
  for (const h of facility.history) {
    tick(h.at, 'industry observation time'); invariant(h.at <= world.time, 'Industry observation in future');
    for (const n of [h.produced, h.stock, h.demand, h.priceCents, h.cashCents]) invariant(Number.isSafeInteger(n) && n >= 0, 'Invalid industry observation');
    invariant(bottlenecks.includes(h.bottleneck), 'Invalid observed bottleneck');
  }
  if (facility.machineWear !== undefined) {
    const wear = facility.machineWear;
    invariant(facility.id === FORESTRY && facility.recipeId === 'timber-harvest' && wear &&
      [wear.condition, wear.repairs, wear.attempts].every(n => Number.isSafeInteger(n) && n >= 0) &&
      wear.condition <= SERVICE_LIFE && wear.attempts >= wear.repairs, 'Invalid machine wear');
    if (wear.preparedSlots !== undefined) {
      invariant(Number.isSafeInteger(wear.preparedSlots) && wear.preparedSlots >= 0 &&
        wear.preparedSlots <= facility.machineryLimit && (!facility.rateMilliBatches || wear.preparedSlots > 0),
        'Invalid prepared machine allocation');
    }
    if (wear.pending !== undefined) {
      invariant(wear.condition === 0 && wear.attempts > wear.repairs && wear.pending, 'Invalid repair state');
      tick(wear.pending.startedAt, 'repair start'); tick(wear.pending.dueAt, 'repair deadline');
      invariant(wear.pending.startedAt <= world.time && wear.pending.dueAt === wear.pending.startedAt + REPAIR_MINUTES &&
        wear.pending.dueAt >= world.time, 'Invalid repair deadline');
    }
  }
  invariant(facility.completedExpansions && typeof facility.completedExpansions === 'object', 'Industry expansion receipts missing');
  for (const [projectId, amount] of Object.entries(facility.completedExpansions)) {
    invariant(!!projectId && Number.isSafeInteger(amount) && amount > 0, 'Invalid industry expansion receipt');
  }
}
export function assertIndustryIntegrity(world: WorldState): void {
  const state = world.industry;
  if (!state) return;
  invariant(state.version === 1 && world.life && state.facilities && state.recipes && state.demands && state.stats, 'Unsupported industry state');
  invariant(industrySettingsSchema.safeParse(state.settings).success, 'Invalid industry settings');
  validateIndustryRecipes(state.recipes, new Set(Object.keys(world.life.goods)));
  const buildings = new Set<string>();
  for (const [id, facility] of Object.entries(state.facilities)) {
    invariant(id === facility.id && !buildings.has(facility.buildingId) && !world.economics?.businesses[facility.buildingId], 'Duplicate industry/food premises');
    buildings.add(facility.buildingId); validateIndustryFacility(facility, state, world);
  }
  validateWater(state);
  for (const [key, demand] of Object.entries(state.demands)) {
    invariant(key === `${demand.buyerId}:${demand.goodId}` && world.buildings[demand.buyerId] && world.life.goods[demand.goodId], 'Invalid industry demand references');
    invariant(Number.isSafeInteger(demand.target) && demand.target >= 0, 'Invalid industry demand amount');
    tick(demand.requestedAt, 'demand request'); tick(demand.expiresAt, 'demand expiry');
    invariant(demand.requestedAt <= world.time && demand.expiresAt > demand.requestedAt, 'Invalid industry demand horizon');
  }
  for (const ledger of [state.initialGoods, state.consumedGoods, state.producedGoods]) {
    invariant(ledger && typeof ledger === 'object', 'Missing industry ledger');
    for (const [id, count] of Object.entries(ledger)) invariant(world.life.goods[id] && Number.isSafeInteger(count) && count >= 0, 'Invalid industry goods accounting');
  }
  for (const n of [state.initialCapitalCents, ...Object.values(state.stats)]) invariant(Number.isSafeInteger(n) && n >= 0, 'Invalid industry counter');
  invariant(Object.values(state.facilities).reduce((n, f) => n + f.totalBatches, 0) === state.stats.batches, 'Industry batch accounting mismatch');
  const consumed: Record<string, number> = {}, produced: Record<string, number> = {};
  for (const f of Object.values(state.facilities)) {
    const recipe = state.recipes[f.recipeId]!;
    invariant(f.totalProduced === f.totalBatches * recipe.outputs[recipe.outputGoodId]!, 'Industry primary output counter mismatch');
    if (f.machineWear) consumed[REPAIR_PART] = (consumed[REPAIR_PART] ?? 0) + f.machineWear.repairs;
    for (const [id, n] of Object.entries(recipe.inputs)) consumed[id] = (consumed[id] ?? 0) + n * f.totalBatches;
    for (const [id, n] of Object.entries(recipe.outputs)) produced[id] = (produced[id] ?? 0) + n * f.totalBatches;
  }
  for (const [actual, expected] of [[state.consumedGoods, consumed], [state.producedGoods, produced]] as const)
    for (const id of new Set([...Object.keys(actual), ...Object.keys(expected)]))
      invariant((actual[id] ?? 0) === (expected[id] ?? 0), 'Industry transformation ledger does not match completed recipes');

}
