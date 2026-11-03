import { createHash } from 'node:crypto';
import { setImmediate, setTimeout as flushTimer } from 'node:timers/promises';
import { assertWorldIntegrity, serializeSave, parseSave, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation, type SimulationOptions } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, memorySample, observeGc, measuredPeak, quantile, socioeconomicMetrics, sourceProvenance, type MemorySample } from './phase05-common';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
const workload = args.get('workload') ?? 'phase06';
if (!['phase05', 'phase06'].includes(workload) || !step || !population) throw new Error('Invalid benchmark workload, step or population.');
const options = { workload } as Pick<SimulationOptions, 'workload'>;
const seed = args.get('seed') ?? 'blackwater-benchmark-v1', warmupMinutes = integerArgument(args, 'warmup-minutes', 240);
const source = await sourceProvenance();
const gc = observeGc(), stages: { stage: string; memory: MemorySample }[] = [], turns: number[] = [];
const mark = (stage: string) => stages.push({ stage, memory: memorySample() });
mark('before-warmup');
const warmupAt = performance.now();
if (warmupMinutes) { const warmup = createSimulation({ seed: 'blackwater-benchmark-jit-warmup-v1', population: 100, ...options }); warmup.advance(warmupMinutes, { interruptible: false }); warmup.dispose(); }
const warmupMs = performance.now() - warmupAt; mark('after-warmup');
const createAt = performance.now(); let sim: Simulation | undefined = createSimulation({ seed, population, ...options }); const initializationMs = performance.now() - createAt;
if (['phase05', 'phase06'].includes(workload) && !Reflect.get(sim.world, 'economics')) throw new Error('Phase05 requested but the actual runtime has no economics extension.');
if (workload === 'phase06' && !Reflect.get(sim.world, 'industry')) throw new Error('Phase06 requested but the actual runtime has no industry extension.');
mark('after-initialization');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const initialHash = digest(serializeSave(sim.snapshot())), initialTotals = conservedTotals(sim.world);
mark('after-initial-hash');
const cpuAt = process.cpuUsage(), advanceAt = performance.now();
for (let done = 0; done < minutes; done += step) {
  const started = performance.now(); sim.advance(Math.min(step, minutes - done), { interruptible: false }); turns.push(performance.now() - started);
  mark(`step-${done + Math.min(step, minutes - done)}`); await setImmediate();
}
const elapsedWallMs = performance.now() - advanceAt, cpu = process.cpuUsage(cpuAt), elapsedMs = turns.reduce((n, t) => n + t, 0);
assertWorldIntegrity(sim.world); const finalTotals = conservedTotals(sim.world); assertConserved(sim.world, initialTotals); if (sim.bus.errors.length) throw new AggregateError(sim.bus.errors);
const extensions = Object.fromEntries(['industry', 'property', 'mobility'].map(key => {
  const state: unknown = Reflect.get(sim!.world, key);
  if (!state || typeof state !== 'object') return [key, null];
  const data = state as Record<string, unknown>;
  return [key, { version: data.version, stats: structuredClone(data.stats), collections: Object.fromEntries(Object.entries(data).filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value)).map(([name, value]) => [name, Object.keys(value as object).length])) }];
}));
const memoryBudget = Reflect.get(sim, 'memory') as { inspect?: () => unknown } | undefined;
const memoryBudgetMetrics = memoryBudget?.inspect?.() ?? null;
const metrics = socioeconomicMetrics(sim.world), brains = sim.population.brainCounts(), stats = { ...sim.world.stats }, scheduler = { ...sim.scheduler.metrics }, pendingTasks = sim.scheduler.pending.length;
mark('before-snapshot'); const snapshotAt = performance.now(); let snapshot: SaveSnapshot | undefined = sim.snapshot(); const snapshotMs = performance.now() - snapshotAt; mark('after-snapshot');
const serializationAt = performance.now(), serialized = serializeSave(snapshot), serializationMs = performance.now() - serializationAt, finalHash = digest(serialized); mark('after-serialization');
sim.dispose(); sim = undefined; snapshot = undefined; mark('after-release-engine-and-snapshot');
const parseAt = performance.now(); let parsed: SaveSnapshot | undefined = parseSave(serialized); const parseMs = performance.now() - parseAt; mark('after-parse-validation');
const restoreAt = performance.now(); let restored: Simulation | undefined = Simulation.fromSave(parsed); const restoreMs = performance.now() - restoreAt; mark('after-runtime-restoration');
if (digest(serializeSave(restored.snapshot())) !== finalHash) throw new Error('Runtime restoration changed the complete save.');
parsed = undefined; restored.dispose(); restored = undefined; await setImmediate(); mark('after-restore-release');
const sorted = [...turns].sort((a, b) => a - b);
// PerformanceObserver GC delivery may lag an immediate callback. Flush outside
// every measured stage before reading its operational diagnostics.
await flushTimer(0); await setImmediate();
const finalSource = await sourceProvenance(); if (source.runtimeSha256 !== finalSource.runtimeSha256) throw new Error('Runtime source changed during benchmark sample.');
const report = { version: 'phase06-benchmark-v1', source, moduleLocations: { core: import.meta.resolve('@blackwater/core'), simulation: import.meta.resolve('@blackwater/simulation') }, workload, seed, population, minutes, step, warmupMinutes, warmupPopulation: 100, warmupMs, initializationMs,
  elapsedMs, elapsedWallMs, cpuMs: (cpu.user + cpu.system) / 1000, turns, turnMeanMs: elapsedMs / Math.max(1, turns.length), turnP95Ms: quantile(sorted, .95), turnMaxMs: sorted.at(-1) ?? 0,
  snapshotMs, serializationMs, parseValidationMs: parseMs, runtimeRestoreMs: restoreMs, saveBytes: Buffer.byteLength(serialized), initialHash, finalHash,
  stages, memoryPeak: measuredPeak(stages.map(s => s.memory)), memoryByPhase: {
    initialized: stages.find(s => s.stage === 'after-initialization')!.memory,
    simulation: measuredPeak(stages.filter(s => s.stage.startsWith('step-')).map(s => s.memory)).sampled,
    portableSnapshotAndLoad: measuredPeak(stages.slice(stages.findIndex(s => s.stage === 'before-snapshot')).map(s => s.memory)).sampled,
    note: 'Phase values are endpoint samples, not isolated heap ownership. Runtime garbage may remain until normal GC. OS maxRSS is available only for the whole process.' }, gc: { ...gc.summary(), events: gc.events }, brains, stats, scheduler, pendingTasks, metrics, extensions,
  memoryBudget: memoryBudgetMetrics, conservation: { initial: initialTotals, final: finalTotals, passed: true }, eventBusErrors: 0,
  limitations: ['Each advance is synchronous; heap/external/buffer peaks are endpoint samples and may miss transient peaks. OS maxRSS is the full process peak.', 'GC entries are drained between turns; measured simulation time sums advances, wall time additionally includes observer yields.', 'The disposable original engine/snapshot are released before parse/restore; collected memory is controlled by V8, no GC is forced.', 'Serialization/load costs are measured separately from simulation, in the same isolated sample process.'] };
gc.stop(); console.log(JSON.stringify(report));
