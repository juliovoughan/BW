import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, CheckpointStore, jsonChunks, parseSave, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile } from '../../../tools/storage/node';
import { createSimulation, Simulation, calendarAt, DEFAULT_CREATION_OPTIONS, creationOptionsSchema } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const workload = args.get('workload');
if (workload !== undefined && workload !== 'phase03' && workload !== 'phase04' && workload !== 'phase05') throw new Error('--workload must be phase03, phase04 or phase05.');
if ((args.has('load') || args.has('load-checkpoint')) && (args.has('scenario') || args.has('challenge'))) throw new Error('A loaded character cannot be recreated.');
const creation = args.has('challenge') ? creationOptionsSchema.parse({ mode: 'challenge', challengeId: args.get('challenge') })
  : ['scenario', 'name', 'trait', 'gender'].some(key => args.has(key)) ? creationOptionsSchema.parse({
    ...DEFAULT_CREATION_OPTIONS, scenarioId: args.get('scenario') ?? 'newcomer', name: args.get('name') ?? 'Alex Morgan',
    appearance: { ...DEFAULT_CREATION_OPTIONS.appearance, gender: args.get('gender') ?? 'nonbinary' },
    ...(args.has('trait') ? { extraTraitId: args.get('trait') } : {}),
  }) : undefined;
if (args.has('load') && args.has('load-checkpoint')) throw new Error('Choose one load source.');
const checkpointStore = args.has('checkpoint-store') || args.has('load-checkpoint') ? new CheckpointStore(new NodeCheckpointStorage(args.get('checkpoint-store') ?? args.get('load-checkpoint')!), nodeSha256) : undefined;
const simulation = args.has('load-checkpoint')
  ? await Simulation.fromCheckpoint(checkpointStore!,args.get('slot') ?? 'main',{ workload })
  : args.has('load')
  ? Simulation.fromSave(parseSave(await readFile(args.get('load')!, 'utf8')), { workload })
  : createSimulation({ seed: args.get('seed') ?? 'blackwater-headless', population: integerArgument(args, 'population', 100), creation, workload });
if (!simulation) throw new Error('Checkpoint slot does not exist.');
if (args.has('profile')) simulation.population.profiling.enabled = true;
const started = performance.now();
const advance = simulation.advance(integerArgument(args, 'minutes', 1440), { interruptible: args.has('interruptible') });
const elapsedMs = performance.now() - started;
assertWorldIntegrity(simulation.world);
if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors, 'Headless engines emitted subscriber errors.');
const bounded = args.has('stream') || !!checkpointStore;
const save: SaveSnapshot = args.has('compact') || !bounded ? simulation.snapshot({ compact: args.has('compact') })
  : {formatVersion:1,world:simulation.world,rng:simulation.rng.snapshot(),scheduler:simulation.scheduler.snapshot()};
const serializationStarted = performance.now();
let serialized: string | undefined, saveBytes=0, stateHash: string;
if (bounded) {const hash=createHash('sha256');for(const chunk of jsonChunks(save)){hash.update(chunk);saveBytes+=chunk.length;}stateHash=hash.digest('hex');}
else {serialized=serializeSave(save);saveBytes=Buffer.byteLength(serialized);stateHash=createHash('sha256').update(serialized).digest('hex');}
const serializationMs = performance.now() - serializationStarted;
if (args.has('save')) {
  if (bounded) await writeSaveFile(args.get('save')!,save);
  else { await mkdir(dirname(args.get('save')!), { recursive: true }); await writeFile(args.get('save')!, serialized!); }
}
const checkpoint = checkpointStore && args.has('checkpoint-store') ? await simulation.checkpoint(checkpointStore,args.get('slot') ?? 'main',{compact:args.has('compact')}) : undefined;
console.log(JSON.stringify({
  seed: simulation.world.seed, citizens: Object.keys(simulation.world.citizens).length,
  alive: Object.values(simulation.world.citizens).filter(c => c.alive).length,
  urban: simulation.urban?.city(),
  clock: calendarAt(simulation.world.time), advance, elapsedMs,
  brains: simulation.population.brainCounts(), stats: simulation.world.stats,
  player: { ...simulation.world.player, profile: simulation.world.life?.profiles[simulation.world.player.id], goods: simulation.world.life?.inventories[simulation.world.player.id], job: simulation.world.life?.jobs[simulation.world.player.id] },
  life: { stats: simulation.world.life?.stats, challenge: simulation.challenges.status(), expenses: simulation.world.life?.expenses },
  development: simulation.development.inspect(simulation.world.player.id),
  economics: simulation.world.economics?.stats, demography: simulation.world.demography?.stats,
  society: simulation.world.society?.stats, autonomy: simulation.world.autonomy?.stats, ecology: simulation.world.ecology?.stats, transport: simulation.world.transport?.stats,
  ...(args.has('profile') ? { populationProfile: simulation.population.profiling.snapshot() } : {}),
  scheduler: { ...simulation.scheduler.metrics, pending: simulation.scheduler.pending.length },
  environment: Object.values(simulation.world.regions).map(r => ({ id: r.id, weather: r.weather.condition, temperature: r.weather.temperature, flood: r.flood, nextUpdateAt: r.nextUpdateAt })),
  totalMoneyCents: Object.values(simulation.world.accounts).reduce((sum, a) => sum + a.balanceCents, 0),
  serializationMs, saveBytes, stateHash, persistence: {bounded, checkpoint},
  integrity: 'passed', eventBusErrors: simulation.bus.errors.length,
}, null, 2));
simulation.dispose();
