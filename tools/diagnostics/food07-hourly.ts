import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, assertWorldIntegrity, isUrbanResident, type WorldState } from '@blackwater/core';
import { FoodSupplyChainDiagnostics, Simulation, isMarketOpen } from '@blackwater/simulation';
import { shelterContext } from '../../packages/simulation/src/population/shelter-context';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import type { EnduranceBoundary, EnduranceManifest } from '../benchmark/phase07-endurance';
import { assertConserved, conservedTotals, memorySample, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';

const DRIVER_VERSION = 'food07-hourly-v2';
const args = argumentsMap(), directory = args.get('directory');
if (!directory) throw new Error('Use --directory ENDURANCE_RUN --prefix-day15 --minutes1440 --output FRESH_REPORT.');
const runDirectory = resolve(directory), prefixDay = integerArgument(args, 'prefix-day', 15), minutes = integerArgument(args, 'minutes', 1440), interval = integerArgument(args, 'sample-minutes', 60);
if (prefixDay < 0 || minutes < 0 || interval < 1) throw new Error('Invalid diagnostic duration or interval');
const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-07/hourly-after15.json');
await mkdir(dirname(output), { recursive: true });
// This controller owns only a fresh report. Previous attempts cannot be replaced.
const reservation = await open(output, 'wx'); await reservation.writeFile('{"status":"INCOMPLETE","stage":"initializing"}\n'); await reservation.close();
const started = performance.now(), cpuStarted = process.cpuUsage(), source = await sourceProvenance();
const driverSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
let stage = 'guard', sim: Simulation | undefined, diagnostics: FoodSupplyChainDiagnostics | undefined;
let boundary: EnduranceBoundary | undefined, manifest: EnduranceManifest | undefined, initialPortableSha256: string | undefined;
const samples: unknown[] = [], verification: Record<string, unknown> = {}, initialMemory = memorySample();
const report = async (status: string, extra: Record<string, unknown> = {}) => {
  const cpu = process.cpuUsage(cpuStarted), temporary = `${output}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ status, stage, at: new Date().toISOString(), source,
    driver: { version: DRIVER_VERSION, sha256: driverSha256, source: fileURLToPath(import.meta.url) }, command: [process.execPath, ...process.argv.slice(1)],
    runDirectory, prefixDay, requestedMinutes: minutes, sampleMinutes: interval, boundary, initialPortableSha256,
    elapsedMs: performance.now() - started, cpuMs: (cpu.user + cpu.system) / 1000, initialMemory, currentMemory: memorySample(),
    processMaxRssBytes: process.resourceUsage().maxRSS * 1024, verification, samples,
    limitations: ['A single operational world is loaded after the endurance controller stops. No parallel future worlds or canonical predictions are created.',
      'Weather, stock, affordability and indoor-shelter counts are operator diagnostics. They are never injected into character knowledge, beliefs, plans or RNG.',
      'Canonical stored hunger and elapsed-needs diagnostic projections are different and are reported separately.',
      'FoodSupplyChainDiagnostics hungryWithFood uses its meal-need threshold55; physical.hungry* fields use canonical stored hunger>=90.',
      'Snapshots every hour cannot identify the exact minute of an unobserved transition or prove a cause from correlation alone.',
      'The complete final SHA256 must be compared to the matching boundary of a separately resumed normal runner to demonstrate observer purity.',
      'Timing includes full integrity checks, observations, hashing and I/O. It is not comparable to a bare simulation benchmark.'], ...extra }, null, 2) + '\n');
  await rename(temporary, output);
};

/** Truth queries for a headless engineer, never an AI perception channel. */
function physicalContext(world: WorldState) {
  const life = world.life!, foods = Object.values(life.goods).filter(good => good.nutrition >= 10);
  return Object.values(world.regions).map(region => {
    const citizens = Object.values(world.citizens).filter(citizen => citizen.alive && isUrbanResident(world, citizen.id) && citizen.position.regionId === region.id);
    const markets = Object.keys(life.markets).filter(id => world.buildings[id]?.position.regionId === region.id);
    const hazardous = region.weather.condition === 'storm' || region.flood >= .6 || region.fire >= .25;
    const summary = { regionId: region.id, at: world.time, weather: { ...region.weather }, flood: region.flood, fire: region.fire,
      soilMoisture: region.soilMoisture, vegetation: region.vegetation, hazardous,
      citizens: citizens.length, hungryAtLeast90: 0, hungryAtSafeHome: 0, hungryAtSafeHomeWithOwnedMeal: 0,
      hungryWithOwnedMeal: 0, hungryWithoutOwnedMeal: 0, hungryCanAffordOpenRegionalFood: 0,
      hungryWithRegionalFoodButAllMarketsClosed: 0, hungrySheltering: 0, hungrySleeping: 0, hungryEating: 0,
      hungryWorking: 0, hungryWalking: 0, hungryWithActiveObjectAction: 0,
      activityCounts: {} as Record<string, number>, hungryActivityCounts: {} as Record<string, number>,
      markets: markets.map(id => ({ id, open: isMarketOpen(world, id), opensAt: life.markets[id]!.opensAt, closesAt: life.markets[id]!.closesAt,
        food: foods.map(good => ({ goodId: good.id, quantity: life.inventories[id]?.[good.id] ?? 0, priceCents: life.markets[id]!.prices[good.id] ?? null })) })) };
    for (const citizen of citizens) {
      summary.activityCounts[citizen.activity.kind] = (summary.activityCounts[citizen.activity.kind] ?? 0) + 1;
      if (citizen.needs.hunger < 90) continue;
      summary.hungryAtLeast90++; summary.hungryActivityCounts[citizen.activity.kind] = (summary.hungryActivityCounts[citizen.activity.kind] ?? 0) + 1;
      const shelter = shelterContext(world, citizen), cash = world.accounts[citizen.accountId]!.balanceCents;
      if (shelter.shelteredAtHome) summary.hungryAtSafeHome++;
      if (shelter.hasOwnedMeal) summary.hungryWithOwnedMeal++; else summary.hungryWithoutOwnedMeal++;
      if (shelter.shelteredAtHome && shelter.hasOwnedMeal) summary.hungryAtSafeHomeWithOwnedMeal++;
      if (summary.markets.some(market => market.open && market.food.some(good => good.quantity > 0 && good.priceCents !== null && good.priceCents <= cash))) summary.hungryCanAffordOpenRegionalFood++;
      if (summary.markets.some(market => market.food.some(good => good.quantity > 0)) && summary.markets.every(market => !market.open)) summary.hungryWithRegionalFoodButAllMarketsClosed++;
      if (citizen.activity.kind === 'sheltering') summary.hungrySheltering++;
      if (citizen.activity.kind === 'sleeping') summary.hungrySleeping++;
      if (citizen.activity.kind === 'eating') summary.hungryEating++;
      if (citizen.activity.kind === 'working') summary.hungryWorking++;
      if (citizen.activity.kind === 'walking') summary.hungryWalking++;
      if (life.activeActions[citizen.id]) summary.hungryWithActiveObjectAction++;
    }
    return summary;
  });
}

try {
  manifest = JSON.parse(await readFile(join(runDirectory, 'progress.json'), 'utf8')) as EnduranceManifest;
  assert.equal(manifest.source.runtimeSha256, source.runtimeSha256, 'Diagnostic runtime differs from the frozen endurance source');
  const targetTime = manifest.startTime + prefixDay * 1440;
  assert.ok(manifest.boundary.time >= targetTime, 'The requested prefix has not been confirmed');
  try {
    const lock = JSON.parse(await readFile(join(runDirectory, 'run.lock'), 'utf8')) as { pid: number };
    assert.ok(Number.isSafeInteger(lock.pid) && lock.pid > 0, 'Unverifiable endurance lock');
    try { process.kill(lock.pid, 0); throw new Error('The endurance world is still running; wait for its controller to stop before loading a second world'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const attempt of await readdir(join(runDirectory, 'attempts'))) {
    const path = join(runDirectory, 'attempts', attempt);
    for (const name of await readdir(path)) {
      if (!/^block-\d+\.json$/.test(name)) continue;
      const block = JSON.parse(await readFile(join(path, name), 'utf8')) as { boundary: EnduranceBoundary };
      if (block.boundary.time !== targetTime) continue;
      if (boundary) assert.equal(boundary.portableSha256, block.boundary.portableSha256, 'Conflicting committed prefixes');
      boundary = block.boundary;
    }
  }
  assert.ok(boundary, 'The requested committed prefix metadata is missing');
  const store = new CheckpointStore(new NodeCheckpointStorage(join(runDirectory, 'checkpoints')), nodeSha256,
    { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
  assert.equal(await store.storage.active(boundary.slot), boundary.commitId, 'The committed prefix checkpoint pointer differs');
  await report('INCOMPLETE'); stage = 'load';
  sim = await Simulation.fromCheckpoint(store, boundary.slot); stage = 'invariants'; assert.ok(sim, 'Missing committed checkpoint');
  assert.equal(sim.world.time, targetTime); assert.equal(sim.world.revision, boundary.revision);
  // A zero-minute readback must validate actual invariants too. Comparing the
  // loaded state to itself would miss corruption of conserved initial totals.
  assertWorldIntegrity(sim.world); assertConserved(sim.world, manifest.initialTotals); assert.deepEqual(sim.bus.errors, []);
  verification.initialWorldIntegrity = true; verification.initialConservationAgainstManifest = true;
  const initialHash = createHash('sha256'); const initialBytes = await sim.exportSave({ write(chunk) { initialHash.update(chunk); } });
  initialPortableSha256 = initialHash.digest('hex');
  assert.equal(initialPortableSha256, boundary.portableSha256, 'Complete prefix hash differs after loading');
  assert.equal(initialBytes.bytes, boundary.portableBytes);
  verification.initialPrefixHashMatches = true;
  const initial = conservedTotals(sim.world); stage = 'observe'; diagnostics = new FoodSupplyChainDiagnostics(sim.world, sim.bus);
  const sample = () => ({ food: diagnostics!.sample(), physical: physicalContext(sim!.world), pendingTasks: sim!.scheduler.pendingCount, memory: memorySample() });
  samples.push(sample()); await report('INCOMPLETE');
  for (let elapsed = 0; elapsed < minutes;) {
    const step = Math.min(interval, minutes - elapsed), at = performance.now(); stage = 'advance';
    sim.advance(step, { interruptible: false }); elapsed += step;
    const advanceMs = performance.now() - at, invariantAt = performance.now(); stage = 'invariants';
    assertConserved(sim.world, initial); assertWorldIntegrity(sim.world); assert.deepEqual(sim.bus.errors, []);
    const invariantMs = performance.now() - invariantAt, observeAt = performance.now(); stage = 'observe';
    const current = sample(); samples.push({ ...current, advanceMs, invariantMs, observeMs: performance.now() - observeAt });
    await report('INCOMPLETE');
    console.log(JSON.stringify({ elapsedMinutes: elapsed, logicalAt: sim.world.time, hungerStoredAtLeast90: current.food.storedHungerAtLeast90, hungerProjectedAtLeast90: current.food.hungerAtLeast90,
      hungryOwnedFood: current.food.hungryWithFood, residents: current.food.residents }));
    await new Promise<void>(done => setImmediate(done));
  }
  stage = 'export'; const finalHash = createHash('sha256'); const finalBytes = await sim.exportSave({ write(chunk) { finalHash.update(chunk); } });
  const finalPortableSha256 = finalHash.digest('hex'), endSource = await sourceProvenance();
  assert.equal(endSource.runtimeSha256, source.runtimeSha256, 'Diagnostic runtime changed during observation');
  verification.sourceUnchanged = true; verification.conservationAndIntegrityEveryStep = true;
  stage = 'complete';
  await report('PASSED', { completedMinutes: minutes, finalAt: sim.world.time, finalPortableSha256, completeLogicalBytes: finalBytes.bytes,
    observerPurity: { status: 'PENDING_REFERENCE', expectedReferenceTime: sim.world.time, actualObservedSha256: finalPortableSha256,
      instruction: 'After the normal endurance runner resumes and confirms this same time, compare its complete portable hash without loading another world.' } });
} catch (error) {
  await report(stage === 'advance' ? 'FAILED_RUNTIME' : stage === 'invariants' ? 'FAILED_INTEGRITY' : 'INCOMPLETE',
    { failure: { stage, name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined } });
  throw error;
} finally { diagnostics?.dispose(); sim?.dispose(); }
