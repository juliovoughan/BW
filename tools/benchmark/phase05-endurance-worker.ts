import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { assertWorldIntegrity, parseSave, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation, type SimulationOptions } from '@blackwater/simulation';
import { CheckpointStore } from '../../packages/core/src/storage/checkpoint';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile } from '../storage/node';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { normalizedSaveDigest } from './canonical-save';
import { assertConserved, conservedTotals, memorySample, observeGc, measuredPeak, socioeconomicMetrics, sourceProvenance, type MemorySample } from './phase05-common';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 90);
const splitDays = integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2))), mode = args.get('mode'), workload = args.get('workload') ?? 'phase05';
if (!population || !days || splitDays > days || !['continuous', 'prefix', 'resumed'].includes(mode ?? '') || !['phase04', 'phase05'].includes(workload)) throw new Error('Invalid endurance configuration.');
const seed = args.get('seed') ?? 'phase05-endurance-v1', output = args.get('output'), checkpoint = args.get('checkpoint');
if (!output?.endsWith('.json') || !checkpoint) throw new Error('Output JSON and checkpoint paths are required.');
const checkpointFormat = args.get('checkpoint-format') ?? 'segmented';
if (!['segmented', 'json'].includes(checkpointFormat)) throw new Error('Invalid checkpoint format.');
const store = checkpointFormat === 'segmented' ? new CheckpointStore(new NodeCheckpointStorage(checkpoint), nodeSha256, { cacheBytes: 0, maxSegmentBytes: 524288 }) : undefined;
await mkdir(dirname(output), { recursive: true });
const source = await sourceProvenance();
const started = performance.now(), gc = observeGc(), stages: { stage: string; memory: MemorySample }[] = [];
const mark = (stage: string) => stages.push({ stage, memory: memorySample() });
mark('before-initialization');
let simulation: Simulation;
if (mode === 'resumed') {
  const loadAt = performance.now();
  const loaded = store ? await Simulation.fromCheckpoint(store, 'endurance') : Simulation.fromSave(parseSave(await readFile(checkpoint, 'utf8')));
  if (!loaded) throw new Error('No committed endurance checkpoint to restore.'); simulation = loaded;
  mark(`after-checkpoint-load-${(performance.now() - loadAt).toFixed(3)}ms`);
} else simulation = createSimulation({ seed, population, workload } as SimulationOptions);
if (workload === 'phase05' && !Reflect.get(simulation.world, 'economics')) throw new Error('Runtime did not initialize requested phase05 economy.');
mark('after-initialization');
const initialTotals = mode === 'resumed' ? JSON.parse(args.get('initial-totals') ?? 'null') as ReturnType<typeof conservedTotals> : conservedTotals(simulation.world);
assert.ok(initialTotals); assertConserved(simulation.world, initialTotals);
const samples: Record<string, unknown>[] = [], startDay = mode === 'resumed' ? splitDays : 0, endDay = mode === 'prefix' ? splitDays : days;
let checkpointWrite: { elapsedMs: number; result: unknown } | undefined;
for (let day = startDay + 1; day <= endDay; day++) {
  const before = simulation.world.time, at = performance.now(); simulation.advance(1440, { interruptible: false }); const advanceMs = performance.now() - at;
  assert.equal(simulation.world.time, before + 1440); assertConserved(simulation.world, initialTotals); assert.deepEqual(simulation.bus.errors, []);
  if (day % 10 === 0 || day === endDay) assertWorldIntegrity(simulation.world);
  const development = simulation.world.life!.development!;
  const memory = memorySample(); stages.push({ stage: `day-${day}`, memory });
  samples.push({ mode, day, advanceMs, time: simulation.world.time, pendingTasks: simulation.scheduler.pending.length, maxQueue: simulation.scheduler.metrics.maxQueue, memory,
    decisions: simulation.world.stats.decisions, metrics: socioeconomicMetrics(simulation.world), receipts: Object.keys(development.receipts).length + (development.receiptArchive?.count ?? 0), pendingEvidence: development.pending.length });
  if (day % 5 === 0 || day === endDay) {
    console.log(`${mode} ${population} NPCs ${day}/${days} days; ${simulation.world.society?.stats.encounters ?? 0} encounters; ${samples.at(-1)!.pendingTasks} pending tasks`);
    await writeFile(`${output}.partial.json`, JSON.stringify({ status: 'running', mode, population, days, completedDays: day, samples, stages }, null, 2) + '\n');
  }
  await setImmediate();
}
assertWorldIntegrity(simulation.world); assertConserved(simulation.world, initialTotals); assert.equal(simulation.world.life!.development!.pending.length, 0);
const view: SaveSnapshot = { formatVersion: 1, world: simulation.world, rng: simulation.rng.snapshot(), scheduler: simulation.scheduler.snapshot() };
if (mode === 'prefix') {
  const writeAt = performance.now(); mark('before-checkpoint-write');
  const result = store ? await simulation.checkpoint(store, 'endurance') : await writeSaveFile(checkpoint, view, { chunkBytes: 65536 });
  checkpointWrite = { result, elapsedMs: performance.now() - writeAt }; mark('after-checkpoint-write');
}
const digestAt = performance.now(), digest = normalizedSaveDigest(view), digestMs = performance.now() - digestAt; mark('after-final-digest');
await setImmediate();
const finalSource = await sourceProvenance(); assert.equal(finalSource.runtimeSha256, source.runtimeSha256, 'Runtime source changed while endurance worker was running.');
const report = { at: new Date().toISOString(), source, mode, workload, seed, population, days, splitDays, startDay, completedDay: endDay, checkpointFormat, totalVerificationMs: performance.now() - started,
  normalizedSha256: digest.sha256, final: { time: simulation.world.time, saveBytes: digest.bytes, stats: { ...simulation.world.stats }, ...socioeconomicMetrics(simulation.world) }, initialTotals,
  checkpointWrite, digestMs, memoryPeak: measuredPeak(stages.map(s => s.memory)), gc: { ...gc.summary(), events: gc.events }, stages, samples,
  assertions: ['Requested duration completed', 'Money, bread/flour/cargo equivalents and water conserved daily including exterior/away citizens', 'No event-bus errors', 'Full integrity audited every ten days and at completion', 'No pending development evidence at completion'],
  limitations: ['Each worker owns only one live engine. Prefix exits before resumed worker loads.', 'Segmented checkpoint uses immutable bounded pages and an atomic active pointer; JSON uses bounded writes and atomic rename. Neither claims absolute power-loss durability.', checkpointFormat === 'segmented' ? 'Segmented load reconstructs the complete operational world once, with detached ownership and no second whole-world copy; this is not selectively paged simulation.' : 'Legacy JSON load parses the complete string and performs detached runtime migration; stage memory includes those copies.', 'The final digest normalizes receipt representation only and includes every other world/RNG/scheduler field.', 'Heap peak measurements are synchronous-stage endpoints; OS maxRSS is the complete process peak.'] };
await writeFile(output, JSON.stringify(report, null, 2) + '\n'); await rm(`${output}.partial.json`, { force: true });
gc.stop(); simulation.dispose(); console.log(JSON.stringify({ mode, population, days, normalizedSha256: digest.sha256, maxRssBytes: report.memoryPeak.processMaxRssBytes }));
