import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap();
const population = integerArgument(args, 'population', 300);
const days = integerArgument(args, 'days', 8);
if (days < 2) throw new Error('Endurance requires at least two days.');
const seed = args.get('seed') ?? 'endurance-development';
const output = args.get('output') ?? 'artifacts/endurance.json';
const durationMinutes = days * 1440, splitMinutes = (days - 1) * 1440;
const started = performance.now();
const uninterrupted = createSimulation({ seed, population });
const money = (s: Simulation) => Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const foodEquivalent = (s: Simulation) => Object.values(s.world.life!.inventories).reduce((n, goods) => n + (goods.bread ?? 0) + 2 * (goods.flour ?? 0), 0) + s.world.life!.stats.consumed + Object.values(s.world.transport?.orders ?? {}).reduce((n, o) => n + o.cargoQuantity * (o.goodId === 'flour' ? 2 : o.goodId === 'bread' ? 1 : 0), 0);
const initialMoney = money(uninterrupted), initialFood = foodEquivalent(uninterrupted);
uninterrupted.advance(durationMinutes, { interruptible: false });
const directElapsedMs = performance.now() - started;
const checkpointed = createSimulation({ seed, population });
checkpointed.advance(splitMinutes, { interruptible: false });
const checkpoint = serializeSave(checkpointed.snapshot());
const resumed = Simulation.fromSave(parseSave(checkpoint));
resumed.advance(durationMinutes - splitMinutes, { interruptible: false });
const direct = serializeSave(uninterrupted.snapshot()), restored = serializeSave(resumed.snapshot());
assert.equal(restored, direct, 'Save/load replay must be byte-identical.');
for (const simulation of [uninterrupted, checkpointed, resumed]) {
  assertWorldIntegrity(simulation.world);
  assert.equal(money(simulation), initialMoney, 'Money conservation');
  assert.equal(foodEquivalent(simulation), initialFood, 'Bread/flour equivalent conservation');
  assert.deepEqual(simulation.bus.errors, []);
}
assert.ok(uninterrupted.world.life!.stats.trades > 0);
assert.ok(uninterrupted.world.life!.stats.produced > 0);
assert.equal(uninterrupted.world.life!.development!.pending.length, 0);
const report = {
  at: new Date().toISOString(), seed, population, durationMinutes, intermediateSaveAtMinutes: splitMinutes,
  directElapsedMs, totalVerificationMs: performance.now() - started,
  sha256: createHash('sha256').update(direct).digest('hex'), saveBytes: Buffer.byteLength(direct),
  stats: uninterrupted.world.stats, lifeStats: uninterrupted.world.life!.stats,
  development: { ...uninterrupted.world.life!.development!.stats, receipts: Object.keys(uninterrupted.world.life!.development!.receipts).length, pendingEvidence: 0 },
  scheduler: uninterrupted.scheduler.metrics,
  assertions: [
    `${days} days uninterrupted equals ${days - 1} days + JSON save/load + one day byte for byte`,
    'cash conserved', 'bread/flour equivalents conserved including consumption',
    'autonomous purchases and production', 'full integrity in all three worlds',
    'zero event-bus errors', 'development evidence queue fully drained',
  ],
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
for (const simulation of [uninterrupted, checkpointed, resumed]) simulation.dispose();
