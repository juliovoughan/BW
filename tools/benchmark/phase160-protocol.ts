import assert from 'node:assert/strict';
import type { Sample } from './phase160-sample';

export type Arm = 'reference' | 'candidate';
export interface Row { arm: Arm; repeat: number; sample: Sample }

export function plan(paired: boolean, check: boolean) {
  const arms: Arm[] = paired ? ['reference', 'candidate'] : ['reference'];
  const order: { arm: Arm; repeat: number }[] = [];
  for (let repeat = 0; repeat <= (check ? 0 : 4); repeat++) {
    if (repeat > 1) arms.reverse();
    for (const arm of arms) order.push({ arm, repeat });
  }
  return order;
}

export function validate(sample: Sample, check: boolean, first?: Sample) {
  assert.equal(sample.hours, check ? 3 : 72);
  assert.equal(sample.proofs.length, check ? 4 : 12);
  assert.equal(sample.replays.length, check ? 3 : 7);
  assert.deepEqual(sample.latency.map(v => v.hour), sample.proofs.map(v => v.hour));
  for (const n of [sample.stepCpuMsPerDay, sample.stepWallMsPerDay, sample.peakRssMiB,
    ...sample.latency.flatMap(p => [p.saveMs, p.restoreMs])]) assert.ok(Number.isFinite(n) && n > 0);
  if (first) {
    assert.deepEqual(sample.proofs, first.proofs, 'Checkpoint state or scenario indicators differ');
    assert.deepEqual(sample.replays, first.replays);
  }
}

function stats(values: number[]) {
  const x = [...values].sort((a, b) => a - b), n = x.length;
  assert.ok(n && x.every(Number.isFinite));
  const median = (x[Math.floor((n - 1) / 2)]! + x[Math.floor(n / 2)]!) / 2;
  return { n, min: x[0]!, median, max: x[n - 1]!, p95: x[Math.ceil(n * .95) - 1]! };
}

/** Never pool separate invocations. The comparison uses matched repeats, not a ratio of arm medians. */
export function summarize(rows: Row[], paired: boolean) {
  assert.deepEqual(rows.map(({ arm, repeat }) => ({ arm, repeat })), plan(paired, false));
  const armSummary = (arm: Arm) => {
    const samples = rows.filter(r => r.repeat > 0 && r.arm === arm).map(r => r.sample);
    return {
      stepWallMsPerDay: stats(samples.map(s => s.stepWallMsPerDay)),
      stepCpuMsPerDay: stats(samples.map(s => s.stepCpuMsPerDay)),
      peakRssMiB: stats(samples.map(s => s.peakRssMiB)),
      saveMs: stats(samples.flatMap(s => s.latency.map(l => l.saveMs))),
      restoreMs: stats(samples.flatMap(s => s.latency.map(l => l.restoreMs))),
    };
  };
  const reference = armSummary('reference');
  if (!paired) return { reference };
  const delta = (metric: (s: Sample) => number) => {
    const percentages = [1, 2, 3, 4].map(repeat => {
      const metricFor = (arm: Arm) => metric(rows.find(r => r.repeat === repeat && r.arm === arm)!.sample);
      return 100 * (metricFor('candidate') / metricFor('reference') - 1);
    });
    return { percentages, ...stats(percentages) };
  };
  return { reference, candidate: armSummary('candidate'), pairedChangePercent: {
    stepWallMsPerDay: delta(s => s.stepWallMsPerDay),
    stepCpuMsPerDay: delta(s => s.stepCpuMsPerDay),
    peakRssMiB: delta(s => s.peakRssMiB),
    medianSaveMs: delta(s => stats(s.latency.map(l => l.saveMs)).median),
    medianRestoreMs: delta(s => stats(s.latency.map(l => l.restoreMs)).median),
  } };
}
