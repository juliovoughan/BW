import { assertWorldIntegrity } from '@blackwater/core';
import { createSimulation } from '../runtime';

/** Host observations only. Never persist these, seed RNG with them or apply a preset here. */
export interface HardwareSnapshot {
  logicalCpus: number | null;
  memoryMiB: number | null;
  availableMemoryMiB: number | null;
}

type Readers = Partial<Record<keyof HardwareSnapshot, () => number>>;

/** Optional, independent probes. Callers must supply effective capacities, not CPU/model IDs. */
export function detectHardware(readers: Readers): HardwareSnapshot {
  function read(key: keyof HardwareSnapshot): number | null {
    try {
      const n = readers[key]?.();
      return n !== undefined && Number.isSafeInteger(n) && n >= (key === 'availableMemoryMiB' ? 0 : 1)
        ? n : null;
    } catch { return null; }
  }
  const memoryMiB = read('memoryMiB'), available = read('availableMemoryMiB');
  return {
    logicalCpus: read('logicalCpus'), memoryMiB,
    availableMemoryMiB: memoryMiB !== null && available !== null ? Math.min(memoryMiB, available) : available,
  };
}

// A fixed, versioned workload, not a 3,000-NPC throughput prediction.
// 24 hours includes the workday and day boundary; exclude four startup hours.
export const calibrationPlan = Object.freeze({
  version: 1, workload: 'phase13', population: 100, seed: 'phase170-calibration',
  warmupHours: 4, sampleHours: 20, budgetMs: 4000,
} as const);

type Unmeasured = 'unknown-hardware' | 'low-memory' | 'timeout' | 'failed';
export type Calibration =
  | { status: Unmeasured; sampleCount: 0; medianMsPerHour: null; p95MsPerHour: null }
  | { status: 'complete'; sampleCount: number; medianMsPerHour: number; p95MsPerHour: number };

function unavailable(status: Unmeasured): Calibration {
  return { status, sampleCount: 0, medianMsPerHour: null, p95MsPerHour: null };
}

/**
 * Explicit offline probe. Uses its own disposable world, not a running game.
 * At most 24 synchronous advances; cooperative deadline between calls, not
 * preemption of an in-flight call. Never compare partial runs or warmups.
 */
export function calibrateHardware(hardware: HardwareSnapshot, now = () => performance.now()): Calibration {
  const { logicalCpus, memoryMiB, availableMemoryMiB } = hardware;
  if (logicalCpus === null || memoryMiB === null || availableMemoryMiB === null
    || ![logicalCpus, memoryMiB, availableMemoryMiB].every(Number.isSafeInteger)
    || logicalCpus < 1 || memoryMiB < 1 || availableMemoryMiB < 0) return unavailable('unknown-hardware');
  // Probe safety margins, not player hardware requirements or profile thresholds.
  if (memoryMiB < 1024 || availableMemoryMiB < 512) return unavailable('low-memory');

  const { seed, workload, population, warmupHours, sampleHours, budgetMs } = calibrationPlan;
  const samples: number[] = [];
  try {
    const start = now();
    if (!Number.isFinite(start) || start < 0) return unavailable('failed');
    const sim = createSimulation({ seed, workload, population });
    try {
      let previous = start;
      for (let i = 0; i < warmupHours + sampleHours; i++) {
        const before = now();
        if (!Number.isFinite(before) || before < previous) return unavailable('failed');
        if (before - start >= budgetMs) return unavailable('timeout');
        const step = sim.advance(60, { interruptible: false });
        const after = now();
        if (!Number.isFinite(after) || after <= before || step.interrupted || step.to - step.from !== 60
          || sim.bus.errors.length) return unavailable('failed');
        if (after - start >= budgetMs) return unavailable('timeout');
        previous = after;
        if (i >= warmupHours) samples.push(after - before);
      }
      assertWorldIntegrity(sim.world);
    } finally { sim.dispose(); }
  } catch { return unavailable('failed'); }

  samples.sort((a, b) => a - b);
  const mid = samples.length / 2;
  return {
    status: 'complete', sampleCount: samples.length,
    medianMsPerHour: (samples[mid - 1]! + samples[mid]!) / 2,
    p95MsPerHour: samples[Math.ceil(samples.length * 0.95) - 1]!,
  };
}
