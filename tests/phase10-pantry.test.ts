import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, hasPantryAccess, isPantryInventoryId, pantryAtHome, pantryInventoryId,
  parseSave, planJourney, serializeSave, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { isMarketOpen, planPurchase } from '../packages/simulation/src/economy/planning';
import { CheckpointStore } from '../packages/core/src/storage/checkpoint';
import { MemoryCheckpointStorage } from '../packages/core/src/storage/memory';
import { nodeSha256 } from '../tools/storage/node';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';

function fixture() {
  const simulation = Simulation.create({ workload: 'phase10', population: 30, seed: 'phase10-private-pantry' });
  const { world, resolver } = simulation, life = world.life!;
  const residents = Object.values(world.citizens).filter(person => person.position.regionId === 'coast');
  const [first, second] = residents;
  const owner = first!, other = second!;
  const home = world.buildings[owner.homeId]!;
  const merchant = Object.keys(life.markets).find(id => world.buildings[id]!.position.regionId === home.position.regionId)!;
  const key = pantryInventoryId(owner.id, home.id);
  let serial = 0;
  function resolve(...commands: WorldCommand[]) {
    return resolver.resolve([{ id: `pantry-test:${++serial}`, source: 'pantry-test', priority: 1, commands }]);
  }
  const move = (actorId: string, to = home.position): WorldCommand => ({ type: 'entity.move', actorId, to, reason: 'Place pantry test resident' });
  const store = (actorId = owner.id, quantity = 1): WorldCommand => ({ type: 'pantry.store', actorId, goodId: 'bread', quantity });
  const consume = (actorId = owner.id, quantity = 1): WorldCommand => ({ type: 'economic.consume', actorId, goodId: 'bread', quantity, pantry: true });
  expect(resolve(move(owner.id), move(other.id, world.buildings[other.homeId]!.position)).rejected).toHaveLength(0);
  return { simulation, world, life, resolver, resolve, owner, other, home, merchant, key, move, store, consume };
}

describe('Phase10 private home pantry transactions', () => {
  it('buys and stores a reserve atomically, then consumes it after closure without paying or buying again', async () => {
    const f = fixture();
    try {
      const { world, life, key, owner, merchant, simulation } = f, initial = conservedTotals(world);
      // The retailer closes on the next minute. The real ledger still vets the purchase.
      life.markets[merchant]!.closesAt = world.time + 1;
      const price = life.markets[merchant]!.prices.bread!;
      const beforeStock = life.inventories[merchant]!.bread!;
      const beforeCash = world.accounts[owner.accountId]!.balanceCents;
      const beforePersonal = life.inventories[owner.id]!.bread ?? 0;
      const beforeConsumed = life.stats.consumed;
      const order = planPurchase(world, owner.id, merchant, 'bread', 2);
      expect(order.ok).toBe(true);
      expect(f.resolve(...order.commands, f.store(owner.id, 2)).rejected).toHaveLength(0);
      expect(life.inventories[key]).toEqual({ bread: 2 });
      expect(life.inventories[owner.id]!.bread ?? 0).toBe(beforePersonal);
      expect(life.inventories[merchant]!.bread).toBe(beforeStock - 2);
      expect(world.accounts[owner.accountId]!.balanceCents).toBe(beforeCash - 2 * price);
      expect(life.stats.consumed).toBe(beforeConsumed);
      expect(f.resolve(...order.commands, f.store(owner.id, 2)).rejected).toHaveLength(1);
      assertConserved(world, initial);

      // Wait for the store to close without allowing the fixture resident to
      // independently replenish the pantry while this transaction test runs.
      expect(f.resolve({ type: 'citizen.update', citizenId: owner.id, patch: { nextDecisionAt: world.time + 60 } }).rejected).toHaveLength(0);
      simulation.advance(1, { interruptible: false });
      expect(isMarketOpen(world, merchant)).toBe(false);
      const save = simulation.snapshot(), bytes = serializeSave(save);
      const checkpoint = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await simulation.checkpoint(checkpoint, 'pantry');
      const resumed = await Simulation.fromCheckpoint(checkpoint, 'pantry');
      try {
        expect(resumed).toBeDefined();
        expect(serializeSave(resumed!.snapshot())).toBe(bytes);
        expect(parseSave(bytes).world.life!.inventories[key]).toEqual({ bread: 2 });
      } finally { resumed?.dispose(); }

      const settledStock = life.inventories[merchant]!.bread!, settledCash = world.accounts[owner.accountId]!.balanceCents;
      const settledTradeCount = life.stats.trades, settledConsumed = life.stats.consumed;
      expect(f.resolve(f.consume(owner.id, 2)).rejected).toHaveLength(0);
      expect(life.inventories[key]).toBeUndefined();
      expect(life.stats.consumed).toBe(settledConsumed + 2);
      expect(life.inventories[merchant]!.bread).toBe(settledStock);
      expect(world.accounts[owner.accountId]!.balanceCents).toBe(settledCash);
      expect(life.stats.trades).toBe(settledTradeCount);
      expect(f.resolve(f.consume()).rejected).toHaveLength(1);
      assertWorldIntegrity(world);
      assertConserved(world, initial);
    } finally { f.simulation.dispose(); }
  });

  it('keeps the last finite units with one buyer and rolls back purchases over the home capacity', () => {
    const f = fixture();
    try {
      const { owner, other, world, life, merchant, key } = f;
      const initial = conservedTotals(world), beforeStock = life.inventories[merchant]!.bread!;
      const overLimit = planPurchase(world, owner.id, merchant, 'bread', 5);
      expect(overLimit.ok).toBe(true);
      const before = f.simulation.snapshot();
      expect(f.resolve(...overLimit.commands, f.store(owner.id, 5)).rejected[0]?.reason).toContain('capacity');
      expect(f.simulation.snapshot()).toEqual(before);

      expect(f.resolve(
        { type: 'goods.adjust', ownerId: merchant, goodId: 'bread', delta: -(beforeStock - 2), reason: 'Move finite stock off shelf' },
        { type: 'goods.adjust', ownerId: 'world', goodId: 'bread', delta: beforeStock - 2, reason: 'Receive remainder at warehouse' },
      ).rejected).toHaveLength(0);
      const tasks = [owner, other].map(actor => {
        const order = planPurchase(world, actor.id, merchant, 'bread', 2);
        expect(order.ok).toBe(true);
        return { id: actor.id, priority: actor.id === owner.id ? 20 : 10, source: 'scarcity-test', commands: [...order.commands, f.store(actor.id, 2)] };
      });
      const cash = world.accounts[other.accountId]!.balanceCents;
      const sale = f.resolver.resolve(tasks);
      expect(sale.accepted).toEqual([owner.id]);
      expect(sale.rejected.map(r => r.id)).toEqual([other.id]);
      expect(life.inventories[key]).toEqual({ bread: 2 });
      expect(life.inventories[merchant]!.bread).toBe(0);
      expect(world.accounts[other.accountId]!.balanceCents).toBe(cash);
      assertWorldIntegrity(world);
      assertConserved(world, initial);
    } finally { f.simulation.dispose(); }
  });

  it('blocks remote access and raw stock edits, while an owner at a safe home can eat in a storm', () => {
    const f = fixture();
    try {
      const { world, owner, other, life, merchant, home, key } = f, initial = conservedTotals(world);
      expect(f.resolve(...planPurchase(world, owner.id, merchant, 'bread', 2).commands, f.store(owner.id, 2)).rejected).toHaveLength(0);
      expect(other.homeId).toBe(owner.homeId);
      expect(hasPantryAccess(world, world.citizens[other.id]!)).toBe(true);
      expect(f.resolve(f.move(other.id), f.consume(other.id)).rejected).toHaveLength(1);
      expect(f.resolve({ type: 'goods.adjust', ownerId: key, goodId: 'bread', delta: -1, reason: 'Attempt raw compartment withdrawal' }).rejected).toHaveLength(1);
      const nearby = { ...home.position, x: home.position.x + 5 };
      expect(f.resolve(f.move(owner.id, nearby)).rejected).toHaveLength(0);
      expect(pantryAtHome(world, world.citizens[owner.id]!)).toBeUndefined();
      const remote = f.resolve(f.consume());
      expect(remote.rejected[0]?.reason).toContain('physical access');
      expect(life.inventories[key]).toEqual({ bread: 2 });

      expect(f.resolve(f.move(owner.id)).rejected).toHaveLength(0);
      world.regions[home.position.regionId]!.weather.condition = 'storm';
      expect(hasPantryAccess(world, world.citizens[owner.id]!)).toBe(true);
      expect(f.resolve(f.consume()).rejected).toHaveLength(0);
      expect(life.inventories[key]).toEqual({ bread: 1 });
      world.regions[home.position.regionId]!.flood = .8;
      expect(f.resolve(f.consume()).rejected).toHaveLength(1);
      expect(life.inventories[key]).toEqual({ bread: 1 });
      world.regions[home.position.regionId]!.flood = 0;
      world.regions[home.position.regionId]!.weather.condition = 'clear';
      const journey = planJourney(world, owner.id, world.buildings[merchant]!.position, 'shop', merchant);
      expect(journey.ok).toBe(true);
      expect(f.resolve(...journey.commands, f.consume()).rejected[0]?.reason).toContain('physical access');
      expect(f.resolve(...journey.commands).rejected).toHaveLength(0);
      expect(f.resolve(f.consume()).rejected[0]?.reason).toContain('physical access');
      expect(life.inventories[key]).toEqual({ bread: 1 });
      assertWorldIntegrity(world);
      assertConserved(world, initial);
    } finally { f.simulation.dispose(); }
  });

  it('leaves pantry food at its actual home after relocation and keeps it in inventory accounting after death', () => {
    const f = fixture();
    try {
      const { world, life, merchant, owner, home, key } = f, initial = conservedTotals(world);
      const destination = Object.values(world.buildings).find(b => b.kind === 'home' && b.id !== home.id
        && world.property!.records[b.id]?.listed && b.residents.length < b.capacity
        && life.profiles[world.player.id]?.homeId !== b.id
        && (world.demography?.housingReservations[b.id]?.length ?? 0) === 0)!;
      expect(destination).toBeDefined();
      expect(f.resolve(...planPurchase(world, owner.id, merchant, 'bread', 2).commands, f.store(owner.id, 2)).rejected).toHaveLength(0);
      const moving: WorldCommand = { type: 'property.move', actorId: owner.id, buildingId: destination.id };
      const before = f.simulation.snapshot();
      expect(f.resolve(moving, f.consume()).rejected[0]?.reason).toContain('physical access');
      expect(f.simulation.snapshot()).toEqual(before);
      expect(f.resolve(moving, f.move(owner.id, destination.position)).rejected).toHaveLength(0);
      expect(f.resolve(f.consume()).rejected[0]?.reason).toContain('owned pantry food');
      expect(life.inventories[key]).toEqual({ bread: 2 });
      expect(f.resolve({ type: 'citizen.die', citizenId: owner.id, cause: 'Housing test fixture: natural death' }).rejected).toHaveLength(0);
      expect(f.resolve(f.consume()).rejected[0]?.reason).toContain('dead');
      expect(life.inventories[key]).toEqual({ bread: 2 });
      assertWorldIntegrity(world);
      assertConserved(world, initial);
    } finally { f.simulation.dispose(); }
  });

  it('keeps old personal inventories unchanged on upgrade and refuses invalid pantry entries', () => {
    const old = Simulation.create({ workload: 'phase09', population: 10, seed: 'phase10-empty-upgrade' });
    const portable = old.snapshot(), serialized = serializeSave(portable);
    const migrated = Simulation.fromSave(portable, { workload: 'phase10' });
    try {
      expect(serializeSave(portable)).toBe(serialized);
      expect(migrated.world.life!.inventories).toEqual(portable.world.life!.inventories);
      expect(Object.keys(migrated.world.life!.inventories).some(isPantryInventoryId)).toBe(false);
      const malformed = migrated.snapshot(), actor = Object.values(malformed.world.citizens)[0]!;
      malformed.world.life!.inventories[pantryInventoryId(actor.id, actor.homeId)] = { bread: 5 };
      expect(() => serializeSave(malformed)).toThrow('capacity');
      malformed.world.life!.inventories[pantryInventoryId(actor.id, actor.homeId)] = { water: 1 };
      expect(() => serializeSave(malformed)).toThrow('only food');
      assertConserved(migrated.world, conservedTotals(portable.world));
    } finally { old.dispose(); migrated.dispose(); }
  });
});
