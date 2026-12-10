import { describe, expect, it } from 'vitest';
import { runSpacesScale } from '../tools/audit/phase15-spaces-run';

/**
 * Opt-in scale trial for Phase 15.0. Skipped in the ordinary suite.
 * BW15_SCALE=<population>x<days>  (e.g. 3000x7, 300x15) or <population>x<hours>h for a probe.
 * BW15_RESUME=1 resumes from the last daily checkpoint in the same output directory.
 */
const spec = process.env.BW15_SCALE;
const match = spec ? /^(\d+)x(\d+)(h?)$/.exec(spec) : null;

describe.runIf(!!match)('Phase 15.0 logical spaces — scale trial', () => {
  it('runs the city with spaces exercised, no ghost occupancy, and a byte-identical restore', () => {
    const population = Number(match![1]), amount = Number(match![2]), hours = match![3] === 'h';
    const totalHours = hours ? amount : amount * 24, label = `${population}-${hours ? `${amount}h` : `${amount}d`}`;
    const summary = runSpacesScale({
      population, totalHours, seed: process.env.BW15_SEED ?? 'phase06-endurance-v1',
      out: `artifacts/runs/phase15.0/${label}`,
      summary: hours ? undefined : `artifacts/phases/phase-15/15.0-spaces/scale-run-${label}.json`,
      resume: process.env.BW15_RESUME === '1',
      log: line => process.stdout.write(`${line}\n`),
    });
    expect(summary.completedHours).toBe(totalHours);
    expect(summary.maxGhostsObserved).toBe(0);
    expect(summary.finalStats.admissions).toBeGreaterThan(0);
    expect(summary.totalRefusals).toBeGreaterThan(0);
    for (const [id, max] of Object.entries(summary.maxOccupancy)) expect(max).toBeLessThanOrEqual(summary.spaces[id]!.capacity);
    expect(summary.restore.restoredCanonicalBytesEqual).toBe(true);
  }, 24 * 60 * 60 * 1000);
});
