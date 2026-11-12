import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, open, readFile, readdir, realpath, rename } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointCorruption, CheckpointStore, assertWorldIntegrity, jsonChunks, type CheckpointStorage, type SaveSnapshot } from '@blackwater/core';
import { FoodSupplyChainDiagnostics, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, memorySample, observeGc, socioeconomicMetrics, sourceProvenance } from './phase05-common';
import type { EnduranceBoundary, EnduranceManifest } from './phase07-endurance';
import { observeRecoveryCitizen } from './phase09-scenarios';

const VERSION = 'phase09-historical-v1';
interface Digest { sha256: string; bytes: number }
export interface HistoricalRecoveryOptions09 {
  directory: string; output: string; prefixDay?: number; slot?: string; minutes?: number;
  recovery?: boolean; actorIds?: readonly string[]; signal?: AbortSignal;
}
class HistoricalIntegrityError extends Error { override name = 'HistoricalIntegrityError'; }
class UnsupportedHistoricalInputError extends Error { override name = 'UnsupportedHistoricalInputError'; }
function demand(condition: unknown, message: string): asserts condition { if (!condition) throw new HistoricalIntegrityError(message); }
const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
async function atomicReport(path: string, report: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`, handle = await open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(report, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
}
async function actualDestination(path: string): Promise<string> {
  for (let ancestor = path;; ancestor = dirname(ancestor)) {
    try { return resolve(await realpath(ancestor), relative(ancestor, path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (ancestor === dirname(ancestor)) throw Error('Cannot resolve report destination');
  }
}

/** Fail closed if any diagnostic code attempts to write the historical store. */
export class ReadOnlyHistoricalStorage09 implements CheckpointStorage {
  constructor(private readonly storage: Pick<CheckpointStorage, 'read' | 'active'>) {}
  read(key: string, maxBytes?: number) { return this.storage.read(key, maxBytes); }
  active(slot: string) { return this.storage.active(slot); }
  async put(): Promise<boolean> { throw new Error('Historical checkpoint storage is read-only'); }
  async commit(): Promise<boolean> { throw new Error('Historical checkpoint storage is read-only'); }
}

/** Hash before the restore path can add an explicitly opted-in recovery component.
 * The same detached snapshot is returned to the engine: no second world clone. */
class VerifiedHistoricalStore09 extends CheckpointStore {
  original?: Digest;
  override async load(slot: string, commitId?: string): Promise<SaveSnapshot | undefined> {
    const snapshot = await super.load(slot, commitId); if (!snapshot) return undefined;
    if (snapshot.world.coldHistory || snapshot.world.warmArchive) throw new UnsupportedHistoricalInputError(
      'This probe requires the self-contained hot historical checkpoint; archived dependencies need a separate portable hash path');
    const digest = createHash('sha256'); let bytes = 0;
    for (const chunk of jsonChunks(snapshot, { chunkBytes: 65536 })) { digest.update(chunk); bytes += chunk.byteLength; }
    this.original = { sha256: digest.digest('hex'), bytes }; return snapshot;
  }
}

/** Selects only checkpoints on the manifest-confirmed predecessor path. Stray
 * attempt blocks and orphan blobs never become historical reference states. */
export async function selectHistoricalBoundary09(directory: string, choice: { prefixDay?: number; slot?: string } = {}) {
  const manifestText = await readFile(join(directory, 'progress.json'), 'utf8');
  const manifest = JSON.parse(manifestText) as EnduranceManifest;
  demand(manifest.format === 'blackwater-endurance' && manifest.version === 1, 'Unsupported historical run manifest');
  demand(choice.prefixDay === undefined || Number.isSafeInteger(choice.prefixDay) && choice.prefixDay >= 0, 'Invalid prefix day');
  demand(!(choice.prefixDay !== undefined && choice.slot !== undefined), 'Choose prefix day or slot, not both');
  if (choice.prefixDay === undefined && choice.slot === undefined) return { manifest, boundary: manifest.boundary, manifestSha256: hash(manifestText), confirmedVia: 'selected manifest boundary' };
  const records: { owner: string; boundary: EnduranceBoundary }[] = [];
  for (const owner of await readdir(join(directory, 'attempts'))) {
    if (!/^[a-f0-9-]{36}$/.test(owner)) continue;
    for (const name of await readdir(join(directory, 'attempts', owner))) {
      if (!/^block-\d+\.json$/.test(name)) continue;
      const record = await optionalJson<{ boundary: EnduranceBoundary }>(join(directory, 'attempts', owner, name));
      const boundary = record?.boundary;
      if (!boundary || !/^[a-f0-9]{64}$/.test(boundary.commitId) || !/^[a-f0-9]{64}$/.test(boundary.portableSha256)
        || !Number.isSafeInteger(boundary.time) || !Number.isSafeInteger(boundary.index) || boundary.slot !== `b${boundary.index}-${owner}`) continue;
      records.push({ owner, boundary });
    }
  }
  const accepted = new Map<string, EnduranceBoundary>(), visited = new Set<string>();
  let cursor = manifest.boundary;
  for (;;) {
    demand(!visited.has(cursor.commitId), 'Historical predecessor cycle'); visited.add(cursor.commitId);
    const matches = records.filter(record => record.boundary.commitId === cursor.commitId && record.boundary.portableSha256 === cursor.portableSha256);
    demand(matches.length === 1, 'Confirmed checkpoint lacks a unique metadata owner');
    const owner = matches[0]!.owner;
    const started = await optionalJson<{ source: { runtimeSha256: string } }>(join(directory, 'attempts', owner, 'started.json'));
    demand(started?.source.runtimeSha256 === manifest.source.runtimeSha256, 'Historical attempt source differs from its run');
    const load = await optionalJson<{ boundary: EnduranceBoundary }>(join(directory, 'attempts', owner, 'load.json'));
    const startTime = load?.boundary.time ?? manifest.startTime;
    demand(Number.isSafeInteger(startTime) && startTime <= cursor.time, 'Invalid historical predecessor interval');
    for (const record of records.filter(record => record.owner === owner && record.boundary.time >= startTime && record.boundary.time <= cursor.time && record.boundary.index <= cursor.index)) {
      const before = accepted.get(record.boundary.slot);
      demand(!before || before.portableSha256 === record.boundary.portableSha256, 'Contradictory historical boundary metadata');
      accepted.set(record.boundary.slot, record.boundary);
    }
    if (!load) {
      demand([...accepted.values()].some(boundary => boundary.time === manifest.startTime && boundary.index === 0 && boundary.portableSha256 === manifest.initialSha256), 'Historical predecessor chain does not reach its initial checkpoint');
      break;
    }
    demand(load.boundary && /^[a-f0-9]{64}$/.test(load.boundary.commitId) && /^[a-f0-9]{64}$/.test(load.boundary.portableSha256), 'Malformed historical load predecessor');
    cursor = load.boundary;
  }
  const selected = [...accepted.values()].filter(boundary => choice.slot !== undefined ? boundary.slot === choice.slot : boundary.time === manifest.startTime + choice.prefixDay! * 1440);
  demand(selected.length === 1, 'Requested historical boundary is not uniquely confirmed');
  return { manifest, boundary: selected[0]!, manifestSha256: hash(manifestText), confirmedVia: 'manifest-selected attempt predecessor chain' };
}

/** One historical world per process. Observation never repairs the city or
 * replaces any initial money, goods, knowledge, employment, needs or schedules. */
export async function runHistoricalRecovery09(options: HistoricalRecoveryOptions09) {
  const directory = await realpath(resolve(options.directory)), minutes = options.minutes ?? 1440, recovery = options.recovery ?? true;
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 10080) throw Error('Probe minutes must be an integer between 0 and 10080');
  const actorIds = [...new Set(options.actorIds ?? ['npc-00213', 'npc-00249'])];
  if (!actorIds.length || actorIds.length > 20 || actorIds.some(id => !/^[a-zA-Z0-9:_-]{1,128}$/.test(id))) throw Error('Choose between 1 and 20 bounded actor IDs');
  const output = await mutableReportOutput(options.output);
  const relativeOutput = relative(directory, await actualDestination(output));
  if (!relativeOutput.startsWith('..') && !relativeOutput.startsWith('/')) throw Error('Historical diagnostics must be written outside the input run directory');
  await mkdir(dirname(output), { recursive: true }); const reservation = await open(output, 'wx'); await reservation.close();
  const source = await sourceProvenance(), startedAt = new Date().toISOString(), start = performance.now(), wholeCpu = process.cpuUsage(), gc = observeGc();
  let stage = 'guard', status: 'PASSED' | 'FAILED_INTEGRITY' | 'FAILED_RUNTIME' | 'INCOMPLETE' = 'INCOMPLETE', completedMinutes = 0;
  let failure: unknown, references: unknown, initial: unknown, final: unknown, initialHash: Digest | undefined, finalHash: Digest | undefined;
  let simulation: Simulation | undefined, food: FoodSupplyChainDiagnostics | undefined;
  const observations = new Map<string, ReturnType<typeof observeRecoveryCitizen>>();
  const turns: unknown[] = [], samples: unknown[] = [], measurements: Record<string, unknown> = {};
  const digest = async (sim: Simulation): Promise<Digest> => { const sha = createHash('sha256'); const result = await sim.exportSave({ write(chunk) { sha.update(chunk); } }, { chunkBytes: 65536 }); return { sha256: sha.digest('hex'), bytes: result.bytes }; };
  const measure = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => { const wall = performance.now(), cpu = process.cpuUsage(), before = memorySample(); try { return await work(); } finally { const cost = process.cpuUsage(cpu); measurements[name] = { wallMs: performance.now() - wall, cpuUserMs: cost.user / 1000, cpuSystemMs: cost.system / 1000, memoryBefore: before, memoryAfter: memorySample() }; } };
  const partial = () => ({ version: VERSION, status, stage, startedAt, directory, source, recovery, requestedMinutes: minutes, completedMinutes, references, initial, initialHash, final, finalHash, turns, samples, measurements, failure });
  try {
    if (options.signal?.aborted) throw options.signal.reason ?? Error('Caller cancelled historical probe before loading');
    try { await access(join(directory, 'run.lock')); throw Error('Historical run has an active/stale runner lock; no world was loaded'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const selected = await selectHistoricalBoundary09(directory, options);
    const { manifest, boundary } = selected;
    references = { source: manifest.source, config: manifest.config, boundary, manifestSha256: selected.manifestSha256, confirmedVia: selected.confirmedVia };
    await atomicReport(output, partial());
    const readonlyStorage = new ReadOnlyHistoricalStorage09(new NodeCheckpointStorage(join(directory, 'checkpoints')));
    const store = new VerifiedHistoricalStore09(readonlyStorage, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
    demand(await readonlyStorage.active(boundary.slot) === boundary.commitId, 'Historical slot pointer differs from its confirmed metadata');
    if (options.signal?.aborted) throw options.signal.reason ?? Error('Caller cancelled historical probe before loading');
    stage = 'load'; simulation = await measure('loadVerifyAndActivate', () => Simulation.fromCheckpoint(store, boundary.slot, recovery ? { recovery: true } : {}));
    demand(simulation, 'Historical checkpoint was not found');
    demand(store.original?.sha256 === boundary.portableSha256 && store.original.bytes === boundary.portableBytes, 'Full original checkpoint hash/bytes differ from historical evidence');
    demand(simulation.world.time === boundary.time && simulation.world.revision === boundary.revision, 'Historical source clock/revision differs');
    stage = 'initial-integrity'; await measure('initialIntegrity', () => { assertWorldIntegrity(simulation!.world); assertConserved(simulation!.world, manifest.initialTotals); assert.deepEqual(simulation!.bus.errors, []); });
    initialHash = await measure('initialActivatedExport', () => digest(simulation!));
    if (!recovery) demand(initialHash.sha256 === boundary.portableSha256 && initialHash.bytes === boundary.portableBytes, 'Conventional activation changed the historical canonical state');
    for (const id of actorIds) if (Object.hasOwn(simulation.world.citizens, id)) observations.set(id, observeRecoveryCitizen(simulation, id));
    const actors = () => actorIds.map(id => {
      const actor = Object.hasOwn(simulation!.world.citizens, id) ? simulation!.world.citizens[id] : undefined; if (!actor) return { id, missing: true };
      return { id, alive: actor.alive, hunger: actor.needs.hunger, energy: actor.needs.energy, cashCents: simulation!.world.accounts[actor.accountId]?.balanceCents,
        workplaceId: actor.workplaceId ?? null, position: { ...actor.position }, activity: { ...actor.activity }, nextDecisionAt: actor.nextDecisionAt,
        ownedFood: Object.fromEntries(Object.entries(simulation!.world.life?.inventories[id] ?? {}).filter(([good, quantity]) => quantity > 0 && (simulation!.world.life?.goods[good]?.nutrition ?? 0) >= 10)),
        observations: observations.get(id)?.read(), recovery: simulation!.recovery.actor(id) ?? null };
    });
    initial = { original: store.original, at: simulation.world.time, city: socioeconomicMetrics(simulation.world), actors: actors(), memory: memorySample() };
    food = new FoodSupplyChainDiagnostics(simulation.world, simulation.bus);
    stage = 'advance';
    while (completedMinutes < minutes) {
      if (options.signal?.aborted) throw options.signal.reason ?? Error('Caller cancelled historical probe');
      const step = Math.min(60, minutes - completedMinutes), wall = performance.now(), cpu = process.cpuUsage();
      simulation.advance(step, { interruptible: false }); completedMinutes += step;
      const cost = process.cpuUsage(cpu);
      turns.push({ at: simulation.world.time, minutes: step, wallMs: performance.now() - wall, cpuUserMs: cost.user / 1000, cpuSystemMs: cost.system / 1000 });
      assertConserved(simulation.world, manifest.initialTotals); assert.deepEqual(simulation.bus.errors, []);
      samples.push({ at: simulation.world.time, elapsedMinutes: completedMinutes, actors: actors(), recovery: simulation.recovery.metrics(), food: food.counters(), memory: memorySample(), queue: simulation.scheduler.pendingCount });
      await atomicReport(output, partial()); await new Promise<void>(done => setImmediate(done));
    }
    stage = 'final-integrity'; await measure('finalIntegrity', () => { assertWorldIntegrity(simulation!.world); assertConserved(simulation!.world, manifest.initialTotals); assert.deepEqual(simulation!.bus.errors, []); });
    finalHash = await measure('finalExport', () => digest(simulation!));
    final = { at: simulation.world.time, city: socioeconomicMetrics(simulation.world), actors: actors(), food: food.counters(), recovery: simulation.recovery.metrics(), scheduler: simulation.scheduler.metrics, memory: memorySample() };
    demand(hash(await readFile(join(directory, 'progress.json'), 'utf8')) === selected.manifestSha256 && await readonlyStorage.active(boundary.slot) === boundary.commitId, 'Historical progress/pointer changed during the probe');
    demand((await sourceProvenance()).runtimeSha256 === source.runtimeSha256, 'Runtime changed during the probe');
    stage = 'complete'; status = 'PASSED';
  } catch (error) {
    status = error instanceof HistoricalIntegrityError || error instanceof CheckpointCorruption || error instanceof assert.AssertionError ? 'FAILED_INTEGRITY' : stage === 'guard' || error instanceof UnsupportedHistoricalInputError || options.signal?.aborted ? 'INCOMPLETE' : 'FAILED_RUNTIME';
    failure = { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined };
  } finally {
    for (const observation of observations.values()) observation.dispose(); observations.clear(); food?.dispose(); food = undefined; simulation?.dispose(); simulation = undefined;
    await new Promise<void>(done => setImmediate(done)); gc.stop();
  }
  const cpu = process.cpuUsage(wholeCpu);
  const report = { ...partial(), endedAt: new Date().toISOString(), wallMs: performance.now() - start,
    command: [process.execPath, ...process.argv.slice(1)], node: process.version, nodeOptions: process.env.NODE_OPTIONS ?? '',
    driverSha256: hash(await readFile(fileURLToPath(import.meta.url))), processCpu: { userMs: cpu.user / 1000, systemMs: cpu.system / 1000, totalMs: (cpu.user + cpu.system) / 1000 },
    processMaxRssBytes: process.resourceUsage().maxRSS * 1024, gc: gc.summary(), operationalWorldReleased: simulation === undefined,
    limitations: ['One restored historical world per invocation; run each A/B mode in a separate process. No parameter resets or free resources.',
      'Original complete hash is verified before the recovery upgrade; on/off activated/final hashes intentionally differ when recovery changes behavior.',
      'The historical input adapter rejects every write. No lock or checkpoint is created inside the input directory; an existing runner lock prevents loading.',
      'Caller cancellation is INCOMPLETE. Fatal OOM/process signals cannot be inferred by this worker; preserve partial output and use an external supervisor for cause evidence.',
      'Hourly endpoint samples can miss brief synchronous memory peaks; OS maxRSS includes loading, hashing, integrity checks and setup. No GC is forced.',
      'This short probe is not the Phase09 endurance run and is not pooled with Phase08 timings. Source-version behavior changes are intentional and explicit.',
      'A failure report/partial observation is not a resumable new world. The immutable historical source remains the recovery point.'] };
  await atomicReport(output, report); return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsMap(), directory = args.get('directory'), output = args.get('output');
  if (!directory || !output) throw Error('Use --directory INPUT_RUN --output FRESH_REPORT [--prefix-day 60 | --slot SLOT] [--minutes 1440] [--recovery true|false]');
  if (args.has('recovery') && !['true', 'false'].includes(args.get('recovery')!)) throw Error('--recovery must be true or false');
  const controller = new AbortController(), interrupt = () => controller.abort(Error('SIGINT received')), terminate = () => controller.abort(Error('SIGTERM received'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    const result = await runHistoricalRecovery09({ directory, output, ...(args.has('prefix-day') ? { prefixDay: integerArgument(args, 'prefix-day', 0) } : {}),
      ...(args.has('slot') ? { slot: args.get('slot')! } : {}), minutes: integerArgument(args, 'minutes', 1440), recovery: args.get('recovery') !== 'false',
      ...(args.has('actors') ? { actorIds: args.get('actors')!.split(',') } : {}), signal: controller.signal });
    console.log(JSON.stringify({ status: result.status, stage: result.stage, completedMinutes: result.completedMinutes, output }));
    if (result.status !== 'PASSED') process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); }
}
