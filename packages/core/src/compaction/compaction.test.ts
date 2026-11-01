import { describe, expect, it } from 'vitest';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { parseSave, serializeSave } from '../persistence';
import { compactSave, expandSaveReceipts, migrateReceiptEncoding } from './save';
import { archivedReceiptIds } from './receipts';

describe('lossless persistence compaction in the real runtime', () => {
  it('migrates the encoding purely and declines encodings that would increase storage', () => {
    const simulation = createSimulation({ seed: 'small-compaction', population: 1 });
    const input = simulation.snapshot(), frozen = structuredClone(input);
    const migrated = migrateReceiptEncoding(input);
    expect(migrated.world.life!.development!.version).toBe(2);
    expect(migrated.world.life!.development!.receiptArchive).toEqual({ version: 1, count: 0, blocks: [] });
    expect(input).toEqual(frozen);
    const compacted = compactSave(input);
    expect(compacted.stats.applied).toBe(false);
    expect(compacted.stats.savedBytes).toBe(0);
    expect(compacted.save).toEqual(input);
    expect(compacted.save).not.toBe(input);
    simulation.dispose();
  });

  it('preserves pending tasks, every receipt and all future consequences through load and duplicate retries', () => {
    const original = createSimulation({ seed: 'compaction-future-equivalence', population: 12 });
    original.advance(2 * 1440, { interruptible: false });
    const at = original.world.time;
    expect(original.development.record({ id: 'pending:player:practice', actorId: 'player', kind: 'practice', targetId: 'study', at, minutes: 17 }).ok).toBe(true);
    const snapshot = original.snapshot(), frozen = structuredClone(snapshot);
    const compacted = compactSave(snapshot);
    expect(snapshot).toEqual(frozen);
    expect(compacted.stats.applied).toBe(true);
    expect(compacted.stats.savedBytes).toBeGreaterThan(0);
    expect(compacted.stats.archivedReceipts).toBeGreaterThan(0);
    expect(compacted.save.scheduler).toEqual(snapshot.scheduler);
    expect(compacted.save.rng).toEqual(snapshot.rng);
    expect(compacted.save.world.life!.development!.pending).toEqual(snapshot.world.life!.development!.pending);
    expect(compacted.save.world.life!.development!.receipts['pending:player:practice']).toBe(true);
    expect(expandSaveReceipts(compacted.save)).toEqual(expandSaveReceipts(snapshot));
    expect(compactSave(compacted.save).save).toEqual(compacted.save);

    const control = Simulation.fromSave(snapshot), restored = Simulation.fromSave(parseSave(serializeSave(compacted.save)));
    const archivedId = [...archivedReceiptIds(restored.world.life!.development!.receiptArchive)][0]!;
    for (const simulation of [control, restored]) {
      // Reusing an already receipted ID cannot replay XP, even when its original evidence was compacted.
      const recorded = simulation.world.life!.development!.stats.evidenceRecorded;
      expect(simulation.development.record({ id: archivedId, actorId: 'player', kind: 'practice', targetId: 'study', at, minutes: 100 }).ok).toBe(true);
      expect(simulation.world.life!.development!.stats.evidenceRecorded).toBe(recorded);
      simulation.advance(0, { interruptible: false });
      expect(simulation.development.skill('player', 'study').xp).toBe(17);
      expect(simulation.development.record({ id: 'future:player:practice', actorId: 'player', kind: 'practice', targetId: 'study', at: simulation.world.time, minutes: 45 }).ok).toBe(true);
      simulation.advance(1440, { interruptible: false });
      expect(simulation.bus.errors).toEqual([]);
    }
    expect(expandSaveReceipts(restored.snapshot())).toEqual(expandSaveReceipts(control.snapshot()));
    const corrupt = structuredClone(compacted.save); corrupt.world.life!.development!.receiptArchive!.count++;
    expect(() => parseSave(JSON.stringify(corrupt))).toThrow(/count/);
    for (const simulation of [original, control, restored]) simulation.dispose();
  });
});
