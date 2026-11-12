import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { EventBus, StateResolver, WorldScheduler, assertWorldIntegrity, jsonChunks, type WorldEventMap } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, memorySample, observeGc, sourceProvenance } from './phase05-common';

/** A controlled subsystem workload, not a city/day benchmark. Each rent uses the
 * real resolver and complete property validation. No economic rule is replaced. */
const args = argumentsMap(), population = integerArgument(args, 'population', 100);
const warmupPopulation = integerArgument(args, 'warmup-population', 100);
const output = args.get('output');
if (!output || !population) throw new Error('--output and positive --population are required');
const seed = args.get('seed') ?? 'blackwater-phase09-property-v1';
const source = await sourceProvenance(), startedAt = new Date().toISOString();
const gc = observeGc();
async function run(size: number, runSeed: string) {
  let simulation = createSimulation({ population: size, seed: runSeed, workload: 'phase06' });
  const world = simulation.world, rng = simulation.rng.snapshot();
  simulation.dispose(); simulation = undefined!;
  const leases = Object.values(world.property!.leases).filter(lease => lease.status === 'active' && !lease.externalExpenseId).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  world.time = Math.max(...leases.map(lease => lease.nextDueAt));
  const scheduler = new WorldScheduler(world.time), bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus);
  const portable = () => ({ formatVersion: 1, world, rng, scheduler: scheduler.snapshot() });
  function digest() {
    const hash = createHash('sha256'); let bytes = 0;
    for (const chunk of jsonChunks(portable())) { hash.update(chunk); bytes += chunk.byteLength; }
    return { sha256: hash.digest('hex'), bytes };
  }
  assertWorldIntegrity(world);
  const initial = digest(), totals = conservedTotals(world), before = memorySample();
  const at = performance.now(), cpu = process.cpuUsage();
  for (let index = 0; index < leases.length; index++) {
    const lease = leases[index]!;
    const result = resolver.resolve([{ id: `property09:rent:${index}`, source: 'phase09-property-benchmark', priority: 50,
      commands: [{ type: 'property.collect', leaseId: lease.id }] }]);
    assert.equal(result.rejected.length, 0, `Rent rejected: ${JSON.stringify(result.rejected)}`);
    assert.equal(result.accepted.length, 1);
  }
  const cost = process.cpuUsage(cpu), endAt = performance.now(), after = memorySample();
  assertWorldIntegrity(world); assertConserved(world, totals); assert.equal(bus.errors.length, 0);
  const final = digest();
  for (const lease of leases) assert.equal(world.property!.leases[lease.id]!.nextDueAt, lease.nextDueAt + lease.periodMinutes);
  await yieldTurn();
  return { population: size, rents: leases.length, initial, final, logicalAt: world.time,
    wallMs: endAt - at, cpuUserMs: cost.user / 1000, cpuSystemMs: cost.system / 1000, cpuMs: (cost.user + cost.system) / 1000,
    measuredInterval: { startMs: at, endMs: endAt }, memoryBefore: before, memoryAfter: after };
}
if (warmupPopulation) { await run(warmupPopulation, 'blackwater-phase09-property-warmup-v1'); await yieldTurn(); }
const measured = await run(population, seed);
await yieldTurn();
const finalSource = await sourceProvenance();
assert.equal(finalSource.runtimeSha256, source.runtimeSha256, 'Runtime changed during sample');
const events = gc.events.filter(event => event.atMs >= measured.measuredInterval.startMs && event.atMs < measured.measuredInterval.endMs);
gc.stop();
const report = { status: 'PASSED', version: 'phase09-property-v1', startedAt, endedAt: new Date().toISOString(), source,
  command: [process.execPath, ...process.argv.slice(1)], config: { population, seed, workload: 'phase06-initial-rent-collection', warmupPopulation },
  moduleLocations: { core: import.meta.resolve('@blackwater/core'), simulation: import.meta.resolve('@blackwater/simulation') },
  measured, gc: { events, count: events.length, durationMs: events.reduce((n, event) => n + event.durationMs, 0) },
  processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
  limitations: ['Subsystem workload: initial phase06 world, all active legacy-free leases collected once with one real transaction each. This is not a complete simulated day.',
    'Controlled clock advances to rent due time without running other engines. Initial and final hashes cover the complete portable world/RNG/empty scheduler for this defined workload.',
    'Validation, hashing, initialization and warmup are outside measured rent-loop CPU/wall. All contribute to OS process maxRSS.',
    'Endpoint memory samples can miss synchronous peaks. No GC is forced. GC events are filtered by the measured loop interval.',
    'Each invocation is one independent sample after a small same-process warmup; repeated-run summaries belong to the comparison report.'] };
await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, status: report.status, population, wallMs: measured.wallMs, cpuMs: measured.cpuMs, finalHash: measured.final.sha256 }));
