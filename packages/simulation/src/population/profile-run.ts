import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, serializeSave } from '@blackwater/core';
import { createSimulation } from '../runtime';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1]!);
const population = Number(args.get('population') ?? '3000'), minutes = Number(args.get('minutes') ?? '1440');
const output = args.get('output') ?? 'artifacts/phases/phase-04/profiling.json';
const sim = createSimulation({ seed: 'blackwater-benchmark-v1', population, workload: 'phase03' });
sim.population.profiling.enabled = true;
const started = performance.now(); sim.advance(minutes, { interruptible: false });
const totalMs = performance.now() - started;
assertWorldIntegrity(sim.world);
if (sim.bus.errors.length) throw new AggregateError(sim.bus.errors);
const serializeStarted = performance.now(), text = serializeSave(sim.snapshot());
const serializationMs = performance.now() - serializeStarted;
const report = { at: new Date().toISOString(), population, minutes, seed: sim.world.seed, workload: 'phase-03-legacy-v1', instrumentation: 'enabled; categories overlap and include wall-clock overhead, totals must not be summed',
  totalMs, serializationMs, stateHash: createHash('sha256').update(text).digest('hex'), saveBytes: Buffer.byteLength(text), stats: sim.world.stats,
  scheduler: sim.scheduler.metrics, profiling: sim.population.profiling.snapshot() };
await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ totalMs, stateHash: report.stateHash, saveBytes: report.saveBytes, stats: report.stats, operations: report.profiling.operations, brains: report.profiling.brains }, null, 2));
sim.dispose();
