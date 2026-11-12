import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import type { Phase08Observer } from '../audit/phase08-observer';
import { mutableReportOutput } from '../report/mutable-output';
import { quantile, sourceProvenance } from './phase05-common';
import type { EnduranceManifest, EnduranceStatus } from './phase07-endurance';
import type { recoveryObservation09 } from './phase09-run';

type Hour = Omit<ReturnType<Phase08Observer['sampleHour']>, 'sampled' | 'sampleTransitionTrace'> & { recovery: ReturnType<typeof recoveryObservation09> };
interface AttemptEnd {
  status: EnduranceStatus; elapsedMs: number; processCpu: { userMs: number; systemMs: number; totalMs: number };
  stages: { advanceMs: number; validationMs: number; checkpointMs: number; hashAndExportMs: number; sourceGuardMs: number; metadataMs: number; diagnosticsMs: number };
  turns: { count: number; meanMs: number; medianMs: number; p95Ms: number; maxMs: number };
  processMaxRssBytes: number; gc: { count: number; durationMs: number; maxPauseMs: number }; memory: unknown;
}
interface ComparisonRow {
  population: number; recovery: boolean; repetition: number; warmup: boolean; directory: string;
  manifest: EnduranceManifest; attempt: AttemptEnd; firstHour: Hour; lastHour: Hour; finalMetrics: unknown;
  failedRoutineAttempts: number; consumedFoodUnits: number; foodPurchases: number; recoveryMetrics: ReturnType<typeof recoveryObservation09>;
}
async function firstAndLastHours(path: string, confirmedTime: number) {
  let first: Hour | undefined, last: Hour | undefined;
  const input = createReadStream(path), lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line) continue;
      const row = JSON.parse(line) as Hour;
      if (row.at <= confirmedTime) { first ??= row; last = row; }
    }
  } finally { lines.close(); input.destroy(); }
  return { first, last };
}
async function collect(directory: string, metadata: Pick<ComparisonRow, 'population' | 'recovery' | 'repetition' | 'warmup'>): Promise<ComparisonRow> {
  const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8')) as EnduranceManifest;
  const attemptDirectory = join(directory, 'attempts', manifest.lastAttemptId);
  const attempt = JSON.parse(await readFile(join(attemptDirectory, 'ended.json'), 'utf8')) as AttemptEnd;
  const block = JSON.parse(await readFile(join(attemptDirectory, `block-${String(manifest.boundary.index).padStart(7, '0')}.json`), 'utf8')) as { metrics: unknown };
  const { first, last } = await firstAndLastHours(join(directory, 'audit09', manifest.lastAttemptId, 'hourly.jsonl'), manifest.boundary.time);
  assert.equal(manifest.status, 'PASSED'); assert.equal(attempt.status, 'PASSED');
  assert.ok(first && last, 'Completed worker lacks hourly observations');
  return { ...metadata, directory, manifest, attempt, firstHour: first, lastHour: last, finalMetrics: block.metrics,
    failedRoutineAttempts: last.cumulative.failedRoutineAttempts - first.cumulative.failedRoutineAttempts,
    consumedFoodUnits: last.cumulative.consumedFoodUnitsSinceAttachment - first.cumulative.consumedFoodUnitsSinceAttachment,
    foodPurchases: last.cumulative.foodPurchases - first.cumulative.foodPurchases, recoveryMetrics: last.recovery };
}
function statistics(values: number[]) {
  values.sort((a, b) => a - b);
  return { n: values.length, median: values.length ? quantile(values, .5) : null, min: values[0] ?? null, max: values.at(-1) ?? null, p95: values.length ? quantile(values, .95) : null };
}
interface OptimizationProfile {
  status: string; config: unknown; source: Awaited<ReturnType<typeof sourceProvenance>>;
  initialHash: string; finalHash: string; saveBytes: number;
  engine: { cpuMs: number; wallMs: number; turnP95Ms: number };
  harness: { exportMs: number; validationMs: number };
  checkpoint?: { writeMs: number; loadMs: number; equivalent: boolean };
  memory: { processMaxRssBytes: number };
}
async function optimizationComparison(args: Map<string, string>) {
  const referenceArg = args.get('reference-root'); if (!referenceArg) throw Error('Optimization comparison requires --reference-root PATH');
  const roots = { reference: resolve(referenceArg), candidate: process.cwd() };
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-09/optimization-ab.json');
  const directory = resolve(args.get('directory') ?? `${output}.workers`);
  const populations = (args.get('populations') ?? '100,300').split(',').map(Number), minutes = integerArgument(args, 'minutes', 1440);
  const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1);
  if (!repetitions || !minutes || populations.some(value => !Number.isSafeInteger(value) || value < 1)) throw Error('Positive populations, minutes and repetitions required');
  const sources = { reference: await sourceProvenance(roots.reference), candidate: await sourceProvenance(roots.candidate) };
  const sharedDriver = 'tools/benchmark/phase07-profile.ts';
  const drivers = { reference: createHash('sha256').update(await readFile(join(roots.reference, sharedDriver))).digest('hex'),
    candidate: createHash('sha256').update(await readFile(join(roots.candidate, sharedDriver))).digest('hex') };
  assert.equal(drivers.reference, drivers.candidate, 'Pure optimization requires the same unchanged profiler driver');
  await mkdir(directory, { recursive: true }); await mkdir(dirname(output), { recursive: true });
  const executions: unknown[] = [], rows: { population: number; repetition: number; warmup: boolean; variant: keyof typeof roots; profile: OptimizationProfile }[] = [];
  const seed = args.get('seed') ?? 'phase06-endurance-v1', nodeOptions = process.env.NODE_OPTIONS ?? '--max-old-space-size=5120';
  let incomplete = false;
  outer: for (const population of populations) for (let repetition = -warmups; repetition < repetitions; repetition++) {
    const pair: OptimizationProfile[] = [];
    const order: (keyof typeof roots)[] = (repetition + warmups) % 2 ? ['candidate', 'reference'] : ['reference', 'candidate'];
    for (const variant of order) {
      const label = `${population}-${repetition < 0 ? `warmup${-repetition}` : `repeat${repetition + 1}`}-${variant}`;
      const destination = join(directory, `${label}.json`), root = roots[variant];
      const command = ['--import', join(root, 'node_modules/tsx/dist/loader.mjs'), join(root, sharedDriver), '--population', String(population), '--minutes', String(minutes),
        '--workload', 'phase06', '--seed', seed, '--step', '60', '--instrument', 'true', '--warmup-minutes', args.get('warmup-minutes') ?? '240', '--output', destination,
        '--checkpoint', join(directory, `${label}-checkpoint`)];
      const stdout = createWriteStream(`${destination}.stdout.log`, { flags: 'wx' }), stderr = createWriteStream(`${destination}.stderr.log`, { flags: 'wx' });
      const startedAt = new Date().toISOString(), at = performance.now(); let stderrTail = '', deadlineFiredAt: string | undefined;
      const child = spawn(process.execPath, command, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: nodeOptions } });
      child.stdout.pipe(stdout); child.stderr.pipe(stderr); child.stderr.on('data', (data: Buffer) => { stderrTail = (stderrTail + data.toString('utf8')).slice(-32768); });
      const deadline = args.has('hard-timeout-ms') ? setTimeout(() => { deadlineFiredAt = new Date().toISOString(); child.kill('SIGTERM'); }, integerArgument(args, 'hard-timeout-ms', 0)) : undefined;
      const result = await new Promise<{ code: number | null; signal: string | null; spawnError?: string }>(done => {
        child.once('error', error => done({ code: null, signal: null, spawnError: String(error) })); child.once('close', (code, signal) => done({ code, signal }));
      });
      if (deadline) clearTimeout(deadline); await Promise.all([finished(stdout), finished(stderr)]);
      const fatalOomDiagnostic = stderrTail.match(/FATAL ERROR:[^\n]*(?:heap|Allocation failed|out of memory)[^\n]*|Allocation failed - JavaScript heap out of memory|ERR_WORKER_OUT_OF_MEMORY/i)?.[0];
      const status = fatalOomDiagnostic ? 'FAILED_OOM' : deadlineFiredAt ? 'TIMED_OUT' : result.signal ? 'INCOMPLETE' : result.code !== 0 ? 'FAILED_RUNTIME' : 'PASSED';
      executions.push({ label, variant, command: [process.execPath, ...command], cwd: root, nodeOptions, startedAt, wallMs: performance.now() - at, status,
        ...result, deadlineFiredAt, fatalOomDiagnostic, stdoutPath: `${destination}.stdout.log`, stderrPath: `${destination}.stderr.log` });
      if (status !== 'PASSED') { incomplete = true; break outer; }
      const profile = JSON.parse(await readFile(destination, 'utf8')) as OptimizationProfile;
      assert.equal(profile.status, 'PASSED'); assert.equal(profile.source.runtimeSha256, sources[variant].runtimeSha256); assert.equal(profile.checkpoint?.equivalent, true);
      rows.push({ population, repetition, warmup: repetition < 0, variant, profile }); pair.push(profile);
      await writeFile(`${output}.progress.json`, JSON.stringify({ status: 'INCOMPLETE', sources, executions, rows }) + '\n');
    }
    assert.equal(pair.length, 2);
    assert.deepEqual(pair[0]!.config, pair[1]!.config, 'Optimization workload differs');
    assert.equal(pair[0]!.initialHash, pair[1]!.initialHash, 'Optimization changed the initialized world');
    assert.equal(pair[0]!.finalHash, pair[1]!.finalHash, 'Optimization changed the complete canonical final world');
    assert.equal(pair[0]!.saveBytes, pair[1]!.saveBytes, 'Optimization changed the portable save format');
  }
  const summaries = [];
  for (const population of populations) for (const variant of ['reference', 'candidate'] as const) {
    const selected = rows.filter(row => row.population === population && row.variant === variant && !row.warmup).map(row => row.profile);
    summaries.push({ population, variant, n: selected.length, engineCpuMs: statistics(selected.map(row => row.engine.cpuMs)), engineWallMs: statistics(selected.map(row => row.engine.wallMs)),
      turnP95Ms: statistics(selected.map(row => row.engine.turnP95Ms)), maxRssBytes: statistics(selected.map(row => row.memory.processMaxRssBytes)),
      checkpointMs: statistics(selected.map(row => row.checkpoint!.writeMs)), loadMs: statistics(selected.map(row => row.checkpoint!.loadMs)),
      exportMs: statistics(selected.map(row => row.harness.exportMs)), saveBytes: statistics(selected.map(row => row.saveBytes)) });
  }
  const report = { status: incomplete ? 'INCOMPLETE' : 'PASSED', version: 'phase09-optimization-ab-v1', at: new Date().toISOString(), sources, drivers, roots,
    seed, populations, minutes, repetitions, warmups, nodeOptions, summaries, executions, rows,
    comparison: 'Pure optimization: identical phase06 workload, ARP absent in both worlds, full initialized/final portable SHA256 and bytes required equal.',
    limitations: ['Shared Phase07 profiler v2 is unchanged and used from each checkout; runtime fingerprints differ intentionally.', 'One live operational world per worker; the original engine and profiler are released before checkpoint reload.',
      'Checkpoint/export/integrity/load costs are reported separately from engine CPU. Process maxRSS covers the worker including the JIT warmup.',
      'All warmups and unfavorable results are retained; no discarded outliers. Order alternates deterministically, workers run sequentially.',
      'Timeout is recorded only when this controller fires its deadline; a signal without evidence remains INCOMPLETE. OOM requires the captured allocation diagnostic.',
      'This short comparison does not establish a speedup or memory improvement over sixty days.'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, output, completedWorkers: rows.length })); if (incomplete) process.exitCode = 1; return report;
}
export function summarizePhase09AB(rows: readonly ComparisonRow[]) {
  const summaries = [];
  for (const population of [...new Set(rows.map(row => row.population))]) for (const recovery of [false, true]) {
    const selected = rows.filter(row => row.population === population && row.recovery === recovery && !row.warmup);
    summaries.push({ population, recovery, n: selected.length,
      processWallMs: statistics(selected.map(row => row.attempt.elapsedMs)), processCpuMs: statistics(selected.map(row => row.attempt.processCpu.totalMs)),
      advanceWallMs: statistics(selected.map(row => row.attempt.stages.advanceMs)), checkpointWallMs: statistics(selected.map(row => row.attempt.stages.checkpointMs)),
      exportAndHashWallMs: statistics(selected.map(row => row.attempt.stages.hashAndExportMs)),
      actionP95Ms: statistics(selected.map(row => row.attempt.turns.p95Ms)), maxRssBytes: statistics(selected.map(row => row.attempt.processMaxRssBytes)),
      portableBytes: statistics(selected.map(row => row.manifest.boundary.portableBytes)),
      failedRoutineAttempts: statistics(selected.map(row => row.failedRoutineAttempts)), foodPurchases: statistics(selected.map(row => row.foodPurchases)),
      consumedFoodUnits: statistics(selected.map(row => row.consumedFoodUnits)), meanStoredHunger: statistics(selected.map(row => row.lastHour.needs.storedHunger.mean).filter((value): value is number => value !== null)),
      storedHungerAtLeast90: statistics(selected.map(row => row.lastHour.needs.storedHunger.atLeast90)),
      gcDurationMs: statistics(selected.map(row => row.attempt.gc.durationMs)) });
  }
  return summaries;
}

/** Paired behavior comparison, never a claim of equivalent-workload speedup.
 * Every worker delegates to the established crash-aware supervisor/runner and
 * owns exactly one operational world. Controllers never hydrate checkpoints.
 */
export async function phase09AbCli(argv = process.argv.slice(2)) {
  const args = argumentsMap(argv);
  if (args.get('comparison') === 'optimization') return optimizationComparison(args);
  if (args.has('comparison') && args.get('comparison') !== 'behavior') throw Error('--comparison must be behavior or optimization');
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-09/arp-ab.json');
  const directory = resolve(args.get('directory') ?? `${output}.workers`);
  const populations = (args.get('populations') ?? '100,300').split(',').map(Number);
  const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1), minutes = integerArgument(args, 'minutes', 1440);
  if (!repetitions || !minutes || !populations.length || populations.some(value => !Number.isSafeInteger(value) || value < 1)) throw Error('Positive populations, minutes and repetitions required');
  const seed = args.get('seed') ?? 'phase06-endurance-v1', source = await sourceProvenance();
  const driverFiles = ['tools/benchmark/phase09-ab.ts', 'tools/benchmark/phase09-run.ts', 'tools/benchmark/phase07-endurance.ts', 'tools/benchmark/phase07-endurance-supervisor.ts'];
  const instrumentation = Object.fromEntries(await Promise.all(driverFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  await mkdir(directory, { recursive: true }); await mkdir(dirname(output), { recursive: true });
  const rows: ComparisonRow[] = [], executions: unknown[] = [];
  const nodeOptions = process.env.NODE_OPTIONS ?? '--max-old-space-size=5120';
  let incomplete = false;
  const progress = async () => writeFile(`${output}.progress.json`, JSON.stringify({ status: 'INCOMPLETE', source, instrumentation, executions, rows }) + '\n');
  outer: for (const population of populations) for (let repetition = -warmups; repetition < repetitions; repetition++) {
    const pair: ComparisonRow[] = [];
    // Alternate order deterministically to expose, rather than hide, order/GC/runtime noise.
    const order = (repetition + warmups) % 2 ? [true, false] : [false, true];
    for (const recovery of order) {
      const label = `${population}-${repetition < 0 ? `warmup${-repetition}` : `repeat${repetition + 1}`}-arp-${recovery ? 'on' : 'off'}`;
      const workerDirectory = join(directory, label);
      const command = ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)),
        fileURLToPath(new URL('./phase07-endurance-supervisor.ts', import.meta.url)), '--worker-script', 'phase09', '--directory', workerDirectory,
        '--population', String(population), '--minutes', String(minutes), '--seed', seed, '--recovery', String(recovery), '--sample-size', args.get('sample-size') ?? '10'];
      if (args.has('hard-timeout-ms')) command.push('--hard-timeout-ms', String(integerArgument(args, 'hard-timeout-ms', 0)));
      const startedAt = new Date().toISOString(), at = performance.now();
      const child = spawn(process.execPath, command, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, NODE_OPTIONS: nodeOptions } });
      const result = await new Promise<{ code: number | null; signal: string | null; spawnError?: string }>(done => {
        child.once('error', error => done({ code: null, signal: null, spawnError: String(error) }));
        child.once('close', (code, signal) => done({ code, signal }));
      });
      const controllers = await readdir(join(workerDirectory, 'controllers')).catch(() => []);
      const controllerFiles = controllers.filter(path => path.endsWith('.json'));
      const controller = controllerFiles.length === 1 ? JSON.parse(await readFile(join(workerDirectory, 'controllers', controllerFiles[0]!), 'utf8')) as { status: EnduranceStatus } : undefined;
      executions.push({ label, command: [process.execPath, ...command], nodeOptions, startedAt, wallMs: performance.now() - at, ...result, controller });
      if (result.code !== 0 || controller?.status !== 'PASSED') { incomplete = true; await progress(); break outer; }
      const row = await collect(workerDirectory, { population, recovery, repetition, warmup: repetition < 0 });
      assert.equal(row.manifest.source.runtimeSha256, source.runtimeSha256, 'A/B source changed');
      pair.push(row); rows.push(row); await progress();
    }
    assert.equal(pair.length, 2);
    const off = pair.find(row => !row.recovery)!, on = pair.find(row => row.recovery)!;
    assert.deepEqual(off.manifest.initialTotals, on.manifest.initialTotals, 'A/B initialized different money/goods');
    assert.deepEqual({ ...off.manifest.config, recovery: undefined }, { ...on.manifest.config, recovery: undefined }, 'A/B parameters differ beyond recovery mode');
    // Repeatability within each mode is required; between modes behavior intentionally changes.
    for (const current of pair) {
      const previous = rows.find(row => row !== current && row.population === population && row.recovery === current.recovery);
      if (previous) assert.equal(current.manifest.boundary.portableSha256, previous.manifest.boundary.portableSha256, 'Identical ARP workload is not reproducible');
    }
  }
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'A/B runtime changed during measurement');
  const report = { status: incomplete ? 'INCOMPLETE' : 'PASSED', version: 'phase09-arp-ab-v1', source, instrumentation, at: new Date().toISOString(),
    seed, populations, minutes, repetitions, warmups, nodeOptions, command: [process.execPath, ...process.argv.slice(1)],
    comparison: 'Intentional behavior change: identical Phase09 workload and initial resources; recovery.enabled is the sole changed setting.',
    summaries: summarizePhase09AB(rows), executions, rows,
    limitations: ['No claim of general CPU acceleration: ARP changes the actions citizens execute.', 'All warmups and unsuccessful attempts are retained and excluded from measured medians explicitly.',
      'The controller never loads a world. Each supervised child uses one world, original scheduler, CTS off, no computational cache.',
      'Process CPU includes observer/checkpoint/export costs; advance wall time includes synchronous observation callbacks. Harness stage counters are reported separately and may overlap.',
      'Hourly endpoint hunger cannot establish continuous critical-hunger duration. Per-mode reproducibility is checked; on/off hashes are expected to differ.',
      'The pure-optimization comparison against the frozen Phase08 runtime must use phase06 with ARP absent, separately from this report.',
      'OS maxRSS covers initialization and diagnostics; sampled memory does not certify every transient peak. No forced GC or discarded outliers.'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, output, completedWorkers: rows.length }));
  if (incomplete) process.exitCode = 1;
  return report;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await phase09AbCli();
