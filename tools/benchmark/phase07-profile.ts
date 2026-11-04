import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate as yieldTurn, setTimeout as flushTimer } from 'node:timers/promises';
import { assertWorldIntegrity, CheckpointStore } from '@blackwater/core';
import { createSimulation, Simulation, type SimulationOptions } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { conservedTotals, assertConserved, memorySample, measuredPeak, observeGc, quantile, sourceProvenance } from './phase05-common';
import { EngineProfiler07, startCpuSampling07, summarizeCpuProfile07 } from './phase07-profile-common';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
const workload = args.get('workload') ?? 'phase06', seed = args.get('seed') ?? 'blackwater-phase07-profile-v1';
const instrument = args.get('instrument') !== 'false', sampleCpu = args.get('sample-cpu') === 'true', warmupMinutes = integerArgument(args, 'warmup-minutes', 240);
if (!['phase03','phase04','phase05','phase06'].includes(workload) || !population || !step) throw new Error('Invalid profiler configuration.');
const output = await mutableReportOutput(args.get('output') ?? `artifacts/runs/phase-07/profile-${population}-latest.json`);
await mkdir(dirname(output), { recursive: true });
const source = await sourceProvenance(), startedAt = new Date().toISOString(), started = performance.now();
const gc = observeGc(), samples: { phase: string; memory: ReturnType<typeof memorySample> }[] = [];
const mark = (phase: string) => samples.push({ phase, memory: memorySample() });
const config = { version: 'phase07-profile-v2', population, minutes, step, workload, seed, instrument, sampleCpu, warmupMinutes };
await writeFile(`${output}.started.json`, JSON.stringify({ status: 'INCOMPLETE', startedAt, source, config, command: [process.execPath, ...process.argv.slice(1)] }, null, 2) + '\n', { flag: 'wx' });
mark('before-warmup');
const warmupAt = performance.now();
if (warmupMinutes) { const warmup = createSimulation({ seed: 'blackwater-phase07-profile-warmup-v1', population: 100, workload } as SimulationOptions); warmup.advance(warmupMinutes, { interruptible: false }); warmup.dispose(); }
const warmupMs = performance.now() - warmupAt; mark('after-warmup');
let simulation: Simulation | undefined;
const createAt = performance.now(); simulation = createSimulation({ seed, population, workload } as SimulationOptions); const initializationMs = performance.now() - createAt;
mark('after-initialization');
const initial = conservedTotals(simulation.world), initialDigest = createHash('sha256');
const hashInitialAt = performance.now(); const initialExport = await simulation.exportSave({ write(chunk) { initialDigest.update(chunk); } });
const initialHash = initialDigest.digest('hex'), initialHashMs = performance.now() - hashInitialAt; mark('after-initial-hash');
let profiler = instrument ? new EngineProfiler07(simulation) : undefined;
const stopCpu = sampleCpu ? await startCpuSampling07(integerArgument(args, 'sampling-micros', 1000)) : undefined;
const turns: { minutes: number; wallMs: number; cpuMs: number; logicalAt: number }[] = [];
const advanceCpu = process.cpuUsage(), advanceAt = performance.now();
for (let done = 0; done < minutes; done += step) {
  const duration = Math.min(step, minutes - done), at = performance.now(), cpu = process.cpuUsage();
  if (profiler) profiler.measureAdvance(duration); else simulation.advance(duration, { interruptible: false });
  const elapsedCpu = process.cpuUsage(cpu); turns.push({ minutes: duration, wallMs: performance.now() - at, cpuMs: (elapsedCpu.user + elapsedCpu.system) / 1000, logicalAt: simulation.world.time });
  mark(`advance-${done + duration}`); await yieldTurn();
}
const engineCpu = process.cpuUsage(advanceCpu), engineWallMs = performance.now() - advanceAt, engineCpuMs = (engineCpu.user + engineCpu.system) / 1000;
const cpuProfile = await stopCpu?.(); if (cpuProfile) await writeFile(output.replace(/\.json$/, '.cpuprofile'), JSON.stringify(cpuProfile));
const validationAt = performance.now(), validationCpu = process.cpuUsage(); assertWorldIntegrity(simulation.world); assertConserved(simulation.world, initial);
if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors);
const validationMs = performance.now() - validationAt, validationCost = process.cpuUsage(validationCpu); mark('after-validation');
const stateDigest = createHash('sha256'), exportAt = performance.now(), exportCpu = process.cpuUsage();
const exported = await simulation.exportSave({ write(chunk) { stateDigest.update(chunk); } });
const exportMs = performance.now() - exportAt, exportCost = process.cpuUsage(exportCpu), finalHash = stateDigest.digest('hex'); mark('after-export');
let checkpoint: { directory: string; writeMs: number; loadMs: number; bytes: number; equivalent: boolean } | undefined;
const checkpointDirectory = args.get('checkpoint');
let store: CheckpointStore | undefined;
if (checkpointDirectory) {
  store = new CheckpointStore(new NodeCheckpointStorage(checkpointDirectory), nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 16384 });
  const writeAt = performance.now(); await simulation.checkpoint(store, 'profile');
  checkpoint = { directory: checkpointDirectory, writeMs: performance.now() - writeAt, loadMs: 0, bytes: exported.bytes, equivalent: false }; mark('after-checkpoint');
}
const profile = profiler?.readSummary(), scheduler = structuredClone(simulation.scheduler.metrics), brains = simulation.population.brainCounts(), logicalAt = simulation.world.time;
const memoryBudget = simulation.memory.inspect(); profiler?.detach(); profiler = undefined;
simulation.dispose(); simulation = undefined;
const ownership = { profilerReleasedBeforeReadback: profiler === undefined, operationalEngineReleasedBeforeReadback: simulation === undefined };
await yieldTurn(); mark('after-engine-release');
if (checkpoint && store) {
  if (profiler || simulation) throw new Error('Release profiler and operational engine references before checkpoint readback.');
  const loadAt = performance.now(); simulation = await Simulation.fromCheckpoint(store, 'profile'); checkpoint.loadMs = performance.now() - loadAt;
  if (!simulation) throw new Error('Missing committed profile checkpoint.');
  mark('after-load'); const digest = createHash('sha256'); const reexport = await simulation.exportSave({ write(chunk) { digest.update(chunk); } });
  checkpoint.equivalent = digest.digest('hex') === finalHash && reexport.bytes === exported.bytes;
  if (!checkpoint.equivalent) throw new Error('Complete save hash changed after checkpoint load.');
  simulation.dispose(); simulation = undefined; mark('after-loaded-engine-release');
}
await flushTimer(0); await yieldTurn();
const finalSource = await sourceProvenance(); if (source.runtimeSha256 !== finalSource.runtimeSha256) throw new Error('Runtime source changed during profile; sample is not a stable-version comparison.');
const sorted = turns.map(turn => turn.wallMs).sort((a, b) => a - b), summedAdvanceMs = turns.reduce((total, turn) => total + turn.wallMs, 0);
const report = { status: 'PASSED', startedAt, endedAt: new Date().toISOString(), config, source, command: [process.execPath, ...process.argv.slice(1)], moduleLocations: { core: import.meta.resolve('@blackwater/core'), simulation: import.meta.resolve('@blackwater/simulation') },
  elapsedMs: performance.now() - started, warmupMs, initializationMs, initialHashMs, initialHash, initialBytes: initialExport.bytes, finalHash, saveBytes: exported.bytes, logicalAt,
  engine: { cpuMs: engineCpuMs, wallMs: engineWallMs, summedAdvanceMs, turnMeanMs: summedAdvanceMs / Math.max(1, turns.length), turnMedianMs: quantile(sorted, .5), turnP95Ms: quantile(sorted, .95), turnMaxMs: sorted.at(-1) ?? 0, turns },
  harness: { validationMs, validationCpuMs: (validationCost.user + validationCost.system) / 1000, exportMs, exportCpuMs: (exportCost.user + exportCost.system) / 1000, note: 'Initial/final full streaming hashes, integrity/conservation checks and durable I/O are outside measured engine advance. All are inside process maxRSS.' },
  checkpoint, profile, scheduler, brains, memoryBudget, ownership, memory: measuredPeak(samples.map(sample => sample.memory)), memoryByPhase: samples, gc: { ...gc.summary(), events: gc.events }, cpuSamples: cpuProfile ? summarizeCpuProfile07(cpuProfile) : undefined,
  limitations: ['This command executes one sample; no repeated-run medians are implied by per-turn quantiles.', args.get('environment-note') ?? 'Host load was not controlled. Direct optimization comparisons require isolated sequential matching workloads.', 'Sampling/profiling add overhead. Compare instrumented runs only with the same switches.', 'Endpoint heap/RSS samples can miss transient peaks; process maxRSS is an OS lifetime high-watermark.', 'CPU sample categories and scheduler wall metrics overlap; do not sum them as disjoint costs.', 'Profiler hooks are detached and the profiler reference is explicitly released before disposing the original engine and loading its checkpoint. Unreachable heap may remain until ordinary GC; no GC is forced.', 'Harness v2 corrects a retained profiler reference in instrumented v1 checkpoint readbacks. Preserve v1 measurements; their full-lifetime RSS is not a certified single-world peak.'] };
gc.stop(); await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: report.status, population, minutes, engineCpuMs, engineWallMs, finalHash, output, cpuSamples: report.cpuSamples?.categories }));
