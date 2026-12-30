import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSave, serializeSave } from '@blackwater/core';
import { BRAIN_DISTANCE, chooseBrain, createSimulation, EQUILIBRADO, inspectPresetFidelity, LEVE, LEVE_BRAIN_DISTANCES, Simulation, simulationPreset, validateBrainDistances, type SimulationOptions } from '@blackwater/simulation';

const base = { seed: 'phase172', population: 60 } satisfies SimulationOptions;
const state = (s: Simulation) => serializeSave(s.snapshot());
function run(s: Simulation, minutes: number) { s.advance(minutes); return s; }

describe('17.2 Leve preset', () => {
  it('is an immutable preset with valid distances and the same essential rules as Equilibrado', () => {
    expect(Object.isFrozen(LEVE) && Object.isFrozen(LEVE.fidelity) && Object.isFrozen(LEVE_BRAIN_DISTANCES)).toBe(true);
    expect(simulationPreset('leve')).toBe(LEVE);
    expect(LEVE_BRAIN_DISTANCES).toEqual({ individual: 350, batch: 1300, hysteresis: 80 });
    expect(BRAIN_DISTANCE).toEqual({ individual: 600, batch: 2000, hysteresis: 80 });
    expect(() => validateBrainDistances({ ...LEVE_BRAIN_DISTANCES })).not.toThrow();
    expect(LEVE.fidelity.workload).toBe(EQUILIBRADO.fidelity.workload);
    expect(LEVE.fidelity.features).toEqual(EQUILIBRADO.fidelity.features);
    expect(LEVE.resources).toEqual(EQUILIBRADO.resources);
    expect(EQUILIBRADO.fidelity).not.toHaveProperty('brainDistances');
  });

  it('creates phase13 with water/economy/care state on and persists the distances through the existing schema', () => {
    const leve = createSimulation({ ...base, preset: 'leve' });
    const eq = createSimulation({ ...base, preset: 'equilibrado' });
    expect(leve.world.simulationConfig).toEqual({ ...eq.world.simulationConfig, brainDistances: LEVE_BRAIN_DISTANCES });
    expect(leve.world.industry?.water && leve.world.economics && leve.world.lifeCycle && leve.world.households).toBeTruthy();
    expect(inspectPresetFidelity(leve.world, LEVE)).toMatchObject({ matches: true, missing: [], brainDistances: { source: 'save', persisted: LEVE_BRAIN_DISTANCES } });
    // Same preset checked against an Equilibrado world: not a Leve match, and the persisted values are reported as they are.
    expect(inspectPresetFidelity(eq.world, LEVE)).toMatchObject({ matches: false, missing: ['brainDistances'], brainDistances: { source: 'engine-default', persisted: BRAIN_DISTANCE } });
    // Equilibrado inspection is unchanged (no extra field).
    expect(inspectPresetFidelity(eq.world)).toEqual({ matches: true, workload: 'phase13', missing: [] });
    leve.dispose(); eq.dispose();
  });

  it('only changes LOD: far-NPC tiers differ exactly in the 350..600 and 1220..1920 bands', () => {
    const leve = createSimulation({ ...base, population: 120, preset: 'leve' });
    const eq = createSimulation({ ...base, population: 120, preset: 'equilibrado' });
    const citizens = Object.values(leve.world.citizens).filter(c => c.origin !== 'manual');
    const subject = citizens[0]!;
    const at = (d: number) => ({ ...leve.world.player.position, x: subject.position.x - d, y: subject.position.y });
    const tier = (world: typeof leve.world, d: number, from: 'simple' | 'batch' | 'individual') =>
      chooseBrain({ ...subject, brain: from, promotedUntil: 0 }, at(d), world.time, world.simulationConfig?.brainDistances ?? BRAIN_DISTANCE);
    // [distance, Equilibrado tier, Leve tier] for a fresh (batch) citizen, read from each world's persisted distances.
    const rows = [100, 349, 450, 599, 700, 1199, 1500, 1919, 1999, 2100].map(d => [d, tier(eq.world, d, 'simple'), tier(leve.world, d, 'simple')] as const);
    expect(rows).toEqual([
      [100, 'individual', 'individual'], [349, 'individual', 'individual'],
      [450, 'individual', 'batch'], [599, 'individual', 'batch'], [700, 'batch', 'batch'],
      [1199, 'batch', 'batch'], [1500, 'batch', 'simple'], [1919, 'batch', 'simple'], [1999, 'simple', 'simple'], [2100, 'simple', 'simple'],
    ]);
    leve.dispose(); eq.dispose();
  });

  it('runs the same rules: a stricter radius promotes fewer NPCs to the full brain, with the same population', () => {
    const leve = run(createSimulation({ ...base, population: 200, preset: 'leve' }), 120);
    const eq = run(createSimulation({ ...base, population: 200, preset: 'equilibrado' }), 120);
    const count = (s: Simulation) => { const t = { individual: 0, batch: 0, simple: 0 }; for (const c of Object.values(s.world.citizens)) t[c.brain]++; return t; };
    const l = count(leve), e = count(eq);
    expect(l.individual + l.batch + l.simple).toBe(e.individual + e.batch + e.simple);
    expect(l.individual).toBeLessThanOrEqual(e.individual);
    expect(l.simple).toBeGreaterThanOrEqual(e.simple);
    console.info('brain tiers after 120 min (pop 200)', { equilibrado: e, leve: l });
    expect(Object.keys(leve.world.industry!.facilities)).toEqual(Object.keys(eq.world.industry!.facilities));
    expect(!!leve.world.industry?.water).toBe(true);
    leve.dispose(); eq.dispose();
  });

  it('reloads a Leve save with exact parity, with or without a preset hint, and keeps the save schema unchanged', () => {
    const continuous = run(createSimulation({ ...base, preset: 'leve' }), 240);
    const first = run(createSimulation({ ...base, preset: 'leve' }), 120);
    const save = first.snapshot();
    // No preset metadata: check exact JSON keys and string values (substrings would hit "level" fields).
    const metadata: string[] = [];
    JSON.parse(serializeSave(save), (key, value) => {
      if (/^(preset|presetId|simulationPreset)$/i.test(key) || value === 'leve') metadata.push(key);
      return value;
    });
    expect(metadata).toEqual([]);
    expect(parseSave(serializeSave(save)).formatVersion).toBe(1);
    expect(save.world.simulationConfig?.brainDistances).toEqual(LEVE_BRAIN_DISTANCES);
    const hinted = run(Simulation.fromSave(save, { preset: 'leve' }), 120);
    const plain = run(Simulation.fromSave(save), 120);
    const other = run(Simulation.fromSave(save, { preset: 'equilibrado' }), 120);
    expect(state(hinted)).toBe(state(continuous));
    expect(state(plain)).toBe(state(continuous));
    expect(state(other)).toBe(state(continuous));
    expect(other.world.simulationConfig?.brainDistances).toEqual(LEVE_BRAIN_DISTANCES);
    for (const s of [continuous, first, hinted, plain, other]) s.dispose();
  });

  it('is save-authoritative: Leve on load never changes a legacy or Equilibrado save', () => {
    for (const make of [() => createSimulation(base), () => createSimulation({ ...base, preset: 'equilibrado' })]) {
      const s = run(make(), 60), save = s.snapshot();
      const withLeve = run(Simulation.fromSave(save, { preset: 'leve' }), 120);
      const without = run(Simulation.fromSave(save), 120);
      expect(state(withLeve)).toBe(state(without));
      expect(withLeve.world.simulationConfig?.brainDistances).toBeUndefined();
      expect(inspectPresetFidelity(withLeve.world, LEVE).matches).toBe(false);
      for (const x of [s, withLeve, without]) x.dispose();
    }
  });

  it('treats undefined options as omitted, keeps defined ones and fills a partial budget', () => {
    const ref = run(createSimulation({ ...base, preset: 'leve' }), 60);
    const undef = run(createSimulation({ ...base, preset: 'leve', brainDistances: undefined, workload: undefined, water: undefined, memoryBudget: { maxBytes: undefined as never } }), 60);
    expect(state(undef)).toBe(state(ref));
    expect(undef.memory.maxQueued).toBe(32);
    const custom = createSimulation({ ...base, preset: 'leve', brainDistances: { individual: 300, batch: 1000, hysteresis: 50 }, memoryBudget: { maxBytes: 256 * 1024 * 1024 } });
    expect(custom.world.simulationConfig?.brainDistances).toEqual({ individual: 300, batch: 1000, hysteresis: 50 });
    expect(custom.memory.maxBytes).toBe(256 * 1024 * 1024);
    expect(custom.memory.maxQueued).toBe(32);
    expect(inspectPresetFidelity(custom.world, LEVE).missing).toEqual(['brainDistances']);
    expect(() => createSimulation({ ...base, preset: 'leve', workload: 'phase06' })).toThrow(/fixes workload/);
    for (const s of [ref, undef, custom]) s.dispose();
  });

  it('leaves Equilibrado and the default workload byte-identical to the explicit 16.9 configuration', () => {
    const explicit = { workload: 'phase13', spaces: true, households: true, organizations: true, lifeCycle: true, machineWear: true, beliefRevision: true, water: true } as const;
    const a = run(createSimulation({ ...base, preset: 'equilibrado' }), 120), b = run(createSimulation({ ...base, ...explicit }), 120);
    expect(state(a)).toBe(state(b));
    const d = createSimulation(base);
    expect(d.world.simulationConfig).toEqual({ version: 1, workload: 'phase04' });
    for (const s of [a, b, d]) s.dispose();
  });

  it('headless --preset leve: continuous run equals run + save + --load reload, and shows the persisted distances', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw172-'));
    try {
      const headless = (...extra: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', 'apps/tools/src/headless.ts', '--seed', 'phase172', '--population', '40', '--batch-minutes', '60', ...extra], { encoding: 'utf8', maxBuffer: 1 << 28 }));
      const continuous = headless('--preset', 'leve', '--minutes', '240');
      const saveFile = join(dir, 'leve.json');
      const first = headless('--preset', 'leve', '--minutes', '120', '--save', saveFile);
      const reloaded = headless('--load', saveFile, '--preset', 'leve', '--minutes', '120');
      expect(reloaded.stateHash).toBe(continuous.stateHash);
      expect(first.preset.fidelity.brainDistances).toMatchObject({ source: 'save', persisted: LEVE_BRAIN_DISTANCES });
      expect(reloaded.preset.fidelity.matches).toBe(true);
      expect(parseSave(readFileSync(saveFile, 'utf8')).world.simulationConfig?.brainDistances).toEqual(LEVE_BRAIN_DISTANCES);
      // Reverse diagnostic: Equilibrado reading a Leve save reports the mismatch without changing the run.
      const asEquilibrado = headless('--load', saveFile, '--preset', 'equilibrado', '--minutes', '120');
      expect(asEquilibrado.preset.fidelity).toMatchObject({ matches: false, missing: ['brainDistances'], brainDistances: { source: 'save', persisted: LEVE_BRAIN_DISTANCES, expected: BRAIN_DISTANCE } });
      expect(asEquilibrado.stateHash).toBe(continuous.stateHash);
      // A legacy save loaded with --preset leve stays legacy and reports its real (default) distances, not Leve's.
      const legacySave = join(dir, 'legacy.json');
      headless('--minutes', '60', '--save', legacySave);
      const legacy = headless('--load', legacySave, '--preset', 'leve', '--minutes', '60');
      expect(legacy.preset.fidelity).toMatchObject({ matches: false, brainDistances: { source: 'engine-default', persisted: BRAIN_DISTANCE } });
      expect(legacy.preset.fidelity.missing).toContain('brainDistances');
      expect(() => headless('--preset', 'x')).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
});
