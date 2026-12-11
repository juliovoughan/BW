import { describe, expect, it } from 'vitest';
import { runLifeCycleCriterion } from '../tools/audit/phase15-lifecycle-run';

/** Opt-in phase criterion (minutes, not part of the default suite): BW152_CRITERION=300x15 */
const spec = process.env.BW152_CRITERION;
const [population, days] = (spec ?? '300x15').split('x').map(Number) as [number, number];

/** Always-on smoke of the same runner at small scale. NOT the phase criterion (300 × 15). */
describe('Phase 15.2 life cycle — criterion runner smoke (40 × 4 days)', () => {
  it('keeps signals clean, restores canonically every day and resumes across the day-3 boundary', () => {
    const summary = runLifeCycleCriterion({ population: 40, days: 4, seed: 'phase15-lifecycle-smoke', log: () => undefined,
      summary: 'artifacts/phases/phase-15/15.2-life-cycle/smoke-40x4.json' });
    // Non-vacuous: transitions at 1d+5h, 3d (a checkpoint minute) and 3d+1min are placed first and all happen.
    expect(summary.scenario.shortfall.transitions).toBe(0);
    expect(summary.scenario.dependents).toBe(3);
    expect(summary.transitions.length).toBe(3);
    expect(summary.transitions.some(t => t.adultAt === 3 * 1440)).toBe(true);
    // Births use whatever real capacity remains; placed births are all resolved once.
    expect(summary.finalStats.births + summary.finalStats.cancelledBirths).toBe(summary.scenario.births);
    expect(summary.allRestoresCanonical).toBe(true);
    expect(summary.resumeCheck).toMatchObject({ day: 4, resumedCanonicalBytesEqual: true });
    expect(summary.maxSignals).toMatchObject({ overdueTransitions: 0, overdueBirths: 0, invalidGuardians: 0 });
    // Scenario items due inside 4 days happened exactly once each; later ones are still pending.
    const due = summary.transitions.length;
    expect(summary.finalStats.adultTransitions).toBe(due);
    expect(new Set(summary.transitions.map(t => t.id)).size).toBe(due);
    for (const t of summary.transitions) expect(t).toMatchObject({ becameAdultAt: t.adultAt, age: 18, balanceCents: expect.any(Number) });
  }, 600_000);
});

describe.skipIf(!spec)('Phase 15.2 life cycle — quick criterion', () => {
  it(`runs ${population} inhabitants × ${days} days with integrity, canonical restores and counted transitions`, () => {
    const summary = runLifeCycleCriterion({ population, days, seed: 'phase15-lifecycle-300',
      summary: process.env.BW152_SUMMARY, out: process.env.BW152_OUT, log: () => undefined });
    expect(summary.allRestoresCanonical).toBe(true);
    expect(summary.resumeCheck?.resumedCanonicalBytesEqual).toBe(true);
    expect(summary.maxSignals).toMatchObject({ overdueTransitions: 0, overdueBirths: 0, invalidGuardians: 0 });
    expect(summary.finalStats.adultTransitions).toBe(summary.scenario.dependents);
    expect(summary.finalStats.births + summary.finalStats.cancelledBirths).toBe(summary.scenario.births);
    if (population === 300 && days === 15) {
      expect(summary.scenario).toMatchObject({ births: 2, dependents: 2, shortfall: { births: 0, transitions: 0 } });
      expect(summary.finalStats.births).toBeGreaterThan(0);
      expect(summary.transitions.length).toBe(2);
    }
  }, 3_600_000);
});
