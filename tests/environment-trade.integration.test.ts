import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

const cash = (s: Simulation) => Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const equivalent = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, g) => n + (g.bread ?? 0) + 2 * (g.flour ?? 0), 0) + s.world.life!.stats.consumed + Object.values(s.world.transport!.orders).reduce((n, o) => n + o.cargoQuantity * (o.goodId === 'flour' ? 2 : o.goodId === 'bread' ? 1 : 0), 0);
describe('environment, persistent freight and local economy integration', () => {
  it('automatically replenishes a depleted bakery, delays its cargo during a real storm, and resumes deliveries and production after loading', () => {
    const generated = createSimulation({ seed: 'phase04-storm-trade', population: 20 }), fixture = generated.snapshot(); generated.dispose();
    const marketId = Object.keys(fixture.world.life!.markets).find(id => fixture.world.buildings[id]!.position.regionId === 'coast')!;
    fixture.world.life!.inventories[marketId]!.flour = 0; fixture.world.life!.inventories[marketId]!.bread = 0;
    const s = Simulation.fromSave(fixture), initialCash = cash(s), initialFood = equivalent(s);
    s.advance(30, { interruptible: false });
    const order = Object.values(s.world.transport!.orders).find(o => o.marketId === marketId && o.goodId === 'flour')!;
    expect(order).toBeDefined(); expect(order.cargoQuantity).toBeGreaterThan(0);
    s.environment.startStorm('coast', 240);
    s.advance(order.eta - s.world.time, { interruptible: false });
    expect(s.world.transport!.orders[order.id]!.status).toBe('in-transit');
    expect(s.world.transport!.orders[order.id]!.delayMinutes).toBeGreaterThan(0);
    const restored = Simulation.fromSave(s.snapshot());
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(s.snapshot()));
    for (const runtime of [s, restored]) {
      runtime.advance(1440 * 5, { interruptible: false });
      expect(runtime.world.transport!.orders[order.id]!.status).toBe('delivered');
      expect(runtime.world.transport!.stats.imported).toBeGreaterThan(0);
      expect(runtime.world.life!.stats.produced).toBeGreaterThan(0);
      expect(cash(runtime)).toBe(initialCash); expect(equivalent(runtime)).toBe(initialFood);
      expect(runtime.bus.errors).toEqual([]); assertWorldIntegrity(runtime.world);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(s.snapshot())); s.dispose(); restored.dispose();
  });

  it('rejects duplicate animal projections and rolls back unrelated staged changes if an extension fails', () => {
    const s = createSimulation({ seed: 'phase04-extension-integrity', population: 10 });
    const before = serializeSave(s.snapshot()), region = s.world.regions.forest!;
    const resolution = s.resolver.resolve([{ id: 'contradictory-animals', source: 'test', priority: 100, commands: [
      { type: 'money.transfer', from: s.world.player.accountId, to: 'treasury', amountCents: 1, reason: 'Staged transfer' },
      { type: 'region.update', regionId: region.id, patch: { wildlife: { ...region.wildlife, herbivores: region.wildlife.herbivores + 1 } } },
    ] }]);
    expect(resolution.rejected).toHaveLength(1); expect(serializeSave(s.snapshot())).toBe(before);
    const corrupt = s.snapshot(); corrupt.world.regions.forest!.wildlife.herbivores++;
    expect(() => Simulation.fromSave(corrupt)).toThrow(/projection/); s.dispose();
  });
});
