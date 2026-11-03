import { mutableReportOutput } from '../report/mutable-output';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setImmediate as flushImmediate, setTimeout as flushTimer } from 'node:timers/promises';
import * as core from '@blackwater/core';
import { createSimulation, Simulation, type SimulationOptions } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, measuredPeak, memorySample, observeGc, socioeconomicMetrics, sourceProvenance, type MemorySample } from './phase05-common';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 30);
const splitDays = integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2))), workload = args.get('workload') ?? 'phase06';
const seed = args.get('seed') ?? 'phase06-endurance-v1', output = await mutableReportOutput(args.get('output') ?? `artifacts/runs/phase-06/endurance-${population}-${days}d-latest.json`);
const mode = args.get('mode'), variant = args.get('variant') ?? 'hot';
if (!population || !days || splitDays > days || !['phase05', 'phase06'].includes(workload)) throw new Error('Invalid endurance workload or duration.');
await mkdir(dirname(output), { recursive: true });
const source = await sourceProvenance();

function extensionMetrics(simulation: Simulation) {
  return Object.fromEntries(['industry', 'property', 'mobility'].map(key => {
    const value: unknown = Reflect.get(simulation.world, key);
    if (!value || typeof value !== 'object') return [key, null];
    const data = value as Record<string, unknown>;
    return [key, { stats: structuredClone(data.stats), collections: Object.fromEntries(Object.entries(data).filter(([, item]) => item && typeof item === 'object').map(([name, item]) => [name, Object.keys(item as object).length])) }];
  }));
}

if (mode) {
  if (!['continuous', 'prefix', 'resumed'].includes(mode) || !['hot', 'tiered'].includes(variant)) throw new Error('Invalid endurance worker mode.');
  const directory = args.get('checkpoint');
  if (!directory) throw new Error('Worker needs a unique checkpoint directory.');
  const adapter = new NodeCheckpointStorage(directory), checkpoint = new core.CheckpointStore(adapter, nodeSha256, { cacheBytes: 0, maxSegmentBytes: 524288 });
  const journal = new core.JournalStore(checkpoint, nodeSha256, { checkpointEvery: 4 });
  const gc = observeGc(), stages: { stage: string; memory: MemorySample }[] = [], samples: Record<string, unknown>[] = [];
  const mark = (stage: string) => stages.push({ stage, memory: memorySample() });
  const started = performance.now(), loadAt = performance.now(); mark('before-initialization');
  let sim: Simulation | undefined;
  if (mode === 'resumed') sim = variant === 'tiered' ? await Simulation.fromJournal(journal, 'endurance') : await Simulation.fromCheckpoint(checkpoint, 'endurance');
  else sim = createSimulation({ seed, population, workload } as SimulationOptions);
  assert.ok(sim, 'The committed endurance checkpoint is missing.');
  const initializationMs = performance.now() - loadAt; mark('after-initialization');
  if (workload === 'phase06') assert.ok(Reflect.get(sim.world, 'industry'), 'The requested Phase06 runtime is not active.');
  if (variant === 'tiered' && mode !== 'resumed') {
    await sim.useHistoryStore(new core.ColdHistoryStore(adapter, nodeSha256, { cacheBytes: 16384 }));
    const WarmArchiveStore = Reflect.get(core, 'WarmArchiveStore') as (new (...parameters: unknown[]) => unknown) | undefined;
    const useWarmArchiveStore = Reflect.get(sim, 'useWarmArchiveStore') as ((store: unknown) => Promise<unknown>) | undefined;
    if (!WarmArchiveStore || !useWarmArchiveStore) throw new Error('Tiered verification requires the real warm archive runtime API.');
    await useWarmArchiveStore.call(sim, new WarmArchiveStore(adapter, nodeSha256, { cacheBytes: 16384 }));
    await sim.initializeJournal(journal, 'endurance');
  }
  const initialTotals = mode === 'resumed' ? JSON.parse(args.get('initial-totals') ?? 'null') as ReturnType<typeof conservedTotals> : conservedTotals(sim.world);
  assert.ok(initialTotals); assertConserved(sim.world, initialTotals);
  const startDay = mode === 'resumed' ? splitDays : 0, endDay = mode === 'prefix' ? splitDays : days;
  let durableMs = 0;
  for (let day = startDay + 1; day <= endDay; day++) {
    const before: number = sim.world.time, advanceAt = performance.now(); sim.advance(1440, { interruptible: false }); const advanceMs = performance.now() - advanceAt; mark(`day-${day}-after-advance`);
    assert.equal(sim.world.time, before + 1440); assertConserved(sim.world, initialTotals); assert.deepEqual(sim.bus.errors, []);
    core.assertWorldIntegrity(sim.world);
    const persistAt = performance.now();
    if (variant === 'tiered') {
      await sim.archiveHistory({ keepRecent: 32 });
      const archiveWarmData = Reflect.get(sim, 'archiveWarmData') as ((options: Record<string, unknown>) => Promise<unknown>) | undefined;
      if (!archiveWarmData) throw new Error('Tiered verification requires warm archival.');
      await archiveWarmData.call(sim, { minBytes: integerArgument(args, 'archive-min-bytes', 1024) });
      await sim.commitJournal(journal, 'endurance', `day:${day}`);
    }
    const persistMs = performance.now() - persistAt; durableMs += persistMs;
    const memory = memorySample(); stages.push({ stage: `day-${day}-after-persistence`, memory });
    const budget = Reflect.get(sim, 'memory') as { inspect?: () => unknown } | undefined;
    samples.push({ day, advanceMs, durableMs: persistMs, time: sim.world.time, pendingTasks: sim.scheduler.pending.length, scheduler: { ...sim.scheduler.metrics }, memory,
      metrics: socioeconomicMetrics(sim.world), extensions: extensionMetrics(sim), hotTransactions: sim.world.transactions.length, coldHistory: structuredClone(sim.world.coldHistory),
      warmArchive: structuredClone(Reflect.get(sim.world, 'warmArchive')), memoryBudget: budget?.inspect?.(), pendingEvidence: sim.world.life?.development?.pending.length ?? 0 });
    // Preserve every completed day's verified data even if a long worker is interrupted.
    await writeFile(`${output}.partial.json`, JSON.stringify({ status: 'running', source, population, days, mode, variant, samples, stages }, null, 2) + '\n');
    if (day % 5 === 0 || day === endDay) console.log(`${variant}/${mode}: ${population} NPCs, ${day}/${days} days, ${sim.scheduler.pending.length} pending tasks`);
    await new Promise<void>(done => setImmediate(done));
  }
  let checkpointWrite: { elapsedMs: number; result: unknown } | undefined;
  if (mode === 'prefix' && variant === 'hot') {
    mark('before-checkpoint-write'); const at = performance.now();
    checkpointWrite = { result: await sim.checkpoint(checkpoint, 'endurance'), elapsedMs: performance.now() - at }; mark('after-checkpoint-write');
  }
  core.assertWorldIntegrity(sim.world); assertConserved(sim.world, initialTotals); assert.deepEqual(sim.bus.errors, []);
  const final = { time: sim.world.time, stats: { ...sim.world.stats }, ...socioeconomicMetrics(sim.world), extensions: extensionMetrics(sim) };
  // Hash the complete portable stream directly. The harness keeps no detached
  // world clone, reconstructed full ledger or save-sized string alive beside the
  // engine. This experiment uses no receipt compaction, so native portable bytes
  // can be compared more strictly than a representation-normalized digest.
  mark('before-portable-export'); const exportAt = performance.now(), hash = createHash('sha256');
  const exported = await sim.exportSave({ write(chunk) { hash.update(chunk); } }, { chunkBytes: 65536 });
  const portableExportMs = performance.now() - exportAt, digest = { sha256: hash.digest('hex'), bytes: exported.bytes };
  mark('after-portable-export');
  const memoryBudget = sim.memory.inspect();
  sim.dispose(); sim = undefined; mark('after-engine-release');
  await new Promise<void>(done => setImmediate(done));
  await flushTimer(0); await flushImmediate();
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Runtime source changed during endurance.');
  const report = { status: 'complete', at: new Date().toISOString(), source, mode, variant, workload, seed, population, days, splitDays, startDay, completedDay: endDay,
    initializationMs, totalVerificationMs: performance.now() - started, durableMs, portableExportMs, memoryBudget, checkpointWrite, initialTotals, portableSha256: digest.sha256, completeLogicalBytes: digest.bytes,
    final, memoryPeak: measuredPeak(stages.map(s => s.memory)), memoryByPhase: {
      afterAdvance: measuredPeak(stages.filter(s => s.stage.endsWith('-after-advance')).map(s => s.memory)).sampled,
      afterPersistence: measuredPeak(stages.filter(s => s.stage.endsWith('-after-persistence')).map(s => s.memory)).sampled,
      note: 'Endpoint samples separate observed engine advance and durable I/O stages; normal runtime garbage can remain. OS maxRSS covers the full isolated worker.' }, gc: { ...gc.summary(), events: gc.events }, stages, samples,
    assertions: ['Requested logical duration completed', 'Daily full integrity, conserved resources and no event-bus errors', 'Exact portable JSON SHA256 includes the entire world, archived history, RNG and scheduler; no receipt normalization or history deletion'],
    limitations: ['One live operational engine per isolated worker. Final verification hashes the complete bounded portable stream without constructing another world or save-sized JSON string.', 'No forced GC, heap increase or discarded histories. Heap/external/ArrayBuffer peaks are endpoint samples; OS maxRSS includes initialization, persistence and streaming verification.', 'Every daily check performs full integrity validation, so endurance timings are not equivalent to benchmark timings.'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n'); await rm(`${output}.partial.json`, { force: true }); gc.stop();
  console.log(JSON.stringify({ variant, mode, portableSha256: digest.sha256, completeLogicalBytes: digest.bytes }));
} else {
  const variants = (args.get('variants') ?? 'hot,tiered').split(',');
  if (!variants.length || variants.some(value => !['hot', 'tiered'].includes(value))) throw new Error('Invalid endurance variants.');
  const directory = args.get('checkpoint') ?? await mkdtemp(join(tmpdir(), 'blackwater-phase06-endurance-'));
  const started = performance.now(), executions: Record<string, unknown>[] = [], reports: Record<string, unknown>[] = [];
  try {
  for (const selected of variants) {
    let initialTotals: unknown;
    for (const selectedMode of ['continuous', 'prefix', 'resumed']) {
      const destination = output.replace(/\.json$/, `.${selected}.${selectedMode}.json`), at = new Date().toISOString(), runAt = performance.now();
      const checkpointPath = join(directory, `${selected}-${selectedMode === 'continuous' ? 'continuous' : 'restart'}`);
      const command = ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(import.meta.url), ...process.argv.slice(2), '--mode', selectedMode, '--variant', selected, '--checkpoint', checkpointPath, '--output', destination];
      if (selectedMode === 'resumed') command.push('--initial-totals', JSON.stringify(initialTotals));
      const child = spawn(process.execPath, command, { stdio: 'inherit' });
      const exitCode = await new Promise<number>((done, reject) => { child.on('error', reject); child.on('close', code => done(code ?? 1)); });
      executions.push({ variant: selected, mode: selectedMode, command: [process.execPath, ...command], startedAt: at, endedAt: new Date().toISOString(), elapsedMs: performance.now() - runAt, exitCode, report: destination });
      await writeFile(output.replace(/\.json$/, '.executions.json'), JSON.stringify({ status: 'running', source, executions }, null, 2) + '\n');
      assert.equal(exitCode, 0, 'Endurance worker failed; partial evidence and durable checkpoint retained.');
      const report = JSON.parse(await readFile(destination, 'utf8')) as Record<string, unknown>;
      assert.equal((report.source as { runtimeSha256: string }).runtimeSha256, source.runtimeSha256, 'Runtime changed between endurance workers.');
      reports.push(report); if (selectedMode === 'prefix') initialTotals = report.initialTotals;
    }
    const continuous = reports.find(row => row.variant === selected && row.mode === 'continuous')!, resumed = reports.find(row => row.variant === selected && row.mode === 'resumed')!;
    assert.equal(continuous.portableSha256, resumed.portableSha256, `${selected}: checkpoint/journal recovery changed complete future state.`);
    assert.equal(continuous.completeLogicalBytes, resumed.completeLogicalBytes);
  }
  const finals = reports.filter(row => row.mode === 'continuous' || row.mode === 'resumed');
  for (const row of finals) { assert.equal(row.portableSha256, finals[0]!.portableSha256, 'Tiering changed the complete canonical future state.'); assert.equal(row.completeLogicalBytes, finals[0]!.completeLogicalBytes); }
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256);
  await writeFile(output, JSON.stringify({ status: 'complete', at: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], source, workload, seed, population, days, splitDays, variants, directory,
    totalVerificationMs: performance.now() - started, portableSha256: finals[0]!.portableSha256, completeLogicalBytes: finals[0]!.completeLogicalBytes,
    processMaxRssBytes: Math.max(...reports.map(row => (row.memoryPeak as { processMaxRssBytes: number }).processMaxRssBytes)), executions, reports,
    assertions: ['All isolated workers completed with daily integrity and resource conservation', 'Continuous and save/load states match completely for each storage mode', 'All storage modes have exactly identical complete portable JSON bytes including world, RNG and scheduler'],
    limitations: ['This is a functional endurance experiment, not repeated performance medians.', 'Hot and tiered variants differ in durable I/O; do not compare their wall times as equivalent simulation cost.'] }, null, 2) + '\n');
  console.log(JSON.stringify({ equivalent: true, population, days, variants, portableSha256: finals[0]!.portableSha256 }));
  } catch (error) {
    await writeFile(output, JSON.stringify({ status: 'failed', at: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], source,
      workload, seed, population, days, splitDays, variants, directory, totalVerificationMs: performance.now() - started,
      executions, reports, failure: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined },
      limitations: ['This execution did not satisfy all endurance assertions. Completed worker reports, partial evidence and committed checkpoints are retained.'] }, null, 2) + '\n');
    throw error;
  }
}
