import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, CheckpointStore, JournalStore, MemoryCheckpointStorage, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';
import { assertConserved } from '../tools/benchmark/phase05-common';
import { createRecoveryScenario, observeRecoveryCitizen } from '../tools/benchmark/phase09-scenarios';

const journal = (storage: MemoryCheckpointStorage) => new JournalStore(
  new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 4096, segmentEntries: 8, cacheBytes: 0 }),
  nodeSha256, { checkpointEvery: 2, receiptEntries: 2 },
);

describe('Phase09 confirmed recovery across the existing journal and checkpoints', () => {
  it('replays actual failed meals, persisted plans, real employment and paid food without losing or duplicating recovery state', async () => {
    const fixture = createRecoveryScenario(), direct = fixture.simulation, storage = new MemoryCheckpointStorage(), store = journal(storage);
    const observations = observeRecoveryCitizen(direct, fixture.focalId);
    let resumed: Simulation | undefined;
    try {
      const market = direct.world.buildings[fixture.marketId]!;
      // Genuine resignations free existing productive capacity. No money,
      // food, job slot, contract, time or action outcome is fabricated.
      for (const id of [...market.employees]) expect(direct.employment.quit(id).ok).toBe(true);
      await direct.initializeJournal(store, 'arp');
      direct.advance(20, { interruptible: false });
      const failed = direct.snapshot(), failedJson = serializeSave(failed);
      expect(failed.world.recovery!.actors[fixture.focalId]!.failures.some(item => item.reason === 'INSUFFICIENT_FUNDS')).toBe(true);
      expect(failed.scheduler.tasks.some(task => task.kind === 'recovery.cohort')).toBe(true);
      const first = await direct.commitJournal(store, 'arp', 'actual-denied-meal');
      expect(first.sequence).toBe(1); expect(first.checkpointed).toBe(false);
      expect((await store.inspect('arp'))!.replayRecords).toBe(1);
      resumed = await Simulation.fromJournal(journal(storage), 'arp');
      expect(resumed).toBeDefined(); expect(serializeSave(resumed!.snapshot())).toBe(failedJson);

      // The very next scheduled task prepares recovery and signs a real
      // known local contract before the independent industry hiring review.
      direct.advance(1, { interruptible: false }); resumed!.advance(1, { interruptible: false });
      expect(direct.world.recovery!.actors[fixture.focalId]!.objective!.action).toBe('eat');
      expect(direct.world.recovery!.actors[fixture.focalId]!.subgoals.some(goal => goal.purpose === 'food')).toBe(true);
      expect(direct.world.life!.jobs[fixture.focalId]!.workplaceId).toBe(fixture.marketId);
      expect(serializeSave(resumed!.snapshot())).toBe(serializeSave(direct.snapshot()));
      const second = await direct.commitJournal(store, 'arp', 'actual-plan-and-contract');
      expect(second.checkpointed).toBe(true); expect((await store.inspect('arp'))!.replayRecords).toBe(0);

      direct.advance(99, { interruptible: false });
      for (const minutes of [3, 7, 89]) resumed!.advance(minutes, { interruptible: false });
      const actor = direct.world.citizens[fixture.focalId]!;
      expect(direct.world.transactions.some(transaction => transaction.from === market.accountId && transaction.to === actor.accountId && transaction.reason.startsWith('Wage:'))).toBe(true);
      expect(observations.read().successfulMeals).toBeGreaterThan(0);
      expect(actor.needs.hunger).toBeLessThan(95);
      expect(serializeSave(resumed!.snapshot())).toBe(serializeSave(direct.snapshot()));
      resumed!.dispose(); resumed = undefined;

      await direct.commitJournal(store, 'arp', 'actual-wage-and-consumption');
      expect((await store.inspect('arp'))!.replayRecords).toBe(1);
      const beforeRetry = await store.inspect('arp');
      const retried = await store.append('arp', 'actual-denied-meal', failed);
      expect(retried.duplicate).toBe(true); expect(retried.sequence).toBe(1);
      expect(await store.inspect('arp')).toEqual(beforeRetry);
      resumed = await Simulation.fromJournal(journal(storage), 'arp');
      expect(serializeSave(resumed!.snapshot())).toBe(serializeSave(direct.snapshot()));
      direct.advance(240, { interruptible: false });
      resumed!.advance(120, { interruptible: false }); resumed!.advance(120, { interruptible: false });
      expect(serializeSave(resumed!.snapshot())).toBe(serializeSave(direct.snapshot()));
      expect(serializeSave(failed)).toBe(failedJson);
      for (const simulation of [direct, resumed!]) {
        assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world); expect(simulation.bus.errors).toEqual([]);
      }
    } finally { observations.dispose(); direct.dispose(); resumed?.dispose(); }
  });

  it('keeps old journal saves unchanged until an explicit pure recovery upgrade is committed', async () => {
    const legacy = Simulation.create({ seed: 'phase09-legacy-journal-upgrade', population: 8, workload: 'phase06' });
    const storage = new MemoryCheckpointStorage(), store = journal(storage);
    let upgraded: Simulation | undefined, restored: Simulation | undefined;
    try {
      const original = legacy.snapshot(), originalJson = serializeSave(original);
      await legacy.initializeJournal(store, 'legacy'); const originalHead = await store.inspect('legacy');
      upgraded = await Simulation.fromJournal(journal(storage), 'legacy', { recovery: true });
      expect(upgraded!.world.recovery?.version).toBe(1); expect(upgraded!.world.recovery?.settings.enabled).toBe(true);
      expect(upgraded!.world.time).toBe(legacy.world.time); expect(upgraded!.world.revision).toBe(legacy.world.revision);
      expect(serializeSave(original)).toBe(originalJson); expect(legacy.world.recovery).toBeUndefined();
      expect(await store.inspect('legacy')).toEqual(originalHead);
      expect(serializeSave((await store.load('legacy'))!)).toBe(originalJson);
      await upgraded!.commitJournal(store, 'legacy', 'explicit-recovery-component-upgrade');
      restored = await Simulation.fromJournal(journal(storage), 'legacy');
      expect(serializeSave(restored!.snapshot())).toBe(serializeSave(upgraded!.snapshot()));
      expect(restored!.world.recovery!.actors).toEqual({});
      expect(serializeSave(original)).toBe(originalJson);
    } finally { legacy.dispose(); upgraded?.dispose(); restored?.dispose(); }
  });

  it('rejects unknown recovery schema versions without mutating caller input or the confirmed journal head', async () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), simulation = fixture.simulation;
    const storage = new MemoryCheckpointStorage(), store = journal(storage);
    try {
      simulation.advance(21, { interruptible: false }); await simulation.initializeJournal(store, 'valid');
      const malformed = simulation.snapshot(); Object.assign(malformed.world.recovery!, { version: 2 });
      const before = JSON.stringify(malformed), head = await store.inspect('valid');
      expect(() => Simulation.fromSave(malformed)).toThrow('Unsupported recovery version');
      await expect(store.append('valid', 'malformed-version', malformed)).rejects.toThrow('Unsupported recovery version');
      expect(JSON.stringify(malformed)).toBe(before); expect(await store.inspect('valid')).toEqual(head);
      expect(serializeSave((await store.load('valid'))!)).toBe(serializeSave(simulation.snapshot()));
    } finally { simulation.dispose(); }
  });
});
