import type { WorldState } from '../model';
import type { IndustryFacility, IndustryOffer, IndustryRecipe } from './model';

/** The same physical target may be supplied by either freight ledger. */
export function incomingIndustryGoods(world: WorldState, buyerId: string, goodId: string): number {
  const local = Object.values(world.mobility?.shipments ?? {}).reduce((total, shipment) => total +
    (shipment.toId === buyerId && shipment.goodId === goodId && shipment.status === 'in-transit' ? shipment.cargoQuantity : 0), 0);
  return local + Object.values(world.transport?.orders ?? {}).reduce((total, order) => total +
    (order.marketId === buyerId && order.goodId === goodId && order.direction === 'import' && order.status === 'in-transit' ? order.cargoQuantity : 0), 0);
}

/** Pure offer query. Prices and available stock are canonical; querying consumes no RNG. */
export function industryOffers(world: WorldState, goodId: string): IndustryOffer[] {
  const state = world.industry;
  if (!state) return [];
  return Object.values(state.facilities).filter(f => f.status === 'operating' && !!state.recipes[f.recipeId]?.outputs[goodId])
    .map(f => ({ facilityId: f.id, buildingId: f.buildingId, quantity: world.life?.inventories[f.buildingId]?.[goodId] ?? 0, unitPriceCents: f.expectedPriceCents }))
    .filter(o => o.quantity > 0)
    .sort((a, b) => a.unitPriceCents - b.unitPriceCents || (a.facilityId < b.facilityId ? -1 : a.facilityId > b.facilityId ? 1 : 0));
}

/** Adds reverse transformations to a stock ledger for exact conservation audits. */
export function industryAccountingCorrections(world: WorldState): Record<string, number> {
  const state = world.industry, corrections: Record<string, number> = {};
  if (!state) return corrections;
  for (const [id, count] of Object.entries(state.consumedGoods)) corrections[id] = (corrections[id] ?? 0) + count;
  for (const [id, count] of Object.entries(state.producedGoods)) corrections[id] = (corrections[id] ?? 0) - count;
  return corrections;
}

/** Standing resources describe unharvested land/forest, while installed machines
 * occupy premises rather than warehouse goods capacity. All saleable goods count.
 */
export function industryStorageEligible(goodId: string, equipmentGoodId = 'industry-machine'): boolean {
  return !['standing-grain', 'standing-timber', equipmentGoodId, 'construction-equipment'].includes(goodId);
}
export function industryStoredUnits(world: WorldState, facility: IndustryFacility, stock = world.life?.inventories[facility.buildingId] ?? {}): number {
  const equipment = world.industry?.recipes[facility.recipeId]?.equipmentGoodId;
  return Object.entries(stock).reduce((n, [id, q]) => n + (industryStorageEligible(id, equipment) ? q : 0), 0);
}
export function industryStoragePerBatch(recipe: IndustryRecipe): number {
  const side = (goods: Record<string, number>) => Object.entries(goods).reduce((n, [id, q]) => n + (industryStorageEligible(id, recipe.equipmentGoodId) ? q : 0), 0);
  return side(recipe.outputs) - side(recipe.inputs);
}
