import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { availableParallelism, arch, cpus, platform, release } from 'node:os';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, CheckpointCorruption, assertWorldIntegrity } from '@blackwater/core';
import { createSimulation, Simulation, type SimulationOptions, type SimulationWorkload } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { GzipCheckpointStorage } from '../storage/gzip-checkpoint';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, conservedTotals, memorySample, observeGc, quantile, socioeconomicMetrics, sourceProvenance } from './phase05-common';
import { EngineProfiler07 } from './phase07-profile-common';

export const ENDURANCE_STATUSES = ['PASSED', 'FAILED_INTEGRITY', 'FAILED_RUNTIME', 'FAILED_OOM', 'TIMED_OUT', 'EXTERNALLY_INTERRUPTED', 'INCOMPLETE', 'NOT_RUN'] as const;
export type EnduranceStatus = typeof ENDURANCE_STATUSES[number];
type Provenance = Awaited<ReturnType<typeof sourceProvenance>>;
type Totals = ReturnType<typeof conservedTotals>;
export type EnduranceActionSequence = NonNullable<SimulationOptions['actionSequence']>;
interface Configuration {
  seed: string; population: number; workload: SimulationWorkload;
  durationMinutes: number; blockMinutes: number; turnMinutes: number; segmentBytes: number;
  /** Absent in historical workloads; only explicit Phase09 choices are persisted. */
  recovery?: boolean;
  checkpointEncoding?: 'gzip-v1';
  actionSequence?: EnduranceActionSequence;
}
export interface EnduranceBoundary {
  index: number; slot: string; commitId: string; time: number; revision: number;
  portableSha256: string; portableBytes: number; confirmedAt: string;
}
export interface EnduranceManifest {
  format: 'blackwater-endurance'; version: 1; runId: string; createdAt: string; updatedAt: string;
  config: Configuration; source: Provenance; initialTotals: Totals; startTime: number; targetTime: number;
  initialSha256: string; boundary: EnduranceBoundary; status: EnduranceStatus;
  lastAttemptId: string; completedMinutes: number; completedDays: number;
}
export interface EnduranceOptions {
  directory: string; resume?: boolean; seed?: string; population?: number; workload?: SimulationWorkload;
  recovery?: boolean;
  durationMinutes?: number; blockMinutes?: number; turnMinutes?: number; segmentBytes?: number;
  /** Opt-in lossless storage encoding for new diagnostic runs only. */
  checkpointEncoding?: Configuration['checkpointEncoding'];
  /** Experimental runtime selection, recorded in the run rather than portable state. */
  actionSequence?: EnduranceActionSequence;
  /** Limits this invocation only; neither setting changes the persisted workload. */
  maxBlocks?: number; budgetMs?: number; signal?: AbortSignal;
  /** A proven signal receipt, supplied by the CLI handler. Unproven interruption remains INCOMPLETE. */
  interruptionEvidence?: () => { signal: string; receivedAt: string } | undefined;
  profilePopulation?: boolean; onProgress?: (manifest: Readonly<EnduranceManifest>) => void;
  /** Optional read-only audit hooks. Never serialized into a canonical save. */
  diagnostics?: EnduranceDiagnostics;
  /** Audit-only boundary policy; normal Phase07 invocations retain their existing behavior. */
  alignBlocksToStart?: boolean;
}
export interface EnduranceDiagnostics {
  stage?(name: string, edge: 'before' | 'after'): void;
  start?(sim: Simulation, context: { directory: string; attemptId: string; config: Configuration; previous?: EnduranceManifest }): void | Promise<void>;
  turn?(sim: Simulation, detail: { from: number; to: number; wallMs: number; cpu: { userMs: number; systemMs: number; totalMs: number } }): void | Promise<void>;
  /** Runs before progress selects the checkpoint, so diagnostic sidecars can be committed first. */
  boundary?(sim: Simulation, boundary: EnduranceBoundary, detail: unknown): void | Promise<void>;
  close?(): void | Promise<void>;
}
export interface EnduranceResult {
  status: EnduranceStatus; manifest?: EnduranceManifest; attemptId: string; directory: string;
  failure?: { name: string; message: string; stack?: string }; stopReason: string;
}
class IntegrityFailure extends Error { override name = 'EnduranceIntegrityError'; }

const hashPattern = /^[a-f0-9]{64}$/;
const workloads: readonly SimulationWorkload[] = ['phase03', 'phase04', 'phase05', 'phase06', 'phase09', 'phase10', 'phase11', 'phase12', 'phase13'];
function positive(value: number, label: string): void { if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive safe integer`); }
function nonnegative(value: number | undefined, label: string): void { if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error(`${label} must be a nonnegative safe integer`); }
function configuration(options: Partial<Configuration>): Configuration {
  const config: Configuration = { seed: options.seed ?? 'phase06-endurance-v1', population: options.population ?? 300,
    workload: options.workload ?? 'phase06', durationMinutes: options.durationMinutes ?? 30 * 1440,
    blockMinutes: options.blockMinutes ?? 1440, turnMinutes: options.turnMinutes ?? 60, segmentBytes: options.segmentBytes ?? 524288,
    ...(options.recovery !== undefined ? { recovery: options.recovery } : {}),
    ...(options.checkpointEncoding !== undefined ? { checkpointEncoding: options.checkpointEncoding } : {}),
    ...(options.actionSequence !== undefined ? { actionSequence: options.actionSequence } : {}) };
  for (const key of ['population', 'durationMinutes', 'blockMinutes', 'turnMinutes', 'segmentBytes'] as const) positive(config[key], key);
  if (!config.seed || !workloads.includes(config.workload) || config.segmentBytes < 1024 || config.segmentBytes > 64 * 1024 * 1024) throw new Error('Invalid endurance seed, workload or segment budget');
  if (config.recovery !== undefined && typeof config.recovery !== 'boolean') throw new Error('Invalid recovery configuration');
  if (config.checkpointEncoding !== undefined && config.checkpointEncoding !== 'gzip-v1') throw new Error('Invalid checkpoint encoding');
  if (config.actionSequence !== undefined) {
    const { behavioralDepth, computationalDepth, cacheMode } = config.actionSequence;
    if (config.workload !== 'phase13' || ![1, 3, 5].includes(behavioralDepth) || ![1, 3, 5].includes(computationalDepth)
      || cacheMode !== 'enabled' && cacheMode !== 'disabled') throw new Error('Invalid experimental action sequence configuration');
  }
  return config;
}
async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
async function syncedJson(path: string, value: unknown, exclusive = false): Promise<void> {
  const destination = exclusive ? path : `${path}.${randomUUID()}.tmp`;
  const handle = await open(destination, 'wx');
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); }
  finally { await handle.close(); }
  if (!exclusive) {
    try { await rename(destination, path); }
    finally { await rm(destination, { force: true }); }
  }
  // Persist the directory entry as well as its file before declaring progress confirmed.
  const directory = await open(dirname(path), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}
interface ProcessOwner { pid: number; bootId?: string; startTick?: string }
async function processOwner(pid: number): Promise<ProcessOwner & { exited?: true }> {
  const owner: ProcessOwner & { exited?: true } = { pid };
  if (process.platform !== 'linux') return owner;
  try {
    const [bootId, stat] = await Promise.all([readFile('/proc/sys/kernel/random/boot_id', 'utf8'), readFile(`/proc/${pid}/stat`, 'utf8')]);
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    const startTick = fields[19];
    if (startTick && /^\d+$/.test(startTick)) {
      owner.bootId = bootId.trim(); owner.startTick = startTick;
      if (fields[0] === 'Z' || fields[0] === 'X') owner.exited = true;
    }
  } catch { /* Unsupported process introspection falls back to conservative PID ownership. */ }
  return owner;
}
export async function acquireEnduranceDirectoryLock(directory: string): Promise<() => Promise<void>> {
  const path = join(directory, 'run.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx');
      try { await handle.writeFile(JSON.stringify(await processOwner(process.pid))); await handle.sync(); }
      catch (error) { await handle.close(); await rm(path, { force: true }); throw error; }
      return async () => { await handle.close(); await rm(path, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const recovery = await open(`${path}.recovery`, 'wx').catch(() => undefined);
      if (!recovery) throw new Error('Another endurance controller is recovering this directory');
      try {
        const owner = await optionalJson<ProcessOwner>(path);
        if (!owner) continue;
        if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error('Unverifiable endurance lock; refusing concurrent execution');
        const current = await processOwner(owner.pid);
        const reused = !!owner.bootId && !!owner.startTick && !!current.bootId && !!current.startTick
          && (owner.bootId !== current.bootId || owner.startTick !== current.startTick);
        // kill(pid, 0) also succeeds for zombies. Only a verified process
        // identity may use Linux's exited state as terminal evidence.
        const exited = current.exited && !!owner.bootId && !!owner.startTick
          && owner.bootId === current.bootId && owner.startTick === current.startTick;
        if (reused || exited) { await rm(path); continue; }
        try { process.kill(owner.pid, 0); throw new Error('Another endurance process owns this directory'); }
        catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'ESRCH') throw failure; }
        await rm(path);
      } finally { await recovery.close(); await rm(`${path}.recovery`, { force: true }); }
    }
  }
  throw new Error('Could not acquire endurance directory');
}
function validateManifest(value: EnduranceManifest): void {
  if (!value || value.format !== 'blackwater-endurance' || value.version !== 1 || !value.boundary || !value.source) throw new Error('Unsupported endurance manifest');
  configuration(value.config);
  for (const number of [value.startTime, value.targetTime, value.boundary.time, value.boundary.revision, value.boundary.index, value.completedMinutes, value.boundary.portableBytes]) {
    if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid endurance manifest time/index');
  }
  if (!Number.isSafeInteger(value.startTime + value.config.durationMinutes) || value.targetTime !== value.startTime + value.config.durationMinutes || value.boundary.time < value.startTime || value.boundary.time > value.targetTime
    || value.completedMinutes !== value.boundary.time - value.startTime || value.completedDays !== value.completedMinutes / 1440
    || !hashPattern.test(value.source.runtimeSha256)
    || !hashPattern.test(value.boundary.commitId) || !hashPattern.test(value.boundary.portableSha256) || !hashPattern.test(value.initialSha256)
    || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.boundary.slot) || !ENDURANCE_STATUSES.includes(value.status)) throw new Error('Invalid endurance checkpoint reference');
}
function assertResumeOptions(options: EnduranceOptions, config: Configuration): void {
  for (const key of ['seed', 'population', 'workload', 'durationMinutes', 'blockMinutes', 'turnMinutes', 'segmentBytes', 'recovery', 'checkpointEncoding'] as const) {
    if (options[key] !== undefined && options[key] !== config[key]) throw new Error(`Resume configuration mismatch: ${key}; start a separate run for another workload`);
  }
  if (options.actionSequence !== undefined) {
    assert.deepEqual(options.actionSequence, config.actionSequence, 'Action sequence configuration changed before resume');
  }
}
function actionSequenceOptions(config: Configuration) {
  return config.actionSequence ? { actionSequence: config.actionSequence } : undefined;
}
async function digest(sim: Simulation) {
  const hash = createHash('sha256'), at = performance.now();
  const result = await sim.exportSave({ write(chunk) { hash.update(chunk); } }, { chunkBytes: 65536 });
  return { portableSha256: hash.digest('hex'), portableBytes: result.bytes, hashAndExportMs: performance.now() - at };
}
function integrity(sim: Simulation, initial: Totals): void {
  try { assertWorldIntegrity(sim.world); assertConserved(sim.world, initial); assert.deepEqual(sim.bus.errors, []); }
  catch (error) { throw new IntegrityFailure(error instanceof Error ? error.message : String(error)); }
}
function errorStatus(error: unknown): EnduranceStatus {
  if (error instanceof IntegrityFailure || error instanceof CheckpointCorruption) return 'FAILED_INTEGRITY';
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY') return 'FAILED_OOM';
  return 'FAILED_RUNTIME';
}
function errorReport(error: unknown) { return { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) }; }
const cpuMilliseconds = (usage: NodeJS.CpuUsage) => ({ userMs: usage.user / 1000, systemMs: usage.system / 1000, totalMs: (usage.user + usage.system) / 1000 });
const costs = () => ({ advanceMs: 0, validationMs: 0, checkpointMs: 0, hashAndExportMs: 0, sourceGuardMs: 0, metadataMs: 0, diagnosticsMs: 0 });

/** One live world, explicit recovery, no automatic work after the process exits.
 * Checkpoints are immutable and selected by a separately committed manifest. A
 * crash after checkpoint write but before progress replacement cannot advance
 * the last confirmed boundary. Previously committed attempts are never edited.
 */
export async function runEndurance07(options: EnduranceOptions): Promise<EnduranceResult> {
  nonnegative(options.maxBlocks, 'maxBlocks'); nonnegative(options.budgetMs, 'budgetMs');
  const directory = dirname(await mutableReportOutput(join(resolve(options.directory), 'progress.json')));
  await mkdir(directory, { recursive: true });
  const unlock = await acquireEnduranceDirectoryLock(directory), attemptId = randomUUID(), attemptDirectory = join(directory, 'attempts', attemptId);
  await mkdir(attemptDirectory, { recursive: true });
  const started = performance.now(), startedAt = new Date().toISOString(), initialCpu = process.cpuUsage(), gc = observeGc();
  let sim: Simulation | undefined, profiler: EngineProfiler07 | undefined, manifest: EnduranceManifest | undefined, writableManifest = false, blocks = 0;
  const turnTimes: number[] = [];
  let stopReason = 'not started', status: EnduranceStatus = 'NOT_RUN', failure: ReturnType<typeof errorReport> | undefined;
  const stages = costs();
  const recordCost = async <T>(key: keyof ReturnType<typeof costs>, action: () => Promise<T>) => {
    const at = performance.now(); options.diagnostics?.stage?.(key, 'before');
    try { return await action(); } finally { stages[key] += performance.now() - at; options.diagnostics?.stage?.(key, 'after'); }
  };
  try {
    const source = await sourceProvenance();
    await syncedJson(join(attemptDirectory, 'started.json'), { startedAt, attemptId, pid: process.pid, options: { ...options, signal: undefined, onProgress: undefined, interruptionEvidence: undefined }, source,
      environment: { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, availableParallelism: availableParallelism() }, memory: memorySample() }, true);
    const path = join(directory, 'progress.json'); manifest = await optionalJson<EnduranceManifest>(path);
    if (manifest && !options.resume) throw new Error('This directory already contains a run. Use --resume true or choose another directory.');
    if (!manifest && options.resume) throw new Error('No confirmed progress exists to resume');
    let config: Configuration, initial: Totals;
    const encoding = manifest ? manifest.config.checkpointEncoding : options.checkpointEncoding;
    const Adapter = encoding === 'gzip-v1' ? GzipCheckpointStorage : NodeCheckpointStorage;
    const adapter = new Adapter(join(directory, 'checkpoints'));
    let checkpoint: CheckpointStore;
    if (manifest) {
      validateManifest(manifest); assertResumeOptions(options, manifest.config);
      if (manifest.source.runtimeSha256 !== source.runtimeSha256) throw new Error('Runtime source fingerprint changed; refusing to reinterpret a historical workload');
      config = manifest.config; initial = manifest.initialTotals;
      checkpoint = new CheckpointStore(adapter, nodeSha256, { cacheBytes: 0, maxSegmentBytes: config.segmentBytes });
      if (await adapter.active(manifest.boundary.slot) !== manifest.boundary.commitId) throw new IntegrityFailure('Confirmed checkpoint pointer is missing or changed');
      const loadAt = performance.now(), memoryBefore = memorySample(); options.diagnostics?.stage?.('load', 'before');
      try { sim = await Simulation.fromCheckpoint(checkpoint, manifest.boundary.slot, actionSequenceOptions(config)); }
      finally { options.diagnostics?.stage?.('load', 'after'); }
      await syncedJson(join(attemptDirectory, 'load.json'), { elapsedMs: performance.now() - loadAt, boundary: manifest.boundary, memoryBefore, memory: memorySample() }, true);
      if (!sim || sim.world.time !== manifest.boundary.time || sim.world.revision !== manifest.boundary.revision) throw new IntegrityFailure('Loaded checkpoint epoch differs from confirmed progress');
      integrity(sim, initial); const loaded = await recordCost('hashAndExportMs', () => digest(sim!));
      if (loaded.portableSha256 !== manifest.boundary.portableSha256 || loaded.portableBytes !== manifest.boundary.portableBytes) throw new IntegrityFailure('Complete loaded state differs from confirmed progress SHA256');
      writableManifest = true;
    } else {
      config = configuration(options); checkpoint = new CheckpointStore(adapter, nodeSha256, { cacheBytes: 0, maxSegmentBytes: config.segmentBytes });
      const at = performance.now(); sim = createSimulation({ seed: config.seed, population: config.population, workload: config.workload,
        ...(config.recovery !== undefined ? { recovery: config.recovery } : {}), ...actionSequenceOptions(config) });
      initial = conservedTotals(sim.world); integrity(sim, initial);
      await syncedJson(join(attemptDirectory, 'initialization.json'), { elapsedMs: performance.now() - at, memory: memorySample() }, true);
    }
    await options.diagnostics?.start?.(sim, { directory, attemptId, config, ...(manifest ? { previous: structuredClone(manifest) } : {}) });
    const assertSource = async () => recordCost('sourceGuardMs', async () => {
      if ((await sourceProvenance()).runtimeSha256 !== source.runtimeSha256) throw new Error('Runtime source changed during this attempt; last confirmed checkpoint retained');
    });
    const commitBoundary = async (index: number) => {
      const current = sim!;
      const validationAt = performance.now(); options.diagnostics?.stage?.('validation', 'before');
      try { integrity(current, initial); }
      finally { stages.validationMs += performance.now() - validationAt; options.diagnostics?.stage?.('validation', 'after'); }
      await assertSource();
      const state = await recordCost('hashAndExportMs', () => digest(current));
      const slot = `b${index}-${attemptId}`;
      const written = await recordCost('checkpointMs', () => current.checkpoint(checkpoint, slot, { expectedCommit: null }));
      const boundary: EnduranceBoundary = { index, slot, commitId: written.commitId, time: current.world.time, revision: current.world.revision,
        portableSha256: state.portableSha256, portableBytes: state.portableBytes, confirmedAt: new Date().toISOString() };
      const next: EnduranceManifest = manifest ? { ...manifest, boundary, updatedAt: boundary.confirmedAt, status: 'INCOMPLETE', lastAttemptId: attemptId,
        completedMinutes: boundary.time - manifest.startTime, completedDays: (boundary.time - manifest.startTime) / 1440 }
        : { format: 'blackwater-endurance', version: 1, runId: randomUUID(), createdAt: startedAt, updatedAt: boundary.confirmedAt, config, source,
          initialTotals: initial, startTime: current.world.time, targetTime: current.world.time + config.durationMinutes, initialSha256: state.portableSha256,
          boundary, status: 'INCOMPLETE', lastAttemptId: attemptId, completedMinutes: 0, completedDays: 0 };
      const detail = { boundary, checkpoint: written, metrics: socioeconomicMetrics(current.world), memory: memorySample(), stages: { ...stages },
        cumulativeSchedulerMetrics: structuredClone(current.scheduler.metrics), operationalProfile: profiler?.readSummary(),
        schedulerPending: typeof Reflect.get(current.scheduler, 'pendingCount') === 'number' ? current.scheduler.pendingCount : current.scheduler.pending.length,
        deterministicStats: { ...current.world.stats }, memoryBudget: current.memory.inspect() };
      await recordCost('metadataMs', async () => {
        await syncedJson(join(attemptDirectory, `block-${String(index).padStart(7, '0')}.json`), detail, true);
        await recordCost('diagnosticsMs', async () => { await options.diagnostics?.boundary?.(current, boundary, detail); });
        await syncedJson(path, next);
      });
      manifest = next; writableManifest = true; options.onProgress?.(structuredClone(manifest));
      return written;
    };
    if (!manifest) await commitBoundary(0);
    if (options.profilePopulation) profiler = new EngineProfiler07(sim);
    while (sim.world.time < manifest!.targetTime && blocks < (options.maxBlocks ?? Infinity)) {
      if (options.signal?.aborted || (options.budgetMs !== undefined && performance.now() - started >= options.budgetMs)) break;
      const nextBlock = options.alignBlocksToStart
        ? manifest!.startTime + (Math.floor((sim.world.time - manifest!.startTime) / config.blockMinutes) + 1) * config.blockMinutes
        : sim.world.time + config.blockMinutes;
      const blockTarget = Math.min(manifest!.targetTime, nextBlock), turns: { from: number; to: number; wallMs: number; cpu: ReturnType<typeof cpuMilliseconds> }[] = [];
      while (sim.world.time < blockTarget) {
        if (options.signal?.aborted || (options.budgetMs !== undefined && performance.now() - started >= options.budgetMs)) break;
        const before = sim.world.time, at = performance.now(), cpu = process.cpuUsage();
        const n = Math.min(config.turnMinutes, blockTarget - before);
        options.diagnostics?.stage?.('advance', 'before');
        try { if (profiler) profiler.measureAdvance(n); else sim.advance(n, { interruptible: false }); }
        finally { options.diagnostics?.stage?.('advance', 'after'); }
        const elapsed = performance.now() - at; stages.advanceMs += elapsed;
        if (sim.world.time !== before + n) throw new IntegrityFailure('Logical advance did not reach the requested boundary');
        const turn = { from: before, to: sim.world.time, wallMs: elapsed, cpu: cpuMilliseconds(process.cpuUsage(cpu)) };
        turns.push(turn); turnTimes.push(elapsed);
        await recordCost('diagnosticsMs', async () => { await options.diagnostics?.turn?.(sim!, turn); });
        // Give signal handlers and the GC observer a chance between logical chunks.
        await new Promise<void>(done => setImmediate(done));
      }
      if (sim.world.time !== manifest!.boundary.time) {
        const index = manifest!.boundary.index + 1;
        await syncedJson(join(attemptDirectory, `turns-${String(index).padStart(7, '0')}.json`), turns, true);
        await commitBoundary(index); blocks++;
      }
      if (options.signal?.aborted || (options.budgetMs !== undefined && performance.now() - started >= options.budgetMs)) break;
    }
    if (manifest!.boundary.time >= manifest!.targetTime) { status = 'PASSED'; stopReason = 'Entire configured logical duration confirmed and verified'; }
    else if (options.signal?.aborted) {
      const evidence = options.interruptionEvidence?.(); status = evidence ? 'EXTERNALLY_INTERRUPTED' : 'INCOMPLETE';
      stopReason = evidence ? `Received ${evidence.signal} at ${evidence.receivedAt}; progress checkpointed at a safe boundary` : 'Caller cancelled this invocation; cause not inferred';
    } else if (options.budgetMs !== undefined && performance.now() - started >= options.budgetMs) { status = 'TIMED_OUT'; stopReason = 'Configured wall budget reached at a cooperative boundary; progress retained'; }
    else { status = 'INCOMPLETE'; stopReason = 'Invocation block limit reached; explicit resume required'; }
    manifest = { ...manifest!, status, lastAttemptId: attemptId, updatedAt: new Date().toISOString() };
    await syncedJson(path, manifest);
  } catch (error) {
    status = errorStatus(error); stopReason = 'This attempt did not complete; last confirmed boundary remains the recovery point'; failure = errorReport(error);
    // Invalid resume parameters must not rewrite a historical manifest. A runtime
    // failure after activation can update its status, never its confirmed boundary.
    if (manifest && writableManifest) { manifest = { ...manifest, status, lastAttemptId: attemptId, updatedAt: new Date().toISOString() }; await syncedJson(join(directory, 'progress.json'), manifest); }
  } finally {
    try { await options.diagnostics?.close?.(); }
    catch (error) { status = 'FAILED_RUNTIME'; stopReason = 'Diagnostic finalization failed; confirmed engine state retained'; failure = errorReport(error); }
    const operationalProfile = profiler?.readSummary(); profiler?.detach(); sim?.dispose(); await new Promise<void>(done => setImmediate(done));
    turnTimes.sort((a, b) => a - b);
    try {
      await syncedJson(join(attemptDirectory, 'ended.json'), { status, stopReason, failure, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - started,
        processCpu: cpuMilliseconds(process.cpuUsage(initialCpu)), blocksConfirmedThisAttempt: blocks, boundary: manifest?.boundary, stages,
        interruptionEvidence: options.interruptionEvidence?.(), gc: gc.summary(), operationalProfile,
        turns: { count: turnTimes.length, meanMs: turnTimes.reduce((n, value) => n + value, 0) / Math.max(1, turnTimes.length), medianMs: quantile(turnTimes, .5), p95Ms: quantile(turnTimes, .95), maxMs: turnTimes.at(-1) ?? 0 },
        memory: memorySample(), processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
        limitations: ['Wall budget is cooperative and may overrun by one logical chunk plus the final checkpoint.', 'A process killed without a recorded signal or fatal diagnostic leaves an incomplete attempt; no OOM or external cause is inferred.', 'Detailed scheduler and population timings overlap; they are inclusive and must not be summed.', 'Checkpoints are retained for recovery; this tool does not garbage-collect historical checkpoint blobs.', 'No work continues after this process exits.'] }, true);
    } finally { gc.stop(); await unlock(); }
  }
  return { status, manifest, attemptId, directory, failure, stopReason };
}

/** Inspection never loads the world or starts a simulation. A started attempt
 * without an ended record is explicitly incomplete, with no invented cause.
 */
export async function inspectEndurance07(directory: string) {
  const manifest = await optionalJson<EnduranceManifest>(join(directory, 'progress.json'));
  if (manifest) validateManifest(manifest);
  const attempts: { attemptId: string; startedAt?: string; endedAt?: string; status: EnduranceStatus; stopReason: string }[] = [];
  let entries: string[] = [];
  try { entries = await readdir(join(directory, 'attempts')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const id of entries.sort()) {
    if (!/^[a-f0-9-]{36}$/.test(id)) continue;
    const start = await optionalJson<{ startedAt: string }>(join(directory, 'attempts', id, 'started.json'));
    const end = await optionalJson<{ endedAt: string; status: EnduranceStatus; stopReason: string }>(join(directory, 'attempts', id, 'ended.json'));
    attempts.push({ attemptId: id, startedAt: start?.startedAt, endedAt: end?.endedAt, status: end?.status ?? 'INCOMPLETE',
      stopReason: end?.stopReason ?? 'Started without a final report; interruption cause is unproven' });
  }
  const status: EnduranceStatus = manifest?.status ?? (attempts.length ? 'INCOMPLETE' : 'NOT_RUN');
  return { status, manifest, attempts };
}

export async function endurance07Cli(argv = process.argv.slice(2)): Promise<EnduranceResult> {
  const args = argumentsMap(argv), directory = args.get('directory');
  if (!directory) throw new Error('Usage: phase07-endurance.ts --directory path [--population 300 --days 30] [--resume true] [--max-blocks 1] [--budget-ms 600000]');
  if (args.get('inspect') === 'true') { const result = await inspectEndurance07(directory); console.log(JSON.stringify(result)); return { status: result.status, manifest: result.manifest, directory: resolve(directory), attemptId: '', stopReason: 'Inspection only' }; }
  const requestedWorkload = args.get('workload');
  if (requestedWorkload && !workloads.includes(requestedWorkload as SimulationWorkload)) throw new Error('Unsupported endurance workload');
  if (args.has('recovery') && !['true', 'false'].includes(args.get('recovery')!)) throw new Error('--recovery must be true or false');
  const controller = new AbortController(); let interruption: { signal: string; receivedAt: string } | undefined;
  const signal = (name: string) => { interruption = { signal: name, receivedAt: new Date().toISOString() }; controller.abort(new Error(`Received ${name}`)); };
  const sigint = () => signal('SIGINT'), sigterm = () => signal('SIGTERM');
  process.on('SIGINT', sigint); process.on('SIGTERM', sigterm);
  const integerOption = (name: string) => args.has(name) ? integerArgument(args, name, 0) : undefined;
  try {
    if (args.has('minutes') && args.has('days')) throw new Error('Choose --minutes or --days');
    const result = await runEndurance07({ directory, resume: args.get('resume') === 'true', seed: args.get('seed'), population: integerOption('population'),
      workload: requestedWorkload as SimulationWorkload | undefined, durationMinutes: args.has('days') ? integerArgument(args, 'days', 0) * 1440 : integerOption('minutes'),
      ...(args.has('recovery') ? { recovery: args.get('recovery') === 'true' } : {}),
      blockMinutes: integerOption('block-minutes'), turnMinutes: integerOption('turn-minutes'), segmentBytes: integerOption('segment-bytes'),
      maxBlocks: integerOption('max-blocks'), budgetMs: integerOption('budget-ms'), profilePopulation: args.get('profile-population') === 'true',
      signal: controller.signal, interruptionEvidence: () => interruption,
      onProgress: m => console.log(JSON.stringify({ status: 'confirmed', logicalTime: m.boundary.time, completedDays: m.completedDays, targetDays: m.config.durationMinutes / 1440, sha256: m.boundary.portableSha256 })) });
    console.log(JSON.stringify(result));
    if (result.status.startsWith('FAILED_')) process.exitCode = 1;
    return result;
  } finally { process.off('SIGINT', sigint); process.off('SIGTERM', sigterm); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await endurance07Cli();
