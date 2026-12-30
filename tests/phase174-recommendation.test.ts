import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAIN_DISTANCE, chooseBrain, createSimulation, isSimulationPresetId, LEVE_BRAIN_DISTANCES, recommendSimulationPreset } from '@blackwater/simulation';
import type { Calibration, HardwareSnapshot } from '../packages/simulation/src/hardware/calibration';

const mid = { logicalCpus: 6, memoryMiB: 16384, availableMemoryMiB: 4096 };
const strong = { ...mid, logicalCpus: 32, memoryMiB: 65536 };
const sample = { status: 'complete', sampleCount: 20, medianMsPerHour: 50, p95MsPerHour: 110 } as const;

describe('17.4 preflight policy v1', () => {
  it.each([
    [2, 8192, 'limited', 'leve'], [4, 65536, 'limited', 'leve'], [32, 8192, 'limited', 'leve'],
    [6, 16384, 'reference', 'equilibrado'], [6, 12288, 'reference', 'equilibrado'],
    [6, 12287, 'limited', 'leve'], [11, 65536, 'reference', 'equilibrado'],
    [12, 28671, 'reference', 'equilibrado'], [12, 28672, 'strong', 'detalhado'],
    [32, 65536, 'strong', 'detalhado'],
  ] as const)('uses both axes (%i logical CPUs, %i MiB)', (logicalCpus, memoryMiB, capacity, recommended) => {
    const report = recommendSimulationPreset({ ...mid, logicalCpus, memoryMiB });
    expect(report).toMatchObject({ capacity, recommended, confidence: 'low', calibration: 'not-run' });
    // 17.3 is not in this build. No invented Detalhado implementation.
    if (recommended === 'detalhado' && !isSimulationPresetId(recommended)) expect(report).toMatchObject({ available: false, automatic: 'equilibrado' });
    else expect(report).toMatchObject({ available: true, automatic: recommended });
  });

  it('handles missing or unsafe capacities conservatively', () => {
    for (const n of [null, 0, -1, 0.1, NaN, Infinity, 2 ** 53]) {
      for (const key of ['logicalCpus', 'memoryMiB']) {
        expect(recommendSimulationPreset({ ...strong, [key]: n }, sample)).toMatchObject({
          capacity: 'unknown', confidence: 'low', recommended: 'leve', automatic: 'leve',
        });
      }
    }
  });

  it('keeps reference class and choice stable through pressure and noisy or partial probes', () => {
    const test = (hardware: HardwareSnapshot, probe: Calibration) => {
      const result = recommendSimulationPreset(hardware, probe);
      expect(result).toMatchObject({ capacity: 'reference', recommended: 'equilibrado', automatic: 'equilibrado' });
      return result;
    };
    expect(test(mid, sample)).toMatchObject({ confidence: 'provisional', pressure: 'normal' });
    for (const free of [0, 512, 1023, null, NaN]) {
      expect(test({ ...mid, availableMemoryMiB: free }, sample)).toMatchObject({
        pressure: free === null || Number.isNaN(free) ? 'unknown' : 'low-headroom', confidence: 'low',
      });
    }
    for (const probe of [{ ...sample, sampleCount: 19 }, { ...sample, p95MsPerHour: NaN }, { ...sample, medianMsPerHour: 200 }]) {
      expect(test(mid, probe)).toMatchObject({ calibration: 'invalid', confidence: 'low' });
    }
    expect(test(mid, { ...sample, p95MsPerHour: 200 })).toMatchObject({ calibration: 'noisy', confidence: 'low' });
    for (const status of ['timeout', 'failed', 'unknown-hardware', 'low-memory'] as const) {
      expect(test(mid, { status, sampleCount: 0, medianMsPerHour: null, p95MsPerHour: null }))
        .toMatchObject({ calibration: status, confidence: 'low' });
    }
  });

  it('exercises the actual different LOD paths for the same unpromoted resident', () => {
    const sim = createSimulation({ seed: 'phase174', population: 60, preset: 'equilibrado' });
    try {
      const c = Object.values(sim.world.citizens).find(c => c.origin !== 'manual')!;
      for (const distances of [LEVE_BRAIN_DISTANCES, BRAIN_DISTANCE]) {
        const tiers = [100, 500, 700, 1600, 2300, 3000].map(distance => chooseBrain(
          { ...c, brain: 'batch', promotedUntil: 0 },
          { ...c.position, x: c.position.x + distance }, sim.world.time, distances));
        expect(tiers).toEqual(distances === BRAIN_DISTANCE
          ? ['individual', 'individual', 'batch', 'batch', 'simple', 'simple']
          : ['individual', 'batch', 'batch', 'simple', 'simple', 'simple']);
      }
    } finally { sim.dispose(); }
  });
});

// Before 17.4: exact commit 010b745, same seed, population, minutes and batch size.
const baseline = {
  legacy: 'acac367c07c6b10b842ce788d0fbdc0a3147c683bf9c0fe9350cd7c009608ae4',
  leve: '0c8f5a43b12f04924e8afbececcbdbbb36a45e680184e2a928e24e66ac8d2bc5',
  equilibrado: 'cb8af26dc7ea9985d58c14ec4cbe18daf402dbc71ba062c3f10684da7c30ff9f',
};
function headless(minutes: number, ...args: string[]) {
  const out = execFileSync(process.execPath, ['--import', 'tsx', 'apps/tools/src/headless.ts',
    '--seed', 'phase174', '--population', '60', '--batch-minutes', '60', '--minutes', String(minutes), ...args],
    { encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 });
  const result = JSON.parse(out);
  expect(result).toMatchObject({ integrity: 'passed', eventBusErrors: 0 });
  return result;
}

describe('17.4 CLI', () => {
  it('is opt-in, respects explicit choice and does not change legacy hashes', () => {
    const legacy = headless(120);
    expect(legacy).not.toHaveProperty('recommendation');
    expect(legacy.stateHash).toBe(baseline.legacy);
    const auto = headless(120, '--auto-preset');
    expect(auto.recommendation).toMatchObject({
      automatic: auto.preset.id, probe: null, selection: 'automatic', fidelitySource: 'new-world-preset',
    });
    const direct = headless(120, '--preset', auto.preset.id);
    expect(auto.stateHash).toBe(direct.stateHash);
    for (const id of ['leve', 'equilibrado'] as const) {
      const result = headless(120, '--auto-preset', '--preset', id);
      expect(result.preset.id).toBe(id);
      expect(result.recommendation.selection).toBe('explicit');
      expect(result.stateHash).toBe(baseline[id]);
    }
    expect(() => headless(0, '--auto-preset', 'false')).toThrow(/auto-preset must be true/);
    expect(() => headless(0, '--calibrate-preset')).toThrow(/requires --auto-preset/);
    expect(() => headless(0, '--auto-preset', '--preset', 'invalid')).toThrow(/--preset must be/);
  }, 180_000);

  it('runs the optional probe outside the selected world and reports its status', () => {
    const report = headless(120, '--auto-preset', '--calibrate-preset', '--preset', 'equilibrado');
    expect(report.recommendation.probe.status).toMatch(/^(complete|timeout|unknown-hardware|low-memory)$/);
    expect(report.stateHash).toBe(baseline.equilibrado);
  });

  it('keeps saved fidelity across all load paths, including opposite requested presets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw174-'));
    try {
      for (const id of ['leve', 'equilibrado', 'legacy'] as const) {
        const save = join(dir, id + '.json'), cp = join(dir, id + '-cp'), journal = join(dir, id + '-journal');
        headless(60, ...(id === 'legacy' ? [] : ['--preset', id]), '--save', save, '--checkpoint-store', cp, '--journal-store', journal);
        for (const [source, path] of [['--load', save], ['--load-checkpoint', cp], ['--load-journal', journal]] as const) {
          const loaded = headless(60, source, path, '--auto-preset', '--preset', id === 'leve' ? 'equilibrado' : 'leve');
          expect(loaded.recommendation.fidelitySource).toBe('save');
          expect(loaded.preset.fidelity.matches).toBe(false);
          expect(loaded.stateHash).toBe(baseline[id]);
        }
        expect(headless(60, '--load', save, '--auto-preset').stateHash).toBe(baseline[id]);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 240_000);
});
