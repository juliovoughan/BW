import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ComputationalCacheSystem, assertWorldIntegrity } from '@blackwater/core';
import { createSimulation, type Simulation } from '@blackwater/simulation';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../storage/cache-node';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, conservedTotals, memorySample, observeGc, quantile, sourceProvenance } from './phase05-common';

export const CTS_BENCHMARK_MODES = ['original', 'memory', 'turn', 'world', 'both', 'reopened', 'cleared', 'invalidated'] as const;
type Mode = typeof CTS_BENCHMARK_MODES[number];
const args = argumentsMap();
const workerMode = args.get('worker');
const workloadArgument = args.get('workload') ?? 'phase06';
if (workloadArgument !== 'phase06' && workloadArgument !== 'phase09') throw Error('CTS benchmark workload must be phase06 or phase09');
const workload: 'phase06' | 'phase09' = workloadArgument;
const list = (key: string, fallback: string): number[] => (args.get(key) ?? fallback).split(',').map(value => {
  const number = Number(value); if (!Number.isSafeInteger(number) || number < 0) throw Error(`Invalid ${key}`); return number;
});

async function worker(mode: Mode) {
  const population = integerArgument(args, 'population', 100), minutes = integerArgument(args, 'minutes', 120);
  const waitMs = integerArgument(args, 'wait-ms', 8), operations = integerArgument(args, 'operations', 128);
  const horizons = integerArgument(args, 'horizons', 1);
  if (![1, 2, 3].includes(horizons) || !population || !minutes) throw Error('Invalid CTS workload');
  const directory = args.get('directory'); if (!directory) throw Error('Worker requires a cache directory');
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-07/cts-worker.json');
  await mkdir(dirname(output), { recursive: true });
  const processStarted = performance.now(), processCpuStarted = process.cpuUsage(), source = await sourceProvenance();
  const warmupMinutes = integerArgument(args, 'warmup-minutes', 60), warmupAt = performance.now(), warmupCpu = process.cpuUsage();
  if (warmupMinutes) {
    let warmup: Simulation | undefined = createSimulation({ seed: 'phase07-cts-jit-warmup', population: 100, workload: 'phase06' });
    warmup.advance(warmupMinutes, { interruptible: false }); warmup.dispose(); warmup = undefined;
    await new Promise<void>(done => setImmediate(done));
  }
  const warmupCost = process.cpuUsage(warmupCpu), warmupMs = performance.now() - warmupAt;
  const started = performance.now(), cpuStarted = process.cpuUsage();
  const gc = observeGc(), samples = [memorySample()], totals: Record<string, number> = {};
  const seed = 'phase07-cts-comparison-v1';
  const identity = { worldId: `cts-experiment:${population}`, branchId: 'fixed-initial-scenario', schemaVersion: 1,
    rulesVersion: source.runtimeSha256, configurationHash: createHash('sha256').update(JSON.stringify({ seed, population, workload })).digest('hex') };
  let cache: ComputationalCacheSystem | undefined;
  const makeCache = () => new ComputationalCacheSystem(new NodeComputationalCacheStorage(directory), identity,
    { turnDiskBytes: mode === 'world' ? 0 : 8 * 1024 * 1024, worldDiskBytes: mode === 'turn' ? 0 : 32 * 1024 * 1024,
      hotBytes: 512 * 1024, pendingWriteBytes: 256 * 1024 }, nodeCacheSha256);
  const disk = !['original', 'memory'].includes(mode);
  if (disk) cache = makeCache();
  const makeSimulation = () => createSimulation({ seed, population, workload,
    ...(mode === 'original' ? {} : { causal: { cache, horizons: horizons as 1 | 2 | 3, maxOperations: operations,
      maxResidentBytes: 512 * 1024, persistMinimumCostMs: 0 } }) });
  let sim: Simulation | undefined = makeSimulation();
  const initialTotals = conservedTotals(sim.world), rngBefore = sim.rng.snapshot(), initialAt = sim.world.time, initialRevision = sim.world.revision;
  const preparations: unknown[] = [], actionLatencies: number[] = [];
  let firstSessionCache: ReturnType<ComputationalCacheSystem['getCacheStats']> | undefined;
  // Reopening measures the discarded first session's work as well as its reuse.
  if (mode === 'reopened') {
    const at = performance.now(); preparations.push(await sim.prepareCausalTurns({ maxMs: waitMs, maxOperations: operations }));
    await cache!.flush(); totals.firstSessionPreparationAndFlushMs = performance.now() - at;
    assert.deepEqual(sim.rng.snapshot(), rngBefore); assert.equal(sim.world.time, initialAt); assert.equal(sim.world.revision, initialRevision);
    firstSessionCache = cache!.getCacheStats();
    sim.dispose(); sim = undefined; await cache!.close(); cache = makeCache(); sim = makeSimulation(); samples.push(memorySample());
  }
  const intervention = mode === 'invalidated' || args.get('intervention') === 'true';
  let advanced = 0;
  while (advanced < minutes) {
    if (sim.causal) {
      const beforeRng = sim.rng.snapshot();
      const at: number = sim.world.time, revision: number = sim.world.revision;
      preparations.push(await sim.prepareCausalTurns({ maxMs: waitMs, maxOperations: operations }));
      assert.deepEqual(sim.rng.snapshot(), beforeRng, 'Preparation consumed canonical RNG');
      assert.equal(sim.world.time, at); assert.equal(sim.world.revision, revision);
      if (mode === 'cleared') {
        const clearAt = performance.now(); await cache!.clearAllComputationalCaches(); sim.causal.clearCache();
        totals.clearMs = (totals.clearMs ?? 0) + performance.now() - clearAt;
      }
    }
    if (!advanced && intervention) {
      const citizen = Object.values(sim.world.citizens).find(value => value.alive)!;
      const result = sim.resolver.resolve([{ id: 'benchmark:local-intervention', source: 'benchmark', priority: 50,
        commands: [{ type: 'citizen.update', citizenId: citizen.id, patch: { needs: { ...citizen.needs, hunger: Math.min(100, citizen.needs.hunger + 1) } } }] }]);
      assert.equal(result.rejected.length, 0);
    }
    const step = Math.min(30, minutes - advanced), at = performance.now();
    sim.advance(step, { interruptible: false }); actionLatencies.push(performance.now() - at); advanced += step; samples.push(memorySample());
  }
  const simulationDone = performance.now(), engineCpu = process.cpuUsage(cpuStarted);
  const validationAt = performance.now(); assertWorldIntegrity(sim.world); assertConserved(sim.world, initialTotals); assert.deepEqual(sim.bus.errors, []);
  totals.validationMs = performance.now() - validationAt;
  const flushAt = performance.now(); await cache?.flush(); totals.finalFlushMs = performance.now() - flushAt;
  const hashAt = performance.now(), hash = createHash('sha256');
  const exported = await sim.exportSave({ write(chunk) { hash.update(chunk); } }); totals.exportAndHashMs = performance.now() - hashAt;
  const sha256 = hash.digest('hex'), causal = sim.causal?.metrics(), cacheStats = cache?.getCacheStats(), budget = sim.memory.inspect();
  const pendingTasks = sim.scheduler.pendingCount; sim.dispose(); sim = undefined; await cache?.close(); samples.push(memorySample());
  await new Promise<void>(done => setImmediate(done));
  const totalCpu = process.cpuUsage(cpuStarted), wholeProcessCpu = process.cpuUsage(processCpuStarted), latency = [...actionLatencies].sort((a, b) => a - b);
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Source changed during CTS benchmark');
  const report = { status: 'PASSED', workloadVersion: 'phase07-cts-v4', workload, source, seed, population, mode, intervention, minutes, waitBudgetMs: waitMs,
    internalWarmup: { population: 100, minutes: warmupMinutes, wallMs: warmupMs, cpuMs: (warmupCost.user + warmupCost.system) / 1000 },
    wholeProcess: { wallMs: performance.now() - processStarted, cpuMs: (wholeProcessCpu.user + wholeProcessCpu.system) / 1000 },
    preparationOperationBudget: operations, horizons, initialAt, finalAt: initialAt + minutes, pendingTasks,
    elapsedMs: performance.now() - started, throughSimulationWallMs: simulationDone - started,
    throughSimulationCpuMs: (engineCpu.user + engineCpu.system) / 1000, totalCpuMs: (totalCpu.user + totalCpu.system) / 1000,
    actionLatenciesMs: actionLatencies, latency: { medianMs: quantile(latency, .5), p95Ms: quantile(latency, .95), maxMs: Math.max(0, ...latency) },
    preparations, causal, cache: cacheStats, firstSessionCache,
    cacheTotalIo: { bytesRead: (cacheStats?.bytesRead ?? 0) + (firstSessionCache?.bytesRead ?? 0),
      bytesWritten: (cacheStats?.bytesWritten ?? 0) + (firstSessionCache?.bytesWritten ?? 0), segmentWrites: (cacheStats?.segmentWrites ?? 0) + (firstSessionCache?.segmentWrites ?? 0) },
    canonicalSha256: sha256, portableBytes: exported.bytes, budget, harness: totals,
    gc: gc.summary(), memorySamples: samples, processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
    limits: ['Preparation wait is an explicit wall-time ceiling, not an artificial sleep. Actual completed operations and elapsed time are recorded.',
      'One live operational world per worker. Reopening reconstructs the identical initial scenario after releasing the first engine; no future world clones.',
      'The local cognitive intervention has a separate original-scheduler control. Its hash is never compared to a workload without the same intervention.',
      'Initialisation, first-session preparation, final cache flush and export are included in total workload CPU. A separate in-process JIT warmup and source inspection precede measurement and are included in wholeProcess CPU/RSS.',
      'Perceived action latency excludes preparation and final persistence. Warmup repetitions and the internal warmup of every worker are reported separately.',
      'Endpoint heap samples are not certified instantaneous peaks. OS maxRSS covers the entire worker. No forced GC.'] };
  gc.stop(); await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ mode, population, waitMs, sha256, latency: report.latency, output }));
}

if (workerMode) {
  if (!CTS_BENCHMARK_MODES.includes(workerMode as Mode)) throw Error('Unknown CTS benchmark mode');
  await worker(workerMode as Mode);
} else {
  const populations = list('populations', '100,300'), waits = list('wait-budgets', '0,8,32');
  const modes = (args.get('modes') ?? CTS_BENCHMARK_MODES.join(',')).split(',') as Mode[];
  if (modes.some(mode => !CTS_BENCHMARK_MODES.includes(mode)) || !populations.every(Boolean)) throw Error('Invalid CTS modes/populations');
  const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1);
  if (!repetitions) throw Error('At least one measured repetition is required');
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-07/cts-benchmark.json');
  const directory = resolve(args.get('directory') ?? `${output}.workers`); await mkdir(directory, { recursive: true }); await mkdir(dirname(output), { recursive: true });
  const source = await sourceProvenance(), executions: unknown[] = [], reports: Record<string, unknown>[] = [];
  const cases = [...modes.map(mode => ({ mode, intervention: mode === 'invalidated' })),
    ...(modes.includes('invalidated') ? [{ mode: 'original' as Mode, intervention: true }] : [])];
  if (!modes.includes('original') && modes.some(mode => mode !== 'invalidated')) cases.unshift({ mode: 'original', intervention: false });
  for (const population of populations) for (const wait of waits) for (let repeat = -warmups; repeat < repetitions; repeat++) {
    let normalHash: string | undefined, interventionHash: string | undefined;
    const batch: Record<string, unknown>[] = [];
    for (const scenario of cases) {
      const label = `${population}-${wait}-${repeat < 0 ? `warmup${-repeat}` : `repeat${repeat + 1}`}-${scenario.mode}${scenario.intervention ? '-intervention' : ''}`;
      const destination = join(directory, `${label}.json`), cacheDirectory = join(directory, `${label}-storage`);
      const command = ['--import', 'tsx', fileURLToPath(import.meta.url), '--worker', scenario.mode, '--population', String(population), '--wait-ms', String(wait),
        '--intervention', String(scenario.intervention), '--directory', cacheDirectory, '--output', destination,
        '--minutes', args.get('minutes') ?? '120', '--horizons', args.get('horizons') ?? '1', '--operations', args.get('operations') ?? '128',
        '--warmup-minutes', args.get('warmup-minutes') ?? '60', '--workload', workload];
      const startedAt = new Date().toISOString(), at = performance.now(), child = spawn(process.execPath, command, { stdio: ['ignore', 'inherit', 'inherit'] });
      const result = await new Promise<{ code: number | null; signal: string | null }>((done, reject) => { child.on('error', reject); child.on('close', (code, signal) => done({ code, signal })); });
      executions.push({ command: [process.execPath, ...command], startedAt, elapsedMs: performance.now() - at, ...result });
      await writeFile(`${output}.progress.json`, `${JSON.stringify({ status: 'INCOMPLETE', source, executions, reports }, null, 2)}\n`);
      assert.equal(result.code, 0, `CTS worker failed; evidence retained: ${label}`);
      const report = JSON.parse(await readFile(destination, 'utf8')) as Record<string, unknown>;
      assert.equal((report.source as { runtimeSha256: string }).runtimeSha256, source.runtimeSha256);
      report.repetition = repeat; report.warmup = repeat < 0; batch.push(report); reports.push(report);
      if (scenario.mode === 'original') {
        if (scenario.intervention) interventionHash = String(report.canonicalSha256); else normalHash = String(report.canonicalSha256);
      }
    }
    for (const report of batch) {
      const expected = report.intervention ? interventionHash : normalHash;
      if (expected) assert.equal(report.canonicalSha256, expected, 'CTS/cache mode changed the confirmed world');
    }
  }
  const summaries = [];
  for (const population of populations) for (const waitBudgetMs of waits) for (const scenario of cases) {
    const rows = reports.filter(row => row.population === population && row.waitBudgetMs === waitBudgetMs && row.mode === scenario.mode && row.intervention === scenario.intervention && !row.warmup);
    const values = rows.map(row => Number(row.throughSimulationWallMs)).sort((a, b) => a - b), cpu = rows.map(row => Number(row.totalCpuMs)).sort((a, b) => a - b);
    summaries.push({ population, waitBudgetMs, ...scenario, n: rows.length, wallMs: { median: quantile(values, .5), min: values[0], max: values.at(-1), p95: quantile(values, .95) },
      totalCpuMs: { median: quantile(cpu, .5), min: cpu[0], max: cpu.at(-1) },
      actionP95MedianMs: quantile(rows.map(row => Number((row.latency as { p95Ms: number }).p95Ms)).sort((a, b) => a - b), .5) });
  }
  await writeFile(output, `${JSON.stringify({ status: 'PASSED', workloadVersion: 'phase07-cts-v4', workload, source, at: new Date().toISOString(), populations, waits, repetitions, warmups, modes, cases,
    command: [process.execPath, ...process.argv.slice(1)], summaries, executions, reports,
    limitations: ['Report identifies all warmups separately; no result or outlier is discarded.', 'Runtime and contention affect timings; compare only these identical source/workload/configuration groups.',
      'CTS remains experimental; lower action latency does not imply lower total CPU or RSS.', 'Unrequested populations, wait budgets and repetitions are NOT_RUN, never inferred from these measurements.'] }, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: 'PASSED', output, measuredWorkers: reports.filter(row => !row.warmup).length }));
}
