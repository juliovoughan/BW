import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { CheckpointStore, assertWorldIntegrity, incomingShipments } from '@blackwater/core';
import { Simulation, FoodSupplyChainDiagnostics, externalFreightQuote } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';

const args = argumentsMap(), experiment = args.get('experiment') ?? 'none', directory = args.get('checkpoint-store');
if (!['none', 'materials', 'paid-flour'].includes(experiment) || !directory) throw new Error('Use --checkpoint-store PATH --experiment none|materials|paid-flour.');
const output = await mutableReportOutput(args.get('output') ?? `artifacts/runs/phase-07/food-intervention-${experiment}.json`);
await mkdir(dirname(output), { recursive: true });
const store = new CheckpointStore(new NodeCheckpointStorage(directory), nodeSha256, { cacheBytes: 0, maxSegmentBytes: 524288 });
const sim = await Simulation.fromCheckpoint(store, args.get('slot') ?? 'endurance');
if (!sim?.world.industry) throw new Error('A Phase06 checkpoint is required.');
const source = await sourceProvenance(), started = performance.now(), initial = conservedTotals(sim.world),
  observer = new FoodSupplyChainDiagnostics(sim.world, sim.bus), duration = integerArgument(args, 'minutes', 1440),
  interval = integerArgument(args, 'sample-minutes', 120), initialTime = sim.world.time, commands: unknown[] = [], samples = [observer.sample()];
const initialHash = createHash('sha256'); await sim.exportSave({ write(bytes) { initialHash.update(bytes); } });
const initialSha256 = initialHash.digest('hex');
async function report(status: string, extra: Record<string, unknown> = {}) {
  await writeFile(`${output}.tmp`, JSON.stringify({ status, at: new Date().toISOString(), source, experiment, initialTime,
    requestedMinutes: duration, completedMinutes: sim!.world.time - initialTime, initialSha256, initialTotals: initial,
    command: [process.execPath, ...process.argv.slice(1)], elapsedMs: performance.now() - started, commands, samples,
    limitations: ['A controlled intervention using existing paid freight/procurement APIs; it is not an automatic economic correction.',
      'This is a causal functional comparison, not an isolated performance benchmark.'], ...extra }, null, 2) + '\n');
  await rename(`${output}.tmp`, output);
}
try {
  for (let completed = 0; completed < duration;) {
    for (const business of Object.values(sim.world.economics!.businesses).sort((a,b) => a.id < b.id ? -1 : 1)) {
      if (business.status !== 'operating') continue;
      if (experiment === 'materials' && business.effectiveDemand > business.potentialFoodPerDay * 1.08 && business.ovens < sim.world.economics!.settings.maxOvens && business.project?.status !== 'building' && (sim.world.life!.inventories[business.id]?.oven ?? 0) > 0) {
        const result = sim.industry!.procure(business.id, 'building-material', sim.world.economics!.settings.materialsPerOven);
        commands.push({ at: sim.world.time, operation: 'local-material-procurement', buyer: business.id, result });
      }
      if (experiment === 'paid-flour') {
        const stock = sim.world.life!.inventories[business.id]?.flour ?? 0,
          outside = Object.values(sim.world.transport!.orders).reduce((n,o) => n + (o.status === 'in-transit' && o.marketId === business.id && o.goodId === 'flour' && o.direction === 'import' ? o.cargoQuantity : 0),0),
          missing = Math.max(0, Math.ceil(business.inputTarget) - stock - outside - incomingShipments(sim.world,business.id,'flour')),
          first = externalFreightQuote(sim.world,business.id,'flour',1), quantity = Math.min(10000,missing,first.availableQuantity,first.capacityQuantity,first.affordableQuantity);
        if (quantity > 0) { const quote = externalFreightQuote(sim.world,business.id,'flour',quantity); if (quote.ok && quote.landedUnitCents < business.expectedPriceCents * 2) commands.push({ at: sim.world.time, operation: 'paid-flour-import', buyer: business.id, quantity, result: sim.transport!.import(business.id,'flour',quantity) }); }
      }
    }
    const chunk = Math.min(interval,duration-completed); sim.advance(chunk,{ interruptible:false }); completed += chunk;
    assertConserved(sim.world,initial); assertWorldIntegrity(sim.world);
    if(sim.bus.errors.length)throw new Error(sim.bus.errors.map(error=>error.message).join('; '));
    samples.push(observer.sample()); await report('INCOMPLETE');
    console.log(JSON.stringify({ experiment, completedMinutes:completed, hungerAtLeast90:samples.at(-1)!.hungerAtLeast90, projects:sim.world.economics!.stats.projectsStarted }));
    await new Promise<void>(done=>setImmediate(done));
  }
  const hash = createHash('sha256'); const exported = await sim.exportSave({write(bytes){hash.update(bytes);}});
  await report('PASSED',{ finalSha256:hash.digest('hex'), completeLogicalBytes:exported.bytes, finalTotals:conservedTotals(sim.world) });
} catch(error) { await report('FAILED_RUNTIME',{error:error instanceof Error?{message:error.message,stack:error.stack}:String(error)});throw error; }
finally {observer.dispose();sim.dispose();}
