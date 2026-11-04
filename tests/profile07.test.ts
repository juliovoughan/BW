import { describe, expect, it } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { EngineProfiler07, summarizeCpuProfile07 } from '../tools/benchmark/phase07-profile-common';

describe('Phase07 operational performance instrumentation', () => {
  it('leaves the complete confirmed world, RNG and scheduler identical and restores hooks', () => {
    const plain = createSimulation({ seed: 'profile-neutral-v1', population: 8, workload: 'phase06' });
    plain.advance(90, { interruptible: false }); const expected = serializeSave(plain.snapshot()); plain.dispose();
    const observed = createSimulation({ seed: 'profile-neutral-v1', population: 8, workload: 'phase06' });
    const resolve = observed.resolver.resolve, emit = observed.bus.emit, profiler = new EngineProfiler07(observed);
    profiler.measureAdvance(90); const report = profiler.readSummary();
    expect(serializeSave(observed.snapshot())).toBe(expected);
    expect(report.phases['engine.advance']!.calls).toBe(1);
    expect(report.scheduler.executed).toBeGreaterThan(0);
    expect(Object.keys(report.resolver).length).toBeGreaterThan(0);
    expect(report.events['world.changed']).toBeGreaterThan(0);
    expect(report.population.enabled).toBe(true);
    expect(report.population.actors).toEqual({});
    profiler.detach(); profiler.detach();
    expect(observed.resolver.resolve).toBe(resolve); expect(observed.bus.emit).toBe(emit); expect(observed.population.profiling.enabled).toBe(false);
    observed.dispose();
  });
  it('counts resolver work from thrown stages without swallowing the error', () => {
    const simulation = createSimulation({ seed: 'profile-exception-v1', population: 2 });
    const profiler = new EngineProfiler07(simulation);
    expect(() => profiler.measure('intentional-failure', () => { throw new Error('test exception'); })).toThrow('test exception');
    expect(profiler.readSummary().phases['intentional-failure']!.calls).toBe(1);
    profiler.detach(); simulation.dispose();
  });
  it('labels statistical sampled self-time separately from exact process CPU', () => {
    const report = summarizeCpuProfile07({ startTime: 0, endTime: 3000, nodes: [
      { id: 1, callFrame: { functionName: 'resolve', url: 'file:///repo/packages/core/src/resolver.ts', lineNumber: 10, columnNumber: 0 } },
      { id: 2, callFrame: { functionName: '(garbage collector)', url: '', lineNumber: -1, columnNumber: -1 } },
    ], samples: [1, 1, 2], timeDeltas: [1000, 1000, 1000] });
    expect(report.categories.resolver).toBe(2); expect(report.categories['runtime.gc']).toBe(1); expect(report.sampleCount).toBe(3);
  });
});
