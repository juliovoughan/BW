import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, freshFoodQuantity, nextFoodExpiry, pantryInventoryId,
  type Activity, type BrainTier, type Citizen, type CitizenPatch, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import type { HouseholdBudgetPlanner } from '../../packages/simulation/src/food/budget';
import type { Intention, SharedContext } from '../../packages/simulation/src/population/brains';
import { assertConserved, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

interface Boundary { slot: string; commitId: string; time: number; portableSha256: string; portableBytes: number }
interface PopulationInternals {
  householdBudget?: HouseholdBudgetPlanner;
  updateCitizen(citizen: Citizen, brain: BrainTier, context: SharedContext, emergency: boolean): { patch: CitizenPatch; commands: WorldCommand[]; wages: number };
  decide(citizen: Citizen, brain: BrainTier, context: SharedContext): Intention;
  activityFor(citizen: Citizen, intention: Intention, context: SharedContext): { activity: Activity };
}

const [directoryArg, outputArg, mode = 'reference'] = process.argv.slice(2);
assert(directoryArg && outputArg && (mode === 'reference' || mode === 'matched-origin'),
  'Usage: phase11-travel-loop.mts RUN_DIRECTORY OUTPUT_JSON [reference|matched-origin]');
const directory = resolve(directoryArg), output = await mutableReportOutput(resolve(outputArg));
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
const source = await sourceProvenance();
if (mode === 'reference') assert.equal(source.runtimeSha256, manifest.source.runtimeSha256);
assert.equal(manifest.config.population, 100);
const confirmed: Boundary[] = [];
for (const id of await readdir(join(directory, 'attempts'))) {
  try { confirmed.push(JSON.parse(await readFile(join(directory, 'attempts', id, 'block-0000002.json'), 'utf8')).boundary); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
assert.equal(confirmed.length, 1);
const origin = confirmed[0]!, expected = manifest.boundary as Boundary;
assert.equal(expected.time - origin.time, 1440);
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(origin.slot), origin.commitId);
const simulation = await Simulation.fromCheckpoint(store, origin.slot);
assert(simulation);
const { world } = simulation, actorId = 'npc-00087';
const digest = async () => {
  const hash = createHash('sha256');
  const { bytes } = await simulation.exportSave({ write(chunk) { hash.update(chunk); } });
  return { sha256: hash.digest('hex'), bytes };
};

const hooks = simulation.population as unknown as PopulationInternals;
const update = hooks.updateCitizen, decide = hooks.decide, activityFor = hooks.activityFor;
const budget = hooks.householdBudget, planBudget = budget?.plan;
const rows: Record<string, unknown>[] = [];
let trace: Record<string, unknown> | undefined;
if (budget && planBudget) budget.plan = function (citizen, input) {
  const plan = planBudget.call(this, citizen, input);
  if (trace && citizen.id === actorId) trace.budget = { input: { ...input }, plan: { ...plan } };
  return plan;
};
hooks.decide = function (citizen, brain, context) {
  const intention = decide.call(this, citizen, brain, context);
  if (trace && citizen.id === actorId) trace.brainDecision = { intention, blockedMeal: context.blockedMeal, hasOwnedMeal: context.hasOwnedMeal };
  return intention;
};
hooks.activityFor = function (citizen, intention, context) {
  const planned = activityFor.call(this, citizen, intention, context);
  if (trace && citizen.id === actorId) trace.intentionUsed = { ...intention };
  return planned;
};
hooks.updateCitizen = function (citizen, brain, context, emergency) {
  if (citizen.id !== actorId || world.time < 3900 || world.time > 4170) return update.call(this, citizen, brain, context, emergency);
  const pantryId = pantryInventoryId(citizen.id, citizen.homeId);
  const marketId = `work-${citizen.position.regionId}-0001`;
  const storeGoods = world.life!.inventories[marketId];
  trace = { at: world.time, brain, position: { ...citizen.position }, startingActivity: { ...citizen.activity },
    hunger: citizen.needs.hunger, energy: citizen.needs.energy, onShift: context.isWorkTime, storm: context.storm,
    ownedFood: { ...world.life!.inventories[citizen.id] }, pantry: { ...world.life!.inventories[pantryId] },
    stock: Object.fromEntries(['bread', 'cracker'].map(good => [good, {
      units: storeGoods?.[good] ?? 0,
      usableUnits: world.life!.foodShelfLife ? freshFoodQuantity(world, marketId, good) : storeGoods?.[good] ?? 0,
      nextExpiry: world.life!.foodShelfLife ? nextFoodExpiry(world, marketId, good) ?? null : null,
      priceCents: world.life!.markets[marketId]?.prices[good] ?? null,
    }])), };
  const entry = trace;
  const before = simulation.householdFoodMetrics();
  try {
    const outcome = update.call(this, citizen, brain, context, emergency);
    const after = simulation.householdFoodMetrics();
    entry.patchedActivity = outcome.patch.activity;
    entry.budgetCalls = after.budgetCalls - before.budgetCalls;
    entry.recoveryFailures = outcome.commands.flatMap(command => command.type === 'recovery.actor'
      ? command.actor.failures.filter(failure => failure.at === world.time) : []);
    entry.commands = outcome.commands.map(command => command.type === 'mobility.travel'
      ? { type: command.type, id: command.journey.id, purpose: command.journey.purpose, target: command.journey.destinationId, eta: command.journey.eta }
      : { type: command.type });
    rows.push(entry);
    return outcome;
  } finally { trace = undefined; }
};

try {
  assert.deepEqual(await digest(), { sha256: origin.portableSha256, bytes: origin.portableBytes });
  for (let hour = 0; hour < 24; hour++) simulation.advance(60, { interruptible: false });
  const final = await digest();
  const sameFinalCheckpoint = final.sha256 === expected.portableSha256 && final.bytes === expected.portableBytes;
  if (mode === 'reference') assert(sameFinalCheckpoint, 'Reference replay diverged from the confirmed checkpoint');
  assertWorldIntegrity(world);
  assertConserved(world, manifest.initialTotals);
  assert.deepEqual(simulation.bus.errors, []);
  await writeFile(output, JSON.stringify({ status: 'PASSED', directory, source, workload: manifest.config.workload,
    actorId, mode, origin, referenceEndpoint: expected, sameFinalCheckpoint, final, rows }, null, 2) + '\n', { flag: 'wx' });
} finally {
  hooks.updateCitizen = update;
  hooks.decide = decide;
  hooks.activityFor = activityFor;
  if (budget && planBudget) budget.plan = planBudget;
  simulation.dispose();
}
