import { strict as assert } from 'node:assert';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus } from 'node:os';
import { dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import { assertWorldIntegrity, isUrbanResident } from '@blackwater/core';
import { ActionPlanCache, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, conservedTotals, sourceProvenance } from './phase05-common';

const args = argumentsMap();
const defaultSeeds = 'phase06-endurance-v1,phase13-coast,phase13-forest,phase13-wetland,phase13-island';
type Mode = 'warm' | 'reset' | 'disabled';

function isMode(value: string): value is Mode {
  return value === 'warm' || value === 'reset' || value === 'disabled';
}

function parameters() {
  const population = integerArgument(args, 'population', 300);
  const minutes = integerArgument(args, 'minutes', 4320), turnMinutes = integerArgument(args, 'turn-minutes', 60);
  const resetAfterMinutes = integerArgument(args, 'reset-after-minutes', Math.min(120, minutes - turnMinutes));
  const planningLimit = integerArgument(args, 'planning-limit', 3);
  if (population < 1 || turnMinutes < 1 || resetAfterMinutes < 1 || resetAfterMinutes >= minutes || resetAfterMinutes % turnMinutes
    || planningLimit < 1 || planningLimit > 5) throw Error('Invalid reset benchmark parameters');
  return { population, minutes, turnMinutes, resetAfterMinutes, planningLimit };
}

async function portable(simulation: Simulation) {
  const digest = createHash('sha256');
  const { bytes } = await simulation.exportSave({ write(chunk) { digest.update(chunk); } });
  return { bytes, sha256: digest.digest('hex') };
}

function currentHunger(simulation: Simulation) {
  let residents = 0, critical = 0;
  for (const citizen of Object.values(simulation.world.citizens)) {
    if (!citizen.alive || !isUrbanResident(simulation.world, citizen.id)) continue;
    residents++;
    if (citizen.needs.hunger >= 90) critical++;
  }
  return { residents, critical };
}

function percentile(values: readonly number[], p: number): number {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] ?? 0;
}

async function simulate(options: ReturnType<typeof parameters>, seed: string, mode: Mode) {
  const { population, minutes, turnMinutes, resetAfterMinutes, planningLimit } = options;
  const sim = Simulation.create({ workload: 'phase13', population, seed, actionPlanningLimit: planningLimit,
    ...(mode === 'disabled' ? { actionPlanCache: new ActionPlanCache({ maxBytes: 0 }) } : {}) });
  const cache = sim.actionPlans;
  assert(cache, 'Phase13 action plan cache is missing');
  try {
    const totals = conservedTotals(sim.world), initial = await portable(sim);
    const turns = [], startAt = sim.world.time;
    let boundary: { at: number; before: ReturnType<typeof cache.metrics>; after: ReturnType<typeof cache.metrics>;
      save: Awaited<ReturnType<typeof portable>>; elapsedMs: number; cpuUs: number } | undefined;
    for (let elapsed = 0; elapsed < minutes;) {
      if (elapsed === resetAfterMinutes) {
        const save = await portable(sim), before = cache.metrics();
        if (mode === 'disabled') assert.equal(before.entries, 0);
        else assert(before.entries > 0, 'Reset must occur after building at least one actionable plan');
        const startedAt = performance.now(), cpuAt = process.cpuUsage();
        if (mode === 'reset') assert(await cache.reset());
        const spent = process.cpuUsage(cpuAt), elapsedMs = performance.now() - startedAt;
        const after = cache.metrics();
        if (mode === 'reset') assert.equal(after.entries, 0);
        assert.deepEqual(await portable(sim), save, 'Cache maintenance changed the canonical state');
        boundary = { at: sim.world.time, before, after, save, elapsedMs, cpuUs: spent.user + spent.system };
      }
      const before = sim.population.actionPlanningMetrics(), cp = process.cpuUsage(), time = performance.now();
      const delta = Math.min(turnMinutes, minutes - elapsed);
      const step = sim.advance(delta, { interruptible: false });
      assert.equal(step.to - step.from, delta);
      const cpu = process.cpuUsage(cp), wallMs = performance.now() - time;
      elapsed += delta;
      const after = sim.population.actionPlanningMetrics();
      turns.push({ elapsedMinutes: elapsed, wallMs, cpuUs: cpu.user + cpu.system, ...currentHunger(sim),
        queueRebuilds: after.queueRebuilds - before.queueRebuilds, queueReuses: after.queueReuses - before.queueReuses,
        rebuildMs: after.rebuildMs - before.rebuildMs, heapUsed: process.memoryUsage().heapUsed });
      await setImmediate();
    }
    assert(boundary, 'The run never reached the reset boundary');
    assertWorldIntegrity(sim.world);
    assertConserved(sim.world, totals);
    assert.deepEqual(sim.bus.errors, []);
    const firstTurn = turns.find(turn => turn.elapsedMinutes > resetAfterMinutes)!;
    const wallTimes = turns.map(turn => turn.wallMs);
    const final = await portable(sim);
    return {
      status: 'PASSED' as const, workload: 'phase13', seed, mode, parameters: options, initial, resetBoundary: boundary,
      storage: 'RAM cache with no backing store in the scale probe',
      final: { ...final, at: startAt + minutes, cache: cache.metrics(), planning: sim.population.actionPlanningMetrics(),
        physicalStarts: sim.actions?.metrics().tripsStartedMovement ?? null, arpFailures: sim.recovery.metrics().failures,
        criticalObservations: turns.reduce((sum, turn) => sum + turn.critical, 0),
        residentObservations: turns.reduce((sum, turn) => sum + turn.residents, 0) },
      timing: { advanceCpuUs: turns.reduce((sum, turn) => sum + turn.cpuUs, 0), advanceWallMs: wallTimes.reduce((a, b) => a + b, 0),
        p50TurnMs: percentile(wallTimes, .5), p95TurnMs: percentile(wallTimes, .95), maxTurnMs: Math.max(...wallTimes),
        firstTurnAfterBoundary: firstTurn,
        rebuildsPerLogicalHourAfterBoundary: turns.filter(turn => turn.elapsedMinutes > resetAfterMinutes)
          .reduce((sum, turn) => sum + turn.queueRebuilds, 0) / ((minutes - resetAfterMinutes) / 60) },
      memory: { processMaxRss: process.resourceUsage().maxRSS * 1024, observedPeakHeap: Math.max(...turns.map(turn => turn.heapUsed)) }, turns,
    };
  } finally { sim.dispose(); }
}

const worker = args.get('worker');
const options = parameters();
if (worker !== undefined) {
  if (!isMode(worker) || !args.has('seed')) throw Error('Invalid benchmark worker arguments');
  process.stdout.write(JSON.stringify(await simulate(options, args.get('seed')!, worker)));
} else {
  const seeds = (args.get('seeds') ?? args.get('seed') ?? defaultSeeds).split(',');
  if (seeds.some(seed => !seed.trim() || seed.length > 256) || new Set(seeds).size !== seeds.length) throw Error('--seeds must be distinct, nonempty values');
  const compare = args.get('compare') ?? 'false';
  if (compare !== 'true' && compare !== 'false') throw Error('--compare must be true or false');
  const selectedMode = args.get('mode') ?? 'reset';
  if (!isMode(selectedMode) || selectedMode === 'warm' && compare === 'true') throw Error('Invalid --mode or repeated warm mode');
  const branches: readonly Mode[] = compare === 'true' ? ['warm', selectedMode] : [selectedMode];
  const output = args.get('output'), destination = output ? await mutableReportOutput(output) : undefined;
  const source = await sourceProvenance(), driver = fileURLToPath(import.meta.url);
  const driverSha256 = createHash('sha256').update(await readFile(driver)).digest('hex');
  const workspace = await statfs(process.cwd());
  const casePath = destination ? `${destination}.cases.jsonl` : undefined;
  if (casePath) {
    await mkdir(dirname(casePath), { recursive: true });
    await writeFile(casePath, JSON.stringify({ source, driverSha256, options, seeds, branches }) + '\n', { flag: 'wx' });
  }
  const rows = [];
  for (const seed of seeds) {
    const runs: Awaited<ReturnType<typeof simulate>>[] = [];
    for (const mode of branches) {
      const result: SpawnSyncReturns<string> = spawnSync(process.execPath, ['--import', 'tsx', driver, '--worker', mode, '--seed', seed,
        '--population', String(options.population), '--minutes', String(options.minutes), '--turn-minutes', String(options.turnMinutes),
        '--reset-after-minutes', String(options.resetAfterMinutes), '--planning-limit', String(options.planningLimit)],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error(`${mode}/${seed} failed (${result.status ?? result.signal}): ${result.stderr.trim()}`);
      runs.push(JSON.parse(result.stdout) as Awaited<ReturnType<typeof simulate>>);
    }
    if (runs.length === 2) {
      assert.deepEqual(runs[0]!.initial, runs[1]!.initial, `Initial canonical controls differ for ${seed}`);
      assert.deepEqual(runs[0]!.resetBoundary.save, runs[1]!.resetBoundary.save, `Pre-reset boundary differs for ${seed}`);
      assert.equal(runs[0]!.final.sha256, runs[1]!.final.sha256, `Canonical state differs after reset for ${seed}`);
    }
    const row = { seed, matchedWarmReference: runs.length === 2, runs };
    rows.push(row);
    if (casePath) await appendFile(casePath, JSON.stringify(row) + '\n');
  }
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Runtime changed during benchmark');
  const report = { format: 'blackwater-phase13-cache-reset', version: 1, source, driverSha256, recordedAt: new Date().toISOString(),
    environment: { node: process.version, cpu: cpus()[0]?.model, processors: availableParallelism(), heapLimitBytes: getHeapStatistics().heap_size_limit,
      diskFreeBytesAtStart: workspace.bavail * workspace.bsize }, parameters: options, rows };
  const json = JSON.stringify(report, null, 2) + '\n';
  if (destination) {
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, json, { flag: 'wx' });
    console.log(JSON.stringify({ status: 'PASSED', cases: rows.length, destination }));
  } else process.stdout.write(json);
}
