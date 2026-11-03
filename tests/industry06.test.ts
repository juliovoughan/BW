import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, industryAccountingCorrections, industryOffers, industryRecipeSchema,
  initializeIndustry, parseSave, serializeSave, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

function cash(sim: Simulation): number { return Object.values(sim.world.accounts).reduce((n, a) => n + a.balanceCents, 0); }
function commit(sim: Simulation, commands: WorldCommand[]) {
  return sim.resolver.resolve([{ id: `industry-test:${sim.world.revision}`, source: 'industry-test', priority: 100, commands }]);
}
function sector(sim: Simulation, recipe: string) { return Object.values(sim.world.industry!.facilities).find(f => f.recipeId === recipe)!; }

describe('phase06 productive sectors in the real simulation', () => {
  it('validates external recipes and creates finite capital/reserves only on explicit upgrade', () => {
    const old = Simulation.create({ seed: 'industry-setup', population: 30, workload: 'phase05' });
    const original = old.snapshot(), total = cash(old);
    const upgraded = Simulation.fromSave(original, { workload: 'phase06' });
    expect(original).toEqual(old.snapshot());
    expect(cash(upgraded)).toBe(total);
    expect(Object.keys(upgraded.world.industry!.facilities)).toHaveLength(4);
    expect(upgraded.world.industry!.initialGoods['standing-grain']).toBeGreaterThan(0);
    const before = serializeSave(upgraded.snapshot()); initializeIndustry(upgraded.world);
    expect(serializeSave(upgraded.snapshot())).toBe(before);
    const recipe = sector(upgraded, 'grain-harvest');
    expect(industryRecipeSchema.safeParse({ ...upgraded.world.industry!.recipes[recipe.recipeId], inputs: {} }).success).toBe(false);
    assertWorldIntegrity(upgraded.world); old.dispose(); upgraded.dispose();
  });

  it('does not equate a contract with labor and rejects a recipe transaction atomically', () => {
    const sim = Simulation.create({ seed: 'industry-no-labor', population: 1, workload: 'phase06' });
    const farm = sector(sim, 'grain-harvest');
    expect(sim.industry!.command({ type: 'industry.tick', facilityId: farm.id }).ok).toBe(true);
    expect(sim.world.industry!.facilities[farm.id]!.rateMilliBatches).toBe(0);
    expect(sim.world.industry!.facilities[farm.id]!.totalBatches).toBe(0);
    const before = serializeSave(sim.snapshot());
    const result = commit(sim, [
      { type: 'industry.demand', buyerId: farm.buildingId, goodId: 'wheat', target: 50 },
      { type: 'goods.adjust', ownerId: farm.buildingId, goodId: 'standing-grain', delta: -Number.MAX_SAFE_INTEGER, reason: 'Invalid stock test' },
    ]);
    expect(result.rejected).toHaveLength(1); expect(serializeSave(sim.snapshot())).toBe(before); sim.dispose();
  });

  it('keeps prior extension references detached when demands and production cursors change', () => {
    const sim = Simulation.create({ seed: 'industry-cow', population: 10, workload: 'phase06' });
    const previous = sim.world.industry!, oldBytes = JSON.stringify(previous), farm = sector(sim, 'grain-harvest');
    expect(sim.industry!.command({ type: 'industry.demand', buyerId: 'industry:mill', goodId: 'wheat', target: 12 }).ok).toBe(true);
    expect(sim.industry!.command({ type: 'industry.tick', facilityId: farm.id }).ok).toBe(true);
    expect(JSON.stringify(previous)).toBe(oldBytes);
    expect(sim.world.industry).not.toBe(previous);
    expect(sim.world.industry!.facilities[farm.id]).not.toBe(farm);
    sim.dispose();
  });

  it('uses finite grain and timber, actual routine workers and paid local cargo without the player', () => {
    const sim = Simulation.create({ seed: 'industry-autonomous-chain', population: 100, workload: 'phase06' });
    const money = cash(sim), initialReserve = sim.world.industry!.initialGoods['standing-grain']!;
    sim.advance(3 * 1440, { interruptible: false });
    const state = sim.world.industry!;
    expect(state.stats.hires).toBeGreaterThan(0);
    expect(sector(sim, 'grain-harvest').totalProduced).toBeGreaterThan(0);
    expect(sector(sim, 'flour-milling').totalProduced).toBeGreaterThan(0);
    expect(sector(sim, 'timber-harvest').totalProduced).toBeGreaterThan(0);
    expect(sector(sim, 'material-processing').totalProduced).toBeGreaterThan(0);
    expect(state.consumedGoods['standing-grain']).toBeGreaterThan(0);
    expect(sim.world.life!.inventories['industry:farm']!['standing-grain']).toBeLessThan(initialReserve);
    expect(sim.world.mobility!.stats.shipmentsDelivered).toBeGreaterThan(0);
    expect(sim.world.transactions.some(t => t.reason.toLowerCase().includes('shipment') || t.reason.toLowerCase().includes('regional'))).toBe(true);
    expect(cash(sim)).toBe(money); expect(sim.bus.errors).toEqual([]); assertWorldIntegrity(sim.world); sim.dispose();
  }, 30000);

  it('deduplicates procurement against goods in transit and keeps a purchase through save/load', () => {
    const sim = Simulation.create({ seed: 'industry-procurement', population: 60, workload: 'phase06' });
    const from = sector(sim, 'grain-harvest'), to = sector(sim, 'flour-milling');
    let offer = industryOffers(sim.world, 'wheat').find(o => o.buildingId === from.buildingId);
    for (let step = 0; !offer && step < 96; step++) {
      sim.advance(30, { interruptible: false });
      offer = industryOffers(sim.world, 'wheat').find(o => o.buildingId === from.buildingId);
    }
    const stock = sim.world.life!.inventories[to.buildingId]?.wheat ?? 0;
    expect(offer).toBeDefined();
    // A finite target relative to actual stock and pending cargo; no fixture creates goods.
    const incoming = Object.values(sim.world.mobility!.shipments).reduce((n, s) => n + (s.status === 'in-transit' && s.toId === to.buildingId && s.goodId === 'wheat' ? s.cargoQuantity : 0), 0);
    const target = stock + incoming + Math.min(3, offer!.quantity);
    expect(sim.industry!.procure(to.buildingId, 'wheat', target).ok).toBe(true);
    const started = sim.world.mobility!.stats.shipmentsStarted;
    expect(sim.industry!.procure(to.buildingId, 'wheat', target).ok).toBe(true);
    expect(sim.world.mobility!.stats.shipmentsStarted).toBe(started);
    const resumed = Simulation.fromSave(parseSave(serializeSave(sim.snapshot())));
    sim.advance(1440, { interruptible: false }); resumed.advance(1440, { interruptible: false });
    expect(resumed.snapshot()).toEqual(sim.snapshot()); expect(cash(resumed)).toBe(cash(sim));
    expect(industryAccountingCorrections(resumed.world)).toEqual(industryAccountingCorrections(sim.world));
    sim.dispose(); resumed.dispose();
  }, 30000);
});
