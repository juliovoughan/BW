import type { WorldState } from '../model';
import type { BusinessState, EconomicSettings } from './model';
import { economicCatalog as catalog, economicSettingsSchema } from './catalog';
import { assertEconomicIntegrity } from './validation';

export function newBusiness(world: WorldState, id: string, ovens = 1): BusinessState {
  const settings = world.economics?.settings ?? catalog.settings;
  return { id, ...(world.buildings[id]!.ownerId ? { ownerId: world.buildings[id]!.ownerId } : {}), status: 'operating', ovens,
    storageCapacity: ovens * settings.storagePerOven, lastProductionAt: world.time, productionCredit: 0, rateMilliBatches: 0,
    rateValidUntil: world.time, inputBudget: 0, productionWorkerIds: [], inputTarget: 0, desiredFoodPerDay: 0, effectiveDemand: 0, potentialFoodPerDay: 0,
    physicalNeed: 0, unmetDemand: 0, expectedPriceCents: world.life!.markets[id]?.prices.bread ?? 200, unitCostCents: 25,
    periodSales: 0, periodRevenueCents: 0, periodInputCostCents: 0, periodWageCostCents: 0,
    totalProduced: 0, totalSales: 0, totalRevenueCents: 0, totalInputCostCents: 0, totalWageCostCents: 0,
    wageArrears: {}, saleSequence: 1, payrollThrough: {}, lastReviewAt: world.time, lastPriceAt: world.time,
    nextDecisionAt: world.time + 1, poorDays: 0, history: [], productId: 'bread', fixedCostArrearsCents: 0 };
}
/** Only explicit new-save/upgrade endowments. No existing money, food, identity or RNG is changed. */
export function initializeEconomics(world: WorldState, options: Partial<EconomicSettings> = {}): void {
  if (world.economics) { assertEconomicIntegrity(world); return; }
  if (!world.life || !world.transport) throw new Error('Live economics requires life and transport.');
  const count = Object.keys(world.citizens).length, settings = economicSettingsSchema.parse({ ...catalog.settings, ...options });
  for (const good of catalog.goods) {
    if (world.life.goods[good.id]) throw new Error(`Economic catalog collision: ${good.id}`);
    world.life.goods[good.id] = { ...good };
  }
  // Initial finite exterior capital goods are a new scenario resource, never replenished on load.
  world.life.inventories.world!.oven = Math.max(8, Math.ceil(count / 50));
  world.life.inventories.world!['building-material'] = Math.max(32, Math.ceil(count / 50) * settings.materialsPerOven);
  world.life.inventories.world!.cracker = 0;
  for (const market of Object.values(world.life.markets)) for (const good of catalog.goods) market.prices[good.id] = good.basePriceCents;
  world.economics = { version: 1, businesses: {}, settings, nextProjectSequence: 1, nextEntryAt: world.time + 1440,
    registryAccountId: 'treasury', consumedGoods: {}, nutritionCorrectionUnits: 0,
    stats: { productionUpdates: 0, projectsStarted: 0, projectsCompleted: 0, hires: 0, dismissals: 0, closures: 0, openings: 0,
      fixedCostsCents: 0, capitalGoodsConsumed: 0, materialsConsumed: 0, staffMealsProvided: 0 } };
  for (const id of Object.keys(world.life.markets).sort()) world.economics.businesses[id] = newBusiness(world, id);
  assertEconomicIntegrity(world);
}
