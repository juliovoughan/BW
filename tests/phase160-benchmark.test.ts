import { describe, expect, it } from 'vitest';
import { plan, summarize, validate } from '../tools/benchmark/phase160-protocol';
import type { Sample } from '../tools/benchmark/phase160-sample';

function sample(value: number): Sample {
  const proofs = [0, 1, 2, 3].map(hour => ({ hour, sha256: 'a', bytes: 1, reportSha256: 'b' }));
  return {
    hours: 3, proofs, replays: [{ from: 0, to: 1 }, { from: 1, to: 3 }, { from: 2, to: 3 }],
    stepCpuMsPerDay: value, stepWallMsPerDay: value, peakRssMiB: value,
    latency: proofs.map(({ hour }) => ({ hour, saveMs: value, restoreMs: value })),
  };
}

describe('16.0 paired benchmark', () => {
  it('rotates AB/BA, excludes only warmups, and reports the median of matched ratios', () => {
    const order = plan(true, false);
    expect(order.map(x => x.arm[0]).join('')).toBe('rcrccrrccr');
    const a = [99999, 10, 20, 30, 40], b = [99999, 10, 40, 120, 320];
    const rows = order.map(o => ({ ...o, sample: sample((o.arm === 'reference' ? a : b)[o.repeat]!) }));
    const out = summarize(rows, true);
    expect(out.reference.stepCpuMsPerDay).toEqual({ n: 4, min: 10, median: 25, max: 40, p95: 40 });
    expect(out.pairedChangePercent?.stepCpuMsPerDay).toMatchObject({ percentages: [0, 100, 300, 700], median: 200 });
    expect(out.reference.saveMs.n).toBe(16);
    expect(() => summarize(rows.slice(1), true)).toThrow();
  });

  it('separates instrumentation from measured samples', () => {
    const check = plan(false, true);
    expect(check).toEqual([{ arm: 'reference', repeat: 0 }]);
    expect(() => summarize(check.map(o => ({ ...o, sample: sample(1) })), false)).toThrow();
    expect(() => validate(sample(1), false)).toThrow();
    expect(() => validate(sample(NaN), true)).toThrow();
  });

  it('rejects mismatched intermediate saves, size, observations and replay coverage even when the last save agrees', () => {
    const first = sample(1);
    validate(sample(3), true, first);
    for (const change of [{ bytes: 2 }, { sha256: 'x' }, { reportSha256: 'x' }]) {
      const other = sample(3);
      Object.assign(other.proofs[1]!, change);
      expect(() => validate(other, true, first)).toThrow();
    }
    const other = sample(3);
    other.replays.pop();
    expect(() => validate(other, true, first)).toThrow();
  });
});
