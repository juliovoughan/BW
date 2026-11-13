import { appendFile, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'blackwater-report09-')), input = join(root, 'run'), output = join(root, 'reports');
  async function json(path: string, value: unknown) { await mkdir(join(input, path, '..'), { recursive: true }); await writeFile(join(input, path), JSON.stringify(value) + '\n'); }
  async function rows(path: string, values: unknown[]) { await mkdir(join(input, path, '..'), { recursive: true }); await writeFile(join(input, path), values.map(value => JSON.stringify(value)).join('\n') + '\n'); }
  const boundary = (day: number, owner: string, hash = `hash-${day}`) => ({ index: day, slot: `slot-${owner}-${day}`, commitId: `commit-${owner}-${day}`, time: 420 + day * 1440, revision: day, portableBytes: 100 + day, portableSha256: hash });
  const zero = boundary(0, 'a'), first = boundary(1, 'a'), second = boundary(2, 'b');
  const block = (point: ReturnType<typeof boundary>) => ({ boundary: point, metrics: { residents: 10, jobs: 5, life: { produced: point.index * 10, consumed: point.index * 2 }, needs: { meanHunger: 20, hungerAtLeast90: 0 }, markets: [{ bread: 3 }], economy: { statuses: { operating: 1 } } }, memory: { rss: 90 } });
  await json('progress.json', { format: 'blackwater-endurance', version: 1, runId: 'selected', startTime: 420, targetTime: 4740, completedDays: 2, status: 'INCOMPLETE', config: { population: 10, durationMinutes: 4320 }, source: { commit: 'frozen' }, boundary: second });
  await json('attempts/a/block-0000000.json', block(zero)); await json('attempts/a/block-0000001.json', block(first));
  await json('attempts/a/block-0000003.json', block(boundary(3, 'a', 'unconfirmed-tail')));
  await json('attempts/b/load.json', { boundary: first }); await json('attempts/b/block-0000002.json', block(second));
  await json('attempts/orphan/block-0000002.json', block(boundary(2, 'orphan', 'fork')));
  const hour = (at: number, hunger = 20) => ({ at, elapsedMinutes: 60, needs: { storedHunger: { mean: hunger } }, activity: { idle: 10 }, canonicalCounters: { life: { consumed: at >= 3300 ? 4 : 0 } }, interval: { consumedFoodUnits: at >= 3300 ? 3 : 0, attributedRoutineConsumeNotifications: 0, failedRoutineAttempts: 999 }, residents: 10 });
  await rows('audit09/a/hourly.jsonl', [hour(420), hour(480), hour(1860), hour(4740, 999)]);
  await rows('audit09/b/hourly.jsonl', [hour(1860, 999), hour(1920), hour(3300), hour(3360, 999)]);
  await rows('audit09/orphan/hourly.jsonl', [hour(3300, 999)]);
  for (const [owner, cpu] of [['a', 10], ['b', 20], ['orphan', 50]] as const) await json(`attempts/${owner}/ended.json`, { status: owner === 'orphan' ? 'FAILED_RUNTIME' : 'INCOMPLETE', elapsedMs: cpu * 2, processCpu: { totalMs: cpu }, processMaxRssBytes: cpu * 10 });
  await rows('audit09/a/turns.jsonl', [{ from: 420, to: 480, wallMs: 2, cpu: { totalMs: 1 } }, { from: 1800, to: 1860, wallMs: 4, cpu: { totalMs: 2 } }, { from: 4680, to: 4740, wallMs: 999, cpu: { totalMs: 999 } }]);
  await rows('audit09/b/turns.jsonl', [{ from: 1860, to: 1920, wallMs: 6, cpu: { totalMs: 3 } }, { from: 3240, to: 3300, wallMs: 8, cpu: { totalMs: 4 } }]);
  await rows('audit09/a/memory.jsonl', [{ samples: [{ logicalAt: 480, rss: 100, heapUsed: 50 }, { logicalAt: 4740, rss: 999, heapUsed: 999 }] }]);
  await rows('audit09/b/memory.jsonl', [{ samples: [{ logicalAt: 1920, rss: 200, heapUsed: 70 }] }]);
  const profile = (point: ReturnType<typeof boundary>) => ({ at: point.time, day: point.index, boundary: point, profile: { phases: { 'engine.advance': { cpuMs: point.index * 10, wallMs: point.index * 8 }, checkpointMs: { cpuMs: 2 } }, memory: { sampledPeak: { rss: 100 } } } });
  await rows('audit09/a/performance.jsonl', [profile(zero), profile(first)]); await rows('audit09/b/performance.jsonl', [profile(second)]);
  return { root, input, output, json, first, second, block };
}
function run(input: string, output: string) { return spawnSync('python3', ['tools/report/phase09.py', '--directory', input, '--output-directory', output], { encoding: 'utf8' }); }

describe('Phase09 scientific report admission', () => {
  it('scopes the known v1 attribution defect to its source instead of carrying it into v2 reports', async () => {
    const f = await fixture();
    try {
      const manifestPath = join(f.input, 'progress.json'), manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.source.runtimeSha256 = '987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4';
      await f.json('progress.json', manifest);
      expect(run(f.input, f.output).status).toBe(0);
      let report = JSON.parse(await readFile(join(f.output, 'endurance.json'), 'utf8'));
      expect(report.diagnosticAnomalies).toHaveLength(1);
      expect(report.diagnosticAnomalies[0].affectedRunIds).toEqual(['selected']);
      expect(JSON.parse(await readFile(join(f.output, 'hourly-needs.json'), 'utf8')).rows[0].routineAttributionKnownMetadataBug).toBe(true);
      manifest.source.runtimeSha256 = '35ffb74d90732afeeefc0934dfa2670c01c8984b80fd9eca66ebc5c3095a3e88';
      await f.json('progress.json', manifest);
      expect(run(f.input, f.output).status).toBe(0);
      report = JSON.parse(await readFile(join(f.output, 'endurance.json'), 'utf8'));
      expect(report.diagnosticAnomalies).toEqual([]);
      const hour = JSON.parse(await readFile(join(f.output, 'hourly-needs.json'), 'utf8')).rows[0];
      expect(hour.routineAttributionKnownMetadataBug).toBe(false);
      expect(hour.runtimeSha256).toBe(manifest.source.runtimeSha256);
      expect(report.methodology.some((note: string) => note.startsWith('MEDIUM ARP09-TELEMETRY-001'))).toBe(false);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('admits only the selected predecessor chain, preserves incomplete status and keeps failed-attempt costs separate', async () => {
    const f = await fixture();
    try {
      const before = await readFile(join(f.input, 'progress.json'), 'utf8');
      const result = run(f.input, f.output); expect(result.status, result.stderr).toBe(0);
      const endurance = JSON.parse(await readFile(join(f.output, 'endurance.json'), 'utf8')).runs[0];
      expect(endurance).toMatchObject({ status: 'INCOMPLETE', complete: false, completedDays: 2, dailyRows: 3, hourlyRows: 5, allEndedAttemptCpuMs: 80, confirmedTurnCpuMs: 10, observedLifetimeMaxRss: 500 });
      expect(endurance.attempts.find((row: { attemptId: string }) => row.attemptId === 'orphan').onConfirmedChain).toBe(false);
      const hours = JSON.parse(await readFile(join(f.output, 'hourly-needs.json'), 'utf8')).rows;
      expect(hours.map((row: { at: number }) => row.at)).toEqual([420, 480, 1860, 1920, 3300]);
      expect(hours.find((row: { at: number }) => row.at === 1920).elapsedMinutes).toBe(1500);
      expect(hours.find((row: { at: number }) => row.at === 3300).canonicalConsumption).toEqual({ intervalUnits: 3, lifeTotalUnits: 4 });
      expect(hours.find((row: { at: number }) => row.at === 3300).routineAttribution).toContain('Heuristic');
      const daily = JSON.parse(await readFile(join(f.output, 'daily-metrics.json'), 'utf8')).rows;
      expect(daily.map((row: { cpuAdvanceMs: number }) => row.cpuAdvanceMs)).toEqual([0, 10, 20]);
      expect(daily.map((row: { foodConsumedDelta: number | null }) => row.foodConsumedDelta)).toEqual([null, 2, 2]);
      const memory = JSON.parse(await readFile(join(f.output, 'memory.json'), 'utf8')).runs[0]; expect(memory.sampledStats.rss.max).toBe(200);
      expect(await readFile(join(f.input, 'progress.json'), 'utf8')).toBe(before);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('refuses contradictory resumed boundary hashes without emitting a successful report', async () => {
    const f = await fixture();
    try {
      await f.json('attempts/b/block-0000001.json', f.block({ ...f.first, portableSha256: 'contradiction' }));
      const result = run(f.input, f.output); expect(result.status).not.toBe(0); expect(result.stderr).toContain('Conflicting confirmed daily hashes');
      await expect(readdir(f.output)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('refuses ambiguous checkpoint ownership and never writes into an input run', async () => {
    const f = await fixture();
    try {
      await f.json('attempts/orphan/block-0000002.json', f.block(f.second));
      const result = run(f.input, f.output); expect(result.status).not.toBe(0); expect(result.stderr).toContain('unique confirmed checkpoint owner');
      const unsafe = run(f.input, join(f.input, 'derived')); expect(unsafe.status).not.toBe(0); expect(unsafe.stderr).toContain('must not modify input runs');
      await expect(readdir(join(f.input, 'derived'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('refuses to reinterpret a resumed attempt as an initial world when its predecessor metadata is missing', async () => {
    const f = await fixture();
    try {
      const manifest = JSON.parse(await readFile(join(f.input, 'progress.json'), 'utf8'));
      manifest.status = 'PASSED'; manifest.targetTime = f.second.time; manifest.config.durationMinutes = 2880;
      await f.json('progress.json', manifest);
      await rm(join(f.input, 'attempts/b/load.json'));
      const result = run(f.input, f.output);
      expect(result.status).not.toBe(0); expect(result.stderr).toContain('Missing predecessor metadata');
      await expect(readdir(f.output)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('retains partial profile windows without presenting the remaining hours after resume as a full daily CPU measurement', async () => {
    const f = await fixture();
    try {
      const partial = { ...f.second, time: 2220, commitId: 'partial-b', slot: 'partial-b', portableSha256: 'partial' };
      const final = { ...f.second, index: 3, commitId: 'final-c', slot: 'final-c' };
      const manifest = JSON.parse(await readFile(join(f.input, 'progress.json'), 'utf8'));
      manifest.boundary = final; await f.json('progress.json', manifest);
      await f.json('attempts/b/block-0000002.json', f.block(partial));
      await f.json('attempts/c/load.json', { boundary: partial });
      await f.json('attempts/c/block-0000003.json', f.block(final));
      await f.json('audit09/b/performance.jsonl', { at: partial.time, day: 1.25, boundary: partial,
        profile: { phases: { 'engine.advance': { cpuMs: 6, wallMs: 6 } }, memory: { sampledPeak: { rss: 130 } } } });
      await f.json('audit09/c/performance.jsonl', { at: final.time, day: 2, boundary: final,
        profile: { phases: { 'engine.advance': { cpuMs: 18, wallMs: 18 } }, memory: { sampledPeak: { rss: 150 } } } });
      const result = run(f.input, f.output); expect(result.status, result.stderr).toBe(0);
      const daily = JSON.parse(await readFile(join(f.output, 'daily-metrics.json'), 'utf8')).rows;
      expect(daily.find((row: { day: number }) => row.day === 2)).toMatchObject({ profileWindowMinutes: 1080, profileCoversWholeDay: false, cpuAdvanceMs: null, sampledPeakRss: null });
      const windows = JSON.parse(await readFile(join(f.output, 'performance.json'), 'utf8')).profileWindows;
      expect(windows.find((row: { windowTo: number }) => row.windowTo === partial.time)).toMatchObject({ windowMinutes: 360, profile: { phases: { 'engine.advance': { cpuMs: 6 } } } });
      expect(windows.find((row: { windowTo: number }) => row.windowTo === final.time)).toMatchObject({ windowMinutes: 1080, profile: { phases: { 'engine.advance': { cpuMs: 18 } } } });
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('records an interrupted diagnostic tail separately and rejects malformed complete rows without replacing reports', async () => {
    const f = await fixture();
    try {
      const hourly = join(f.input, 'audit09/b/hourly.jsonl');
      await appendFile(hourly, '{"at":3420,"needs":');
      const result = run(f.input, f.output); expect(result.status, result.stderr).toBe(0);
      const before = await readFile(join(f.output, 'endurance.json'), 'utf8'), runReport = JSON.parse(before).runs[0];
      expect(runReport).toMatchObject({ status: 'INCOMPLETE', hourlyRows: 5 }); expect(runReport.incompleteDiagnosticTails).toEqual([hourly]);
      await appendFile(hourly, '\n');
      expect(run(f.input, f.output).status).not.toBe(0);
      expect(await readFile(join(f.output, 'endurance.json'), 'utf8')).toBe(before);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
  it('atomically replaces output links without changing their historical targets', async () => {
    const f = await fixture();
    try {
      const historical = join(f.root, 'historical-evidence.txt'); await writeFile(historical, 'original immutable evidence\n');
      await mkdir(f.output); for (const name of ['endurance.json', 'daily-metrics.csv', 'report-data.md']) await symlink(historical, join(f.output, name));
      const result = run(f.input, f.output); expect(result.status, result.stderr).toBe(0);
      expect(await readFile(historical, 'utf8')).toBe('original immutable evidence\n');
      expect(JSON.parse(await readFile(join(f.output, 'endurance.json'), 'utf8')).runs[0].completedDays).toBe(2);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
});
