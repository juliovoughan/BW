import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import type { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { recoveryObservation09 } from './phase09-run';
import { AuditProfiler08, type AuditPhaseToken08 } from '../audit/phase08-profiler';
import { Phase08Observer, type Phase08ObserverState } from '../audit/phase08-observer';
import { sourceProvenance } from './phase05-common';
import { inspectEndurance07, runEndurance07, type EnduranceDiagnostics, type EnduranceOptions } from './phase07-endurance';

async function atomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`, handle = await open(temporary, 'wx');
  try {
    try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}
async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
export interface Phase10RunOptions extends Omit<EnduranceOptions, 'workload' | 'diagnostics' | 'profilePopulation' | 'alignBlocksToStart'> {
  workload?: FoodAuditWorkload;
  recovery?: boolean;
  sampleSize?: number;
  traceActors?: boolean;
  memorySampleIntervalMs?: number;
  extension?: FoodAuditExtension;
}

type FoodAuditWorkload = 'phase09' | 'phase10' | 'phase11' | 'phase12';
export interface FoodAuditExtension {
  driverFiles: readonly string[];
  defaultWorkload?: 'phase11' | 'phase12';
  attach(simulation: Simulation): {
    interval(): unknown;
    boundary(complete: boolean): unknown;
    dispose(): void;
  };
}
function validWorkload(workload: string, extension: FoodAuditExtension | undefined): workload is FoodAuditWorkload {
  if (extension?.defaultWorkload === 'phase12') return workload === 'phase12' || workload === 'phase11';
  return workload === 'phase10' || (extension ? workload === 'phase11' : workload === 'phase09');
}

type FoodCounters = ReturnType<Simulation['foodMetrics']>;

/** Metrics reset at process restore. Only credit increments between observations in this process. */
export function foodCounterDelta10(current: FoodCounters, previous: FoodCounters): FoodCounters {
  const { failureReasons: causes, ...values } = current;
  const failureReasons = Object.fromEntries(Object.entries(causes).map(([reason, count]) => [reason, count - (previous.failureReasons[reason] ?? 0)]));
  return {
    ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value - previous[key as keyof typeof values]])),
    failureReasons,
  } as FoodCounters;
}

/** Food audit using the original Phase08 observer over the original transactional endurance runner.
 * Checkpoint selection, portable hashes, source guards, locks and statuses all
 * remain the responsibility of runEndurance07. No independent save path exists.
 */
export async function runPhase10(options: Phase10RunOptions) {
  // Retain the audit09 directory envelope so the existing, frozen report
  // collector can also inspect these runs. The driver version distinguishes it.
  const configPath = await mutableReportOutput(join(resolve(options.directory), 'audit09-config.json'));
  const directory = dirname(configPath), auditDirectory = join(directory, 'audit09');
  await mkdir(auditDirectory, { recursive: true });
  const driverFiles = ['tools/benchmark/phase10-run.ts', 'tools/benchmark/phase09-run.ts', 'tools/benchmark/phase07-endurance.ts', 'tools/audit/phase08-observer.ts', 'tools/audit/phase08-profiler.ts', ...(options.extension?.driverFiles ?? [])];
  const instrumentation = Object.fromEntries(await Promise.all(driverFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  const previousConfig = await optionalJson<{ recovery: boolean; sampleSize: number; traceActors: boolean; memorySampleIntervalMs: number; workload: FoodAuditWorkload }>(configPath);
  const recovery = options.recovery ?? previousConfig?.recovery ?? true;
  const defaultWorkload = options.extension?.defaultWorkload ?? (options.extension ? 'phase11' : 'phase10');
  const workload = options.workload ?? previousConfig?.workload ?? defaultWorkload;
  if (!validWorkload(workload, options.extension)) throw Error(`Unsupported food audit workload: ${workload}`);
  const config = { version: `${defaultWorkload}-audit-v1`, workload, recovery, sampleSize: options.sampleSize ?? previousConfig?.sampleSize ?? 10, traceActors: options.traceActors ?? previousConfig?.traceActors ?? false,
    hourMinutes: 60, memorySampleIntervalMs: options.memorySampleIntervalMs ?? previousConfig?.memorySampleIntervalMs ?? 1000, alignedDailyBoundaries: true,
    ctsEnabled: false, computationalCachesInstantiated: false, journalInstantiated: false,
    instrumentation, nodeOptions: process.env.NODE_OPTIONS ?? '', heapLimitBytes: getHeapStatistics().heap_size_limit };
  if (!Number.isSafeInteger(config.sampleSize) || config.sampleSize < 1 || config.sampleSize > 100) throw Error('sampleSize must be between 1 and 100');
  if (!Number.isSafeInteger(config.memorySampleIntervalMs) || config.memorySampleIntervalMs < 1) throw Error('memorySampleIntervalMs must be positive');
  if (previousConfig) assert.deepEqual(config, previousConfig, 'Food observer/configuration changed; choose a new run');
  else {
    if (options.resume) throw Error('Phase10 observer configuration missing; refusing untracked resume');
    const handle = await open(configPath, 'wx');
    try { await handle.writeFile(JSON.stringify(config) + '\n'); await handle.sync(); } finally { await handle.close(); }
  }
  const profiler = new AuditProfiler08(undefined, { sampleIntervalMs: config.memorySampleIntervalMs });
  const phases = new Map<string, AuditPhaseToken08>(), streams = new Map<string, FileHandle>();
  let previousFood: FoodCounters | undefined;
  let supplement: ReturnType<FoodAuditExtension['attach']> | undefined;
  let observer: Phase08Observer | undefined, attemptDirectory = '', startTime = 0, attemptId = '', attached = false;
  let targetTime = 0;
  const row = async (name: string, value: unknown) => {
    const stream = streams.get(name); if (!stream) throw Error(`Missing Phase10 stream: ${name}`);
    await stream.writeFile(JSON.stringify(value) + '\n');
  };
  const memory = async () => { await row('memory', profiler.drainMemorySamples()); };
  const hour = async (simulation: Simulation) => {
    const { sampled, sampleTransitionTrace, ...aggregate } = observer!.sampleHour();
    const common = { attemptId, at: simulation.world.time, elapsedMinutes: simulation.world.time - startTime, day: (simulation.world.time - startTime) / 1440 };
    const currentFood = simulation.foodMetrics();
    const food = { interval: foodCounterDelta10(currentFood, previousFood ?? currentFood), reserve: simulation.foodReserves() };
    previousFood = currentFood;
    await row('hourly', { ...aggregate, ...common, recovery: recoveryObservation09(simulation), food, ...(supplement ? { household: supplement.interval() } : {}) });
    if (config.traceActors) await row('actors', { ...common, sampled, sampleTransitionTrace });
    await memory();
  };
  const diagnostics: EnduranceDiagnostics = {
    stage(name, edge) {
      if (name === 'diagnosticsMs' || name === 'metadataMs') return;
      if (edge === 'before') phases.set(name, name === 'advance' ? profiler.beginTurn() : profiler.beginPhase(name));
      else {
        const token = phases.get(name);
        if (token) { if (name === 'advance') profiler.endTurn(token); else profiler.endPhase(token); phases.delete(name); }
      }
    },
    async start(simulation, context) {
      attemptId = context.attemptId; startTime = context.previous?.startTime ?? simulation.world.time;
      targetTime = context.config.durationMinutes + startTime;
      attemptDirectory = join(auditDirectory, attemptId); await mkdir(attemptDirectory, { recursive: true });
      for (const name of ['hourly', 'performance', 'memory', 'turns', ...(config.traceActors ? ['actors'] : [])]) streams.set(name, await open(join(attemptDirectory, `${name}.jsonl`), 'wx'));
      const restored = context.previous ? await optionalJson<{ boundary: { portableSha256: string }; state: Phase08ObserverState }>(join(auditDirectory, `observer-${context.previous.boundary.commitId}.json`)) : undefined;
      if (context.previous) { assert.ok(restored, 'Confirmed checkpoint has no Phase10 observer state'); assert.equal(restored.boundary.portableSha256, context.previous.boundary.portableSha256); }
      assert.equal(simulation.world.simulationConfig?.workload, workload);
      previousFood = simulation.foodMetrics();
      assert.equal(recoveryObservation09(simulation).enabled, recovery, 'Loaded canonical recovery mode differs from audit configuration');
      observer = new Phase08Observer(simulation, { sampleSize: config.sampleSize, ...(restored ? { state: restored.state } : {}) });
      profiler.attach(simulation); attached = true;
      supplement = options.extension?.attach(simulation);
      await atomic(join(attemptDirectory, 'started.json'), { at: new Date().toISOString(), context, config, source: await sourceProvenance(), instrumentation,
        notes: ['One operational world; observation never consumes RNG or changes plans.', 'Hourly rows after the last confirmed checkpoint are unconfirmed evidence.',
          'ARP on/off changes behavior deliberately; do not require equal hashes between these two modes.', 'CTS and computational caches are not instantiated.',
          'Food interval counters use the start of each process as zero on resume. Wall times overlap normal population execution.',
          'Detailed actor rows are opt-in; compact aggregate counters and the bounded observer resume state are always retained.'] });
      if (!context.previous) await hour(simulation);
    },
    async turn(simulation, detail) { await row('turns', { ...detail, attemptId }); await hour(simulation); },
    async boundary(simulation, boundary, detail) {
      await memory(); for (const stream of streams.values()) await stream.sync();
      const day = (boundary.time - startTime) / 1440, profile = profiler.daySummary(Math.floor(day));
      const record = { at: boundary.time, day, attemptId, boundary, profile, recovery: recoveryObservation09(simulation), canonical: detail,
        food: { attemptCumulative: simulation.foodMetrics(), reserve: simulation.foodReserves() },
        ...(supplement ? { household: supplement.boundary(boundary.time === targetTime) } : {}),
        marketHours: Object.values(simulation.world.life?.markets ?? {}).map(({ buildingId, opensAt, closesAt }) => ({ buildingId, opensAt, closesAt })),
        journal: { active: false, entries: 0, bytes: 0 }, computationalCaches: { active: false, turnBytes: 0, worldBytes: 0 } };
      await row('performance', record); await streams.get('performance')!.sync();
      await atomic(join(auditDirectory, `observer-${boundary.commitId}.json`), { boundary, state: observer!.snapshot() });
      await atomic(join(attemptDirectory, `boundary-${boundary.index}.json`), record);
    },
    async close() {
      try {
        if (attached) { await memory(); await atomic(join(attemptDirectory, 'ended.json'), { at: new Date().toISOString(), profile: profiler.summary(), lastObservedAt: observer!.snapshot().at }); }
      } finally {
        supplement?.dispose(); supplement = undefined;
        observer?.dispose(); observer = undefined; profiler.dispose(); attached = false;
        for (const stream of streams.values()) { await stream.sync(); await stream.close(); } streams.clear();
      }
    },
  };
  try {
    return await runEndurance07({ ...options, directory, recovery, workload, turnMinutes: 60, blockMinutes: options.blockMinutes ?? (options.resume ? undefined : 1440),
      segmentBytes: options.segmentBytes ?? 524288, alignBlocksToStart: true, diagnostics, profilePopulation: false });
  } finally { if (!attached) profiler.dispose(); }
}

export async function phase10RunCli(argv = process.argv.slice(2), extension?: FoodAuditExtension) {
  const args = argumentsMap(argv), directory = args.get('directory');
  const supported = extension?.defaultWorkload === 'phase12' ? 'phase12|phase11' : extension ? 'phase11|phase10' : 'phase10|phase09';
  if (!directory) throw Error(`Use --directory PATH [--workload ${supported}] [--population 3000 --days 30] [--resume true] [--recovery true|false]`);
  if (args.get('inspect') === 'true') { const result = await inspectEndurance07(resolve(directory)); console.log(JSON.stringify(result)); return result; }
  if (args.has('days') && args.has('minutes')) throw Error('Choose --days or --minutes');
  if (args.has('recovery') && !['true', 'false'].includes(args.get('recovery')!)) throw Error('--recovery must be true or false');
  const workload = args.get('workload');
  if (workload !== undefined && !validWorkload(workload, extension)) throw Error(`Use --workload ${supported}`);
  const integer = (key: string) => args.has(key) ? integerArgument(args, key, 0) : undefined;
  const resume = args.get('resume') === 'true', controller = new AbortController();
  let interruption: { signal: string; receivedAt: string } | undefined;
  const abort = (signal: string) => { interruption = { signal, receivedAt: new Date().toISOString() }; controller.abort(Error(signal)); };
  const int = () => abort('SIGINT'), term = () => abort('SIGTERM'); process.on('SIGINT', int); process.on('SIGTERM', term);
  try {
    const result = await runPhase10({ directory, resume, workload, extension, seed: args.get('seed'), population: integer('population') ?? (resume ? undefined : 3000),
      durationMinutes: args.has('days') ? integerArgument(args, 'days', 0) * 1440 : integer('minutes') ?? (resume ? undefined : 30 * 1440),
      ...(args.has('recovery') ? { recovery: args.get('recovery') === 'true' } : {}),
      maxBlocks: integer('max-blocks'), budgetMs: integer('budget-ms'), sampleSize: integer('sample-size'),
      ...(args.has('trace-actors') ? { traceActors: args.get('trace-actors') === 'true' } : {}),
      blockMinutes: integer('block-minutes'), memorySampleIntervalMs: integer('memory-interval-ms'), signal: controller.signal, interruptionEvidence: () => interruption,
      onProgress: manifest => console.log(JSON.stringify({ status: 'confirmed', logicalTime: manifest.boundary.time, completedDays: manifest.completedDays,
        targetDays: manifest.config.durationMinutes / 1440, sha256: manifest.boundary.portableSha256 })) });
    console.log(JSON.stringify(result)); if (result.status.startsWith('FAILED_')) process.exitCode = 1; return result;
  } finally { process.off('SIGINT', int); process.off('SIGTERM', term); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await phase10RunCli();
