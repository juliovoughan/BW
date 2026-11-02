import { describe, expect, it } from 'vitest';
import { CheckpointStore, MemoryCheckpointStorage, serializeSave, type CheckpointStorage, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { ColdHistoryStore, applyColdArchivePlan, assertColdHistoryIntegrity, logicalTransactionCount, type ColdArchivePlan } from '../packages/core/src/storage/cold-history';
import { nodeSha256 } from '../tools/storage/node';

const view = (s: Simulation): SaveSnapshot => ({ formatVersion: 1, world: s.world, rng: s.rng.snapshot(), scheduler: s.scheduler.snapshot() });
function populated(seed = 'cold-ledger-continuity') {
  const s = createSimulation({ population: 20, seed, workload: 'phase05' });
  s.advance(1440, { interruptible: false }); return s;
}

describe('operational cold history with complete reconstructible financial ledger', () => {
  it('actually releases NPC ledger records from the live world, preserves order, and leaves all future rules identical', async () => {
    const s = populated(), original = s.snapshot(), control = Simulation.fromSave(original);
    const store = new ColdHistoryStore(new MemoryCheckpointStorage(), nodeSha256, { maxPageBytes: 2048, pageEntries: 4, cacheBytes: 4096 });
    await s.useHistoryStore(store);
    const revision = s.world.revision, nextId = s.world.nextId, rng = s.rng.snapshot(), scheduler = s.scheduler.snapshot(); let events = 0;
    const unsubscribe = s.bus.on('world.changed', () => { events++; });
    const result = await s.archiveHistory({ keepRecent: 3 }); unsubscribe();
    expect(result.archivedTransactions).toBeGreaterThan(0);
    expect(s.world.transactions.length).toBeLessThan(original.world.transactions.length);
    expect(logicalTransactionCount(s.world)).toBe(original.world.transactions.length);
    expect(s.world.revision).toBe(revision); expect(s.world.nextId).toBe(nextId); expect(s.rng.snapshot()).toEqual(rng); expect(s.scheduler.snapshot()).toEqual(scheduler); expect(events).toBe(0);
    expect(s.world.transactions.filter(t => t.from === s.world.player.accountId || t.to === s.world.player.accountId)).toEqual(original.world.transactions.filter(t => t.from === original.world.player.accountId || t.to === original.world.player.accountId));
    expect(() => s.snapshot()).toThrow(/cold|history|snapshotAsync/i);
    expect(serializeSave(await s.snapshotAsync())).toBe(serializeSave(original));
    const read = await store.page(s.world, { offset: 2, limit: 7 }); expect(read.transactions).toEqual(original.world.transactions.slice(2, 9)); expect(read.total).toBe(original.world.transactions.length);
    read.transactions[0]!.reason = 'External inspector mutation'; expect((await store.page(s.world, { offset: 2, limit: 7 })).transactions).toEqual(original.world.transactions.slice(2, 9)); expect(store.cacheBytes).toBeLessThanOrEqual(4096);
    store.clearCache();
    const concurrent = await Promise.all(Array.from({ length: 24 }, () => store.page(s.world, { offset: 2, limit: 7 })));
    for (const page of concurrent) expect(page.transactions).toEqual(original.world.transactions.slice(2, 9));
    expect(store.cacheBytes).toBeLessThanOrEqual(4096); store.clearCache(); expect(store.cacheBytes).toBe(0);
    s.advance(1440, { interruptible: false }); control.advance(1440, { interruptible: false });
    await s.archiveHistory({ keepRecent: 1 });
    expect(serializeSave(await s.snapshotAsync())).toBe(serializeSave(control.snapshot()));
    expect(s.bus.errors).toEqual([]); s.dispose(); control.dispose();
  });

  it('carries cold dependencies into a different checkpoint adapter and restores the real runtime with a bound store', async () => {
    const s = populated('cold-transfer-checkpoint'), full = s.snapshot(), control = Simulation.fromSave(full), originalStorage = new MemoryCheckpointStorage();
    await s.useHistoryStore(new ColdHistoryStore(originalStorage, nodeSha256, { pageEntries: 3 })); await s.archiveHistory({ keepRecent: 2 });
    expect(() => Simulation.fromSave(view(s))).toThrow(/cold|history|storage|adapter/i);
    const checkpointStorage = new MemoryCheckpointStorage(), checkpoints = new CheckpointStore(checkpointStorage, nodeSha256, { maxSegmentBytes: 4096 });
    await s.checkpoint(checkpoints, 'cold');
    const resumed = (await Simulation.fromCheckpoint(checkpoints, 'cold'))!; expect(resumed.history).toBeDefined();
    expect(serializeSave(await resumed.snapshotAsync())).toBe(serializeSave(full));
    resumed.advance(600, { interruptible: false }); control.advance(600, { interruptible: false });
    expect(serializeSave(await resumed.snapshotAsync())).toBe(serializeSave(control.snapshot())); expect(resumed.bus.errors).toEqual([]);
    s.dispose(); resumed.dispose(); control.dispose();
  });

  it('persists custom read budgets so a valid large cold page can be restored automatically', async () => {
    const s = populated('cold-large-page-budget'), ids = Object.keys(s.world.citizens), from = s.world.citizens[ids[0]!]!.accountId, to = s.world.citizens[ids[1]!]!.accountId;
    const transfer = s.resolver.resolve([{ id: 'accounting-large-attachment', source: 'verification', priority: 1, commands: [{ type: 'money.transfer', from, to, amountCents: 1, reason: 'Long retained accounting evidence '.repeat(10000) }] }]); expect(transfer.rejected).toEqual([]);
    const original = s.snapshot(), memory = new MemoryCheckpointStorage(), history = new ColdHistoryStore(memory, nodeSha256, { maxPageBytes: 524288 });
    await s.useHistoryStore(history); await s.archiveHistory({ keepRecent: 0 }); expect(s.world.coldHistory!.segments.some(ref => ref.bytes > 262144)).toBe(true);
    const checkpoints = new CheckpointStore(memory, nodeSha256); await s.checkpoint(checkpoints, 'large');
    const restored = (await Simulation.fromCheckpoint(checkpoints, 'large'))!;
    expect(restored.history!.store.maxPageBytes).toBe(524288); expect(serializeSave(await restored.snapshotAsync())).toBe(serializeSave(original)); s.dispose(); restored.dispose();
  });

  it('preserves an active player wage challenge across eviction and its later purchase/completion', async () => {
    const s = createSimulation({ population: 20, seed: 'cold-player-challenge', workload: 'phase05', creation: { mode: 'challenge', challengeId: 'first-paycheck' } });
    const job = s.world.life!.jobs.player!, object = s.world.life!.objects[`object:${job.workplaceId}:workstation`]!;
    const move = s.resolver.resolve([{ id: 'approach-real-work', source: 'verification', priority: 1, commands: [{ type: 'entity.move', actorId: 'player', to: { ...object.position }, reason: 'Approach actual assigned workstation' }] }]); expect(move.rejected).toEqual([]);
    s.advance(60, { interruptible: false }); const work = s.objects.use('player', object.id, 'work'); expect(work.ok, work.reason).toBe(true); s.advance(work.durationMinutes!, { interruptible: false });
    expect(s.world.transactions.some(t => t.to === s.world.player.accountId && t.reason.startsWith('Wage:'))).toBe(true);
    expect(s.challenges.status().completed).toBe(false);
    const control = Simulation.fromSave(s.snapshot()); await s.useHistoryStore(new ColdHistoryStore(new MemoryCheckpointStorage(), nodeSha256)); await s.archiveHistory({ keepRecent: 0 });
    for (const sim of [s, control]) { const market = sim.world.buildings[job.workplaceId]!; expect(sim.economy.buy('player', market.id, 'bread', 1).ok).toBe(true); sim.advance(60, { interruptible: false }); }
    expect(s.challenges.status().completed).toBe(true); expect(s.challenges.status()).toEqual(control.challenges.status());
    expect(serializeSave(await s.snapshotAsync())).toBe(serializeSave(control.snapshot())); s.dispose(); control.dispose();
  });

  it('retains every hot record when writing or verifying a cold page fails and never applies a stale or forged plan', async () => {
    const s = populated('cold-failure'), before = serializeSave(s.snapshot()), memory = new MemoryCheckpointStorage();
    const failed: CheckpointStorage = { active: (...a) => memory.active(...a), commit: (...a) => memory.commit(...a), read: (...a) => memory.read(...a), async put() { throw Error('simulated cold write interruption'); } };
    await s.useHistoryStore(new ColdHistoryStore(failed, nodeSha256)); await expect(s.archiveHistory({ keepRecent: 0 })).rejects.toThrow('interruption'); expect(serializeSave(s.snapshot())).toBe(before);
    const vanished: CheckpointStorage = { ...failed, async put() { return true; }, async read() { return undefined; } };
    const vanishedStore = new ColdHistoryStore(vanished, nodeSha256); await expect(vanishedStore.prepare(s.world, { keepRecent: 0 })).rejects.toThrow(/recoverable/); expect(serializeSave(s.snapshot())).toBe(before);
    const valid = new ColdHistoryStore(memory, nodeSha256), plan = await valid.prepare(s.world, { keepRecent: 0 });
    expect(() => applyColdArchivePlan(s.world, { ...plan } as ColdArchivePlan)).toThrow(/not prepared/);
    s.advance(1, { interruptible: false }); const advanced = serializeSave(s.snapshot());
    expect(() => s.resolver.archiveHistory(plan)).toThrow(/stale/); expect(serializeSave(s.snapshot())).toBe(advanced); s.dispose();
  });

  it('refuses missing/corrupt external history before checkpoint activation into a runtime and checks identifier high watermarks', async () => {
    const s = populated('cold-corruption'), memory = new MemoryCheckpointStorage(), history = new ColdHistoryStore(memory, nodeSha256);
    await s.useHistoryStore(history); await s.archiveHistory({ keepRecent: 1 }); const before = JSON.stringify(view(s)), ref = s.world.coldHistory!.segments[0]!;
    const checkpoints = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 4096 }); await s.checkpoint(checkpoints, 'cold');
    const corrupt: CheckpointStorage = { active: (...a) => memory.active(...a), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a), async read(key, max) { const bytes = await memory.read(key, max); if (key === `blobs/${ref.hash}` && bytes) bytes[0] = bytes[0]! ^ 1; return bytes; } };
    await expect(Simulation.fromCheckpoint(new CheckpointStore(corrupt, nodeSha256, { maxSegmentBytes: 4096 }), 'cold')).rejects.toThrow(/corrupt|Cold|cold/);
    await expect(s.useHistoryStore(new ColdHistoryStore(new MemoryCheckpointStorage(), nodeSha256))).rejects.toThrow(/Missing|corrupt/);
    expect(JSON.stringify(view(s))).toBe(before); expect(await s.snapshotAsync()).toBeDefined();
    const tampered = structuredClone(s.world); tampered.nextId = tampered.coldHistory!.nextIdFloor - 1; expect(() => assertColdHistoryIntegrity(tampered)).toThrow(/high-water/);
    const invalidOrdinals = structuredClone(s.world); if (invalidOrdinals.coldHistory!.retainedOrdinals.length) invalidOrdinals.coldHistory!.retainedOrdinals[0] = invalidOrdinals.coldHistory!.logicalCountAtArchive;
    expect(() => assertColdHistoryIntegrity(invalidOrdinals)).toThrow(/ordinal/); s.dispose();
  });
});
