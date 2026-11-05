import { describe, expect, it } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { AuditProfiler08 } from '../tools/audit/phase08-profiler';

describe('Phase08 audit-only bounded performance observation', () => {
  it('preserves the complete real-runtime save and restores every operational hook', () => {
    const plain = createSimulation({ seed: 'audit08-profiler-purity', population: 6, workload: 'phase06' });
    for (let hour = 0; hour < 3; hour++) plain.advance(60, { interruptible: false });
    const expected = serializeSave(plain.snapshot()); plain.dispose();
    const simulation = createSimulation({ seed: 'audit08-profiler-purity', population: 6, workload: 'phase06' });
    const resolve = simulation.resolver.resolve, emit = simulation.bus.emit;
    const profiler = new AuditProfiler08(simulation, { sampleIntervalMs: 0 });
    for (let hour = 0; hour < 3; hour++) { const turn = profiler.beginTurn(); simulation.advance(60, { interruptible: false }); profiler.endTurn(turn); }
    const day = profiler.daySummary(1); expect(day.turns.measuredSamples).toBe(3); expect(day.turns.wallP99Ms).toBeNull();
    expect(day.operationalDelta).not.toBeNull(); expect(profiler.summary().phases['engine.advance']!.calls).toBe(3);
    expect(serializeSave(simulation.snapshot())).toBe(expected);
    profiler.dispose(); profiler.dispose(); expect(simulation.resolver.resolve).toBe(resolve); expect(simulation.bus.emit).toBe(emit);
    expect(simulation.population.profiling.enabled).toBe(false); simulation.dispose();
  });
  it('reports bounded retained samples, exact omissions, independent day windows and errors without swallowing them', () => {
    const profiler = new AuditProfiler08(undefined, { sampleIntervalMs: 0, maxRecentMemorySamples: 3, maxTurnSamples: 2 });
    for (let index = 0; index < 4; index++) { const turn = profiler.beginTurn(); profiler.endTurn(turn); }
    expect(profiler.daySummary(1).turns).toMatchObject({ measuredSamples: 2, omittedSamples: 2, exactForWindow: false });
    expect(profiler.daySummary(2).turns.measuredSamples).toBe(0);
    expect(profiler.drainMemorySamples()).toMatchObject({ samples: expect.any(Array), omittedSamples: 6 });
    expect(profiler.drainMemorySamples().samples).toEqual([]);
    expect(() => profiler.measure('intentional-error', () => { throw Error('test'); })).toThrow('test');
    expect(profiler.summary().phases['intentional-error']!.calls).toBe(1);
    const token = profiler.beginPhase('once'); profiler.endPhase(token); expect(() => profiler.endPhase(token)).toThrow('already completed');
    profiler.dispose(); expect(() => profiler.beginTurn()).toThrow('disposed');
  });
});
