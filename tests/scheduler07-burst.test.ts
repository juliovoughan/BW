import { describe, expect, it } from 'vitest';
import { SchedulerLoopError } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';

describe('phase07 runtime scheduler finite bursts and actual recurrence guards', () => {
  it('executes a finite burst of twelve thousand distinct tasks without classifying it as an infinite loop', () => {
    const simulation = createSimulation({ seed: 'phase07-finite-queue-burst', population: 1, workload: 'phase06' });
    const dueAt = simulation.world.time + 1, total = 12_000;
    const executed = new Set<string>();
    simulation.scheduler.register('integration07.finite-burst', task => { executed.add(task.id); });
    for (let index = 0; index < total; index++) simulation.scheduler.schedule({
      id: `integration07:finite-burst:${index}`, kind: 'integration07.finite-burst', dueAt, priority: 1000,
    });
    const initialPending = simulation.scheduler.pendingCount;
    try {
      let failure: unknown;
      try { simulation.advance(1, { interruptible: false }); } catch (error) { failure = error; }
      const evidence = JSON.stringify({ scheduledUniqueTasks: total, executedUniqueTasks: executed.size, initialPending,
        finalPending: simulation.scheduler.pendingCount, at: simulation.world.time,
        failure: failure instanceof Error ? { name: failure.name, message: failure.message } : null });
      expect(failure, evidence).toBeUndefined();
      expect(executed.size).toBe(total);
      expect(simulation.world.time).toBe(dueAt);
      expect(simulation.scheduler.hasTask('integration07:finite-burst:0')).toBe(false);
      expect(simulation.scheduler.hasTask(`integration07:finite-burst:${total - 1}`)).toBe(false);
    } finally { simulation.dispose(); }
  });

  it('still bounds a real task that perpetually reschedules itself at the same instant', () => {
    const simulation = createSimulation({ seed: 'phase07-infinite-queue-loop', population: 1, workload: 'phase06' });
    const id = 'integration07:actual-loop';
    let calls = 0;
    simulation.scheduler.register('integration07.actual-loop', () => {
      calls++;
      return { nextAt: simulation.scheduler.now };
    });
    simulation.scheduler.schedule({ id, kind: 'integration07.actual-loop', dueAt: simulation.world.time + 1, priority: 1000 });
    simulation.scheduler.register('integration07.future', () => undefined);
    for (let index = 0; index < 6000; index++) simulation.scheduler.schedule({ id: `future:${index}`, kind: 'integration07.future', dueAt: simulation.world.time + 100 });
    try {
      expect(() => simulation.advance(1, { interruptible: false })).toThrow(SchedulerLoopError);
      expect(calls).toBeGreaterThan(0); expect(calls).toBeLessThan(1_000_000);
      expect(simulation.scheduler.getTask(id)?.dueAt).toBe(simulation.world.time);
      expect(simulation.scheduler.cancel(id)).toBe(true);
      expect(() => simulation.advance(0, { interruptible: false })).not.toThrow();
      expect(simulation.scheduler.hasTask('future:5999')).toBe(true);
    } finally { simulation.dispose(); }
  });

  it('honors a caller-specified strict guard and keeps unexecuted tasks recoverable', () => {
    const simulation = createSimulation({ seed: 'phase07-explicit-burst-budget', population: 1, workload: 'phase06' });
    simulation.advance(0, { interruptible: false });
    let completed = 0;
    simulation.scheduler.register('integration07.strict', () => { completed++; });
    for (let index = 0; index < 8; index++) simulation.scheduler.schedule({ id: `strict:${index}`, kind: 'integration07.strict', dueAt: simulation.world.time + 1, priority: 1000 });
    try {
      expect(() => simulation.advance(1, { interruptible: false, maxSameTimeTasks: 3 })).toThrow(SchedulerLoopError);
      expect(completed).toBe(3);
      expect(simulation.scheduler.hasTask('strict:7')).toBe(true);
      simulation.advance(0, { interruptible: false });
      expect(completed).toBe(8);
    } finally { simulation.dispose(); }
  });
});
