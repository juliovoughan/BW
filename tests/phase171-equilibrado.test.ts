import { describe, expect, it } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation, EQUILIBRADO, inspectPresetFidelity, Simulation, simulationPreset, type SimulationOptions } from '@blackwater/simulation';

const base = { seed: 'phase171', population: 60 } satisfies SimulationOptions;
const explicit = { workload: 'phase13', spaces: true, households: true, organizations: true, lifeCycle: true, machineWear: true, beliefRevision: true, water: true } as const;
const state = (s: Simulation) => serializeSave(s.snapshot());
function run(s: Simulation, minutes: number, step = minutes) {
  for (let done = 0; done < minutes; done += step) s.advance(Math.min(step, minutes - done));
  return s;
}

describe('17.1 Equilibrado preset', () => {
  it('is an immutable, serializable description with separate fidelity and resource hints', () => {
    expect(Object.isFrozen(EQUILIBRADO) && Object.isFrozen(EQUILIBRADO.fidelity) && Object.isFrozen(EQUILIBRADO.resources)).toBe(true);
    expect(JSON.parse(JSON.stringify(EQUILIBRADO))).toEqual(EQUILIBRADO);
    expect(simulationPreset('equilibrado')).toBe(EQUILIBRADO);
    expect(() => simulationPreset('x' as never)).toThrow(/Unsupported/);
    expect(Object.keys(EQUILIBRADO.fidelity).sort()).toEqual(['features', 'workload']);
  });

  it('creates exactly the 16.9 explicit configuration and replays identically', () => {
    const a = run(createSimulation({ ...base, preset: 'equilibrado' }), 180);
    const b = run(createSimulation({ ...base, ...explicit }), 180);
    const c = run(createSimulation({ ...base, preset: 'equilibrado' }), 180);
    expect(inspectPresetFidelity(a.world)).toEqual({ matches: true, workload: 'phase13', missing: [] });
    expect(state(a)).toBe(state(b));
    expect(state(a)).toBe(state(c));
    expect(a.world.simulationConfig).toEqual(b.world.simulationConfig);
    for (const s of [a, b, c]) s.dispose();
  });

  it('keeps resource hints out of state: memory budget and batching do not change the result', () => {
    const reference = run(createSimulation({ ...base, preset: 'equilibrado' }), 180);
    const small = run(createSimulation({ ...base, preset: 'equilibrado', memoryBudget: { maxBytes: 256 * 1024 * 1024 } }), 180, 60);
    expect(state(small)).toBe(state(reference));
    reference.dispose(); small.dispose();
  });

  it('reloads a preset save with exact parity and does not stamp the preset into the save schema', () => {
    const continuous = run(createSimulation({ ...base, preset: 'equilibrado' }), 240);
    const first = run(createSimulation({ ...base, preset: 'equilibrado' }), 120);
    const save = first.snapshot();
    expect(JSON.stringify(save)).not.toMatch(/equilibrado|preset/i);
    const reloaded = run(Simulation.fromSave(save, { preset: 'equilibrado' }), 120);
    const plain = run(Simulation.fromSave(save), 120);
    expect(state(reloaded)).toBe(state(continuous));
    expect(state(plain)).toBe(state(continuous));
    for (const s of [continuous, first, reloaded, plain]) s.dispose();
  });

  it('leaves default behaviour and legacy saves untouched: restoring never upgrades fidelity', () => {
    const legacy = run(createSimulation(base), 60);
    expect(legacy.world.simulationConfig?.workload).toBe('phase04');
    expect(inspectPresetFidelity(legacy.world).matches).toBe(false);
    const save = legacy.snapshot();
    const withPreset = run(Simulation.fromSave(save, { preset: 'equilibrado' }), 120);
    const without = run(Simulation.fromSave(save), 120);
    expect(withPreset.world.simulationConfig?.workload).toBe('phase04');
    expect(state(withPreset)).toBe(state(without));
    expect(inspectPresetFidelity(withPreset.world).missing).toContain('workload');
    for (const s of [legacy, withPreset, without]) s.dispose();
  });

  const fidelityKeys = ['spaces', 'households', 'organizations', 'lifeCycle', 'machineWear', 'beliefRevision', 'water'] as const;
  it.each(fidelityKeys)('treats an explicitly undefined %s as omitted', key => {
    const reference = run(createSimulation({ ...base, preset: 'equilibrado' }), 60);
    const s = run(createSimulation({ ...base, preset: 'equilibrado', [key]: undefined } as SimulationOptions), 60);
    expect(inspectPresetFidelity(s.world)).toEqual({ matches: true, workload: 'phase13', missing: [] });
    expect(state(s)).toBe(state(reference));
    reference.dispose(); s.dispose();
  });

  it('treats all undefined fidelity options (and workload) as omitted together, keeping defined ones', () => {
    const reference = run(createSimulation({ ...base, preset: 'equilibrado' }), 60);
    const undef = Object.fromEntries(fidelityKeys.map(k => [k, undefined]));
    const s = run(createSimulation({ ...base, preset: 'equilibrado', ...undef, workload: undefined } as SimulationOptions), 60);
    expect(state(s)).toBe(state(reference));
    const noRecovery = createSimulation({ ...base, preset: 'equilibrado', recovery: false, water: undefined });
    expect(noRecovery.world.recovery?.settings.enabled).not.toBe(true);
    const custom = createSimulation({ ...base, preset: 'equilibrado', spaces: {}, water: undefined });
    expect(inspectPresetFidelity(custom.world).matches).toBe(true);
    expect(() => createSimulation({ ...base, preset: 'equilibrado', workload: 'phase06', water: undefined })).toThrow(/fixes workload/);
    for (const x of [reference, s, noRecovery, custom]) x.dispose();
  });

  it('fills omitted memory budget fields from the preset, on create and restore, but not without a preset', () => {
    const partial = { maxBytes: 256 * 1024 * 1024 };
    const a = createSimulation({ ...base, preset: 'equilibrado', memoryBudget: partial });
    expect([a.memory.maxBytes, a.memory.maxConcurrent, a.memory.maxQueued]).toEqual([partial.maxBytes, 1, 32]);
    const u = createSimulation({ ...base, preset: 'equilibrado', memoryBudget: { ...partial, maxQueued: undefined } });
    expect(u.memory.maxQueued).toBe(32);
    const c = createSimulation({ ...base, preset: 'equilibrado', memoryBudget: { ...partial, maxQueued: 5 } });
    expect(c.memory.maxQueued).toBe(5);
    const r = Simulation.fromSave(a.snapshot(), { preset: 'equilibrado', memoryBudget: partial });
    expect([r.memory.maxBytes, r.memory.maxQueued]).toEqual([partial.maxBytes, 32]);
    const none = createSimulation({ ...base, memoryBudget: partial });
    expect(none.memory.maxQueued).toBe(64);
    for (const x of [a, u, c, r, none]) x.dispose();
  });

  it('rejects ambiguous or unknown requests', () => {
    expect(() => createSimulation({ ...base, preset: 'equilibrado', workload: 'phase06' })).toThrow(/fixes workload/);
    expect(() => createSimulation({ ...base, preset: 'x' as never })).toThrow(/Unsupported simulation preset/);
    expect(() => Simulation.fromSave(createSimulation(base).snapshot(), { preset: 'x' as never })).toThrow(/Unsupported simulation preset/);
  });
});
