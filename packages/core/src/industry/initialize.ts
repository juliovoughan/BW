import type { WorldState } from '../model';
import { industryCatalog } from './catalog';
import type { IndustryFacility, IndustryState } from './model';
import { assertIndustryIntegrity } from './validation';

/** Explicit phase06 scenario upgrade only. Calling this again never replenishes reserves or cash. */
export function initializeIndustry(world: WorldState): void {
  if (world.industry) { assertIndustryIntegrity(world); return; }
  if (!world.life || !world.economics || !world.mobility) throw new Error('Industry requires life, live economics and regional mobility.');
  const life = world.life, population = Object.keys(world.citizens).length;
  const machines = Math.max(1, Math.min(40, Math.ceil(population / 250)));
  const settings = { ...industryCatalog.settings }, initialGoods: Record<string, number> = {};
  for (const good of industryCatalog.goods) {
    if (life.goods[good.id]) throw new Error(`Industry catalog collision ${good.id}`);
    life.goods[good.id] = { ...good };
  }
  const state: IndustryState = { version: 1, facilities: {}, recipes: Object.fromEntries(industryCatalog.recipes.map(r => [r.id, structuredClone(r)])),
    settings, demands: {}, initialGoods, initialCapitalCents: 0, consumedGoods: {}, producedGoods: {},
    stats: { productionUpdates: 0, batches: 0, hires: 0, reviews: 0, expansions: 0 } };
  const endow = (owner: string, goodId: string, quantity: number) => {
    life.inventories[owner] ??= {}; life.inventories[owner]![goodId] = (life.inventories[owner]![goodId] ?? 0) + quantity;
    initialGoods[goodId] = (initialGoods[goodId] ?? 0) + quantity;
  };
  for (const [index, definition] of industryCatalog.facilities.entries()) {
    const region = world.regions[definition.regionId] ?? Object.values(world.regions)[0];
    if (!region) throw new Error('Industry requires a region.');
    const id = definition.id, accountId = `business:${id}`, recipe = state.recipes[definition.recipeId]!;
    if (world.buildings[id] || world.accounts[accountId]) throw new Error(`Industry scenario identity collision ${id}`);
    world.accounts[accountId] = { id: accountId, ownerId: id, balanceCents: 0 };
    world.buildings[id] = { id, name: definition.name, kind: 'workplace', position: { ...region.center, x: region.center.x - 220, y: region.center.y + 150 + index * 70 },
      capacity: Math.max(8, machines * 2), residents: [], employees: [], jobs: Math.max(2, machines), ownerId: 'world', width: 64, height: 48, accountId };
    // Seed capital is transferred from the finite municipal account, never minted.
    const treasury = world.accounts.treasury!;
    const capital = Math.min(treasury.balanceCents, Math.max(300000, machines * 480 * settings.wageCentsPerMinute * 10));
    treasury.balanceCents -= capital; world.accounts[accountId]!.balanceCents += capital; state.initialCapitalCents += capital;
    if (capital) world.transactions.push({ id: `industry-bootstrap:${id}`, at: world.time, from: treasury.id, to: accountId, amountCents: capital, reason: 'Explicit phase06 productive capital allocation' });
    endow(id, 'industry-machine', machines);
    if (recipe.id === 'grain-harvest') endow(id, 'standing-grain', Math.max(10000, population * 180));
    if (recipe.id === 'timber-harvest') endow(id, 'standing-timber', Math.max(5000, population * 90));
    const facility: IndustryFacility = { id, buildingId: id, recipeId: recipe.id, status: 'operating', machineryLimit: machines,
      storageCapacity: recipe.storageUnits * machines, expectedPriceCents: life.goods[recipe.outputGoodId]!.basePriceCents,
      lastProductionAt: world.time, rateValidUntil: world.time, rateMilliBatches: 0, productionCredit: 0, inputBudget: 0, productionWorkerIds: [], bottleneck: 'labor',
      lastReviewAt: world.time, nextReviewAt: world.time + 1, totalBatches: 0, totalProduced: 0, observedDemand: 0, history: [], completedExpansions: {} };
    state.facilities[id] = facility;
  }
  world.industry = state;
  assertIndustryIntegrity(world);
}
