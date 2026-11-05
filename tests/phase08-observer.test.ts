import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { Phase08Observer } from '../tools/audit/phase08-observer';

const digest = (sim: Simulation) => createHash('sha256').update(serializeSave(sim.snapshot())).digest('hex');
const make = (population = 12) => createSimulation({ seed: 'phase08-observer-purity-v1', population, workload: 'phase06' });
function hours(sim: Simulation, observer: Phase08Observer, count: number) {
  const result = [];
  for (let i = 0; i < count; i++) { sim.advance(60, { interruptible: false }); result.push(observer.sampleHour()); }
  return result;
}

describe('Phase08 non-semantic read-only audit observer', () => {
  it('observes actual hourly needs and consumption while preserving the complete canonical future', () => {
    const control = make(); let expected: string;
    try { for (let i = 0; i < 48; i++) control.advance(60, { interruptible: false }); expected = digest(control); }
    finally { control.dispose(); }
    const sim = make(), initial = digest(sim), observer = new Phase08Observer(sim);
    try {
      const start = observer.sampleHour();
      expect(digest(sim)).toBe(initial);
      expect(start.interval.consumedFoodUnits).toBe(0);
      const rows = hours(sim, observer, 48), last = rows.at(-1)!;
      expect(digest(sim)).toBe(expected!);
      expect(sim.bus.errors).toEqual([]);
      expect(last.cumulative.attributedRoutineConsumeNotifications).toBeGreaterThan(0);
      expect(last.cumulative.consumedFoodUnitsSinceAttachment).toBeGreaterThan(0);
      expect(rows.reduce((n, row) => n + row.interval.consumedFoodUnits, 0)).toBe(last.cumulative.consumedFoodUnitsSinceAttachment);
      expect(last.needs.storedHunger.count).toBe(last.residents);
      expect(last.sampled.every(row => !row.present || row.routineDecisionReason === null)).toBe(true);
    } finally { observer.dispose(); sim.dispose(); }
  });

  it('keeps the same telemetry through canonical save/load and a persisted observer state at an hourly boundary', () => {
    let sim = make(); let observer = new Phase08Observer(sim);
    observer.sampleHour(); hours(sim, observer, 24);
    const source = sim.snapshot(), state = observer.snapshot();
    const expected = hours(sim, observer, 24), expectedCanonical = digest(sim), expectedObserver = observer.snapshot();
    observer.dispose(); sim.dispose();
    sim = Simulation.fromSave(source); observer = new Phase08Observer(sim, { state });
    try {
      expect(hours(sim, observer, 24)).toEqual(expected);
      expect(digest(sim)).toBe(expectedCanonical);
      expect(observer.snapshot()).toEqual(expectedObserver);
      expect(sim.bus.errors).toEqual([]);
    } finally { observer.dispose(); sim.dispose(); }
  });

  it('selects deterministic initial longitudinal strata without drawing RNG and returns detached sample data', () => {
    const sim = make(80), before = digest(sim), observer = new Phase08Observer(sim);
    try {
      const state = observer.snapshot(), row = observer.sampleHour();
      expect(state.sampleIds).toHaveLength(40);
      expect(new Set(state.sampleIds).size).toBe(40);
      for (const region of Object.keys(sim.world.regions)) {
        const eligible = Object.values(sim.world.citizens).filter(c => c.position.regionId === region);
        if (eligible.length) expect(state.sampleIds.some(id => sim.world.citizens[id]!.position.regionId === region)).toBe(true);
      }
      const selected = row.sampled.find(value => value.present);
      if (selected?.present) { selected.needs.hunger = -100; selected.activity.kind = 'idle'; if (selected.activity.destination) selected.activity.destination.x = -9999; }
      state.sampleIds.length = 0;
      expect(observer.snapshot().sampleIds).toHaveLength(40);
      expect(digest(sim)).toBe(before);
    } finally { observer.dispose(); sim.dispose(); }
  });

  it('refuses telemetry from a different checkpoint epoch without mutating the engine', () => {
    const sim = make(), observer = new Phase08Observer(sim), before = digest(sim), state = observer.snapshot();
    observer.dispose(); state.at++;
    try { expect(() => new Phase08Observer(sim, { state })).toThrow(/checkpoint time/); expect(digest(sim)).toBe(before); }
    finally { sim.dispose(); }
  });
});
