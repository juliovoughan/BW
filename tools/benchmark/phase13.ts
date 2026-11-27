import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { assertWorldIntegrity } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { attributeSave13 } from '../audit/phase13-attribution';
import { actionQueueCensus, attachPhase12Observer } from '../audit/phase12-observer';
import { assertConserved, conservedTotals, measuredPeak, memorySample, observeGc, quantile, residentIds, sourceProvenance } from './phase05-common';

const SEEDS = ['phase06-endurance-v1', 'phase13-coast', 'phase13-forest', 'phase13-wetland', 'phase13-island'];
const variants = ['phase12', 'depth1', 'depth3', 'depth5'] as const;
type Variant = typeof variants[number];
const POPULATION = 300, DAYS = 3, TURN_MINUTES = 60;
const currentFile = fileURLToPath(import.meta.url);

async function run(seed: string, variant: Variant) {
  const depth = variant === 'phase12' ? 3 : Number(variant.slice(5));
  const sim = Simulation.create({ seed, population: POPULATION, workload: variant === 'phase12' ? 'phase12' : 'phase13', actionPlanningLimit: depth });
  const observe = attachPhase12Observer(sim);
  const clock = () => {
    const cpu = process.cpuUsage();
    return (cpu.user + cpu.system) / 1000;
  };
  const arp = sim.recovery.observeDiagnostics(clock);
  const gc = observeGc();
  const initial = conservedTotals(sim.world);
  const memory = [memorySample()], turns = [];
  const memoryBefore = process.memoryUsage();
  try {
    for (let elapsed = TURN_MINUTES; elapsed <= DAYS * 1440; elapsed += TURN_MINUTES) {
      const wall = performance.now(), cpu = clock();
      const turn = sim.advance(TURN_MINUTES, { interruptible: false });
      const advanceWallMs = performance.now() - wall, advanceCpuMs = clock() - cpu;
      assert.equal(turn.to - turn.from, TURN_MINUTES);
      const { movement } = observe.interval();
      const residents = residentIds(sim.world);
      turns.push({ elapsedMinutes: elapsed, at: sim.world.time, advanceWallMs, advanceCpuMs,
        residents: residents.length, critical: residents.filter(id => sim.world.citizens[id]!.needs.hunger >= 90).length,
        physicalStarts: movement.startedMovement });
      memory.push(memorySample());
      await setImmediate();
    }
    assertWorldIntegrity(sim.world);
    assertConserved(sim.world, initial);
    assert.deepEqual(sim.bus.errors, []);
    const hash = createHash('sha256'), saveStarted = performance.now();
    const { bytes } = await sim.exportSave({ write(chunk) { hash.update(chunk); } });
    const saveMs = performance.now() - saveStarted;
    const attribution = attributeSave13(sim.snapshot());
    assert.equal(attribution.totalBytes, bytes);
    await setImmediate();
    memory.push(memorySample());
    const times = turns.map(turn => turn.advanceWallMs).sort((a, b) => a - b);
    return { status: 'PASSED', seed, variant, depth, population: POPULATION, days: DAYS, initial,
      turns, totals: { cpuMs: turns.reduce((sum, turn) => sum + turn.advanceCpuMs, 0),
        wallMs: turns.reduce((sum, turn) => sum + turn.advanceWallMs, 0), turnP95Ms: quantile(times, .95), turnMaxMs: times.at(-1),
        residentHours: turns.reduce((sum, turn) => sum + turn.residents, 0), criticalHours: turns.reduce((sum, turn) => sum + turn.critical, 0),
        physicalStarts: turns.reduce((sum, turn) => sum + turn.physicalStarts, 0) },
      save: { bytes, sha256: hash.digest('hex'), saveMs, attribution }, memory: { ...measuredPeak(memory), before: memoryBefore, gc: gc.summary() },
      food: sim.foodMetrics(), householdFood: sim.householdFoodMetrics(), queues: actionQueueCensus(sim.world, true),
      actions: sim.actions!.metrics(), cache: sim.actionPlans?.metrics() ?? null, planner: sim.population.actionPlanningMetrics(),
      arp: sim.recovery.metrics(), arpDiagnostics: arp.snapshot(),
    };
  } finally {
    arp.close(); observe.dispose(); sim.dispose(); gc.stop();
  }
}

const args = argumentsMap();
const worker = args.get('worker') as Variant | undefined;
if (worker !== undefined) {
  assert(variants.includes(worker) && args.get('seed'), 'Invalid Phase13 worker arguments');
  console.log(JSON.stringify(await run(args.get('seed')!, worker)));
} else {
  const destination = args.get('output');
  assert(destination && !destination.endsWith('.jsonl'), 'Use --output with a new report JSON filename.');
  const values = args.get('seeds')?.split(',') ?? SEEDS;
  assert(values.length > 0 && values.every(Boolean) && new Set(values).size === values.length, 'Seeds must be nonempty and unique.');
  const casesFile = destination + '.cases.jsonl';
  const source = await sourceProvenance();
  const driverSha256 = createHash('sha256').update(await readFile(currentFile))
    .update(await readFile(new URL('../audit/phase12-observer.ts', import.meta.url)))
    .update(await readFile(new URL('../audit/phase13-attribution.ts', import.meta.url))).digest('hex');
  const identity = { node: process.version, runtimeSha256: source.runtimeSha256, driverSha256, population: POPULATION, days: DAYS, turnMinutes: TURN_MINUTES, seeds: values };
  const rows: Awaited<ReturnType<typeof run>>[] = [];
  if (args.get('resume') === 'true') {
    const [header, ...lines] = (await readFile(casesFile, 'utf8')).trim().split('\n');
    assert.deepEqual(JSON.parse(header!), identity, 'The runtime, driver or workload changed; choose a new Phase13 run.');
    rows.push(...lines.map(line => JSON.parse(line)));
  } else await writeFile(casesFile, JSON.stringify(identity) + '\n', { flag: 'wx' });
  for (const [index, seed] of values.entries()) {
    // Rotate variant order by seed, avoiding a fixed allocation of runtime warm-up.
    for (let offset = 0; offset < variants.length; offset++) {
      const variant = variants[(index + offset) % variants.length]!;
      if (rows.some(row => row.seed === seed && row.variant === variant)) continue;
      const child = spawnSync(process.execPath, ['--import', 'tsx', currentFile, '--seed', seed, '--worker', variant],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert.equal(child.status, 0, child.error?.message ?? child.stderr);
      assert.equal((await sourceProvenance()).runtimeSha256, identity.runtimeSha256, 'Runtime changed during the benchmark.');
      const row = JSON.parse(child.stdout.trim()) as Awaited<ReturnType<typeof run>>;
      assert.equal(row.status, 'PASSED');
      await appendFile(casesFile, JSON.stringify(row) + '\n');
      rows.push(row);
      console.log(JSON.stringify({ seed, variant, status: 'PASSED', cpuMs: row.totals.cpuMs, saveBytes: row.save.bytes, sha256: row.save.sha256 }));
    }
  }
  const equivalence = values.map(seed => {
    const compared = rows.filter(row => row.seed === seed && row.variant !== 'phase12');
    assert.equal(new Set(compared.map(row => row.save.sha256)).size, 1, `Planning depth changed canonical state for ${seed}`);
    const baseline = rows.find(row => row.seed === seed && row.variant === 'phase12')!;
    for (const candidate of compared) assert.deepEqual(candidate.initial, baseline.initial);
    return { seed, canonicalHash: compared[0]!.save.sha256, comparedDepths: compared.map(row => row.depth), equal: true };
  });
  await writeFile(destination, JSON.stringify({ status: 'PASSED', identity, source, environment: {
    node: process.version, cpu: cpus()[0]?.model, availableParallelism: availableParallelism(), ramBytes: totalmem(),
  }, methodology: { mean: 'Each seed is a distinct scenario. Variants within a seed use matched inputs.',
    cpu: 'Process CPU measured inside advance, including in-turn diagnostic hooks. Persistence, validation and byte census measured outside advance.',
    rss: 'OS high-water mark over the process, including byte census. Cache byte budget counts JSON payloads.',
    hunger: 'Samples of stored hunger after each logical hour.', mobility: 'Positive first progress recorded by Phase12 observer.',
  }, equivalence, rows }, null, 2) + '\n', { flag: 'wx' });
}
