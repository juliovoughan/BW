import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation, calendarAt, DEFAULT_CREATION_OPTIONS, creationOptionsSchema } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const workload = args.get('workload');
if (workload !== undefined && workload !== 'phase03' && workload !== 'phase04') throw new Error('--workload must be phase03 or phase04.');
if (args.has('load') && (args.has('scenario') || args.has('challenge'))) throw new Error('A loaded character cannot be recreated.');
const creation = args.has('challenge') ? creationOptionsSchema.parse({ mode: 'challenge', challengeId: args.get('challenge') })
  : ['scenario', 'name', 'trait', 'gender'].some(key => args.has(key)) ? creationOptionsSchema.parse({
    ...DEFAULT_CREATION_OPTIONS, scenarioId: args.get('scenario') ?? 'newcomer', name: args.get('name') ?? 'Alex Morgan',
    appearance: { ...DEFAULT_CREATION_OPTIONS.appearance, gender: args.get('gender') ?? 'nonbinary' },
    ...(args.has('trait') ? { extraTraitId: args.get('trait') } : {}),
  }) : undefined;
const simulation = args.has('load')
  ? Simulation.fromSave(parseSave(await readFile(args.get('load')!, 'utf8')), { workload })
  : createSimulation({ seed: args.get('seed') ?? 'blackwater-headless', population: integerArgument(args, 'population', 100), creation, workload });
if (args.has('profile')) simulation.population.profiling.enabled = true;
const started = performance.now();
const advance = simulation.advance(integerArgument(args, 'minutes', 1440), { interruptible: args.has('interruptible') });
const elapsedMs = performance.now() - started;
assertWorldIntegrity(simulation.world);
if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors, 'Headless engines emitted subscriber errors.');
const save = simulation.snapshot({ compact: args.has('compact') });
const serializationStarted = performance.now();
const serialized = serializeSave(save);
const serializationMs = performance.now() - serializationStarted;
if (args.has('save')) {
  await mkdir(dirname(args.get('save')!), { recursive: true });
  await writeFile(args.get('save')!, serialized);
}
console.log(JSON.stringify({
  seed: simulation.world.seed, citizens: Object.keys(simulation.world.citizens).length,
  alive: Object.values(simulation.world.citizens).filter(c => c.alive).length,
  clock: calendarAt(simulation.world.time), advance, elapsedMs,
  brains: simulation.population.brainCounts(), stats: simulation.world.stats,
  player: { ...simulation.world.player, profile: simulation.world.life?.profiles[simulation.world.player.id], goods: simulation.world.life?.inventories[simulation.world.player.id], job: simulation.world.life?.jobs[simulation.world.player.id] },
  life: { stats: simulation.world.life?.stats, challenge: simulation.challenges.status(), expenses: simulation.world.life?.expenses },
  development: simulation.development.inspect(simulation.world.player.id),
  society: simulation.world.society?.stats, autonomy: simulation.world.autonomy?.stats, ecology: simulation.world.ecology?.stats, transport: simulation.world.transport?.stats,
  ...(args.has('profile') ? { populationProfile: simulation.population.profiling.snapshot() } : {}),
  scheduler: { ...simulation.scheduler.metrics, pending: simulation.scheduler.pending.length },
  environment: Object.values(simulation.world.regions).map(r => ({ id: r.id, weather: r.weather.condition, temperature: r.weather.temperature, flood: r.flood, nextUpdateAt: r.nextUpdateAt })),
  totalMoneyCents: Object.values(simulation.world.accounts).reduce((sum, a) => sum + a.balanceCents, 0),
  serializationMs, saveBytes: Buffer.byteLength(serialized),
  stateHash: createHash('sha256').update(serialized).digest('hex'),
  integrity: 'passed', eventBusErrors: simulation.bus.errors.length,
}, null, 2));
simulation.dispose();
