import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { getHeapStatistics } from 'node:v8';
import { MAX_ACTION_QUEUE, assertWorldIntegrity, isUrbanResident, jsonChunks, type WorldState } from '@blackwater/core';
import { createSimulation, type Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { actionQueueCensus, attachPhase12Observer } from '../audit/phase12-observer';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, conservedTotals, measuredPeak, memorySample, observeGc, quantile, sourceProvenance } from './phase05-common';

type Workload = 'phase11' | 'phase12';
interface Mode { workload: Workload; planningLimit?: number }
interface Parameters { population: number; seed: string; minutes: number; turnMinutes: number }
const args = argumentsMap();

function planningLimit(): number | undefined {
  if (!args.has('planning-limit')) return;
  const limit = integerArgument(args, 'planning-limit', 3);
  if (limit < 1 || limit > 4) throw Error('--planning-limit must be from 1 to 4.');
  return limit;
}

function parameters(population: number): Parameters {
  const minutes = integerArgument(args, 'minutes', 1440), turnMinutes = integerArgument(args, 'turn-minutes', 60);
  const seed = args.get('seed') ?? 'phase06-endurance-v1';
  if (!seed || population < 1 || minutes < 1 || turnMinutes < 1) throw Error('Seed, population, duration and turn duration must all be positive.');
  return { population, seed, minutes, turnMinutes };
}

function hashJson(value: unknown) {
  const hash = createHash('sha256');
  for (const chunk of jsonChunks(value)) hash.update(chunk);
  return hash.digest('hex');
}

function initialControls(sim: Simulation) {
  const { time, citizens, accounts, buildings, life, regions } = sim.world;
  const population = createHash('sha256');
  for (const actor of Object.values(citizens)) {
    const { actionQueue, foodPurchaseRetry, ...shared } = actor;
    void actionQueue; void foodPurchaseRetry;
    population.update(JSON.stringify(shared) + '\n');
  }
  return { time, population: Object.keys(citizens).length, totals: conservedTotals(sim.world),
    populationSha256: population.digest('hex'),
    economicSha256: hashJson({ accounts, buildings, inventories: life!.inventories, jobs: life!.jobs, markets: life!.markets }),
    environmentSha256: hashJson(regions), rngSha256: hashJson(sim.rng.snapshot()) };
}

function hunger(world: WorldState) {
  let count = 0, critical = 0, sum = 0;
  for (const actor of Object.values(world.citizens)) {
    if (!actor.alive || !isUrbanResident(world, actor.id)) continue;
    count++; sum += actor.needs.hunger;
    if (actor.needs.hunger >= 90) critical++;
  }
  return { residents: count, critical, mean: count ? sum / count : null };
}

async function run(mode: Mode, p: Parameters) {
  const { workload, planningLimit } = mode;
  const gc = observeGc(), memory = [memorySample()];
  const createAt = performance.now(), sim = createSimulation({ population: p.population, seed: p.seed, workload, actionPlanningLimit: planningLimit });
  const createMs = performance.now() - createAt;
  const observe = attachPhase12Observer(sim);
  try {
    assert.equal(!!sim.actions, workload === 'phase12', 'The candidate must actually enable Action Foundation.');
    assert.equal(sim.world.simulationConfig?.actionPlanningLimit, planningLimit);
    const initial = initialControls(sim), hourly = [], totals = initial.totals;
    const initialMobility = sim.world.mobility?.stats;
    const initialTrips = { tripsAccepted: initialMobility?.journeysStarted ?? 0, tripsCompleted: initialMobility?.journeysArrived ?? 0,
      tripsCancelled: initialMobility?.journeysCancelled ?? 0 };
    let totalAdvanceMs = 0, cpuUserUs = 0, cpuSystemUs = 0;
    let tripsStartedMovement = 0, criticalResidentObservations = 0, residentObservations = 0;
    for (let elapsed = 0; elapsed < p.minutes;) {
      const delta = Math.min(p.minutes - elapsed, p.turnMinutes), at = performance.now(), cpu = process.cpuUsage();
      const step = sim.advance(delta, { interruptible: false });
      const spent = process.cpuUsage(cpu), advanceMs = performance.now() - at;
      totalAdvanceMs += advanceMs; cpuUserUs += spent.user; cpuSystemUs += spent.system;
      assert.equal(step.to - step.from, delta);
      elapsed += delta;
      memory.push(memorySample());
      const needs = hunger(sim.world), observations = observe.interval();
      criticalResidentObservations += needs.critical;
      residentObservations += needs.residents;
      tripsStartedMovement += observations.movement.startedMovement;
      hourly.push({ elapsedMinutes: elapsed, at: sim.world.time, advanceMs, hunger: needs, ...observations });
      // Deliver Node's PerformanceObserver events without charging the yield to the turn.
      await setImmediate();
    }
    const validateAt = performance.now();
    assertWorldIntegrity(sim.world);
    assertConserved(sim.world, totals);
    assert.deepEqual(sim.bus.errors, []);
    const validationMs = performance.now() - validateAt;
    const digest = createHash('sha256'), serializeAt = performance.now();
    const saved = await sim.exportSave({ write(chunk) { digest.update(chunk); } });
    const serialization = { ms: performance.now() - serializeAt, bytes: saved.bytes, sha256: digest.digest('hex') };
    await setImmediate(); memory.push(memorySample());
    const metrics = sim.actions?.metrics() ?? null, queues = actionQueueCensus(sim.world, true), mobility = sim.world.mobility?.stats;
    const trips = { tripsStartedMovement, tripsAccepted: (mobility?.journeysStarted ?? 0) - initialTrips.tripsAccepted,
      tripsCompleted: (mobility?.journeysArrived ?? 0) - initialTrips.tripsCompleted,
      tripsCancelled: (mobility?.journeysCancelled ?? 0) - initialTrips.tripsCancelled };
    assert(queues.lengths.max <= MAX_ACTION_QUEUE, 'Citizen queue exceeded the runtime limit.');
    const criticalHunger = { criticalResidentObservations, residentObservations,
      fraction: residentObservations ? criticalResidentObservations / residentObservations : null };
    const turnTimes = hourly.map(row => row.advanceMs).sort((a, b) => a - b);
    return { status: 'PASSED', workload, planningLimit: planningLimit ?? null, parameters: p, initial, final: { at: sim.world.time, hunger: hunger(sim.world), criticalHunger, trips,
      recovery: sim.recovery.metrics(), intentions: metrics, queues, food: sim.foodMetrics(), reservations: sim.foodReserves() },
      time: { createMs, validationMs, advanceMs: totalAdvanceMs, advanceCpuUserUs: cpuUserUs, advanceCpuSystemUs: cpuSystemUs,
        turnCount: turnTimes.length, medianTurnMs: quantile(turnTimes, .5), p95TurnMs: quantile(turnTimes, .95), maxTurnMs: turnTimes.at(-1) },
      scheduler: { ...sim.scheduler.metrics, pending: sim.scheduler.pendingCount },
      persistence: serialization, memory: { ...measuredPeak(memory), gc: gc.summary() }, observations: hourly };
  } finally { observe.dispose(); sim.dispose(); gc.stop(); }
}

const worker = args.get('worker');
if (worker !== undefined) {
  if (worker !== 'phase11' && worker !== 'phase12') throw Error('Invalid worker workload.');
  const result = await run({ workload: worker, planningLimit: planningLimit() }, parameters(integerArgument(args, 'population', 10)));
  console.log(JSON.stringify(result));
} else {
  const populations = (args.get('populations') ?? args.get('population') ?? '10').split(',').map(Number);
  if (!populations.length || populations.some(value => !Number.isSafeInteger(value) || value < 1) || new Set(populations).size !== populations.length) {
    throw Error('--populations must contain distinct positive integers separated by commas.');
  }
  const workload = args.get('workload');
  if (workload !== undefined && workload !== 'phase11' && workload !== 'phase12') throw Error('--workload must be phase11 or phase12.');
  const limit = planningLimit(), comparePlanning = args.get('compare-planning');
  if (comparePlanning !== undefined && comparePlanning !== 'true' && comparePlanning !== 'false') throw Error('--compare-planning must be true or false.');
  if ((limit !== undefined || comparePlanning === 'true') && workload === 'phase11') throw Error('Planning modes require Phase12.');
  if (comparePlanning === 'true' && limit === 1) throw Error('The compared planning limit must exceed one.');
  const modes: readonly Mode[] = comparePlanning === 'true' ? [{ workload: 'phase12', planningLimit: 1 }, { workload: 'phase12', planningLimit: limit ?? 3 }]
    : workload ? [{ workload, planningLimit: limit }] : [{ workload: 'phase11' }, { workload: 'phase12', planningLimit: limit }];
  const output = args.get('output');
  const destination = output ? await mutableReportOutput(output) : undefined;
  const rows = [], source = await sourceProvenance();
  const disk = await statfs(process.cwd());
  const driverSha256 = createHash('sha256')
    .update(await readFile(new URL(import.meta.url)))
    .update(await readFile(new URL('../audit/phase12-observer.ts', import.meta.url)))
    .update(await readFile(new URL('../audit/phase11-observer.ts', import.meta.url)))
    .digest('hex');
  const cgroupMemory = await readFile('/sys/fs/cgroup/memory.max', 'utf8').then(value => {
    const limit = Number(value.trim());
    return Number.isSafeInteger(limit) && limit > 0 ? limit : null;
  }).catch(() => null);
  for (const population of populations) {
    const p = parameters(population), matched: Awaited<ReturnType<typeof run>>[] = [];
    for (const mode of modes) {
      // Each measured variant owns its process and memory high-water mark.
      const child = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--worker', mode.workload,
        '--population', String(population), '--seed', p.seed, '--minutes', String(p.minutes), '--turn-minutes', String(p.turnMinutes),
        ...(mode.planningLimit === undefined ? [] : ['--planning-limit', String(mode.planningLimit)])],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      if (child.error) throw child.error;
      if (child.status !== 0) throw Error(`${mode.workload}/${population} failed (${child.status ?? child.signal}): ${child.stderr.trim()}`);
      const row = JSON.parse(child.stdout) as Awaited<ReturnType<typeof run>>;
      assert.equal(row.status, 'PASSED');
      matched.push(row);
    }
    if (matched.length === 2) assert.deepEqual(matched[0]!.initial, matched[1]!.initial, 'Initial population, economic state, weather or RNG changed.');
    rows.push({ population, matchedInitialControls: matched.length === 2 ? true : null, runs: matched });
  }
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Runtime source changed during the benchmark.');
  const report = { format: 'blackwater-phase12-pilot', version: 1, recordedAt: new Date().toISOString(), source, driverSha256,
    environment: { node: process.version, platform: platform(), processors: availableParallelism(), cpu: cpus()[0]?.model,
      ramBytes: totalmem(), cgroupMemoryBytes: cgroupMemory, heapLimitBytes: getHeapStatistics().heap_size_limit, diskFreeBytesAtStart: disk.bavail * disk.bsize },
    methodology: { processes: 'sequential and independent by population/workload', measurement: 'advance CPU includes in-turn Event Bus observers and excludes sampling outside the turn, checkpoints and export',
      mobility: 'accepted legs, completed legs and first positive movement are distinct', timeSeries: 'endpoints sampled after each configured logical advance',
      gc: 'Node PerformanceObserver events delivered between turns and after export',
      timings: 'single execution per load unless run independently again', persistence: 'full portable bytes/hash, no large save kept by this pilot' }, rows };
  const json = JSON.stringify(report, null, 2) + '\n';
  if (destination) {
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, json, { flag: 'wx' });
    console.log(JSON.stringify({ status: 'PASSED', cases: rows.length, destination }));
  } else process.stdout.write(json);
}
