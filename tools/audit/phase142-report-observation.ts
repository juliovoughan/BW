import { freshFoodQuantity, isUrbanResident, nextFoodExpiry, PANTRY_MIN_NUTRITION } from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';
import { isMarketOpen } from '../../packages/simulation/src/economy/planning';
import { ROUTINE_MEAL_MINUTES } from '../../packages/simulation/src/food/meals';

/** Read-only endpoint observations. A public price and a physically fresh lot
 * are separate from opening, reachable supply or an actor's knowledge. */
export function samplePhase142Regions({ world }: Simulation) {
  const life = world.life!;
  const markets = Object.entries(life.markets).flatMap(([id, market]) => {
    const regionId = world.buildings[id]?.position.regionId;
    if (!regionId) return [];
    const open = isMarketOpen(world, id);
    const businessClosed = world.economics?.businesses[id]?.status === 'closed';
    const goods = Object.entries(market.prices).flatMap(([goodId, priceCents]) => {
      if ((life.goods[goodId]?.nutrition ?? 0) < PANTRY_MIN_NUTRITION || !Number.isSafeInteger(priceCents) || priceCents < 1) return [];
      const physicalUnits = life.inventories[id]?.[goodId] ?? 0;
      const freshUnits = freshFoodQuantity(world, id, goodId);
      const headExpiryAt = nextFoodExpiry(world, id, goodId) ?? null;
      const currentCheckoutFefoHeadUsable = life.foodShelfLife
        ? headExpiryAt !== null && headExpiryAt > world.time + 1 + ROUTINE_MEAL_MINUTES : freshUnits > 0;
      return [{ goodId, priceCents, physicalUnits, freshUnits, headExpiryAt, currentCheckoutFefoHeadUsable }];
    });
    return [{ id, regionId, open, businessClosed, opensAt: market.opensAt, closesAt: market.closesAt, goods }];
  });
  const households = Object.fromEntries(Object.keys(world.regions).map(id => [id, {
    residents: 0, cashCents: 0, plannedBudgetCents: 0, plannedEssentialReserveCents: 0,
    plannedDeficitCents: 0, residentsWithPlan: 0, residentsWithJobs: 0, residentsWorking: 0,
  }]));
  for (const citizen of Object.values(world.citizens)) {
    if (!citizen.alive || !isUrbanResident(world, citizen.id)) continue;
    const region = households[citizen.position.regionId];
    if (!region) continue;
    region.residents++;
    region.cashCents += world.accounts[citizen.accountId]?.balanceCents ?? 0;
    if (life.jobs[citizen.id]) region.residentsWithJobs++;
    if (citizen.activity.kind === 'working') region.residentsWorking++;
    if (citizen.householdFood) {
      region.residentsWithPlan++;
      region.plannedBudgetCents += citizen.householdFood.foodBudgetCents;
      region.plannedEssentialReserveCents += citizen.householdFood.essentialReserveCents;
      region.plannedDeficitCents += citizen.householdFood.anticipatedFoodDeficitCents;
    }
  }
  return {
    markets, households, wasteByRegion: { ...life.foodShelfLife?.wasteByRegion },
    property: world.property ? { ...world.property.stats } : null,
    recurringArrearsCents: Object.values(life.expenses).reduce((sum, expense) => sum + expense.arrearsCents, 0),
  };
}

export type Phase142RegionObservation = ReturnType<typeof samplePhase142Regions>;

export function tagPhase142Event({ world }: Simulation, channel: string, row: object) {
  if (channel !== 'food-purchase' && channel !== 'food-consume' && channel !== 'food-work' && channel !== 'food-checkout-summary'
    && channel !== 'arp-failure' && channel !== 'arp-wake' && channel !== 'arp-outcome') return {};
  const { actorId, marketId, businessId, goodId } = row as Record<string, unknown>;
  const citizen = typeof actorId === 'string' ? world.citizens[actorId] : undefined;
  const facilityId = typeof marketId === 'string' ? marketId : typeof businessId === 'string' ? businessId : undefined;
  return { populationObservation: {
    actorRegionId: citizen?.position.regionId ?? null,
    urbanResident: citizen ? citizen.alive && isUrbanResident(world, citizen.id) : false,
    facilityRegionId: facilityId ? world.buildings[facilityId]?.position.regionId ?? null : null,
    ...(typeof goodId === 'string' ? { edible: (world.life?.goods[goodId]?.nutrition ?? 0) >= PANTRY_MIN_NUTRITION } : {}),
  } };
}
