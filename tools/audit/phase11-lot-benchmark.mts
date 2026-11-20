import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { availableParallelism, cpus, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertWorldIntegrity, CheckpointStore, isUrbanResident, pantryInventoryId, pantryOwner, type FoodLotsByGood, type WorldState } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved, conservedTotals, quantile, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

interface Boundary {
  index: number;
  time: number;
  slot: string;
  commitId: string;
  portableSha256: string;
  portableBytes: number;
}

function distribution(values: number[]) {
  if (!values.length) return { count: 0, mean: null, median: null, p95: null, max: null };
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return { count: values.length, mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    median: values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2,
    p95: quantile(values, .95), max: values.at(-1)! };
}

function countLots(groups: FoodLotsByGood | undefined, at: number) {
  let batches = 0, units = 0, validBatches = 0, validUnits = 0;
  for (const lots of Object.values(groups ?? {})) {
    for (const lot of lots) {
      batches++;
      units += lot[1];
      if (lot[0] > at) { validBatches++; validUnits += lot[1]; }
    }
  }
  return { batches, units, validBatches, validUnits, meanUnitsPerBatch: batches ? units / batches : null };
}

function countAll(groups: Record<string, FoodLotsByGood>, at: number) {
  let batches = 0, units = 0, validBatches = 0, validUnits = 0;
  for (const stocks of Object.values(groups)) {
    const owner = countLots(stocks, at);
    batches += owner.batches;
    units += owner.units;
    validBatches += owner.validBatches;
    validUnits += owner.validUnits;
  }
  return { batches, units, validBatches, validUnits, meanUnitsPerBatch: batches ? units / batches : null };
}

function census(world: WorldState) {
  const life = world.life!, state = life.foodShelfLife!;
  const residents = Object.values(world.citizens).filter(citizen => citizen.alive && isUrbanResident(world, citizen.id));
  const pantryIds = Object.keys(life.inventories).filter(id => pantryOwner(id));
  const pantryBatches = pantryIds.map(id => countLots(state.lots[id], world.time).validBatches);
  const stores = Object.keys(life.markets).sort().map(id => ({ id, ...countLots(state.lots[id], world.time) }));
  const inventories = countAll(state.lots, world.time), holds = countAll(state.holds, world.time);
  const waste = Object.values(state.wasteByGood).reduce((sum, entry) => ({ units: sum.units + entry.units,
    valueCents: sum.valueCents + entry.valueCents }), { units: 0, valueCents: 0 });
  const regionHunger: Record<string, { residents: number; critical: number }> = {};
  let hungerSum = 0, critical = 0;
  for (const citizen of residents) {
    const region = regionHunger[citizen.position.regionId] ??= { residents: 0, critical: 0 };
    region.residents++;
    hungerSum += citizen.needs.hunger;
    if (citizen.needs.hunger >= 90) { critical++; region.critical++; }
  }
  return {
    at: world.time, residents: residents.length, critical, hungerMean: hungerSum / residents.length, regionHunger,
    shelfVersion: state.version, validBatchesTotal: inventories.validBatches + holds.validBatches, inventories, holds,
    pantryBatchesPerCompartment: distribution(pantryBatches), pantryBatchesPerNonemptyCompartment: distribution(pantryBatches.filter(n => n > 0)),
    pantryBatchesPerResident: distribution(residents.map(citizen => countLots(state.lots[pantryInventoryId(citizen.id, citizen.homeId)], world.time).validBatches)),
    residentPersonalBatches: distribution(residents.map(citizen => countLots(state.lots[citizen.id], world.time).validBatches)),
    storeBatches: distribution(stores.map(store => store.validBatches)), stores,
    foodLedgerBytes: Buffer.byteLength(JSON.stringify(state)), waste, consumed: { ...state.consumed },
    journeys: { ...world.mobility!.stats }, recovery: { ...world.recovery!.stats },
  };
}

/** Inclusive sampled attribution. Expiry, FEFO, and planning may overlap. */
async function startCpuSampling() {
  const profiler = new Session();
  profiler.connect();
  await profiler.post('Profiler.enable');
  await profiler.post('Profiler.setSamplingInterval', { interval: 1000 });
  await profiler.post('Profiler.start');
  return async () => {
    try {
      const { profile } = await profiler.post('Profiler.stop');
      const frames = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
      const parents = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id] as const)));
      const measured = {
        expiry: { samples: 0, elapsedSamplesMs: 0 },
        fefo: { samples: 0, elapsedSamplesMs: 0 },
        foodPlanning: { samples: 0, elapsedSamplesMs: 0 },
      };
      const matches = new Map<number, Set<keyof typeof measured>>();
      for (const [index, id] of (profile.samples ?? []).entries()) {
        let categories = matches.get(id);
        if (!categories) {
          categories = new Set();
          for (let node: number | undefined = id; node !== undefined; node = parents.get(node)) {
            const { functionName: name, url } = frames.get(node)!;
            if (url.endsWith('/food/expiry.ts') && name === 'expire') categories.add('expiry');
            if ((url.endsWith('/food-shelf-life-draft.ts') && name === 'take')
              || (url.endsWith('/food-shelf-life.ts') && name === 'earliestOwnedFood')) categories.add('fefo');
            if (/\/food\/(budget|coverage|forecast|household-provision|provisioning|strategy)\.ts$/.test(url)) categories.add('foodPlanning');
          }
          matches.set(id, categories);
        }
        for (const category of categories) {
          measured[category].samples++;
          measured[category].elapsedSamplesMs += (profile.timeDeltas?.[index] ?? 0) / 1000;
        }
      }
      return { intervalUs: 1000, totalSamples: profile.samples?.length ?? 0, measured };
    } finally { profiler.disconnect(); }
  };
}

const { values } = parseArgs({ options: {
  directory: { type: 'string' }, day: { type: 'string', default: '2' }, hours: { type: 'string', default: '30' },
  output: { type: 'string' }, 'cpu-profile': { type: 'boolean', default: false },
} });
assert(values.directory, 'Supply an immutable Phase 11 run using --directory');
const directory = resolve(values.directory), prefixDay = Number(values.day), hours = Number(values.hours);
assert(Number.isSafeInteger(prefixDay) && prefixDay >= 0 && Number.isSafeInteger(hours) && hours > 0 && hours <= 48);
const source = await sourceProvenance(), started = new Date().toISOString();
const driverSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
assert.equal(manifest.config.workload, 'phase11');
assert(manifest.completedDays >= prefixDay);
const prefixes = await readdir(join(directory, 'attempts'));
const boundaries: Boundary[] = [];
for (const prefix of prefixes) {
  try {
    const block = JSON.parse(await readFile(join(directory, 'attempts', prefix, `block-${String(prefixDay).padStart(7, '0')}.json`), 'utf8'));
    if (block.boundary.time === manifest.startTime + prefixDay * 1440) boundaries.push(block.boundary);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
assert.equal(boundaries.length, 1);
const boundary = boundaries[0]!;
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(boundary.slot), boundary.commitId);
const loadStart = performance.now();
const simulation = await Simulation.fromCheckpoint(store, boundary.slot);
const loadMs = performance.now() - loadStart;
assert(simulation);

const hash = async () => {
  const digest = createHash('sha256'), before = performance.now();
  const { bytes } = await simulation.exportSave({ write(chunk) { digest.update(chunk); } });
  return { bytes, sha256: digest.digest('hex'), wallMs: performance.now() - before };
};

let finishProfile: Awaited<ReturnType<typeof startCpuSampling>> | undefined;
try {
  const { world } = simulation;
  assertWorldIntegrity(world);
  const totals = conservedTotals(world);
  assert.deepEqual(totals, manifest.initialTotals);
  const initial = await hash();
  const equalSource = source.runtimeSha256 === manifest.source.runtimeSha256;
  if (equalSource) { assert.equal(initial.sha256, boundary.portableSha256); assert.equal(initial.bytes, boundary.portableBytes); }
  const before = census(world), memory = [process.memoryUsage()], blocks = [];
  finishProfile = values['cpu-profile'] ? await startCpuSampling() : undefined;
  for (let hour = 0; hour < hours; hour++) {
    const tick = performance.now(), cpu = process.cpuUsage();
    simulation.advance(60, { interruptible: false });
    const used = process.cpuUsage(cpu);
    blocks.push({ tick: world.time, wallMs: performance.now() - tick, cpuMs: (used.user + used.system) / 1000 });
    memory.push(process.memoryUsage());
  }
  const sampledCpu = finishProfile ? await finishProfile() : null;
  finishProfile = undefined;
  assert.equal(world.time, boundary.time + hours * 60);
  assertWorldIntegrity(world);
  assertConserved(world, totals);
  assert.deepEqual(simulation.bus.errors, []);
  const after = census(world), final = await hash();
  const peak = (field: keyof NodeJS.MemoryUsage) => Math.max(...memory.map(sample => sample[field]));
  const output = {
    status: 'PASSED', started, ended: new Date().toISOString(), source, inputSource: manifest.source, driverSha256, seed: world.seed,
    workload: manifest.config.workload, population: manifest.config.population, directory, prefixDay, hours, boundary, loadMs,
    environment: { node: process.version, nodeOptions: process.env.NODE_OPTIONS ?? null, release: release(), cpu: cpus()[0]?.model, parallelism: availableParallelism(), totalMemoryBytes: totalmem(),
      cpuQuota: await readFile('/sys/fs/cgroup/cpu.max', 'utf8').then(s => s.trim()).catch(() => null),
      memoryLimit: await readFile('/sys/fs/cgroup/memory.max', 'utf8').then(s => s.trim()).catch(() => null) },
    advance: { cpuMs: blocks.reduce((sum, block) => sum + block.cpuMs, 0), wallMs: blocks.reduce((sum, block) => sum + block.wallMs, 0),
      blockWallMs: distribution(blocks.map(block => block.wallMs)), blocks },
    memory: { hourlySamples: memory.length, rssBytes: peak('rss'), heapUsedBytes: peak('heapUsed'), processMaxRssBytes: process.resourceUsage().maxRSS * 1024 },
    expiry: simulation.foodExpiryMetrics(), food: simulation.foodMetrics(), household: simulation.householdFoodMetrics(), sampledCpu,
    initial, final, before, after,
    limits: [
      'Each process loads one confirmed checkpoint and advances identical hourly intervals. Restore, census and save export are outside advance CPU and wall timing.',
      'RSS and heap are sampled at each hourly boundary; process RSS maximum includes setup and export.',
      'Batch distributions count still-valid batches. The per-resident pantry distribution includes zero for missing or empty current-home compartments. The per-compartment distribution covers existing inventories, including retained pantries of nonresident owners. Holds are reported separately.',
      'V8 stack measurements are inclusive statistical estimates on the main thread, not whole-process CPU totals. Zero samples do not imply zero cost.',
      'The FEFO estimate covers explicit batch selection/debits, separately from the effective-coverage planner. Expiry engine wall time includes settlement through the resolver.',
    ],
  };
  const rendered = `${JSON.stringify(output, null, 2)}\n`;
  if (values.output) await writeFile(await mutableReportOutput(resolve(values.output)), rendered, { flag: 'wx' });
  else process.stdout.write(rendered);
} finally {
  if (finishProfile) await finishProfile();
  simulation.dispose();
}
