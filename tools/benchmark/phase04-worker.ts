import { createHash } from 'node:crypto';
import { assertWorldIntegrity, serializeSave, parseSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap();
const population = integerArgument(args, 'population', 300), minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
if (!step) throw new Error('Step must be positive.');
const workload = args.get('workload') === 'phase04' ? 'phase04' : 'phase03';
const seed = args.get('seed') ?? 'blackwater-benchmark-v1';
const warmupMinutes = integerArgument(args, 'warmup-minutes', 240);
const warmupStart = performance.now();
if (warmupMinutes) {
  const warmup = createSimulation({ seed: 'blackwater-benchmark-jit-warmup-v1', population: 100, workload });
  warmup.advance(warmupMinutes, { interruptible: false }); warmup.dispose();
}
const warmupMs = performance.now() - warmupStart;
const initializationStarted = performance.now();
const sim = createSimulation({ seed, population, workload });
const initializationMs = performance.now() - initializationStarted;
if (args.has('profile') && 'profiling' in sim.population) sim.population.profiling.enabled = true;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const initialHash = digest(serializeSave(sim.snapshot()));
const cash = () => Object.values(sim.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const food = () => Object.values(sim.world.life!.inventories).reduce((n, goods) => n + (goods.bread ?? 0) + 2 * (goods.flour ?? 0), 0)
  + Object.values(sim.world.transport?.orders ?? {}).reduce((n, order) => n + order.cargoQuantity * (order.goodId === 'bread' ? 1 : order.goodId === 'flour' ? 2 : 0), 0) + sim.world.life!.stats.consumed;
const initialCash = cash(), initialFood = food(), samples: number[] = [];
const water = () => Object.values(sim.world.life!.inventories).reduce((n, goods) => n + (goods.water ?? 0), 0) + Object.values(sim.world.transport?.orders ?? {}).reduce((n, o) => n + (o.goodId === 'water' ? o.cargoQuantity : 0), 0);
const initialWater = water();
const cpuStarted = process.cpuUsage(), started = performance.now();
for (let done = 0; done < minutes; done += step) {
  const turn = performance.now(); sim.advance(Math.min(step, minutes - done), { interruptible: false }); samples.push(performance.now() - turn);
}
const elapsedMs = performance.now() - started, cpu = process.cpuUsage(cpuStarted);
assertWorldIntegrity(sim.world);
if (cash() !== initialCash || food() !== initialFood || water() !== initialWater) throw new Error('Conservation failed.');
if (sim.bus.errors.length) throw new AggregateError(sim.bus.errors, 'Engine errors.');
const snapshotAt = performance.now(), save = sim.snapshot(), snapshotMs = performance.now() - snapshotAt;
const serializedAt = performance.now(), serialized = serializeSave(save), serializationMs = performance.now() - serializedAt;
const loadAt = performance.now(); parseSave(serialized); const loadMs = performance.now() - loadAt;
const sorted = [...samples].sort((a, b) => a - b);
const development = sim.world.life!.development!;
console.log(JSON.stringify({ version: 'phase04-benchmark-v1', workload, seed, population, minutes, step, warmupMinutes, warmupPopulation: 100, warmupMs, initializationMs, elapsedMs, cpuMs: (cpu.user + cpu.system) / 1000,
  turnMeanMs: elapsedMs / Math.max(1, samples.length), turnP95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .95))] ?? 0,
  turnMaxMs: sorted.at(-1) ?? 0, turns: samples, snapshotMs, serializationMs, loadMs, saveBytes: Buffer.byteLength(serialized),
  heapUsedMiB: process.memoryUsage().heapUsed / 1024 ** 2, rssMiB: process.memoryUsage().rss / 1024 ** 2, maxRssMiB: process.resourceUsage().maxRSS / 1024,
  initialHash, finalHash: digest(serialized), brains: sim.population.brainCounts(), stats: sim.world.stats,
  development: { ...development.stats, receipts: Object.keys(development.receipts).length + (development.receiptArchive?.count ?? 0), pending: development.pending.length },
  society: sim.world.society?.stats, autonomy: sim.world.autonomy?.stats, transport: sim.world.transport?.stats, ecology: sim.world.ecology?.stats,
  pendingTasks: sim.scheduler.pending.length, scheduler: sim.scheduler.metrics,
  ...(args.has('profile') && 'profiling' in sim.population ? { populationProfile: sim.population.profiling.snapshot() } : {}),
  moneyConserved: true, foodConserved: true, waterConserved: true, eventBusErrors: 0,
}));
sim.dispose();
