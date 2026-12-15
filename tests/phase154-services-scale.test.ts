import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runServicesScale } from '../tools/audit/phase154-services-run';

/**
 * Opt-in scale trial for Phase 15.4. Skipped in the ordinary suite: it runs only while the (untracked) opt-in file
 * `artifacts/runs/phase15.4/scale-opt-in.json` exists, e.g. {"population":300,"days":15,"resumeAtDay":7,"resume":false}
 * (or an array of such objects, run one after the other).
 * The authorised short option is 300 residents x 15 days, restored in-process after day 7:
 *   npm.cmd test -- tests/phase154-services-scale.test.ts --maxWorkers=1
 * `resume: true` continues from the last daily checkpoint already in the output directory.
 * `combined: true` also enables 15.1 households, 15.2 life cycle and 15.3 organizations beside spaces and services.
 */
interface ScaleConfig { population: number; days: number; resumeAtDay?: number; resume?: boolean; seed?: string; tag?: string; enabled?: boolean; combined?: boolean }
const optIn = 'artifacts/runs/phase15.4/scale-opt-in.json';
const parsed = existsSync(optIn) ? JSON.parse(readFileSync(optIn, 'utf8')) as ScaleConfig | ScaleConfig[] : undefined;
const configs = (parsed === undefined ? [] : Array.isArray(parsed) ? parsed : [parsed]).filter(c => c.enabled !== false);

describe.runIf(configs.length > 0)('Phase 15.4 timed services — scale trial', () => {
  for (const config of configs) {
    const { population, days } = config, label = `${population}-${days}d${config.tag ? `-${config.tag}` : ''}`;
    it(`${label}: exercises real services, charges each completed one exactly once, resumes and restores byte-identically`, () => {
      const summary = runServicesScale({
        population, days, seed: config.seed ?? 'phase154-scale',
        out: `artifacts/runs/phase15.4/${label}`,
        summary: `artifacts/phases/phase-15/15.4-services/scale-run-${label}.json`,
        resume: config.resume ?? false, ...(config.resumeAtDay ? { resumeAtDay: config.resumeAtDay } : {}),
        ...(config.combined ? { combined: true } : {}),
        log: line => process.stdout.write(`${line}\n`),
      });
      expect(summary.completedHours).toBe(days * 24);
      expect(summary.finalStats.completed).toBeGreaterThan(0);
      expect(summary.audit.chargesMatchStats).toBe(true);
      expect(summary.audit.maxChargesPerBooking).toBeLessThanOrEqual(1);
      expect(summary.audit.nonCompletedCharged).toBe(0);
      expect(summary.restore.restoredCanonicalBytesEqual).toBe(true);
    }, 24 * 60 * 60 * 1000);
  }
});
