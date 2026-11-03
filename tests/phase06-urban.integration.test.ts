import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, CheckpointStore, ColdHistoryStore, JournalStore,
  MemoryCheckpointStorage, serializeSave, WarmArchiveStore,
} from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { conservedTotals } from '../tools/benchmark/phase05-common';
import { nodeSha256 } from '../tools/storage/node';
import { createUrbanScenario } from '../tools/benchmark/phase06-scenarios';

function verify(sim: Simulation, totals: ReturnType<typeof conservedTotals>): void {
  assertWorldIntegrity(sim.world);
  expect(conservedTotals(sim.world)).toEqual(totals);
  expect(sim.bus.errors).toEqual([]);
}

/** These scenarios configure initial opportunities only. Production, hiring,
 * travel, procurement and construction all run through the real scheduler.
 */
describe('phase06 complete urban runtime', () => {
  it('links autonomous labor, finite production, paid freight, rents and housing while preserving chunked save/load continuity', () => {
    const direct = createSimulation({ seed: 'phase06-urban-chain-v1', population: 100, workload: 'phase06' });
    const totals = conservedTotals(direct.world), housing = Object.values(direct.world.buildings).filter(b => b.kind === 'home').reduce((n, b) => n + b.capacity, 0);
    let observedJourneys = 0;
    const off = direct.bus.on('world.changed', event => {
      for (const id of event.actorIds ?? []) {
        const actor = direct.world.citizens[id], trip = direct.world.mobility!.journeys[id];
        if (!actor?.alive || trip?.status !== 'in-transit') continue;
        observedJourneys++;
        assert.equal(actor.activity.kind, 'walking', 'Travelling citizens cannot work at their future destination.');
      }
    });
    direct.advance(1440, { interruptible: false }); verify(direct, totals);
    const resumed = Simulation.fromSave(direct.snapshot());
    try {
      direct.advance(2 * 1440, { interruptible: false });
      for (let step = 0; step < 16; step++) resumed.advance(180, { interruptible: false });
      verify(direct, totals); verify(resumed, totals);
      expect(serializeSave(resumed.snapshot())).toBe(serializeSave(direct.snapshot()));
      for (const facility of Object.values(direct.world.industry!.facilities)) expect(facility.totalBatches).toBeGreaterThan(0);
      expect(direct.world.industry!.consumedGoods['standing-grain']).toBeGreaterThan(0);
      expect(direct.world.industry!.consumedGoods.wheat).toBeGreaterThan(0);
      expect(direct.world.industry!.consumedGoods['standing-timber']).toBeGreaterThan(0);
      expect(direct.world.industry!.consumedGoods['raw-timber']).toBeGreaterThan(0);
      expect(Object.values(direct.world.economics!.businesses).reduce((n, b) => n + b.totalProduced, 0)).toBeGreaterThan(0);
      expect(direct.world.mobility!.stats.shipmentsDelivered).toBeGreaterThan(0);
      expect(direct.world.mobility!.stats.journeysArrived).toBeGreaterThan(0);
      expect(observedJourneys).toBeGreaterThan(0);
      const builderId = direct.world.property!.builderId;
      expect(Object.values(direct.world.mobility!.shipments).some(s => s.toId === builderId && s.goodId === 'building-material' && s.status === 'delivered')).toBe(true);
      const built = Object.values(direct.world.property!.projects).filter(p => p.kind === 'housing' && p.status === 'completed');
      expect(built.length).toBeGreaterThan(0);
      for (const p of built) {
        expect(p.laborDone).toBe(p.laborRequired); expect(p.materialConsumed).toBe(p.materialRequired);
        expect(direct.world.property!.plots[p.plotId!]!.buildingId).toBe(p.resultBuildingId);
        expect(direct.world.buildings[p.resultBuildingId!]?.ownerId).toBe(p.investorId);
      }
      expect(Object.values(direct.world.buildings).filter(b => b.kind === 'home').reduce((n, b) => n + b.capacity, 0)).toBeGreaterThan(housing);
      expect(direct.world.property!.stats.rentPaidCents).toBeGreaterThan(0);
      expect(direct.world.transactions.some(t => t.reason.startsWith('Regional goods: '))).toBe(true);
      expect(direct.world.transactions.some(t => t.reason.startsWith('Construction labor and contractor services '))).toBe(true);
    } finally { off(); direct.dispose(); resumed.dispose(); }
  }, 60000);

  it('invests autonomously in a real storage bottleneck and completes the productive building with paid labor and materials', () => {
    const simulation = createUrbanScenario('expansion', { population: 60 });
    const totals = conservedTotals(simulation.world), facilityId = 'industry:forestry';
    const initialCapacity = simulation.world.industry!.facilities[facilityId]!.storageCapacity;
    try {
      simulation.advance(5 * 1440, { interruptible: false }); verify(simulation, totals);
      const completed = Object.values(simulation.world.property!.projects).filter(p => p.kind === 'productive' && p.status === 'completed');
      expect(completed.length).toBeGreaterThan(0);
      const relevant = completed.find(p => p.targetBuildingId === facilityId);
      expect(relevant).toBeDefined(); expect(relevant!.laborDone).toBe(relevant!.laborRequired);
      expect(relevant!.materialConsumed).toBe(relevant!.materialRequired); expect(relevant!.paidCents).toBeGreaterThan(0);
      expect(simulation.world.industry!.facilities[facilityId]!.storageCapacity).toBeGreaterThan(initialCapacity);
      expect(simulation.world.industry!.facilities[facilityId]!.completedExpansions[relevant!.id]).toBe(1);
      expect(simulation.world.industry!.stats.expansions).toBeGreaterThan(0);
    } finally { simulation.dispose(); }
  }, 60000);

  it('recovers real phase06 production, cargo and projects through copied cold/warm dependencies and a durable journal', async () => {
    const original = createSimulation({ seed: 'phase06-urban-tiered-v1', population: 40, workload: 'phase06' });
    original.advance(1440, { interruptible: false });
    const dead = Object.values(original.world.citizens).find(c => c.alive && !original.world.buildings[original.world.property!.builderId]!.employees.includes(c.id))!;
    const death = original.resolver.resolve([{ id: 'urban-test-death', source: 'scenario', priority: 90,
      commands: [{ type: 'citizen.die', citizenId: dead.id, cause: 'Integration fixture: natural death', pendingConsequences: [] }] }]);
    expect(death.rejected).toEqual([]);
    const reference = Simulation.fromSave(original.snapshot()), totals = conservedTotals(original.world);
    const source = new MemoryCheckpointStorage(), destination = new MemoryCheckpointStorage();
    const checkpoints = new CheckpointStore(destination, nodeSha256, { maxSegmentBytes: 4096, cacheBytes: 4096 });
    const journal = new JournalStore(checkpoints, nodeSha256, { checkpointEvery: 3 });
    let restored: Simulation | undefined;
    try {
      await original.useHistoryStore(new ColdHistoryStore(source, nodeSha256, { maxPageBytes: 4096, pageEntries: 8 }));
      await original.useWarmArchiveStore(new WarmArchiveStore(source, nodeSha256, { maxPageBytes: 4096 }));
      expect((await original.archiveHistory({ keepRecent: 0 })).archivedTransactions).toBeGreaterThan(0);
      expect((await original.archiveWarmData({ minBytes: 0 })).archivedBiographies).toBe(1);
      expect(original.world.archives[dead.id]!.biography).toEqual([]);
      expect(serializeSave(await original.snapshotAsync())).toBe(serializeSave(reference.snapshot()));
      await original.initializeJournal(journal, 'urban');
      original.advance(1440, { interruptible: false }); reference.advance(1440, { interruptible: false });
      await original.commitJournal(journal, 'urban', 'urban-day-2');
      restored = await Simulation.fromJournal(journal, 'urban'); expect(restored).toBeDefined();
      original.dispose();
      restored!.advance(1440, { interruptible: false }); reference.advance(1440, { interruptible: false });
      verify(restored!, totals); verify(reference, totals);
      expect(serializeSave(await restored!.snapshotAsync())).toBe(serializeSave(reference.snapshot()));
      expect(restored!.world.citizens[dead.id]!.alive).toBe(false);
      const chunks: Uint8Array[] = [];
      const exported = await restored!.exportSave({ write(chunk) { chunks.push(chunk); } }, { chunkBytes: 1024 });
      expect(exported.bytes).toBeGreaterThan(0);
      expect(Buffer.concat(chunks).toString('utf8')).toBe(serializeSave(reference.snapshot()));
      expect(restored!.memory.inspect().active).toBe(0);
    } finally { original.dispose(); reference.dispose(); restored?.dispose(); }
  }, 60000);
});
