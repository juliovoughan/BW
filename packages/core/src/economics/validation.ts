import type { WorldState } from '../model';
import { invariant, tick } from '../validation';
import type { BusinessState, EconomicState } from './model';
import { economicSettingsSchema } from './catalog';

const numericBusinessFields = ['ovens','storageCapacity','lastProductionAt','productionCredit','rateMilliBatches','rateValidUntil','inputBudget','inputTarget','desiredFoodPerDay','effectiveDemand','potentialFoodPerDay','physicalNeed','unmetDemand','expectedPriceCents','unitCostCents','periodSales','periodRevenueCents','periodInputCostCents','periodWageCostCents','totalProduced','totalSales','totalRevenueCents','totalInputCostCents','totalWageCostCents','saleSequence','lastReviewAt','lastPriceAt','nextDecisionAt','poorDays','fixedCostArrearsCents'] as const;
const integerBusinessFields = ['ovens','storageCapacity','lastProductionAt','productionCredit','rateMilliBatches','rateValidUntil','inputBudget','inputTarget','expectedPriceCents','unitCostCents','periodRevenueCents','periodInputCostCents','periodWageCostCents','totalProduced','totalRevenueCents','totalInputCostCents','totalWageCostCents','saleSequence','lastReviewAt','lastPriceAt','nextDecisionAt','poorDays','fixedCostArrearsCents'] as const;

export function validateBusiness(b: BusinessState, world: WorldState): void {
  invariant(b && world.buildings[b.id] && world.life?.markets[b.id], 'Economic business has no premises/market');
  invariant(['operating', 'insolvent', 'closed'].includes(b.status) && ['bread', 'cracker'].includes(b.productId), 'Invalid business status/product');
  for (const key of numericBusinessFields) invariant(Number.isFinite(b[key]) && b[key] >= 0, `Invalid/missing business ${key}`);
  for (const key of integerBusinessFields) invariant(Number.isSafeInteger(b[key]), `Noninteger business ${key}`);
  invariant(b.productionCredit < 1000 && b.saleSequence > 0, 'Invalid production credit/sequence');
  invariant(Array.isArray(b.productionWorkerIds) && new Set(b.productionWorkerIds).size === b.productionWorkerIds.length && b.productionWorkerIds.every(id => id === world.player.id || !!world.citizens[id]), 'Invalid prepared workforce');
  invariant(b.expectedPriceCents > 0 && b.unitCostCents > 0 && b.rateValidUntil >= b.lastProductionAt, 'Invalid business prices/rate horizon');
  invariant(b.lastProductionAt <= world.time && b.lastReviewAt <= world.time && b.lastPriceAt <= world.time, 'Economic cursor in future');
  invariant(b.wageArrears && b.payrollThrough, 'Payroll records missing');
  for (const debts of [b.wageArrears, b.payrollThrough]) for (const [id, n] of Object.entries(debts)) invariant((id === world.player.id || !!world.citizens[id]) && Number.isSafeInteger(n) && n >= 0 && (debts !== b.payrollThrough || n <= world.time), 'Invalid payroll/debt reference');
  invariant(Array.isArray(b.history) && b.history.length <= 32, 'Business history exceeds bound');
  for (const h of b.history) invariant(Number.isSafeInteger(h.at) && h.at <= world.time && [h.desired,h.effective,h.sold,h.produced,h.priceCents,h.stock,h.cashCents].every(n => Number.isFinite(n) && n >= 0) && Number.isSafeInteger(h.profitCents), 'Invalid business observation');
  if (b.ownerId) invariant(b.ownerId === world.player.id || !!world.citizens[b.ownerId], 'Business owner missing');
  if (b.closedAt !== undefined) { tick(b.closedAt, 'business closure'); invariant(b.status === 'closed' && b.closedAt <= world.time, 'Invalid business closure'); }
  if (b.project) {
    const p = b.project; tick(p.startedAt, 'project start'); tick(p.readyAt, 'project completion');
    invariant(typeof p.id === 'string' && !!p.id && ['opening','equipment'].includes(p.kind) && p.readyAt > p.startedAt && p.startedAt <= world.time && p.ovens > 0 && Number.isSafeInteger(p.ovens) && ['building','completed'].includes(p.status) && Number.isSafeInteger(p.materialQuantity) && p.materialQuantity >= 0 && Number.isSafeInteger(p.costCents) && p.costCents >= 0, 'Invalid capital project');
    if (p.status === 'completed') { tick(p.completedAt, 'completed project'); invariant(p.completedAt! >= p.readyAt && p.completedAt! <= world.time, 'Invalid completed project timing'); }
    else invariant(p.completedAt === undefined, 'Pending project is already completed');
  }
}
export function validateEconomicState(state: EconomicState, world: WorldState): void {
  invariant(state && state.version === 1 && state.businesses && state.stats && state.settings && state.consumedGoods, 'Unsupported economic state');
  invariant(world.accounts[state.registryAccountId]?.ownerId === 'world', 'Economic registry account missing');
  for (const [id, b] of Object.entries(state.businesses)) { invariant(b.id === id, 'Business identity mismatch'); validateBusiness(b, world); }
  invariant(economicSettingsSchema.safeParse(state.settings).success, 'Invalid economic settings');
  invariant(Number.isSafeInteger(state.nutritionCorrectionUnits), 'Invalid nutrition accounting');
  for (const n of [...Object.values(state.stats), ...Object.values(state.consumedGoods)]) invariant(Number.isSafeInteger(n) && n >= 0, 'Invalid economic counter');
  invariant(state.stats.projectsCompleted <= state.stats.projectsStarted && state.stats.materialsConsumed === state.stats.capitalGoodsConsumed * state.settings.materialsPerOven, 'Invalid capital project accounting');
  for (const goodId of Object.keys(state.consumedGoods)) invariant(world.life!.goods[goodId]?.nutrition! > 0, 'Unknown consumed economic good');
  tick(state.nextEntryAt, 'business entry clock'); invariant(Number.isSafeInteger(state.nextProjectSequence) && state.nextProjectSequence > 0, 'Invalid project sequence');
}
export function assertEconomicIntegrity(world: WorldState): void { if (world.economics) validateEconomicState(world.economics, world); }
