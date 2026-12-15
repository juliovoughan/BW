import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runCareScale } from '../tools/audit/phase155-care-run';

/**
 * Short scale trial for Phase 15.5 (300 residents x 15 days), skipped in the ordinary suite. Run it with
 *   node -e "require('fs').mkdirSync('artifacts/runs/phase15.5',{recursive:true});require('fs').writeFileSync('artifacts/runs/phase15.5/scale-opt-in','1')"
 *   npm test -- tests/phase155-care-scale.test.ts --maxWorkers=1
 * The opt-in marker lives under the git-ignored artifacts/runs/.
 * It runs the same seeded city twice: straight through, and with an in-process save/restore after day 7. Both must
 * end in the same world, and both must show real injuries, rest, clinic attendances and exactly-once charges.
 */
const enabled = existsSync('artifacts/runs/phase15.5/scale-opt-in');
const dir = 'artifacts/phases/phase-15/15.5-health-care';

describe.runIf(enabled)('Phase 15.5 injury, rest and clinic care — 300 x 15 days', () => {
  it('exercises injuries, rest and clinic care, and a restored run equals the continuous one', () => {
    const common = { population: 300, days: 15, seed: 'phase155-scale', log: (line: string) => process.stdout.write(`${line}\n`) };
    const continuous = runCareScale({ ...common, summary: `${dir}/scale-run-300-15d-continuous.json` });
    const resumed = runCareScale({ ...common, resumeAtDay: 7, summary: `${dir}/scale-run-300-15d-resumed.json` });
    for (const run of [continuous, resumed]) {
      expect(run.completedHours).toBe(15 * 24);
      expect(run.care.stats.injured).toBeGreaterThan(30);
      expect(run.care.stats.healed).toBeGreaterThan(0);
      expect(run.care.stats.treated).toBeGreaterThan(0);
      expect(run.care.rest.restedMinutesTotal).toBeGreaterThan(0);
      expect(run.services.stats.completed).toBeGreaterThan(0);
      expect(run.audit.workStartedWhileInjuredSamples).toBe(0);
      expect(run.audit.treatedNeverDuplicated).toBe(true);
      expect(run.audit.treatedBookingsAllChargedOnce).toBe(true);
      expect(run.audit.treatedBookingsCompleted).toBe(true);
      expect(run.audit.treatedStatMatchesRecords).toBe(true);
      expect(run.audit.serviceChargesMatchStats).toBe(true);
      expect(run.audit.maxChargesPerBooking).toBeLessThanOrEqual(1);
      expect(run.audit.nonCompletedCharged).toBe(0);
      expect(run.audit.careTaskPresentIffOpen).toBe(true);
      expect(run.restore.restoredCanonicalBytesEqual).toBe(true);
    }
    expect(continuous.restores).toBe(0);
    expect(resumed.restores).toBe(1);
    expect(resumed.finalWorldSha256).toBe(continuous.finalWorldSha256);
    expect(resumed.care.stats).toEqual(continuous.care.stats);
    expect(resumed.daily.map(d => d.sha256)).toEqual(continuous.daily.map(d => d.sha256));
  }, 60 * 60 * 1000);
});
