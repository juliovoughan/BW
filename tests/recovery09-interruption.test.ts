import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { createRecoveryScenario } from '../tools/benchmark/phase09-scenarios';
import { assertConserved } from '../tools/benchmark/phase05-common';

const hash = (save: SaveSnapshot): string => createHash('sha256').update(serializeSave(save)).digest('hex');

/** A legitimate high-priority interruption stops the real scheduler mid-round.
 * The completed signal task leaves no custom handler to restore. */
function interruptedRecovery() {
  const fixture = createRecoveryScenario({ scenario: 'no-vacancy' });
  const simulation = fixture.simulation;
  simulation.advance(20, { interruptible: false });
  const recovery = simulation.scheduler.pending.find(task => task.kind === 'recovery.cohort');
  expect(recovery).toBeDefined();
  expect(recovery!.dueAt).toBeGreaterThan(simulation.world.time);
  simulation.scheduler.register('test.recovery-interruption', () => {
    simulation.bus.emit('simulation.interrupt', { at: simulation.world.time, reason: 'Controlled important event before recovery confirmation' });
  });
  simulation.scheduler.schedule({ id: 'recovery09-important-event', kind: 'test.recovery-interruption',
    dueAt: recovery!.dueAt, priority: 100, payload: null, maxInterval: Number.MAX_SAFE_INTEGER });
  const advance = simulation.advance(recovery!.dueAt - simulation.world.time);
  expect(advance.interrupted).toBe(true);
  expect(advance.reason).toBe('Controlled important event before recovery confirmation');
  expect(simulation.scheduler.getTask(recovery!.id)?.dueAt).toBe(simulation.world.time);
  expect(simulation.scheduler.pending.some(task => task.kind === 'test.recovery-interruption')).toBe(false);
  assertWorldIntegrity(simulation.world); assertConserved(simulation.world, fixture.initialTotals);
  expect(simulation.bus.errors).toEqual([]);
  return { ...fixture, recoveryId: recovery!.id };
}

describe('Phase09 recovery continuity at a real interrupted scheduler boundary', () => {
  it('preserves a saved recovery task already due at the current logical instant', () => {
    const fixture = interruptedRecovery(), simulation = fixture.simulation;
    let restored: Simulation | undefined;
    try {
      const saved = simulation.snapshot(), original = serializeSave(saved);
      restored = Simulation.fromSave(saved);
      const before = simulation.scheduler.getTask(fixture.recoveryId), after = restored.scheduler.getTask(fixture.recoveryId);
      console.log(JSON.stringify({ diagnostic: 'RECOVERY_PENDING_AT_INTERRUPTED_NOW', logicalAt: simulation.world.time,
        originalTask: before, restoredTask: after, originalHash: hash(saved), restoredHash: hash(restored.snapshot()) }));
      expect(serializeSave(saved)).toBe(original);
      expect(after).toEqual(before);
      expect(serializeSave(restored.snapshot())).toBe(original);
    } finally { restored?.dispose(); simulation.dispose(); }
  });

  it('produces the same complete future after loading that interrupted boundary', () => {
    const fixture = interruptedRecovery(), simulation = fixture.simulation;
    let restored: Simulation | undefined;
    try {
      restored = Simulation.fromSave(simulation.snapshot());
      simulation.advance(120, { interruptible: false });
      restored.advance(120, { interruptible: false });
      assertWorldIntegrity(simulation.world); assertWorldIntegrity(restored.world);
      assertConserved(simulation.world, fixture.initialTotals); assertConserved(restored.world, fixture.initialTotals);
      expect(simulation.bus.errors).toEqual([]); expect(restored.bus.errors).toEqual([]);
      const directHash = hash(simulation.snapshot()), restoredHash = hash(restored.snapshot());
      console.log(JSON.stringify({ diagnostic: 'RECOVERY_INTERRUPTED_FUTURE', logicalAt: simulation.world.time,
        directHash, restoredHash, directRecovery: simulation.recovery.actor(fixture.focalId),
        restoredRecovery: restored.recovery.actor(fixture.focalId) }));
      expect(restoredHash).toBe(directHash);
    } finally { restored?.dispose(); simulation.dispose(); }
  });
});
