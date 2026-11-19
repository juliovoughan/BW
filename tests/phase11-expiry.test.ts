import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, foodCargoHold, nextFoodExpiry, planShipment, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

function permit(simulation: Simulation, commands: WorldCommand[]) {
  return simulation.resolver.resolve([{ id: `expiry-test:${simulation.world.revision}`, source: 'expiry-test', priority: 100, commands }]);
}

describe('Phase 11 dated food transactions', () => {
  it('rolls back quantity, expiry lots, and the age ledger if the whole meal proposal fails', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'phase11-expiry-rollback' });
    try {
      const { world } = simulation;
      const actorId = Object.keys(world.citizens)[0]!;
      const before = serializeSave(simulation.snapshot());
      const stock = world.life!.inventories[actorId]!.bread!;
      const meal = { type: 'economic.consume' as const, actorId, goodId: 'bread', quantity: 1 };
      const blocked = permit(simulation, [meal, { type: 'goods.adjust', ownerId: actorId, goodId: 'bread', delta: -stock, reason: 'Invalid second debit' }]);
      expect(blocked.rejected).toHaveLength(1);
      expect(serializeSave(simulation.snapshot())).toBe(before);

      const totals = conservedTotals(world);
      expect(permit(simulation, [meal]).rejected).toEqual([]);
      expect(world.life!.inventories[actorId]!.bread).toBe(stock - 1);
      expect(world.life!.foodShelfLife!.consumed.units).toBe(1);
      assertWorldIntegrity(world);
      assertConserved(world, totals);
    } finally { simulation.dispose(); }
  });

  it('preserves expiry and paid inventory through regional cargo and save/load', () => {
    const origin = Simulation.create({ workload: 'phase11', population: 100, seed: 'phase11-expiry-cargo' });
    let restored: Simulation | undefined;
    try {
      const { world } = origin;
      const source = 'work-coast-0001', destination = 'work-town-0001';
      const totals = conservedTotals(world);
      const expiry = nextFoodExpiry(world, source, 'bread');
      expect(expiry).toBeDefined();
      const plan = planShipment(world, { fromId: source, toId: destination, goodId: 'bread', quantity: 2, unitPriceCents: 175 });
      expect(plan.ok, plan.reason).toBe(true);
      const id = plan.shipment!.id;
      expect(permit(origin, plan.commands).rejected).toEqual([]);
      expect(world.life!.foodShelfLife!.holds[foodCargoHold('regional', id)]?.bread).toEqual([[expiry, 2, 350]]);
      assertConserved(world, totals);

      restored = Simulation.fromSave(origin.snapshot());
      origin.advance(plan.durationMinutes, { interruptible: false });
      restored.advance(plan.durationMinutes, { interruptible: false });
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(origin.snapshot()));
      expect(world.mobility!.shipments[id]?.status).toBe('delivered');
      expect(world.life!.foodShelfLife!.holds[foodCargoHold('regional', id)]).toBeUndefined();
      expect(nextFoodExpiry(world, destination, 'bread')).toBe(expiry);
      assertWorldIntegrity(world);
      assertConserved(world, totals);
    } finally { restored?.dispose(); origin.dispose(); }
  });
});
