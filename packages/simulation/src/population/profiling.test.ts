import { describe, expect, it } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation } from '../runtime';
import { chooseBrain, validateBrainDistances } from './brains';

describe('population diagnostics and brain configuration', () => {
  it('measures real decisions by brain without changing state, RNG or scheduler and returns detached inspection', () => {
    const a = createSimulation({ seed: 'profile-equivalence', population: 20, workload: 'phase03' });
    const b = createSimulation({ seed: 'profile-equivalence', population: 20, workload: 'phase03' });
    b.population.profiling.enabled = true;
    for (const simulation of [a, b]) simulation.advance(600, { interruptible: false });
    expect(serializeSave(b.snapshot())).toBe(serializeSave(a.snapshot()));
    const profile = b.population.profiling.snapshot('npc-00001');
    expect(profile.enabled).toBe(true); expect(profile.operations.consequences!.count).toBeGreaterThan(0);
    expect(profile.brains.individual.utility!.count).toBeGreaterThan(0);
    expect(profile.actors['npc-00001']!.updates).toBeGreaterThan(0);
    const before = serializeSave(b.snapshot()); profile.actors['npc-00001']!.updates = -1;
    expect(b.population.profiling.snapshot('npc-00001').actors['npc-00001']!.updates).toBeGreaterThan(0);
    expect(serializeSave(b.snapshot())).toBe(before);
    expect(a.population.profiling.snapshot().operations).toEqual({});
    a.dispose(); b.dispose();
  });
  it('configures human thresholds without changing manual or promoted exceptions', () => {
    const simulation = createSimulation({ seed: 'profile-distances', population: 2, workload: 'phase03' });
    const actor = simulation.world.citizens['npc-00002']!, manual = simulation.world.citizens['npc-00001']!;
    const limits = { individual: 100, batch: 500, hysteresis: 20 };
    validateBrainDistances(limits);
    const player = { ...actor.position, x: actor.position.x + 700 };
    expect(chooseBrain(actor, player, simulation.world.time, limits)).toBe('simple');
    expect(chooseBrain(manual, player, simulation.world.time, limits)).toBe('individual');
    expect(chooseBrain({ ...actor, promotedUntil: simulation.world.time + 1 }, player, simulation.world.time, limits)).toBe('individual');
    expect(() => validateBrainDistances({ individual: 600, batch: 500, hysteresis: 20 })).toThrow();
    simulation.dispose();
  });
});
