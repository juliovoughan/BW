import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CheckpointStore, assertWorldIntegrity, freshFoodQuantity, isUrbanResident, pantryInventoryId } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { attachPhase12Observer } from './phase12-observer';

interface Boundary { index: number; time: number; slot: string; commitId: string; portableSha256: string; portableBytes: number }
const args = argumentsMap();
const path = args.get('directory'), output = args.get('output'), actorId = args.get('actor'), region = args.get('region');
const sourceDay = integerArgument(args, 'source-day', 7), hours = integerArgument(args, 'hours', 24);
const workload = args.get('workload') ?? 'phase12';
assert(path && output && actorId && region && hours >= 1 && hours <= 24 && (workload === 'phase11' || workload === 'phase12'),
  'Usage: --directory path --output path --actor npc-id --region region-id [--source-day 7 --hours 24 --workload phase12]');
const directory = resolve(path), source = await sourceProvenance();
const driverSha256 = createHash('sha256')
  .update(await readFile(new URL(import.meta.url)))
  .update(await readFile(new URL('./phase12-observer.ts', import.meta.url)))
  .update(await readFile(new URL('./phase11-observer.ts', import.meta.url)))
  .digest('hex');
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
assert.equal(manifest.config.workload, 'phase11', 'The source must be a Phase 11 checkpoint.');
const time = manifest.startTime + 1440 * sourceDay;
assert(time <= manifest.boundary.time, 'The source day must have a confirmed checkpoint.');
assert.equal((time - manifest.startTime) % manifest.config.blockMinutes, 0, 'The source day must align with a checkpoint block.');
const block = `${String((time - manifest.startTime) / manifest.config.blockMinutes).padStart(7, '0')}.json`;
const candidates: Boundary[] = [];
for (const attempt of await readdir(join(directory, 'attempts'))) {
  try {
    const row = JSON.parse(await readFile(join(directory, 'attempts', attempt, `block-${block}`), 'utf8'));
    if (row.boundary.time === time) candidates.push(row.boundary);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
assert.equal(new Set(candidates.map(candidate => candidate.portableSha256)).size, 1, 'The source boundary must exist and be unambiguous.');
const boundary = candidates[0]!;
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(boundary.slot), boundary.commitId);
const restored = await Simulation.fromCheckpoint(store, boundary.slot, { workload });
assert(restored);
const sim = restored;
assert.equal(sim.world.time, time);
assert(sim.world.regions[region] && sim.world.citizens[actorId]);
const { world } = sim;
const observe = attachPhase12Observer(sim);
const foodGoods = Object.values(world.life?.goods ?? {}).filter(good => good.nutrition >= 10).map(good => good.id);
const markets = Object.keys(world.life?.markets ?? {}).filter(id => world.buildings[id]?.position.regionId === region);
const startedAt = new Date().toISOString();
const timeline: object[] = [], focalArrivals: { id: string; start: number; at: number; destination: string | null; purpose: string; moved: boolean }[] = [];
let lastQueue = '', timelineDropped = 0;
const startedJourney = world.mobility?.journeys[actorId];
function focalState() {
  const actor = world.citizens[actorId!]!;
  const pantryId = pantryInventoryId(actor.id, actor.homeId);
  return { at: world.time, hunger: actor.needs.hunger, position: { ...actor.position }, activity: actor.activity.kind,
    food: foodGoods.map(good => ({ good, carried: freshFoodQuantity(world, actor.id, good), pantry: freshFoodQuantity(world, pantryId, good) })) };
}
const trace = (type: string, payload: object) => {
  if (timeline.length < 512) timeline.push({ at: world.time, type, ...payload }); else timelineDropped++;
};
const off = sim.bus.on('world.changed', event => {
  if (!event.actorIds?.includes(actorId)) return;
  const actor = world.citizens[actorId]!;
  const journey = world.mobility?.journeys[actorId];
  if (event.commands.includes('mobility.travel') && journey) {
    trace('journey-admitted', { id: journey.id, purpose: journey.purpose, target: journey.destinationId, arrival: journey.eta });
  }
  if (event.commands.includes('mobility.arrive') && journey?.status === 'arrived' && journey.lastProgressAt === event.at) {
    const row = { id: journey.id, start: journey.startedAt, at: event.at, destination: journey.destinationId ?? null,
      purpose: journey.purpose, moved: journey.progressMeters > 0 };
    focalArrivals.push(row);
    trace('journey-arrived', row);
  }
  if (event.commands.includes('economic.consume')) trace('food-consumed', { hunger: actor.needs.hunger });
  if (event.commands.includes('economic.purchase')) trace('food-purchased', {});
  if (event.commands.includes('action.queue') || event.commands.includes('citizen.update')) {
    const queue = actor.actionQueue?.intents.map(intent => ({ id: intent.id, type: intent.type, source: intent.source,
      state: intent.state, targetId: intent.targetId, suspension: intent.suspension, attempts: intent.attempts })) ?? actor.foodPurchaseRetry ?? null;
    const digest = JSON.stringify(queue);
    if (digest !== lastQueue) { trace('intent-changed', { queue, ...focalState() }); lastQueue = digest; }
  }
});

function census() {
  let residents = 0, critical = 0, hungryWithFood = 0, criticalWithStockSuspension = 0;
  for (const actor of Object.values(world.citizens)) {
    if (!actor.alive || !isUrbanResident(world, actor.id) || actor.position.regionId !== region) continue;
    residents++;
    if (actor.needs.hunger < 90) continue;
    critical++;
    const pantryId = pantryInventoryId(actor.id, actor.homeId);
    if (foodGoods.some(good => freshFoodQuantity(world, actor.id, good) || freshFoodQuantity(world, pantryId, good))) hungryWithFood++;
    const hasSuspension = actor.actionQueue?.intents.some(intent => intent.type === 'buy-food' && intent.state === 'suspended'
      && intent.suspension?.reason === 'ITEM_UNAVAILABLE') || actor.foodPurchaseRetry?.reason === 'ITEM_UNAVAILABLE';
    if (hasSuspension) criticalWithStockSuspension++;
  }
  return { at: world.time, residents, critical, criticalWithFood: hungryWithFood, criticalWithStockSuspension,
    markets: markets.map(id => ({ id, food: foodGoods.map(good => ({ good,
      physical: world.life?.inventories[id]?.[good] ?? 0, fresh: freshFoodQuantity(world, id, good),
      freshAtMealSettlement: freshFoodQuantity(world, id, good, world.time + 21) })) })) };
}

async function saveHash() {
  const sha = createHash('sha256');
  const { bytes } = await sim.exportSave({ write(chunk) { sha.update(chunk); } });
  return { sha256: sha.digest('hex'), bytes };
}

function alternatingLegs(maxGapMinutes: number) {
  const home = world.citizens[actorId!]!.homeId;
  let run = 0, longest = 0, sequencesOfFour = 0, market: string | null = null;
  const uniqueArrivals = [...new Map(focalArrivals.map(row => [row.id, row])).values()];
  for (const [index, row] of uniqueArrivals.entries()) {
    const prev = uniqueArrivals[index - 1];
    const alternates = prev && (row.destination === home && prev.purpose === 'shop' && prev.destination !== home
      || row.purpose === 'shop' && row.destination !== home && prev.destination === home && (market === null || row.destination === market));
    if (row.start < time || !row.moved || row.destination !== home && row.purpose !== 'shop') { run = 0; market = null; continue; }
    if (alternates && row.start >= prev.at && row.start - prev.at <= maxGapMinutes && prev.moved && prev.start >= time) run++;
    else { run = 1; market = null; }
    if (row.purpose === 'shop') market = row.destination;
    longest = Math.max(longest, run);
    if (run === 4) sequencesOfFour++;
  }
  return { maxGapMinutes, longest, sequencesOfFour };
}

try {
  const initial = await saveHash();
  if (workload === 'phase11') assert.deepEqual(initial, { sha256: boundary.portableSha256, bytes: boundary.portableBytes });
  const totals = conservedTotals(world);
  assert.deepEqual(totals, manifest.initialTotals);
  const start = census(), initialFocal = focalState(), windows = [];
  const cpu = process.cpuUsage(), wallAt = performance.now();
  for (let hour = 1; hour <= hours; hour++) {
    sim.advance(60, { interruptible: false });
    windows.push({ ...census(), focal: focalState(), observation: observe.interval() });
  }
  const duration = { cpu: process.cpuUsage(cpu), wallMs: performance.now() - wallAt, maxRssBytes: process.resourceUsage().maxRSS * 1024 };
  assertWorldIntegrity(world);
  assertConserved(world, totals);
  assert.deepEqual(sim.bus.errors, []);
  const final = await saveHash();
  assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256);
  const chains = [0, 1, 5].map(alternatingLegs);
  const longestChain = chains[0]!.longest;
  const result = { status: 'PASSED', startedAt, endedAt: new Date().toISOString(), source, legacySource: manifest.source, driverSha256,
    workload, seed: world.seed, directory, sourceDay, region, actorId, hours, boundary, initial, final, start, windows, duration,
    recovery: sim.recovery.metrics(), actionMetrics: sim.actions?.metrics() ?? null, focal: { initial: initialFocal, startedJourney: startedJourney?.id ?? null,
      arrivals: focalArrivals, chains, longestContinuousHomeMarketChain: longestChain, observedContinuousHomeMarketLoop: longestChain >= 4, timelineDropped, timeline },
    limits: ['Regional residents are assigned by current position at each hourly sample.',
      'Hourly food totals are diagnostic physical truth and are never submitted to the actor or simulation.',
      'The focal loop detector separately permits no wait, one minute of wait, and up to five minutes of wait between arrivals and departures.',
      'Timing includes read-only telemetry. Migration intentionally changes the Phase 12 initial hash. The original checkpoint is unchanged.'] };
  const destination = await mutableReportOutput(output);
  await writeFile(destination, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: result.status, region, actorId, hours, destination, duration, final, longestChain: result.focal.longestContinuousHomeMarketChain,
    criticalResidentObservations: windows.reduce((sum, row) => sum + row.critical, 0), residentObservations: windows.reduce((sum, row) => sum + row.residents, 0) }));
} finally { off(); observe.dispose(); sim.dispose(); }
