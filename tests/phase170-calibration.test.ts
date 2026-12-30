import { describe, expect, it, vi } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { calibrateHardware, detectHardware } from '../packages/simulation/src/hardware/calibration';

const mid = { logicalCpus: 6, memoryMiB: 16384, availableMemoryMiB: 4096 };

describe('17.0 hardware observations', () => {
  it('keeps unavailable fields unknown, not zero or guessed', () => {
    expect(detectHardware({})).toEqual({ logicalCpus: null, memoryMiB: null, availableMemoryMiB: null });
    expect(detectHardware({
      memoryMiB: () => { throw new Error('restricted'); },
      logicalCpus: () => 6, availableMemoryMiB: () => 0,
    })).toEqual({ logicalCpus: 6, memoryMiB: null, availableMemoryMiB: 0 });
  });

  it.each([NaN, Infinity, -1, 0.1, 2 ** 53])('rejects invalid probe values: %s', n => {
    expect(detectHardware({ logicalCpus: () => n, memoryMiB: () => n, availableMemoryMiB: () => n }))
      .toEqual(detectHardware({}));
  });

  it('caps headroom at the effective memory limit and does not invent CPU threads', () => {
    expect(detectHardware({ logicalCpus: () => 0, memoryMiB: () => 2048, availableMemoryMiB: () => 8192 }))
      .toEqual({ logicalCpus: null, memoryMiB: 2048, availableMemoryMiB: 2048 });
  });
});

describe('17.0 optional offline calibration', () => {
  it('skips missing or low resources before creating a world or reading a clock', () => {
    const clock = vi.fn(() => 0);
    for (const hardware of [detectHardware({}), { ...mid, availableMemoryMiB: null }, { ...mid, logicalCpus: NaN }]) {
      expect(calibrateHardware(hardware, clock).status).toBe('unknown-hardware');
    }
    for (const hardware of [{ ...mid, memoryMiB: 512 }, { ...mid, availableMemoryMiB: 0 }]) {
      expect(calibrateHardware(hardware, clock).status).toBe('low-memory');
    }
    expect(clock).not.toHaveBeenCalled();
  });

  it('never promotes an invalid clock to a fast result', () => {
    expect(calibrateHardware(mid, () => NaN).status).toBe('failed');
    expect(calibrateHardware(mid, () => 0).status).toBe('failed');
    expect(calibrateHardware(mid, () => { throw new Error('no clock'); }).status).toBe('failed');
  });

  it('disposes of a timed-out world and discards any partial timings', () => {
    const dispose = vi.spyOn(Simulation.prototype, 'dispose');
    try {
      let tick = 0;
      expect(calibrateHardware(mid, () => tick++ * 250)).toEqual({
        status: 'timeout', sampleCount: 0, medianMsPerHour: null, p95MsPerHour: null,
      });
      expect(dispose).toHaveBeenCalledOnce();
      expect(tick).toBe(17);
    } finally { dispose.mockRestore(); }
  });

  it('measures a fresh day, excludes warmup and leaves a live simulation and its replay identical', () => {
    const live = createSimulation({ population: 60, workload: 'phase13', seed: 'live' });
    live.advance(60, { interruptible: false });
    const save = live.snapshot(), bytes = serializeSave(save);
    const replay = Simulation.fromSave(save);
    try {
      // Inject known durations for the clock only. The actual engine still advances all 24 hours.
      let t = 0;
      const readings = [t];
      for (let h = 1; h <= 24; h++) {
        readings.push(++t);
        t += h <= 4 ? 100 : h - 4;
        readings.push(t);
      }
      expect(calibrateHardware(mid, () => readings.shift()!)).toEqual({
        status: 'complete', sampleCount: 20, medianMsPerHour: 10.5, p95MsPerHour: 19,
      });
      expect(readings).toHaveLength(0);
      expect(serializeSave(live.snapshot())).toBe(bytes);
      for (const sim of [live, replay]) sim.advance(60, { interruptible: false });
      expect(serializeSave(live.snapshot())).toBe(serializeSave(replay.snapshot()));
    } finally { live.dispose(); replay.dispose(); }
  });
});
