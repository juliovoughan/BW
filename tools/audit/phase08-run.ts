import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, type FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { runEndurance07, inspectEndurance07, type EnduranceDiagnostics } from '../benchmark/phase07-endurance';
import { sourceProvenance } from '../benchmark/phase05-common';
import { AuditProfiler08, type AuditPhaseToken08 } from './phase08-profiler';
import { Phase08Observer, type Phase08ObserverState } from './phase08-observer';

async function atomic(path: string, data: unknown) {
  const temporary = `${path}.${process.pid}.tmp`, handle = await open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(data) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
}
async function maybe<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
export async function audit08Cli(argv = process.argv.slice(2)) {
  const args = argumentsMap(argv), directoryArg = args.get('directory');
  if (!directoryArg) throw Error('Use --directory PATH [--population 3000 --days 60] [--resume true]');
  const directory = resolve(directoryArg);
  if (args.get('inspect') === 'true') { console.log(JSON.stringify(await inspectEndurance07(directory))); return; }
  await mkdir(join(directory, 'audit'), { recursive: true });
  const driverFiles = ['tools/audit/phase08-run.ts', 'tools/audit/phase08-observer.ts', 'tools/audit/phase08-profiler.ts', 'tools/benchmark/phase07-endurance.ts'];
  const instrumentation = Object.fromEntries(await Promise.all(driverFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  const config = { version: 'phase08-audit-v1', sampleSize: integerArgument(args, 'sample-size', 40), hourMinutes: 60,
    memorySampleIntervalMs: integerArgument(args, 'memory-interval-ms', 1000), alignedDailyBoundaries: true,
    canonicalCtsEnabled: false, computationalCachesInstantiated: false, journalInstantiated: false,
    instrumentation, nodeOptions: process.env.NODE_OPTIONS ?? '', heapLimitBytes: (await import('node:v8')).getHeapStatistics().heap_size_limit };
  const priorConfig = await maybe<typeof config>(join(directory, 'audit-config.json'));
  if (priorConfig) assert.deepEqual(config, priorConfig, 'Audit configuration/instrumentation changed; do not mix observations');
  else {
    if (args.get('resume') === 'true') throw Error('Audit sidecar configuration missing; refuse incomplete observer recovery');
    await atomic(join(directory, 'audit-config.json'), config);
  }
  const profiler = new AuditProfiler08(undefined, { sampleIntervalMs: config.memorySampleIntervalMs });
  const phases = new Map<string, AuditPhaseToken08>(), streams = new Map<string, FileHandle>();
  let observer: Phase08Observer | undefined, contextDirectory: string | undefined, startTime = 420, attemptId = '', attached = false;
  const row = async (name: string, value: unknown) => { const stream = streams.get(name); if (!stream) throw Error(`Audit stream missing: ${name}`); await stream.writeFile(JSON.stringify(value) + '\n'); };
  const memory = async () => { await row('memory', profiler.drainMemorySamples()); };
  const sampleHour = async (simulation: Simulation) => {
    const sample = observer!.sampleHour(), { sampled, sampleTransitionTrace, ...aggregate } = sample;
    const common = { attemptId, at: simulation.world.time, elapsedMinutes: simulation.world.time - startTime, day: (simulation.world.time - startTime) / 1440 };
    await row('hourly', { ...common, ...aggregate });
    await row('actors', { ...common, sampled, sampleTransitionTrace });
    await memory();
  };
  const diagnostics: EnduranceDiagnostics = {
    stage(name, edge) {
      // These phases contain the boundary callback/day reset, so use runner's inclusive stage counters instead.
      if (name === 'diagnosticsMs' || name === 'metadataMs') return;
      if (edge === 'before') phases.set(name, name === 'advance' ? profiler.beginTurn() : profiler.beginPhase(name));
      else { const token = phases.get(name); if (token) { if (name === 'advance') profiler.endTurn(token); else profiler.endPhase(token); phases.delete(name); } }
    },
    async start(simulation, context) {
      attemptId = context.attemptId; startTime = context.previous?.startTime ?? simulation.world.time;
      contextDirectory = join(directory, 'audit', attemptId); await mkdir(contextDirectory, { recursive: true });
      for (const name of ['hourly', 'actors', 'performance', 'memory', 'turns']) streams.set(name, await open(join(contextDirectory, `${name}.jsonl`), 'wx'));
      const statePath = context.previous ? join(directory, 'audit', `observer-${context.previous.boundary.commitId}.json`) : undefined;
      const restored = statePath ? await maybe<{ boundary: { portableSha256: string }; state: Phase08ObserverState }>(statePath) : undefined;
      if (context.previous) { assert.ok(restored, 'Confirmed checkpoint has no audit observer state'); assert.equal(restored.boundary.portableSha256, context.previous.boundary.portableSha256); }
      observer = new Phase08Observer(simulation, { sampleSize: config.sampleSize, ...(restored ? { state: restored.state } : {}) });
      profiler.attach(simulation); attached = true;
      await atomic(join(contextDirectory, 'started.json'), { at: new Date().toISOString(), context: { ...context, config: context.config }, auditConfig: config, source: await sourceProvenance(), instrumentation,
        notes: ['One operational world; no predictions or RNG draws by observers.', 'Hourly endpoints are samples, not a complete continuous event trace. Unconfirmed rows after the recovery boundary must be excluded.', 'Journal/BCCS are not enabled by normal createSimulation options; checkpoint storage is durable and distinct.'] });
      if (!context.previous) await sampleHour(simulation);
    },
    async turn(simulation, detail) { await row('turns', { ...detail, attemptId }); await sampleHour(simulation); },
    async boundary(simulation, boundary, detail) {
      await memory(); for (const stream of streams.values()) await stream.sync();
      const day = Math.floor((boundary.time - startTime) / 1440);
      const profile = profiler.daySummary(day);
      const record = { at: boundary.time, day: (boundary.time - startTime) / 1440, attemptId, boundary, profile,
        observer: { sampleIds: observer!.snapshot().sampleIds }, journal: { active: false, entries: 0, bytes: 0 },
        computationalCaches: { active: false, turnBytes: 0, worldBytes: 0 }, canonical: detail };
      await row('performance', record); await streams.get('performance')!.sync();
      await atomic(join(directory, 'audit', `observer-${boundary.commitId}.json`), { boundary, state: observer!.snapshot() });
      await atomic(join(contextDirectory!, `boundary-${boundary.index}.json`), { boundary, at: simulation.world.time, day: record.day, profile });
    },
    async close() {
      if (attached) { await memory(); await atomic(join(contextDirectory!, 'ended.json'), { at: new Date().toISOString(), profile: profiler.summary(), lastObservedAt: observer!.snapshot().at }); }
      observer?.dispose(); observer = undefined; profiler.dispose(); attached = false;
      for (const stream of streams.values()) { await stream.sync(); await stream.close(); } streams.clear();
    },
  };
  const controller = new AbortController(); let interruption: { signal: string; receivedAt: string } | undefined;
  const abort = (signal: string) => { interruption = { signal, receivedAt: new Date().toISOString() }; controller.abort(Error(signal)); };
  const int = () => abort('SIGINT'), term = () => abort('SIGTERM'); process.on('SIGINT', int); process.on('SIGTERM', term);
  const integer = (key: string) => args.has(key) ? integerArgument(args, key, 0) : undefined;
  try {
    const result = await runEndurance07({ directory, resume: args.get('resume') === 'true', seed: args.get('seed'), population: integer('population') ?? (args.get('resume') === 'true' ? undefined : 3000),
      durationMinutes: args.has('days') ? integerArgument(args, 'days', 60) * 1440 : integer('minutes') ?? (args.get('resume') === 'true' ? undefined : 60 * 1440), workload: args.has('workload') ? args.get('workload') as 'phase06' : undefined,
      turnMinutes: 60, blockMinutes: 1440, segmentBytes: 524288, maxBlocks: integer('max-blocks'), budgetMs: integer('budget-ms'),
      alignBlocksToStart: true, diagnostics, signal: controller.signal, interruptionEvidence: () => interruption,
      onProgress: manifest => console.log(JSON.stringify({ status: 'confirmed', logicalTime: manifest.boundary.time, completedDays: manifest.completedDays, targetDays: manifest.config.durationMinutes / 1440, sha256: manifest.boundary.portableSha256 })) });
    console.log(JSON.stringify(result)); if (result.status.startsWith('FAILED_')) process.exitCode = 1; return result;
  } finally { process.off('SIGINT', int); process.off('SIGTERM', term); if (!attached) profiler.dispose(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await audit08Cli();
