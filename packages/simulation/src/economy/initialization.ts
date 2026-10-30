import type { WorldState } from '@blackwater/core';
import { economyCatalog } from './catalog';

/** Explicit initial endowments only. This is never called as a restocking operation. */
export function initializeEconomy(world: WorldState): void {
  const life = world.life;
  if (!life) throw new Error('Initialize LifeState before the economy.');
  if (Object.keys(life.goods).length > 0) return;
  life.goods = Object.fromEntries(economyCatalog.goods.map(g => [g.id, { ...g }]));
  const count = Object.keys(world.citizens).length;
  life.inventories.world = { flour: Math.max(200, count * 90), water: Math.max(200, count * 60), bread: 0 };
  life.inventories[world.player.id] = { bread: 1, water: 1, flour: 0 };
  if (!world.accounts.treasury) world.accounts.treasury = { id: 'treasury', ownerId: 'world', balanceCents: 0 };
  const regionalMarkets = new Set<string>();
  const buildings = Object.values(world.buildings).filter(b => b.kind !== 'home').sort((a, b) => (a.kind === 'shop' ? -1 : 0) - (b.kind === 'shop' ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const building of buildings) {
    // Genuine vacancies in addition to initial workers, not phantom hires over capacity.
    building.jobs += 4;
    if (building.kind !== 'shop' && regionalMarkets.has(building.position.regionId)) continue;
    regionalMarkets.add(building.position.regionId);
    const supply = Math.max(12, building.employees.length * 6);
    life.inventories[building.id] = { bread: supply, flour: supply, water: supply };
    life.markets[building.id] = { buildingId: building.id, prices: Object.fromEntries(economyCatalog.goods.map(g => [g.id, g.basePriceCents])), opensAt: 420, closesAt: 1260 };
  }
  for (const citizen of Object.values(world.citizens)) {
    life.inventories[citizen.id] = { bread: 3, water: 2, flour: 0 };
    if (citizen.alive && citizen.workplaceId) life.jobs[citizen.id] = { actorId: citizen.id, workplaceId: citizen.workplaceId, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 };
  }
}
