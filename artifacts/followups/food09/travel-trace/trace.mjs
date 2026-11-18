/** Observes actual Phase 09 decisions and resolver commits on the frozen source.
 * Run with cwd at the frozen checkout and a fresh output path.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = path => import(pathToFileURL(resolve(path)));
const { Simulation } = await load('packages/simulation/src/runtime.ts');
const { CheckpointStore, assertWorldIntegrity } = await load('packages/core/src/index.ts');
const { NodeCheckpointStorage, nodeSha256 } = await load('tools/storage/node.ts');
const { assertConserved, socioeconomicMetrics, sourceProvenance } = await load('tools/benchmark/phase05-common.ts');
const { ReadOnlyHistoricalStorage09, selectHistoricalBoundary09 } = await load('tools/benchmark/phase09-historical.ts');

const [input, output, day = '4', duration = '300', ids = 'npc-01051,npc-01041,npc-00961,npc-00956,npc-01047', expectedRuntime] = process.argv.slice(2);
assert(input && output, 'Usage: trace.mjs RUN_DIRECTORY FRESH_JSON [DAY] [MINUTES] [CSV_ACTOR_IDS] [EXPECTED_RUNTIME_SHA256]');
const directory = await realpath(input), actors = new Set(ids.split(','));
const minutes = Number(duration);
assert(Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 1440);
assert(actors.size > 0 && actors.size <= 12);
assert(relative(directory, await realpath(resolve(output, '..'))).startsWith('..'), 'Report must remain outside the input run');
const { boundary, manifest, manifestSha256 } = await selectHistoricalBoundary09(directory, { prefixDay: Number(day) });
const storage = new ReadOnlyHistoricalStorage09(new NodeCheckpointStorage(join(directory, 'checkpoints')));
const store = new CheckpointStore(storage, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
assert.equal(await storage.active(boundary.slot), boundary.commitId);
const sourceFiles = ['packages/simulation/src/population/engine.ts', 'packages/simulation/src/recovery/engine.ts', 'packages/core/src/recovery/planning.ts'];
const hashSources = async () => Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, await nodeSha256(await readFile(path))])));
const source = await hashSources();
const runtime = await sourceProvenance();
assert.equal(runtime.runtimeSha256, expectedRuntime ?? manifest.source.runtimeSha256, 'Observer checkout must match the selected source');
const sim = await Simulation.fromCheckpoint(store, boundary.slot);
assert(sim?.recovery.enabled, 'Expected recovery enabled on the historical checkpoint');
const events = [], points = [];
const world = sim.world;
const digest = async () => {
  const hash = createHash('sha256');
  const { bytes } = await sim.exportSave({ write(buffer) { hash.update(buffer); } });
  return { sha256: hash.digest('hex'), bytes };
};
const integrity = () => {
  assertWorldIntegrity(world);
  assertConserved(world, manifest.initialTotals);
  assert.deepEqual(sim.bus.errors, []);
};
const shortMeal = recovery => recovery && {
  active: !recovery.subgoals.length || recovery.subgoals.some(goal => !['completed', 'abandoned'].includes(goal.status)),
  objective: recovery.objective?.action,
  latest: [...recovery.failures].reverse().find(failure => failure.action === 'eat'),
  nextAt: recovery.nextAt,
};
const actorState = id => {
  const a = world.citizens[id];
  assert(a);
  return { position: a.position, activity: a.activity, needs: a.needs, homeId: a.homeId, workplaceId: a.workplaceId,
    lastUpdateAt: a.lastUpdateAt, nextDecisionAt: a.nextDecisionAt, currentMealMemory: shortMeal(world.recovery?.actors[id]) };
};
const originalDecide = sim.population.decide;
const originalGate = sim.recovery.mayAttemptMeal;
const originalContext = sim.recovery.context;
const interesting = new Set(['mobility.travel', 'mobility.arrive', 'mobility.cancel', 'economic.purchase', 'economic.consume', 'economic.payroll', 'recovery.actor']);
let captureGateContext;
let unsubscribe;
try {
  integrity();
  const initial = await digest();
  assert.deepEqual(initial, { sha256: boundary.portableSha256, bytes: boundary.portableBytes });
  points.push({ at: world.time, city: socioeconomicMetrics(world), actors: [...actors].map(id => ({ id, ...actorState(id) })) });
  sim.recovery.context = function (...args) {
    const ctx = originalContext.apply(this, args);
    if (ctx !== undefined && captureGateContext?.id === args[0]) {
      captureGateContext.context = { signals: ctx.signals, cashCents: ctx.cashCents, ownedFood: ctx.ownedFood, options: ctx.options.filter(o => o.kind === 'buy-known') };
    }
    return ctx;
  };
  sim.recovery.mayAttemptMeal = function (id, staged) {
    if (!actors.has(id)) return originalGate.call(this, id, staged);
    const gate = { kind: 'mealGate', at: world.time, id, context: null };
    captureGateContext = gate;
    try {
      const allowed = originalGate.call(this, id, staged);
      events.push({ ...gate, allowed, memory: shortMeal(staged ?? world.recovery?.actors[id]), position: world.citizens[id].position });
      return allowed;
    } finally { captureGateContext = undefined; }
  };
  sim.population.decide = function (citizen, brain, ctx) {
    const result = originalDecide.call(this, citizen, brain, ctx);
    if (actors.has(citizen.id)) events.push({ kind: 'decision', at: world.time, id: citizen.id, brain, hunger: citizen.needs.hunger, energy: citizen.needs.energy,
      position: citizen.position, previousActivity: citizen.activity, isWorkTime: ctx.isWorkTime, foodProductionOpportunity: ctx.foodProductionOpportunity ?? false,
      storm: ctx.storm, blockedMeal: ctx.blockedMeal ?? false, decision: result });
    return result;
  };
  unsubscribe = sim.bus.on('world.changed', event => {
    if (!event.commands.some(command => interesting.has(command))) return;
    for (const id of event.actorIds ?? []) {
      if (!actors.has(id)) continue;
      const j = world.mobility?.journeys[id];
      events.push({ kind: 'committed', at: event.at, id, source: event.source, revision: event.revision, commands: event.commands.filter(c => interesting.has(c)),
        ...(j ? { journey: { id: j.id, startedAt: j.startedAt, eta: j.eta, status: j.status, purpose: j.purpose, destinationId: j.destinationId } } : {}),
        ...actorState(id) });
    }
  });
  for (let elapsed = 0; elapsed < minutes;) {
    const step = Math.min(30, minutes - elapsed);
    sim.advance(step, { interruptible: false });
    elapsed += step;
    assert.deepEqual(sim.bus.errors, []);
    points.push({ at: world.time, city: socioeconomicMetrics(world), actors: [...actors].map(id => ({ id, ...actorState(id) })) });
  }
  assert.equal(world.time, boundary.time + minutes);
  integrity();
  const final = await digest();
  assert.deepEqual(await hashSources(), source);
  assert.equal(await storage.active(boundary.slot), boundary.commitId);
  assert.equal(await nodeSha256(await readFile(join(directory, 'progress.json'))), manifestSha256);
  await writeFile(output, JSON.stringify({ status: 'PASSED', directory, boundary, manifestSource: manifest.source, runtime, source, initial, final, minutes, actors: [...actors], points, events }) + '\n', { flag: 'wx' });
} finally {
  unsubscribe?.();
  sim.population.decide = originalDecide;
  sim.recovery.mayAttemptMeal = originalGate;
  sim.recovery.context = originalContext;
  sim.dispose();
}
