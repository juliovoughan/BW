import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertWorldIntegrity, compactSave, expandSaveReceipts, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 90);
const split = integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2)));
if (days < 1 || split > days) throw new Error('Invalid endurance duration/checkpoint.');
const seed = args.get('seed') ?? 'phase04-endurance-v1', output = args.get('output') ?? `artifacts/phases/phase-04/endurance-${population}-${days}d.json`;
const money = (s: Simulation) => Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const food = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, goods) => n + (goods.bread ?? 0) + 2 * (goods.flour ?? 0), 0) + s.world.life!.stats.consumed
  + Object.values(s.world.transport?.orders ?? {}).reduce((n, o) => n + o.cargoQuantity * (o.goodId === 'bread' ? 1 : o.goodId === 'flour' ? 2 : 0), 0);
const started = performance.now(), samples: Record<string, unknown>[] = [];
const water = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, goods) => n + (goods.water ?? 0), 0) + Object.values(s.world.transport?.orders ?? {}).reduce((n, o) => n + (o.goodId === 'water' ? o.cargoQuantity : 0), 0);
let initialMoney = 0, initialFood = 0, initialWater = 0;
let compaction: ReturnType<typeof compactSave>['stats'] | undefined;
function day(s: Simulation, dayIndex: number, mode: string): void {
  const before = s.world.time, at = performance.now(); s.advance(1440, { interruptible: false }); const advanceMs = performance.now() - at;
  assert.equal(s.world.time, before + 1440, 'Task budget must not silently truncate endurance.');
  assert.equal(money(s), initialMoney); assert.equal(food(s), initialFood); assert.equal(water(s), initialWater); assert.deepEqual(s.bus.errors, []);
  if (dayIndex % 10 === 0 || dayIndex === days) assertWorldIntegrity(s.world);
  const development = s.world.life!.development!;
  samples.push({ mode, day: dayIndex, advanceMs, time: s.world.time, pendingTasks: s.scheduler.pending.length, maxQueue: s.scheduler.metrics.maxQueue,
    heapMiB: process.memoryUsage().heapUsed / 1024 ** 2, rssMiB: process.memoryUsage().rss / 1024 ** 2,
    decisions: s.world.stats.decisions, events: s.world.stats.events, social: { ...s.world.society!.stats }, autonomy: { ...s.world.autonomy!.stats },
    receipts: Object.keys(development.receipts).length + (development.receiptArchive?.count ?? 0), pendingEvidence: development.pending.length, freight: { ...s.world.transport!.stats } });
  if (dayIndex % 10 === 0 || dayIndex === days) console.log(`${mode} ${population} NPCs: ${dayIndex}/${days} days; ${s.world.society!.stats.encounters} social encounters`);
}
const direct = createSimulation({ seed, population, workload: 'phase04' }); initialMoney = money(direct); initialFood = food(direct);
initialWater = water(direct);
for (let d = 1; d <= days; d++) day(direct, d, 'continuous');
const normalized = (s: Simulation) => serializeSave(expandSaveReceipts(s.snapshot()));
const directText = normalized(direct), continuousHash = createHash('sha256').update(directText).digest('hex');
const final = { time: direct.world.time, saveBytes: Buffer.byteLength(directText), stats: { ...direct.world.stats }, social: { ...direct.world.society!.stats }, autonomy: { ...direct.world.autonomy!.stats }, ecology: { ...direct.world.ecology!.stats }, transport: { ...direct.world.transport!.stats } };
direct.dispose();
let replay = createSimulation({ seed, population, workload: 'phase04' });
for (let d = 1; d <= days; d++) {
  day(replay, d, 'checkpointed');
  if (d === split) {
    const checkpoint = replay.snapshot(), compacted = compactSave(checkpoint); compaction = compacted.stats;
    const restored = Simulation.fromSave(parseSave(serializeSave(compacted.save)));
    assert.deepEqual(restored.scheduler.snapshot(), replay.scheduler.snapshot());
    replay.dispose(); replay = restored;
  }
}
const resumedHash = createHash('sha256').update(normalized(replay)).digest('hex');
assert.equal(resumedHash, continuousHash, 'Compacted save/load must preserve every future consequence.');
assert.equal(replay.world.life!.development!.pending.length, 0); assertWorldIntegrity(replay.world);
const report = { at: new Date().toISOString(), command: ['tsx tools/benchmark/phase04-endurance.ts', ...process.argv.slice(2)].join(' '), seed, workload: 'phase04-expanded-v1', population, days, splitDays: split,
  totalVerificationMs: performance.now() - started, normalizedContinuousSha256: continuousHash, normalizedResumedSha256: resumedHash, final, compaction, samples,
  assertions: ['Full requested duration completed', 'Money and bread/flour/cargo equivalents and water conserved every day', 'No event-bus errors', 'Full integrity audited every ten days and at completion', 'Pending scheduler tasks retained exactly at checkpoint', 'Continuous and compacted checkpoint replay have identical normalized final saves', 'No pending development evidence at completion'],
  limitations: ['Memory is process-wide, including temporary snapshots and previous worlds. No forced GC.', 'Receipt ordering/encoding is normalized losslessly for comparison; no gameplay state is omitted.', 'No Android hardware or rendering is measured.'] };
await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ population, days, totalVerificationMs: report.totalVerificationMs, continuousHash, resumedHash, final }, null, 2)); replay.dispose();
