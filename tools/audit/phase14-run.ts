import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, statfs, type FileHandle } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { actionTerminal, MAX_ACTION_QUEUE } from '@blackwater/core';
import { type Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import {
  inspectEndurance07, runEndurance07, type EnduranceActionSequence, type EnduranceDiagnostics, type EnduranceOptions,
} from '../benchmark/phase07-endurance';
import { memorySample, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { Phase08Observer, type Phase08ObserverState } from './phase08-observer';
import { attachPhase14FoodTravel } from './phase14-food-travel';
import { attachPhase14Arp } from './phase14-arp';
import { samplePhase142Regions, tagPhase142Event } from './phase142-report-observation';

type Workload = 'phase12' | 'phase13';
type Trace = (channel: string, row: object) => void;
const hourMinutes = 60;
const dayMinutes = 1440;
const minimumOfficialBytes = 2 * 1024 ** 3;
const checkpointReserveBytes = 384 * 1024 ** 2;
const maxBufferedBytes = 128 * 1024 ** 2;
const drivers = [
  'tools/audit/phase14-run.ts', 'tools/audit/phase14-food-travel.ts', 'tools/audit/phase14-arp.ts',
  'tools/audit/phase08-observer.ts', 'tools/benchmark/phase07-endurance.ts',
  'tools/benchmark/phase05-common.ts', 'tools/storage/node.ts', 'tools/report/mutable-output.ts',
];
const compactDrivers = ['tools/storage/gzip-checkpoint.ts', 'tools/audit/phase142-report-observation.ts'];

interface DiagnosticConfig {
  version: 1;
  workload: Workload;
  observe: boolean;
  sampleSize: number;
  recovery: true;
  cts: false;
  actionPlanningLimit: 3;
  maxBufferedBytes: number;
  encoding?: 'gzip-v1';
  actionSequence?: EnduranceActionSequence;
  clearCacheAt?: number;
  instrumentation: Record<string, string>;
  node: string;
  nodeOptions: string;
}
interface Options extends Pick<EnduranceOptions, 'seed' | 'population' | 'durationMinutes' | 'blockMinutes'
  | 'maxBlocks' | 'budgetMs' | 'signal' | 'interruptionEvidence' | 'actionSequence'> {
  directory: string;
  resume?: boolean;
  workload?: Workload;
  sampleSize?: number;
  observe?: boolean;
  compact?: boolean;
  clearCacheAt?: number;
}
async function json<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

async function syncedJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  const handle = await open(temporary, 'wx');
  try {
    try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, path);
    const parent = await open(dirname(path), 'r');
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await rm(temporary, { force: true }); }
}

async function fingerprint(compact: boolean) {
  return Object.fromEntries(await Promise.all((compact ? [...drivers, ...compactDrivers] : drivers).map(async path => (
    [path, createHash('sha256').update(await readFile(path)).digest('hex')]
  ))));
}

async function availableBytes(path: string): Promise<number> {
  const info = await statfs(path);
  return info.bavail * info.bsize;
}

export function normalizedInitialHash(sim: Simulation): string {
  const snap = sim.snapshot();
  const config: Partial<NonNullable<typeof snap.world.simulationConfig>> = snap.world.simulationConfig!;
  delete config.workload;
  delete config.actionPlanningLimit;
  return createHash('sha256').update(JSON.stringify(snap)).digest('hex');
}

function activeSequences(sim: Simulation) {
  const sample = [];
  for (const actorId of Object.keys(sim.world.citizens).sort()) {
    if (sample.length >= 8) break;
    const queue = sim.world.citizens[actorId]?.actionQueue;
    const active = queue?.intents.find(intent => intent.state === 'active');
    if (!active) continue;
    const plan = sim.actionSequence?.inspect(actorId);
    const admitted = queue!.intents.filter(intent => intent.state === 'planned' || intent.state === 'suspended');
    const pending = plan?.steps.filter(step => step.conditional && !admitted.some(intent =>
      intent.type === step.request.type && intent.targetId === step.request.targetId && intent.purpose === step.request.purpose));
    if (admitted.length || pending?.length) sample.push({ actorId,
      active: { id: active.id, type: active.type, state: active.state, startedAt: active.startedAt, endsAt: active.endsAt },
      admitted: admitted.map(intent => ({ id: intent.id, type: intent.type, state: intent.state, parentIntentId: intent.parentIntentId })),
      pending: pending?.map(step => ({ id: step.id, kind: step.kind, preparedAt: step.preparedAt, dependencies: step.dependencies })) ?? [],
    });
  }
  return sample;
}

export async function runPhase14(options: Options) {
  const configPath = await mutableReportOutput(join(resolve(options.directory), 'diagnostics-config.json'));
  const directory = dirname(configPath);
  await mkdir(directory, { recursive: true });
  const previous = await json<DiagnosticConfig>(configPath);
  if (options.resume && !previous) throw Error('Missing diagnostic configuration for resume');
  if (!options.resume && previous) throw Error('Use --resume for this destination or choose a fresh directory');
  const compact = options.compact ?? previous?.encoding === 'gzip-v1';
  const actionSequence = options.actionSequence ?? previous?.actionSequence;
  const clearCacheAt = options.clearCacheAt ?? previous?.clearCacheAt;
  const config: DiagnosticConfig = {
    version: 1, workload: options.workload ?? previous?.workload ?? 'phase13',
    observe: options.observe ?? previous?.observe ?? true, sampleSize: options.sampleSize ?? previous?.sampleSize ?? 40,
    recovery: true, cts: false, actionPlanningLimit: 3, maxBufferedBytes,
    ...(compact ? { encoding: 'gzip-v1' } : {}),
    ...(actionSequence !== undefined ? { actionSequence } : {}),
    ...(clearCacheAt !== undefined ? { clearCacheAt } : {}),
    instrumentation: await fingerprint(compact), node: process.version, nodeOptions: process.env.NODE_OPTIONS ?? '',
  };
  assert(config.sampleSize >= 1 && config.sampleSize <= 100, 'Sample size must be 1–100');
  assert(clearCacheAt === undefined || actionSequence?.cacheMode === 'enabled' && config.observe,
    'A recorded clear requires observed, enabled action caches');
  assert(actionSequence === undefined || config.workload === 'phase13', 'Experimental action sequences require phase13');
  if (previous) assert.deepEqual(previous, config, 'Instrumentation or audit settings changed; choose a new run');
  const population = options.population ?? (previous ? undefined : 3000);
  const durationMinutes = options.durationMinutes ?? (previous ? undefined : 5 * dayMinutes);
  const blockMinutes = options.blockMinutes ?? (previous ? undefined : dayMinutes);
  for (const [field, value] of Object.entries({ durationMinutes, blockMinutes })) {
    if (value !== undefined) assert(Number.isSafeInteger(value) && value >= hourMinutes && value % hourMinutes === 0, `${field} must be a positive multiple of 60`);
  }
  const freeBytesAtStart = await availableBytes(directory);
  const minimum = !compact && population !== undefined && population >= 3000 ? minimumOfficialBytes : checkpointReserveBytes;
  assert(freeBytesAtStart >= minimum, `Persistent destination has ${freeBytesAtStart} free bytes; needs ${minimum}`);

  if (!previous) {
    const handle = await open(configPath, 'wx');
    try { await handle.writeFile(JSON.stringify(config) + '\n'); await handle.sync(); }
    finally { await handle.close(); }
  }
  const auditDir = join(directory, 'diagnostics');
  const header = await sourceProvenance();
  let sim: Simulation | undefined, observer: Phase08Observer | undefined;
  let foodTravel: ReturnType<typeof attachPhase14FoodTravel> | undefined, arp: ReturnType<typeof attachPhase14Arp> | undefined;
  let hourFile: FileHandle | undefined, traceFile: FileHandle | undefined, attemptDir = '', attemptId = '', startTime = 0;
  let eventSequence = 0, bytesBuffered = 0, observationFailure: unknown;
  let previousCommitId: string | null = null;
  let rows: string[] = [];
  let previousPlanning: Record<string, number> = {};
  let previousRetentions = 0;
  let sequenceDiagnostics: Simulation['actionSequence'];
  let detachRetention: (() => void) | undefined;
  const writeRows = async (file: FileHandle, text: string) => {
    await file.writeFile(compact ? gzipSync(text, { level: 1 }) : text);
  };
  const emit: Trace = (channel, row) => {
    if (observationFailure) return;
    try {
      const region = compact ? tagPhase142Event(sim!, channel, row) : undefined;
      const encoded = JSON.stringify({ channel, observedAt: sim!.world.time, eventSequence: ++eventSequence, ...row, ...region }) + '\n';
      bytesBuffered += Buffer.byteLength(encoded);
      if (bytesBuffered > maxBufferedBytes) throw Error('Hourly observation buffer exceeded its configured bound');
      rows.push(encoded);
    } catch (error) { observationFailure = error; }
  };
  const flush = async () => {
    if (observationFailure) throw observationFailure;
    if (rows.length) await writeRows(traceFile!, rows.join(''));
    rows = [];
    bytesBuffered = 0;
  };
  const hourly = async (simulation: Simulation, turn?: Parameters<NonNullable<EnduranceDiagnostics['turn']>>[1]) => {
    const beforeClear = clearCacheAt === simulation.world.time && sequenceDiagnostics && simulation.actionPlans
      ? { sequenceBytes: sequenceDiagnostics.cacheBytes, work: simulation.actionPlans.metrics() } : undefined;
    if (beforeClear) {
      sequenceDiagnostics!.clearCache();
      simulation.actionPlans!.clearCache();
      assert.equal(sequenceDiagnostics!.cacheBytes, 0, 'Sequence cache retained bytes after explicit clear');
      assert.equal(simulation.actionPlans!.cacheBytes, 0, 'Legacy work cache retained bytes after explicit clear');
    }
    if (!observer) return;
    const observed = observer.sampleHour();
    const travelAndFood = foodTravel!.interval();
    assert.equal(travelAndFood.observerFaults.length, 0, JSON.stringify(travelAndFood.observerFaults));
    const recovery = arp!.interval();
    const snapshot = sequenceDiagnostics?.metrics();
    const planning = snapshot && Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== 'cacheBytes' && key !== 'residentPlans'));
    const changes = planning && Object.fromEntries(Object.entries(planning).map(([key, value]) => [key, value - (previousPlanning[key] ?? 0)]));
    if (planning) previousPlanning = planning;
    const retention = sequenceDiagnostics && simulation.actions?.retentionMetrics();
    const retentionDelta = retention && retention.admissions - previousRetentions;
    if (retention) previousRetentions = retention.admissions;
    await flush();
    await writeRows(hourFile!, JSON.stringify({
      ...observed, attemptId, elapsed: simulation.world.time - startTime, travelAndFood, recovery, turn: turn ?? null, memory: memorySample(),
      ...(compact ? { phase142: samplePhase142Regions(simulation) } : {}),
      ...(planning ? { phase143: {
        planningDelta: changes, sequenceCacheBytes: sequenceDiagnostics!.cacheBytes, residentPlans: snapshot?.residentPlans,
        work: simulation.actionPlans?.metrics(),
        ...(retention && retentionDelta ? { retention: { count: retentionDelta, examples: retention.examples } } : {}),
        ...(retention ? { retentionDetector: 'accepted-admission' } : {}),
        ...(beforeClear ? { cleared: { at: simulation.world.time, before: beforeClear,
          after: { sequenceBytes: sequenceDiagnostics!.cacheBytes, work: simulation.actionPlans!.metrics() } } } : {}),
      } } : {}),
    }) + '\n');
  };
  const diagnostics: EnduranceDiagnostics = {
    async start(simulation, context) {
      sim = simulation;
      assert.equal(sim.world.simulationConfig?.workload, config.workload);
      const depth = sim.actionPlanDepth ?? sim.world.simulationConfig?.actionPlanningLimit ?? 3;
      assert.equal(depth, config.actionPlanningLimit);
      assert.equal(sim.recovery.enabled, config.recovery);
      assert.equal(sim.causal, undefined);
      sequenceDiagnostics = actionSequence ? sim.actionSequence : undefined;
      if (actionSequence) assert.deepEqual(sequenceDiagnostics?.options, actionSequence, 'Requested action sequence did not initialize as configured');
      attemptId = context.attemptId;
      startTime = context.previous?.startTime ?? sim.world.time;
      assert(clearCacheAt === undefined || clearCacheAt > startTime && clearCacheAt < startTime + context.config.durationMinutes
        && (clearCacheAt - startTime) % hourMinutes === 0, 'Cache clear minute must be on the observed grid inside the run');
      attemptDir = join(auditDir, attemptId);
      await mkdir(attemptDir, { recursive: true });
      const last = context.previous?.boundary;
      previousCommitId = last?.commitId ?? null;
      const saved = last ? await json<{ sha256: string; state?: Phase08ObserverState; rowsThrough: number }>(
        join(auditDir, `observer-${last.commitId}.json`)) : undefined;
      if (last) {
        assert(saved && saved.sha256 === last.portableSha256 && saved.rowsThrough === last.time, 'Missing or mismatched observer boundary');
        if (config.observe) assert(saved.state, 'Confirmed checkpoint is missing its diagnostic state');
      }
      if (config.observe) {
        observer = new Phase08Observer(sim, { sampleSize: config.sampleSize, state: saved?.state });
        const actors = new Set(observer.snapshot().sampleIds);
        foodTravel = attachPhase14FoodTravel(sim, emit, actors);
        arp = attachPhase14Arp(sim, emit, actors);
        const suffix = compact ? '.jsonl.gz' : '.jsonl';
        hourFile = await open(join(attemptDir, `hourly${suffix}`), 'wx');
        traceFile = await open(join(attemptDir, `events${suffix}`), 'wx');
        if (actionSequence) {
          detachRetention = sim.bus.on('world.changed', event => {
            if (!event.commands.includes('action.queue')) return;
            for (const actorId of event.actorIds ?? []) {
              const queue = sim!.world.citizens[actorId]?.actionQueue;
              if (!queue || queue.intents.length <= MAX_ACTION_QUEUE) continue;
              const owned = new Set(Object.values(sim!.world.autonomy?.actors[actorId]?.goals ?? {})
                .filter(goal => goal.status === 'active' || goal.status === 'suspended')
                .map(goal => goal.plan[goal.step]?.referenceId));
              const referenced = queue.intents.filter(intent => owned.has(intent.id) && actionTerminal(intent));
              emit('queue-retention-pressure', { actorId, queueLength: queue.intents.length, nextSequence: queue.nextSequence,
                referencedTerminalIds: referenced.map(intent => intent.id) });
            }
          });
        }
      }
      await syncedJson(join(attemptDir, 'started.json'), {
        command: process.argv, attemptId, at: new Date().toISOString(), runtime: header, config,
        endurance: context.config, initialTime: startTime, resumedBoundary: last ?? null,
        normalizedInitialSha256: last ? null : normalizedInitialHash(sim),
        detailedActors: observer?.snapshot().sampleIds ?? [], freeBytesAtStart, node: process.version,
      });
      if (!last) await hourly(sim);
    },
    async turn(simulation, detail) {
      assert.equal((simulation.world.time - startTime) % hourMinutes, 0, 'Hour grid changed');
      await hourly(simulation, detail);
    },
    async boundary(simulation, boundary) {
      assert.equal(simulation.world.time, boundary.time);
      assert.deepEqual(await fingerprint(compact), config.instrumentation, 'Diagnostic source changed before boundary confirmation');
      await flush();
      await hourFile?.sync();
      await traceFile?.sync();
      const free = await availableBytes(directory);
      await syncedJson(join(auditDir, `observer-${boundary.commitId}.json`), {
        sha256: boundary.portableSha256, rowsThrough: boundary.time,
        attemptId, boundary, previousCommitId, state: observer?.snapshot(),
        hourlyBytes: (await hourFile?.stat())?.size ?? 0,
        eventBytes: (await traceFile?.stat())?.size ?? 0,
        ...(actionSequence && actionSequence.behavioralDepth > 1 ? { activeSequences: activeSequences(simulation) } : {}),
        freeBytes: free,
      });
      previousCommitId = boundary.commitId;
      if (free < checkpointReserveBytes) throw Error(`Below checkpoint reserve at logical minute ${boundary.time}; previous boundary remains confirmed`);
    },
    async close() {
      try {
        arp?.dispose();
        foodTravel?.dispose();
        observer?.dispose();
        detachRetention?.();
      } finally {
        await Promise.all([hourFile?.close(), traceFile?.close()]);
      }
    },
  };
  return runEndurance07({
    directory, resume: options.resume, workload: config.workload, diagnostics, alignBlocksToStart: true,
    seed: options.seed, population, durationMinutes, blockMinutes, turnMinutes: hourMinutes,
    recovery: config.recovery, checkpointEncoding: config.encoding, maxBlocks: options.maxBlocks, budgetMs: options.budgetMs,
    actionSequence: config.actionSequence,
    signal: options.signal, interruptionEvidence: options.interruptionEvidence,
    onProgress: manifest => console.log(JSON.stringify({
      status: 'CONFIRMED', at: manifest.boundary.time, completedDays: manifest.completedDays,
      sha256: manifest.boundary.portableSha256, bytes: manifest.boundary.portableBytes,
    })),
  });
}

async function cli() {
  const args = argumentsMap();
  const directory = args.get('directory');
  if (!directory) throw Error('Use --directory PATH [--workload phase12|phase13] [--population N --days N] [--resume] [--observe true|false] [--compact true|false]');
  if (args.get('inspect') === 'true') { console.log(JSON.stringify(await inspectEndurance07(resolve(directory)))); return; }
  const workload = args.get('workload');
  assert(workload === undefined || workload === 'phase12' || workload === 'phase13', 'Unsupported Phase 14 workload');
  const number = (key: string) => args.has(key) ? integerArgument(args, key, 0) : undefined;
  const toggle = (key: string) => {
    const value = args.get(key);
    assert(value === undefined || value === 'true' || value === 'false', `--${key} must be true or false`);
    return value === undefined ? undefined : value === 'true';
  };
  const days = number('days'), minutes = number('minutes');
  assert(days === undefined || minutes === undefined, 'Choose --days or --minutes');
  const behavioralDepth = number('behavioral-depth'), computationalDepth = number('computational-depth'), cacheMode = args.get('sequence-cache');
  let actionSequence: EnduranceActionSequence | undefined;
  if (behavioralDepth !== undefined || computationalDepth !== undefined || cacheMode !== undefined) {
    assert(behavioralDepth === 1 || behavioralDepth === 3 || behavioralDepth === 5, 'Choose --behavioral-depth 1|3|5');
    assert(computationalDepth === 1 || computationalDepth === 3 || computationalDepth === 5, 'Choose --computational-depth 1|3|5');
    assert(cacheMode === 'enabled' || cacheMode === 'disabled', 'Choose --sequence-cache enabled|disabled');
    actionSequence = { behavioralDepth, computationalDepth, cacheMode };
  }
  const controller = new AbortController();
  let interruption: { signal: string; receivedAt: string } | undefined;
  const stop = (signal: string) => {
    interruption = { signal, receivedAt: new Date().toISOString() };
    controller.abort(Error(signal));
  };
  const sigint = () => stop('SIGINT'), sigterm = () => stop('SIGTERM');
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  try {
    const result = await runPhase14({
      directory, workload, seed: args.get('seed'), population: number('population'),
      durationMinutes: days === undefined ? minutes : days * dayMinutes, blockMinutes: number('block-minutes'),
      observe: toggle('observe'), resume: toggle('resume'), sampleSize: number('sample-size'), compact: toggle('compact'),
      maxBlocks: number('max-blocks'), budgetMs: number('budget-ms'),
      actionSequence, clearCacheAt: number('clear-cache-at'),
      signal: controller.signal, interruptionEvidence: () => interruption,
    });
    console.log(JSON.stringify(result));
    if (result.status.startsWith('FAILED_')) process.exitCode = 1;
  } finally {
    process.off('SIGINT', sigint);
    process.off('SIGTERM', sigterm);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await cli();
