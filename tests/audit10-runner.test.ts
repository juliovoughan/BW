import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { runEndurance07 } from '../tools/benchmark/phase07-endurance';
import { runPhase10 } from '../tools/benchmark/phase10-run';

it('preserves canonical Phase10 state when sampled and resumed from a verified checkpoint', async () => {
  const root = await mkdtemp(join(tmpdir(), 'blackwater-audit10-'));
  try {
    // Include the period before retail closes, when replenishment is forecast.
    const configuration = { workload: 'phase10' as const, population: 10, seed: 'phase10-audit-restore', durationMinutes: 900, blockMinutes: 480, recovery: true };
    const control = await runEndurance07({ ...configuration, directory: join(root, 'plain') });
    expect(control.status, JSON.stringify(control.failure)).toBe('PASSED');
    const directory = join(root, 'audit');
    const first = await runPhase10({ ...configuration, directory, maxBlocks: 1 });
    expect(first.status, JSON.stringify(first.failure)).toBe('INCOMPLETE');
    expect(first.manifest?.completedMinutes).toBe(480);
    const before = await readFile(join(directory, 'progress.json'), 'utf8');
    await expect(runPhase10({ directory, resume: true, workload: 'phase09' })).rejects.toThrow('configuration changed');
    expect(await readFile(join(directory, 'progress.json'), 'utf8')).toBe(before);
    const continued = await runPhase10({ directory, resume: true });
    expect(continued.status, JSON.stringify(continued.failure)).toBe('PASSED');
    expect(continued.manifest?.boundary.portableSha256).toBe(control.manifest?.boundary.portableSha256);
    const observations = (await Promise.all([first, continued].map(async attempt => {
      const content = await readFile(join(directory, 'audit09', attempt.attemptId, 'hourly.jsonl'), 'utf8');
      return content.trim().split('\n').map(line => JSON.parse(line));
    }))).flat();
    expect(observations.map(row => row.elapsedMinutes)).toEqual(Array.from({ length: 16 }, (_, index) => index * 60));
    expect(observations.every(row => row.food.interval.forecasts >= 0)).toBe(true);
    expect(observations.reduce((n, row) => n + row.food.interval.forecasts, 0)).toBeGreaterThan(0);
    const boundary = continued.manifest!.boundary;
    const persisted = JSON.parse(await readFile(join(directory, 'audit09', `observer-${boundary.commitId}.json`), 'utf8'));
    expect(persisted.state.at).toBe(boundary.time);
    expect(persisted.state.hourlySamples).toBe(16);
    const report = join(root, 'report');
    await promisify(execFile)('python3', ['-B', 'tools/report/phase10.py', '--directory', directory, '--output-directory', report]);
    const [summary] = JSON.parse(await readFile(join(report, 'household-food.json'), 'utf8'));
    expect(summary.fullHourIntervals).toBe(15);
    expect(summary.intervalsWithFoodInstrumentation).toBe(15);
    expect(summary.totals.forecasts).toBe(observations.reduce((n, row) => n + row.food.interval.forecasts, 0));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
