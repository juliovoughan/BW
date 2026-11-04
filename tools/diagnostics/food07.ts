import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { CheckpointStore, assertWorldIntegrity, parseSave } from '@blackwater/core';
import { FoodSupplyChainDiagnostics, Simulation, type FoodSupplyChainSample, type SimulationWorkload } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { assertConserved, conservedTotals, memorySample, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';

const args = argumentsMap(), population = integerArgument(args, 'population', 3000), days = integerArgument(args, 'days', 15),
  minutes = integerArgument(args, 'minutes', days * 1440), interval = integerArgument(args, 'sample-minutes', 60), seed = args.get('seed') ?? 'phase06-endurance-v1';
const workload = args.get('workload') ?? 'phase06';
if (!['phase05', 'phase06'].includes(workload) || interval < 1 || minutes < 0) throw new Error('Invalid food-diagnostics workload or interval.');
const output = await mutableReportOutput(args.get('output') ?? `artifacts/runs/phase-07/food-${population}-${minutes}m.json`);
await mkdir(dirname(output), { recursive: true });
const source = await sourceProvenance(), started = performance.now(), stages: { stage: string; memory: ReturnType<typeof memorySample> }[] = [];
let simulation: Simulation | undefined;
if (args.has('checkpoint-store')) {
  const store = new CheckpointStore(new NodeCheckpointStorage(resolve(args.get('checkpoint-store')!)), nodeSha256,
    { cacheBytes: 0, maxSegmentBytes: integerArgument(args, 'segment-bytes', 524288) });
  simulation = await Simulation.fromCheckpoint(store, args.get('slot') ?? 'endurance');
  if (!simulation) throw new Error('Requested checkpoint does not exist.');
} else if (args.has('save')) simulation = Simulation.fromSave(parseSave(await readFile(args.get('save')!, 'utf8')));
else simulation = Simulation.create({ seed, population, workload: workload as SimulationWorkload });
const sim = simulation, diagnostics = new FoodSupplyChainDiagnostics(sim.world, sim.bus), initial = conservedTotals(sim.world), initialTime = sim.world.time;
const initialHash = createHash('sha256');
const initialExport = await sim.exportSave({ write(chunk) { initialHash.update(chunk); } });
const initialPortableSha256 = initialHash.digest('hex');
const samples: FoodSupplyChainSample[] = [diagnostics.sample()];
const writeReport = async (status: string, extra: Record<string, unknown> = {}) => {
  const temporary = `${output}.tmp`;
  await writeFile(temporary, JSON.stringify({ status, at: new Date().toISOString(), source, seed: sim.world.seed, populationInitial: population,
    workload: sim.world.simulationConfig?.workload, requestedMinutes: minutes, completedMinutes: sim.world.time - initialTime, initialTime,
    sampleIntervalMinutes: interval, elapsedMs: performance.now() - started, command: [process.execPath, ...process.argv.slice(1)],
    samples, stages, initialTotals: initial, initialPortableSha256, initialPortableBytes: initialExport.bytes, ...extra }, null, 2) + '\n');
  await rename(temporary, output);
};
let status = 'INCOMPLETE';
try {
  for (let completed = 0; completed < minutes;) {
    const chunk = Math.min(interval, minutes - completed), at = performance.now();
    sim.advance(chunk, { interruptible: false }); completed += chunk;
    assertConserved(sim.world, initial); if (sim.bus.errors.length) throw new Error(sim.bus.errors.map(error => error.message).join('; '));
    const sample = diagnostics.sample(); samples.push(sample);
    stages.push({ stage: `minute-${completed}`, memory: memorySample() });
    if (completed % 1440 === 0 || completed === minutes) {
      assertWorldIntegrity(sim.world); await writeReport(status);
      console.log(JSON.stringify({ completedMinutes: completed, at: sim.world.time, hungerAtLeast90: sample.hungerAtLeast90, residents: sample.residents,
        consumedUnits: sample.consumption.consumedUnits, advanceMs: performance.now() - at }));
    }
    const maximumMs = integerArgument(args, 'max-seconds', 0) * 1000;
    if (maximumMs > 0 && performance.now() - started >= maximumMs) { status = 'TIMED_OUT'; break; }
    await new Promise<void>(done => setImmediate(done));
  }
  if (sim.world.time - initialTime === minutes) status = 'PASSED';
  const sourceAtCompletion = await sourceProvenance();
  const sourceUnchanged = sourceAtCompletion.runtimeSha256 === source.runtimeSha256;
  // A controller/source change is not evidence that the engine failed. Retain
  // the completed observations but do not certify a mixed-source experiment.
  if (!sourceUnchanged && status === 'PASSED') status = 'INCOMPLETE';
  const hash = createHash('sha256'), exported = await sim.exportSave({ write(chunk) { hash.update(chunk); } });
  await writeReport(status, { finalPortableSha256: hash.digest('hex'), completeLogicalBytes: exported.bytes, finalTotals: conservedTotals(sim.world),
    sourceVerification: { unchanged: sourceUnchanged, atCompletion: sourceAtCompletion, ...(sourceUnchanged ? {} : { reason: 'Runtime source changed on disk during this diagnostic. Logical duration completed, but a frozen-source reproduction remains required.' }) },
    assertions: ['Per-sample conserved money, food equivalents, water, capital and industrial goods', 'Daily full world integrity', 'No event-bus errors', 'Read-only observer performs no RNG, resolver or scheduler operations'] });
} catch (error) {
  await writeReport('FAILED_RUNTIME', { error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error) });
  throw error;
} finally { diagnostics.dispose(); sim.dispose(); }
