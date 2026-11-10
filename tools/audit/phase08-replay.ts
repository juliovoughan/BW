import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, CheckpointCorruption, assertWorldIntegrity } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { mutableReportOutput } from '../report/mutable-output';
import type { EnduranceBoundary, EnduranceManifest } from '../benchmark/phase07-endurance';
import { assertConserved, sourceProvenance } from '../benchmark/phase05-common';
import { startCpuSampling07, summarizeCpuProfile07, type CpuProfile07 } from '../benchmark/phase07-profile-common';
import { AuditProfiler08, type AuditPhaseMetric08 } from './phase08-profiler';

const VERSION = 'phase08-replay-v1';
interface Block { boundary: EnduranceBoundary }
interface RecordedBlock { block: Block; owner: string; path: string }
export interface AuditReplayOptions08 { directory: string; prefixDay: number; minutes?: number; sampleCpu?: boolean; output: string }
export interface AuditReplayReport08 {
  status: 'PASSED' | 'FAILED_INTEGRITY' | 'FAILED_RUNTIME' | 'INCOMPLETE'; stage: string; version: string;
  startedAt: string; endedAt: string; elapsedMs: number; directory: string; prefixDay: number; requestedMinutes: number;
  completedMinutes: number; [key: string]: unknown;
}
class ReplayIntegrityError extends Error { override name = 'AuditReplayIntegrityError'; }
async function optional<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
function demand(condition: unknown, message: string): asserts condition { if (!condition) throw new ReplayIntegrityError(message); }
async function saveReport(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.tmp`, handle = await open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
}

/** Follows confirmed attempt predecessors. Unselected blocks/orphan checkpoints do not become references. */
async function confirmedBoundaries(directory: string, manifest: EnduranceManifest) {
  const records: RecordedBlock[] = [], ignoredMetadata: { path: string; reason: string }[] = [];
  for (const owner of await readdir(join(directory, 'attempts'))) {
    if (!/^[a-f0-9-]{36}$/.test(owner)) continue;
    for (const name of await readdir(join(directory, 'attempts', owner))) {
      if (!/^block-\d+\.json$/.test(name)) continue;
      const path = join(directory, 'attempts', owner, name);
      try {
        const block = JSON.parse(await readFile(path, 'utf8')) as Block;
        const boundary = block?.boundary;
        if (!boundary || typeof boundary.commitId !== 'string' || !/^[a-f0-9]{64}$/.test(boundary.commitId)
          || typeof boundary.portableSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(boundary.portableSha256)
          || !Number.isSafeInteger(boundary.time) || !Number.isSafeInteger(boundary.index)
          || boundary.slot !== `b${boundary.index}-${owner}`) {
          ignoredMetadata.push({ path, reason: 'Malformed or foreign-owner checkpoint record' }); continue;
        }
        records.push({ block, owner, path });
      } catch (error) { ignoredMetadata.push({ path, reason: error instanceof Error ? error.message : String(error) }); }
    }
  }
  const accepted = new Map<number, RecordedBlock>(), visited = new Set<string>();
  let cursor = manifest.boundary;
  for (;;) {
    demand(!visited.has(cursor.commitId), 'Confirmed checkpoint predecessor cycle'); visited.add(cursor.commitId);
    const matches = records.filter(record => record.block.boundary.commitId === cursor.commitId && record.block.boundary.portableSha256 === cursor.portableSha256);
    demand(matches.length === 1, 'Confirmed checkpoint does not have one metadata owner');
    const selected = matches[0]!;
    let started: { source?: { runtimeSha256?: string } } | undefined;
    let load: { boundary: EnduranceBoundary } | undefined;
    try {
      started = await optional<{ source?: { runtimeSha256?: string } }>(join(directory, 'attempts', selected.owner, 'started.json'));
      load = await optional<{ boundary: EnduranceBoundary }>(join(directory, 'attempts', selected.owner, 'load.json'));
    } catch (error) { throw new ReplayIntegrityError(`Selected attempt metadata is unreadable: ${error instanceof Error ? error.message : String(error)}`); }
    if (load !== undefined) demand(load && typeof load === 'object' && load.boundary && Number.isSafeInteger(load.boundary.time)
      && typeof load.boundary.commitId === 'string' && /^[a-f0-9]{64}$/.test(load.boundary.commitId)
      && typeof load.boundary.portableSha256 === 'string' && /^[a-f0-9]{64}$/.test(load.boundary.portableSha256), 'Selected load metadata has an invalid predecessor');
    demand(started?.source?.runtimeSha256 === manifest.source.runtimeSha256, 'Confirmed attempt source differs from the run');
    const from = load?.boundary.time ?? manifest.startTime;
    demand(from <= cursor.time, 'Invalid confirmed attempt interval');
    for (const candidate of records.filter(record => record.owner === selected.owner)) {
      const boundary = candidate.block.boundary;
      if (boundary.time < from || boundary.time > cursor.time || boundary.index > cursor.index) continue;
      const previous = accepted.get(boundary.time);
      demand(!previous || previous.block.boundary.portableSha256 === boundary.portableSha256, 'Contradictory confirmed boundary');
      accepted.set(boundary.time, candidate);
    }
    if (!load) {
      const anchor = accepted.get(manifest.startTime)?.block.boundary;
      demand(anchor?.index === 0 && anchor.portableSha256 === manifest.initialSha256,
        'Confirmed predecessor chain does not reach its initial checkpoint; a load record may be missing');
      break;
    }
    cursor = load.boundary;
  }
  return { boundaries: accepted, ignoredMetadata };
}


function worldCounts(simulation: Simulation) {
  const world = simulation.world, development = world.life?.development;
  let directedContacts = 0, socialKnowledge = 0, socialBeliefs = 0, socialMemories = 0;
  for (const actor of Object.values(world.society?.actors ?? {})) {
    directedContacts += Object.keys(actor.contacts).length; socialKnowledge += Object.keys(actor.knowledge).length;
    socialBeliefs += Object.keys(actor.beliefs).length; socialMemories += actor.memories.length;
  }
  return { at: world.time, citizens: Object.keys(world.citizens).length, transactions: world.transactions.length,
    developmentActors: Object.keys(development?.actors ?? {}).length, developmentHotReceipts: Object.keys(development?.receipts ?? {}).length,
    developmentArchivedReceipts: development?.receiptArchive?.count ?? 0, developmentPending: development?.pending.length ?? 0,
    socialActors: Object.keys(world.society?.actors ?? {}).length, socialFacts: Object.keys(world.society?.facts ?? {}).length,
    directedContacts, socialKnowledge, socialBeliefs, socialMemories, pendingTasks: simulation.scheduler.pendingCount,
    note: 'Read-only scalar counts on the already-loaded world; no serialization or alternate world is created.' };
}

/** One operational engine, optional measurement, no canonical writes or changes to the principal run. */
export async function replayAudit08(options: AuditReplayOptions08): Promise<AuditReplayReport08> {
  const minutes = options.minutes ?? 1440;
  if (!Number.isSafeInteger(options.prefixDay) || options.prefixDay < 0 || !Number.isSafeInteger(minutes) || minutes < 0 || minutes % 60) throw Error('Prefix must be a nonnegative day; minutes must be a nonnegative multiple of60');
  const directory = resolve(options.directory), output = await mutableReportOutput(options.output);
  await mkdir(dirname(output), { recursive: true });
  // Reserve only a fresh report; failed attempts cannot overwrite prior evidence.
  const reservation = await open(output, 'wx'); await reservation.writeFile('{"status":"INCOMPLETE","stage":"initializing"}\n'); await reservation.close();
  const startedAt = new Date().toISOString(), started = performance.now(), wholeCpu = process.cpuUsage();
  const source = await sourceProvenance(), driverSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
  const profiler = new AuditProfiler08(undefined, { sampleIntervalMs: 1000 });
  const turns: AuditPhaseMetric08[] = [], verification: Record<string, unknown> = {}, memory: unknown[] = [];
  let sim: Simulation | undefined, lock: FileHandle | undefined, stopCpu: (() => Promise<CpuProfile07>) | undefined;
  let stage = 'guard', status: AuditReplayReport08['status'] = 'INCOMPLETE', completedMinutes = 0;
  let initial: unknown, final: unknown, references: unknown, cpuSampling: unknown, failure: unknown, operational: unknown, initialWorldCounts: unknown, finalWorldCounts: unknown;
  const digest = async (simulation: Simulation) => {
    const hash = createHash('sha256'); const result = await simulation.exportSave({ write(bytes) { hash.update(bytes); } }, { chunkBytes: 65536 });
    return { sha256: hash.digest('hex'), bytes: result.bytes };
  };
  try {
    // Use the runner's actual lock protocol to exclude a concurrent principal world/replay.
    try { lock = await open(join(directory, 'run.lock'), 'wx'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Error('Run/replay lock already exists; no world was loaded. Wait for the active controller or inspect a stale lock.'); throw error; }
    await lock.writeFile(JSON.stringify({ pid: process.pid, purpose: VERSION, at: startedAt })); await lock.sync();
    const manifest = await optional<EnduranceManifest>(join(directory, 'progress.json'));
    demand(manifest?.format === 'blackwater-endurance' && manifest.version === 1, 'No supported confirmed run manifest');
    assert.equal(source.runtimeSha256, manifest.source.runtimeSha256, 'Replay source differs from the frozen engine');
    const at = manifest.startTime + options.prefixDay * 1440, target = at + minutes;
    demand(target <= manifest.boundary.time, 'Requested replay exceeds confirmed principal time');
    const { boundaries, ignoredMetadata } = await confirmedBoundaries(directory, manifest), from = boundaries.get(at), to = boundaries.get(target);
    demand(from && to, 'Both replay endpoints require confirmed full-state reference hashes');
    references = { manifestSource: manifest.source, manifestBoundary: manifest.boundary, from: from.block.boundary, to: to.block.boundary,
      initialEvidence: from.path, finalEvidence: to.path, selectedCommittedBoundaries: boundaries.size, ignoredMetadata };
    const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
      { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
    demand(await store.storage.active(from.block.boundary.slot) === from.block.boundary.commitId, 'Confirmed source checkpoint pointer differs');
    stage = 'load'; sim = await profiler.measureAsync('checkpoint.load', () => Simulation.fromCheckpoint(store, from.block.boundary.slot));
    demand(sim, 'Missing source checkpoint'); profiler.attach(sim); memory.push(profiler.drainMemorySamples());
    stage = 'initial-integrity';
    profiler.measure('validation.initial', () => {
      try { assertWorldIntegrity(sim!.world); assertConserved(sim!.world, manifest.initialTotals); assert.deepEqual(sim!.bus.errors, []); }
      catch (error) { throw new ReplayIntegrityError(error instanceof Error ? error.message : String(error)); }
    });
    initialWorldCounts = worldCounts(sim);
    demand(sim.world.time === at && sim.world.revision === from.block.boundary.revision, 'Loaded source epoch differs');
    initial = await profiler.measureAsync('export.initial', () => digest(sim!));
    demand((initial as { sha256: string }).sha256 === from.block.boundary.portableSha256 && (initial as { bytes: number }).bytes === from.block.boundary.portableBytes, 'Complete loaded state differs from the principal source');
    verification.initialFullPortableHashAndBytes = true; verification.initialIntegrityAndConservationAgainstRunManifest = true;
    stage = 'advance';
    if (options.sampleCpu) stopCpu = await startCpuSampling07(1000);
    for (let elapsed = 0; elapsed < minutes; elapsed += 60) {
      const token = profiler.beginTurn(); sim.advance(60, { interruptible: false }); turns.push(profiler.endTurn(token)); completedMinutes += 60;
      memory.push(profiler.drainMemorySamples()); await new Promise<void>(done => setImmediate(done));
    }
    if (stopCpu) {
      const profile = await stopCpu(); stopCpu = undefined;
      const rawPath = `${output}.cpuprofile`; await writeFile(rawPath, JSON.stringify(profile), { flag: 'wx' });
      cpuSampling = { rawPath, summary: summarizeCpuProfile07(profile), scope: 'Advance window only, including measurement hooks and cooperative setImmediate yields. Excludes checkpoint load, integrity scans and exports. Statistical wall self-time, not exact per-subsystem CPU.' };
    }
    stage = 'final-integrity';
    profiler.measure('validation.final', () => {
      try { assertWorldIntegrity(sim!.world); assertConserved(sim!.world, manifest.initialTotals); assert.deepEqual(sim!.bus.errors, []); }
      catch (error) { throw new ReplayIntegrityError(error instanceof Error ? error.message : String(error)); }
    });
    finalWorldCounts = worldCounts(sim);
    demand(sim.world.time === target, 'Replay did not reach the exact reference time');
    final = await profiler.measureAsync('export.final', () => digest(sim!));
    demand((final as { sha256: string }).sha256 === to.block.boundary.portableSha256 && (final as { bytes: number }).bytes === to.block.boundary.portableBytes, 'Complete replayed state differs from the principal target');
    demand((await sourceProvenance()).runtimeSha256 === source.runtimeSha256, 'Engine source changed while replaying');
    verification.finalFullPortableHashAndBytes = true; verification.finalIntegrityAndConservationAgainstRunManifest = true;
    verification.rngAndSchedulerIncludedInPortableHash = true; verification.sourceUnchanged = true;
    stage = 'complete'; status = 'PASSED';
  } catch (error) {
    status = error instanceof ReplayIntegrityError || error instanceof CheckpointCorruption || error instanceof assert.AssertionError ? 'FAILED_INTEGRITY' : stage === 'guard' ? 'INCOMPLETE' : 'FAILED_RUNTIME';
    failure = { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined };
  } finally {
    if (stopCpu) { try { await stopCpu(); } catch { /* Preserve the original failure. */ } }
    operational = profiler.summary(); profiler.detachSimulation(); sim?.dispose(); sim = undefined; profiler.dispose();
    if (lock) { await lock.close(); await rm(join(directory, 'run.lock'), { force: true }); }
  }
  const cpu = process.cpuUsage(wholeCpu);
  const report: AuditReplayReport08 = { status, stage, version: VERSION, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - started,
    directory, prefixDay: options.prefixDay, requestedMinutes: minutes, completedMinutes, source, driverSha256, driver: fileURLToPath(import.meta.url),
    command: [process.execPath, ...process.argv.slice(1)], node: process.version, nodeOptions: process.env.NODE_OPTIONS ?? '',
    references, verification, initial, final, initialWorldCounts, finalWorldCounts, turns, profile: operational, cpuSampling, memory,
    processCpu: { userMs: cpu.user / 1000, systemMs: cpu.system / 1000, totalMs: (cpu.user + cpu.system) / 1000 }, processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
    failure, ownership: { releasedOperationalEngineBeforeReport: sim === undefined },
    limitations: ['The principal run and its checkpoint blobs/manifests are never changed; only an exclusive process lock and this fresh diagnostic report are written.',
      'A single operational world is hydrated. Exports stream to a digest; no full portable JSON string or alternate future world is retained.',
      'Both endpoint hashes include the complete world, canonical RNG, scheduler and pending tasks. No normalization of differences.',
      'Measurements belong to this replay process/epoch. They are not pooled with the original sixty-day run or used as an optimization benchmark.',
      'GC/sample memory and OS maxRSS include initialization, load, validation, exports and instrumentation. Stage and subsystem costs overlap.',
      'Final equivalence demonstrates no duplicated effects for the tested path; it is not a proof for every possible command sequence.'] };
  await saveReport(output, report); return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsMap(), directory = args.get('directory'), output = args.get('output');
  if (!directory || !output) throw Error('Use --directory RUN --prefix-day 10 --minutes 1440 --sample-cpu true --output FRESH_REPORT');
  const result = await replayAudit08({ directory, prefixDay: integerArgument(args, 'prefix-day', 10), minutes: integerArgument(args, 'minutes', 1440), sampleCpu: args.get('sample-cpu') === 'true', output });
  console.log(JSON.stringify({ status: result.status, completedMinutes: result.completedMinutes, final: result.final, output }));
  if (result.status !== 'PASSED') process.exitCode = 1;
}
