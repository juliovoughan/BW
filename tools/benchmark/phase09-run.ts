import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, type FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import type { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { AuditProfiler08, type AuditPhaseToken08 } from '../audit/phase08-profiler';
import { Phase08Observer, type Phase08ObserverState } from '../audit/phase08-observer';
import { sourceProvenance } from './phase05-common';
import { inspectEndurance07, runEndurance07, type EnduranceDiagnostics, type EnduranceOptions } from './phase07-endurance';

async function atomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`, handle = await open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
}
async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
export interface Phase09RunOptions extends Omit<EnduranceOptions, 'workload' | 'diagnostics' | 'profilePopulation' | 'alignBlocksToStart'> {
  recovery?: boolean;
  sampleSize?: number;
  traceActors?: boolean;
  memorySampleIntervalMs?: number;
}

/** Observation only: canonical counters are read without advancing decisions or RNG. */
export function recoveryObservation09(simulation: Simulation) {
  const component = Reflect.get(simulation.world, 'recovery') as { version?: number; settings?: { enabled?: boolean }; stats?: unknown; actors?: object } | undefined;
  const engine = Reflect.get(simulation, 'recovery') as { metrics?: () => unknown } | undefined;
  return { version: component?.version ?? null, enabled: component?.settings?.enabled ?? false,
    actorCount: Object.keys(component?.actors ?? {}).length, canonical: component?.stats ?? null,
    runtime: engine?.metrics?.() ?? null };
}

/** A compact Phase09 observer over the original transactional endurance runner.
 * Checkpoint selection, portable hashes, source guards, locks and statuses all
 * remain the responsibility of runEndurance07. No independent save path exists.
 */
export async function runPhase09(options: Phase09RunOptions) {
  const directory = resolve(options.directory), auditDirectory = join(directory, 'audit09');
  await mkdir(auditDirectory, { recursive: true });
  const driverFiles = ['tools/benchmark/phase09-run.ts', 'tools/benchmark/phase07-endurance.ts', 'tools/audit/phase08-observer.ts', 'tools/audit/phase08-profiler.ts'];
  const instrumentation = Object.fromEntries(await Promise.all(driverFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  const previousConfig = await optionalJson<{ recovery: boolean; sampleSize: number; traceActors: boolean; memorySampleIntervalMs: number }>(join(directory, 'audit09-config.json'));
  const recovery = options.recovery ?? previousConfig?.recovery ?? true;
  const config = { version: 'phase09-audit-v1', recovery, sampleSize: options.sampleSize ?? previousConfig?.sampleSize ?? 10, traceActors: options.traceActors ?? previousConfig?.traceActors ?? false,
    hourMinutes: 60, memorySampleIntervalMs: options.memorySampleIntervalMs ?? previousConfig?.memorySampleIntervalMs ?? 1000, alignedDailyBoundaries: true,
    ctsEnabled: false, computationalCachesInstantiated: false, journalInstantiated: false,
    instrumentation, nodeOptions: process.env.NODE_OPTIONS ?? '', heapLimitBytes: getHeapStatistics().heap_size_limit };
  if (!Number.isSafeInteger(config.sampleSize) || config.sampleSize < 1 || config.sampleSize > 100) throw Error('sampleSize must be between 1 and 100');
  if (!Number.isSafeInteger(config.memorySampleIntervalMs) || config.memorySampleIntervalMs < 1) throw Error('memorySampleIntervalMs must be positive');
  if (previousConfig) assert.deepEqual(config, previousConfig, 'Phase09 observer/configuration changed; choose a new run');
  else {
    if (options.resume) throw Error('Phase09 observer configuration missing; refusing untracked resume');
    await atomic(join(directory, 'audit09-config.json'), config);
  }
  const profiler = new AuditProfiler08(undefined, { sampleIntervalMs: config.memorySampleIntervalMs });
  const phases = new Map<string, AuditPhaseToken08>(), streams = new Map<string, FileHandle>();
  let observer: Phase08Observer | undefined, attemptDirectory = '', startTime = 0, attemptId = '', attached = false;
  const row = async (name: string, value: unknown) => {
    const stream = streams.get(name); if (!stream) throw Error(`Missing Phase09 stream: ${name}`);
    await stream.writeFile(JSON.stringify(value) + '\n');
  };
  const memory = async () => { await row('memory', profiler.drainMemorySamples()); };
  const hour = async (simulation: Simulation) => {
    const { sampled, sampleTransitionTrace, ...aggregate } = observer!.sampleHour();
    const common = { attemptId, at: simulation.world.time, elapsedMinutes: simulation.world.time - startTime, day: (simulation.world.time - startTime) / 1440 };
    await row('hourly', { ...common, ...aggregate, recovery: recoveryObservation09(simulation) });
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
      attemptDirectory = join(auditDirectory, attemptId); await mkdir(attemptDirectory, { recursive: true });
      for (const name of ['hourly', 'performance', 'memory', 'turns', ...(config.traceActors ? ['actors'] : [])]) streams.set(name, await open(join(attemptDirectory, `${name}.jsonl`), 'wx'));
      const restored = context.previous ? await optionalJson<{ boundary: { portableSha256: string }; state: Phase08ObserverState }>(join(auditDirectory, `observer-${context.previous.boundary.commitId}.json`)) : undefined;
      if (context.previous) { assert.ok(restored, 'Confirmed checkpoint has no Phase09 observer state'); assert.equal(restored.boundary.portableSha256, context.previous.boundary.portableSha256); }
      assert.equal(recoveryObservation09(simulation).enabled, recovery, 'Loaded canonical recovery mode differs from audit configuration');
      observer = new Phase08Observer(simulation, { sampleSize: config.sampleSize, ...(restored ? { state: restored.state } : {}) });
      profiler.attach(simulation); attached = true;
      await atomic(join(attemptDirectory, 'started.json'), { at: new Date().toISOString(), context, config, source: await sourceProvenance(), instrumentation,
        notes: ['One operational world; observation never consumes RNG or changes plans.', 'Hourly rows after the last confirmed checkpoint are unconfirmed evidence.',
          'ARP on/off changes behavior deliberately; do not require equal hashes between these two modes.', 'CTS and computational caches are not instantiated.',
          'Detailed actor rows are opt-in; compact aggregate counters and the bounded observer resume state are always retained.'] });
      if (!context.previous) await hour(simulation);
    },
    async turn(simulation, detail) { await row('turns', { ...detail, attemptId }); await hour(simulation); },
    async boundary(simulation, boundary, detail) {
      await memory(); for (const stream of streams.values()) await stream.sync();
      const day = (boundary.time - startTime) / 1440, profile = profiler.daySummary(Math.floor(day));
      const record = { at: boundary.time, day, attemptId, boundary, profile, recovery: recoveryObservation09(simulation), canonical: detail,
        journal: { active: false, entries: 0, bytes: 0 }, computationalCaches: { active: false, turnBytes: 0, worldBytes: 0 } };
      await row('performance', record); await streams.get('performance')!.sync();
      await atomic(join(auditDirectory, `observer-${boundary.commitId}.json`), { boundary, state: observer!.snapshot() });
      await atomic(join(attemptDirectory, `boundary-${boundary.index}.json`), record);
    },
    async close() {
      try {
        if (attached) { await memory(); await atomic(join(attemptDirectory, 'ended.json'), { at: new Date().toISOString(), profile: profiler.summary(), lastObservedAt: observer!.snapshot().at }); }
      } finally {
        observer?.dispose(); observer = undefined; profiler.dispose(); attached = false;
        for (const stream of streams.values()) { await stream.sync(); await stream.close(); } streams.clear();
      }
    },
  };
  try {
    return await runEndurance07({ ...options, directory, recovery, workload: 'phase09', turnMinutes: 60, blockMinutes: options.blockMinutes ?? (options.resume ? undefined : 1440),
      segmentBytes: options.segmentBytes ?? 524288, alignBlocksToStart: true, diagnostics, profilePopulation: false });
  } finally { if (!attached) profiler.dispose(); }
}

export async function phase09RunCli(argv = process.argv.slice(2)) {
  const args = argumentsMap(argv), directory = args.get('directory');
  if (!directory) throw Error('Use --directory PATH [--population 3000 --days 30] [--resume true] [--recovery true|false]');
  if (args.get('inspect') === 'true') { const result = await inspectEndurance07(resolve(directory)); console.log(JSON.stringify(result)); return result; }
  if (args.has('days') && args.has('minutes')) throw Error('Choose --days or --minutes');
  if (args.has('recovery') && !['true', 'false'].includes(args.get('recovery')!)) throw Error('--recovery must be true or false');
  const integer = (key: string) => args.has(key) ? integerArgument(args, key, 0) : undefined;
  const resume = args.get('resume') === 'true', controller = new AbortController();
  let interruption: { signal: string; receivedAt: string } | undefined;
  const abort = (signal: string) => { interruption = { signal, receivedAt: new Date().toISOString() }; controller.abort(Error(signal)); };
  const int = () => abort('SIGINT'), term = () => abort('SIGTERM'); process.on('SIGINT', int); process.on('SIGTERM', term);
  try {
    const result = await runPhase09({ directory, resume, seed: args.get('seed'), population: integer('population') ?? (resume ? undefined : 3000),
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
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await phase09RunCli();
