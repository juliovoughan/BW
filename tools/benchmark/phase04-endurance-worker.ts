import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertWorldIntegrity, compactSave, parseSave, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { normalizedSaveDigest } from './canonical-save';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 90);
const splitDays = integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2))), mode = args.get('mode');
if (days < 1 || splitDays > days || !['continuous', 'checkpointed'].includes(mode ?? '')) throw new Error('Invalid endurance configuration.');
const seed = args.get('seed') ?? 'phase04-endurance-v1', output = args.get('output');
if (!output?.endsWith('.json')) throw new Error('Worker output must be a JSON path.');
await mkdir(dirname(output), { recursive: true });
const money = (s: Simulation) => Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const food = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, goods) => n + (goods.bread ?? 0) + 2 * (goods.flour ?? 0), 0) + s.world.life!.stats.consumed
  + Object.values(s.world.transport!.orders).reduce((n, o) => n + o.cargoQuantity * (o.goodId === 'bread' ? 1 : o.goodId === 'flour' ? 2 : 0), 0);
const water = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, g) => n + (g.water ?? 0), 0) + Object.values(s.world.transport!.orders).reduce((n, o) => n + (o.goodId === 'water' ? o.cargoQuantity : 0), 0);
let simulation = createSimulation({ seed, population, workload: 'phase04' });
const initialMoney = money(simulation), initialFood = food(simulation), initialWater = water(simulation), started = performance.now();
const samples: Record<string, unknown>[] = [];
let compaction: ReturnType<typeof compactSave>['stats'] | undefined;
function restore(current: Simulation): Simulation {
  const checkpoint = current.snapshot(), packed = compactSave(checkpoint); compaction = packed.stats;
  const restored = Simulation.fromSave(parseSave(serializeSave(packed.save)));
  assert.deepEqual(restored.scheduler.snapshot(), current.scheduler.snapshot()); current.dispose(); return restored;
}
for (let day = 1; day <= days; day++) {
  const before = simulation.world.time, at = performance.now(); simulation.advance(1440, { interruptible: false }); const advanceMs = performance.now() - at;
  assert.equal(simulation.world.time, before + 1440); assert.equal(money(simulation), initialMoney); assert.equal(food(simulation), initialFood); assert.equal(water(simulation), initialWater); assert.deepEqual(simulation.bus.errors, []);
  if (day % 10 === 0 || day === days) assertWorldIntegrity(simulation.world);
  const d = simulation.world.life!.development!;
  samples.push({ mode, day, advanceMs, time: simulation.world.time, pendingTasks: simulation.scheduler.pending.length, maxQueue: simulation.scheduler.metrics.maxQueue,
    heapMiB: process.memoryUsage().heapUsed / 1024 ** 2, rssMiB: process.memoryUsage().rss / 1024 ** 2, decisions: simulation.world.stats.decisions,
    social: { ...simulation.world.society!.stats }, autonomy: { ...simulation.world.autonomy!.stats }, receipts: Object.keys(d.receipts).length + (d.receiptArchive?.count ?? 0), pendingEvidence: d.pending.length, freight: { ...simulation.world.transport!.stats } });
  if (day % 10 === 0 || day === days) {
    console.log(`${mode} ${population} NPCs: ${day}/${days} days; ${simulation.world.society!.stats.encounters} social encounters`);
    await writeFile(`${output}.partial.json`, JSON.stringify({ status: 'running', mode, population, days, completedDays: day, samples }, null, 2) + '\n');
  }
  if (mode === 'checkpointed' && day === splitDays) simulation = restore(simulation);
}
assertWorldIntegrity(simulation.world); assert.equal(simulation.world.life!.development!.pending.length, 0);
const view: SaveSnapshot = { formatVersion: 1, world: simulation.world, rng: simulation.rng.snapshot(), scheduler: simulation.scheduler.snapshot() };
const digest = normalizedSaveDigest(view), world = simulation.world;
const needs = Object.values(world.citizens).reduce((n, c) => ({ hungerSum: n.hungerSum + c.needs.hunger, hungry: n.hungry + Number(c.needs.hunger >= 90), energySum: n.energySum + c.needs.energy }), { hungerSum: 0, hungry: 0, energySum: 0 });
const final = { time: world.time, saveBytes: digest.bytes, stats: world.stats, social: world.society!.stats, autonomy: world.autonomy!.stats, ecology: world.ecology!.stats, transport: world.transport!.stats,
  needs: { meanHunger: needs.hungerSum / population, citizensHungerAtLeast90: needs.hungry, meanEnergy: needs.energySum / population } };
const report = { at: new Date().toISOString(), mode, seed, population, days, splitDays, totalVerificationMs: performance.now() - started, normalizedSha256: digest.sha256, final, compaction, maxRssMiB: process.resourceUsage().maxRSS / 1024, samples,
  assertions: ['Requested duration completed', 'Money, bread/flour/cargo equivalents and water conserved daily', 'No event-bus errors', 'Full integrity audited every ten days and at completion', 'Pending scheduler tasks retained exactly at checkpoint when applicable', 'No pending development evidence at completion'] };
await writeFile(output, JSON.stringify(report, null, 2) + '\n'); await rm(`${output}.partial.json`, { force: true });
console.log(JSON.stringify({ mode, population, days, hash: digest.sha256, maxRssMiB: report.maxRssMiB })); simulation.dispose();
