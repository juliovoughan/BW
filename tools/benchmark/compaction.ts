import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { arch, cpus, platform, totalmem } from 'node:os';
import { compactSave, expandSaveReceipts, parseSave, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap();
const seed = args.get('seed') ?? 'phase04-compaction-v1';
const population = integerArgument(args, 'population', 300), minutes = integerArgument(args, 'minutes', 8 * 1440);
const runs = integerArgument(args, 'runs', 5), futureMinutes = integerArgument(args, 'future-minutes', 1440);
if (runs < 1) throw new Error('--runs must be positive.');
const workload = args.get('workload') ?? 'phase03';
if (!['phase03', 'phase04'].includes(workload)) throw new Error('--workload must be phase03 or phase04.');
const output = args.get('output') ?? 'artifacts/phases/phase-04/compaction.json';
let snapshot: SaveSnapshot;
if (args.has('input')) snapshot = parseSave(await readFile(args.get('input')!, 'utf8'));
else {
  const simulation = createSimulation({ seed, population, workload: workload as 'phase03' | 'phase04' });
  simulation.advance(minutes, { interruptible: false });
  assert.deepEqual(simulation.bus.errors, []);
  snapshot = simulation.snapshot(); simulation.dispose();
}
const initial = serializeSave(snapshot), inputSha256 = createHash('sha256').update(initial).digest('hex');
const warmup = compactSave(snapshot);
parseSave(serializeSave(snapshot)); parseSave(serializeSave(warmup.save));
const measured: { run: number; entireCompactionMs: number; beforeSerializationMs: number; afterSerializationMs: number; beforeLoadMs: number; afterLoadMs: number; processHeapUsedMiB: number }[] = [];
let compacted = warmup;
for (let index = 0; index < runs; index++) {
  const compactStart = performance.now(); compacted = compactSave(snapshot); const entireCompactionMs = performance.now() - compactStart;
  const beforeStart = performance.now(), before = serializeSave(snapshot), beforeSerializationMs = performance.now() - beforeStart;
  const afterStart = performance.now(), after = serializeSave(compacted.save), afterSerializationMs = performance.now() - afterStart;
  const beforeLoad = performance.now(); parseSave(before); const beforeLoadMs = performance.now() - beforeLoad;
  const afterLoad = performance.now(); parseSave(after); const afterLoadMs = performance.now() - afterLoad;
  measured.push({ run: index + 1, entireCompactionMs, beforeSerializationMs, afterSerializationMs, beforeLoadMs, afterLoadMs, processHeapUsedMiB: process.memoryUsage().heapUsed / 1024 ** 2 });
}
const compactedText = serializeSave(compacted.save);
const control = Simulation.fromSave(parseSave(initial)), restored = Simulation.fromSave(parseSave(compactedText));
assert.deepEqual(restored.scheduler.snapshot(), control.scheduler.snapshot());
control.advance(futureMinutes, { interruptible: false }); restored.advance(futureMinutes, { interruptible: false });
assert.deepEqual(control.bus.errors, []); assert.deepEqual(restored.bus.errors, []);
const normalizeHash = (save: SaveSnapshot) => createHash('sha256').update(serializeSave(expandSaveReceipts(save))).digest('hex');
const controlFutureSha256 = normalizeHash(control.snapshot()), compactFutureSha256 = normalizeHash(restored.snapshot());
assert.equal(compactFutureSha256, controlFutureSha256, 'Compaction changed future consequences.');
assert.equal(createHash('sha256').update(serializeSave(snapshot)).digest('hex'), inputSha256, 'Compaction mutated its input.');
const summary = (name: keyof typeof measured[number]) => {
  const sorted = measured.map(row => row[name]).sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
};
const report = {
  at: new Date().toISOString(), command: ['tsx tools/benchmark/compaction.ts', ...process.argv.slice(2)].join(' '),
  hardware: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryGiB: totalmem() / 1024 ** 3 },
  input: { source: args.get('input') ?? 'generated world', seed: snapshot.world.seed, population: Object.keys(snapshot.world.citizens).length, time: snapshot.world.time, generatedMinutes: args.has('input') ? undefined : minutes, workload: snapshot.world.society ? 'phase04' : 'phase03', sha256: inputSha256 },
  methodology: { warmups: 1, measurements: runs, futureMinutes, note: 'Same detached snapshot in every measurement. Serialization includes integrity validation; loading includes parse, validation and compatible migrations. No forced GC, process heap is not isolated per snapshot. Timing metrics are not canonical state. Only exact development receipt IDs are consolidated; ledger, memories, society, plans and scheduler remain unchanged.' },
  compaction: compacted.stats, measurements: measured,
  summary: { entireCompactionMs: summary('entireCompactionMs'), beforeSerializationMs: summary('beforeSerializationMs'), afterSerializationMs: summary('afterSerializationMs'), beforeLoadMs: summary('beforeLoadMs'), afterLoadMs: summary('afterLoadMs') },
  futureEquivalence: { passed: true, normalizedControlSha256: controlFutureSha256, normalizedCompactedSha256: compactFutureSha256, pendingTasksBefore: snapshot.scheduler.tasks.length, pendingTasksAfter: compacted.save.scheduler.tasks.length },
  assertions: ['input snapshot unchanged', 'all pending tasks retained exactly', 'full receipt IDs preserved by reversible encoding', 'future consequences equal after normalized receipt expansion', 'zero event-bus errors'],
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
control.dispose(); restored.dispose();
