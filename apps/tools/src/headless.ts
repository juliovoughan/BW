import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, ColdHistoryStore, WarmArchiveStore, JournalStore, CheckpointStore, isPredictiveFoodWorkload, jsonChunks, parseSave, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile, writePortableFile } from '../../../tools/storage/node';
import { createSimulation, isSimulationWorkload, Simulation, calendarAt, DEFAULT_CREATION_OPTIONS, creationOptionsSchema } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const workload = args.get('workload');
if (args.has('households') && args.get('households') !== 'true') throw new Error('--households must be true');
const households = args.has('households') ? { households: true as const } : {};
if (args.has('recovery') && !['true', 'false'].includes(args.get('recovery')!)) throw new Error('--recovery must be true or false');
const recovery = args.has('recovery') ? { recovery: args.get('recovery') === 'true' } : {};
if (workload !== undefined && !isSimulationWorkload(workload)) throw new Error('--workload must be phase03, phase04, phase05, phase06, phase09, phase10, phase11, phase12 or phase13.');
if ((args.has('load') || args.has('load-checkpoint') || args.has('load-journal')) && (args.has('scenario') || args.has('challenge'))) throw new Error('A loaded character cannot be recreated.');
const creation = args.has('challenge') ? creationOptionsSchema.parse({ mode: 'challenge', challengeId: args.get('challenge') })
  : ['scenario', 'name', 'trait', 'gender'].some(key => args.has(key)) ? creationOptionsSchema.parse({
    ...DEFAULT_CREATION_OPTIONS, scenarioId: args.get('scenario') ?? 'newcomer', name: args.get('name') ?? 'Alex Morgan',
    appearance: { ...DEFAULT_CREATION_OPTIONS.appearance, gender: args.get('gender') ?? 'nonbinary' },
    ...(args.has('trait') ? { extraTraitId: args.get('trait') } : {}),
  }) : undefined;
if (['load','load-checkpoint','load-journal'].filter(key=>args.has(key)).length > 1) throw new Error('Choose one load source.');
const checkpointAt = (directory: string) => new CheckpointStore(new NodeCheckpointStorage(directory),nodeSha256);
const checkpointStore = args.has('checkpoint-store') ? checkpointAt(args.get('checkpoint-store')!) : undefined;
const loadCheckpoint = args.has('load-checkpoint') ? checkpointAt(args.get('load-checkpoint')!) : undefined;
const journalAt = (directory: string) => new JournalStore(checkpointAt(directory),nodeSha256,{checkpointEvery:integerArgument(args,'journal-checkpoint-every',64)});
const journalStore = args.has('journal-store') ? journalAt(args.get('journal-store')!) : undefined;
const loadJournal = args.has('load-journal') ? journalAt(args.get('load-journal')!) : undefined;
const slot=args.get('slot')??'main';
const memoryBudget = args.has('memory-budget-mb') ? { maxBytes: integerArgument(args,'memory-budget-mb',1024) * 1024 * 1024 } : undefined;
const simulation = loadJournal ? await Simulation.fromJournal(loadJournal,slot,{workload,memoryBudget,...recovery,...households})
  : loadCheckpoint ? await Simulation.fromCheckpoint(loadCheckpoint,slot,{workload,memoryBudget,...recovery,...households})
  : args.has('load') ? Simulation.fromSave(parseSave(await readFile(args.get('load')!,'utf8')),{workload,memoryBudget,...recovery,...households})
  : createSimulation({seed:args.get('seed')??'blackwater-headless',population:integerArgument(args,'population',100),creation,workload,memoryBudget,...recovery,...households});
if (!simulation) throw new Error('Persistence slot does not exist.');
if (args.has('cold-store')) await simulation.useHistoryStore(new ColdHistoryStore(new NodeCheckpointStorage(args.get('cold-store')!),nodeSha256));
if (args.has('archive-history') && !simulation.history) {
  const storage=checkpointStore?.storage??journalStore?.checkpoints.storage;
  if (!storage) throw new Error('Archiving requires --cold-store, --checkpoint-store or --journal-store.');
  await simulation.useHistoryStore(new ColdHistoryStore(storage,nodeSha256));
}
if (args.has('warm-store') || args.has('archive-warm')) {
  const storage = args.has('warm-store') ? new NodeCheckpointStorage(args.get('warm-store')!) : checkpointStore?.storage ?? journalStore?.checkpoints.storage;
  if (!storage) throw new Error('Warm archival requires --warm-store, --checkpoint-store or --journal-store');
  await simulation.useWarmArchiveStore(new WarmArchiveStore(storage,nodeSha256));
}
if (journalStore && !(loadJournal && args.get('load-journal')===args.get('journal-store'))) {
  if(await journalStore.inspect(slot)) throw new Error('Journal already exists; load it explicitly before appending.');
  await simulation.initializeJournal(journalStore,slot);
}
if (args.has('profile')) simulation.population.profiling.enabled = true;
const minutes=integerArgument(args,'minutes',1440), batchMinutes=integerArgument(args,'batch-minutes',1440);
if (!batchMinutes) throw new Error('--batch-minutes must be positive');
const advance={from:simulation.world.time,to:simulation.world.time,executed:0,interrupted:false,reason:undefined as string|undefined};
let elapsedMs=0,durabilityMs=0,journal:Awaited<ReturnType<Simulation['commitJournal']>>|undefined;
let archived:Awaited<ReturnType<Simulation['archiveHistory']>>|undefined;
let completed=0,batches=0;
do {
  const at=performance.now(), result=simulation.advance(Math.min(batchMinutes,minutes-completed),{interruptible:args.has('interruptible')});
  elapsedMs+=performance.now()-at;completed+=result.to-result.from;batches++;
  advance.to=result.to;advance.executed+=result.executed;advance.interrupted=result.interrupted;advance.reason=result.reason;
  assertWorldIntegrity(simulation.world);
  if(simulation.bus.errors.length)throw new AggregateError(simulation.bus.errors,'Headless engines emitted subscriber errors.');
  const durableAt=performance.now();
  if(args.has('archive-history')) archived=await simulation.archiveHistory({keepRecent:integerArgument(args,'keep-recent',256)});
  if(args.has('archive-warm')) await simulation.archiveWarmData();
  if(journalStore) journal=await simulation.commitJournal(journalStore,slot,args.has('transaction-id')?`${args.get('transaction-id')}:${batches}`:`advance:${simulation.world.time}:${simulation.world.revision}`);
  durabilityMs+=performance.now()-durableAt;
  if(result.interrupted)break;
}while(completed<minutes);
const bounded = args.has('stream') || !!checkpointStore || !!loadCheckpoint || !!journalStore || !!loadJournal || !!simulation.world.coldHistory || !!simulation.world.warmArchive;
const view: SaveSnapshot = {formatVersion:1,world:simulation.world,rng:simulation.rng.snapshot(),scheduler:simulation.scheduler.snapshot()};
const save: SaveSnapshot = args.has('compact') ? await simulation.snapshotAsync({compact:true}) : !bounded ? simulation.snapshot() : view;
const serializationStarted = performance.now();
let serialized: string | undefined, saveBytes=0, stateHash: string;
if (bounded) { const hash=createHash('sha256');
  if (args.has('compact')) { for(const chunk of jsonChunks(save)){hash.update(chunk);saveBytes+=chunk.length;} }
  else { const output = await simulation.exportSave({write(chunk) {hash.update(chunk);}}); saveBytes = output.bytes; }
  stateHash=hash.digest('hex'); }
else {serialized=serializeSave(save);saveBytes=Buffer.byteLength(serialized);stateHash=createHash('sha256').update(serialized).digest('hex');}
const serializationMs = performance.now() - serializationStarted;
if (args.has('save')) {
  if (bounded) {
    if (args.has('compact')) await writeSaveFile(args.get('save')!, save);
    else await writePortableFile(args.get('save')!, sink => simulation.exportSave(sink));
  }
  else { await mkdir(dirname(args.get('save')!), { recursive: true }); await writeFile(args.get('save')!, serialized!); }
}
const checkpoint = checkpointStore && args.has('checkpoint-store') ? await simulation.checkpoint(checkpointStore,args.get('slot') ?? 'main',{compact:args.has('compact')}) : undefined;
console.log(JSON.stringify({
  seed: simulation.world.seed, citizens: Object.keys(simulation.world.citizens).length,
  alive: Object.values(simulation.world.citizens).filter(c => c.alive).length,
  urban: simulation.urban?.city(),
  clock: calendarAt(simulation.world.time), advance, elapsedMs, durabilityMs, batches,
  ...(simulation.world.recovery ? { recovery: simulation.recovery.metrics() } : {}),
  ...(isPredictiveFoodWorkload(simulation.world.simulationConfig?.workload) ? { food: simulation.foodMetrics(), reserves: simulation.foodReserves() } : {}),
  ...(simulation.world.life?.foodShelfLife ? { householdFood: simulation.householdFoodMetrics(), foodExpiry: simulation.foodExpiryMetrics() } : {}),
  ...(simulation.actions ? { actions: simulation.actions.metrics() } : {}),
  ...(simulation.actionPlans ? { actionPlans: { ...simulation.actionPlans.metrics(), ...simulation.population.actionPlanningMetrics() } } : {}),
  brains: simulation.population.brainCounts(), stats: simulation.world.stats,
  player: { ...simulation.world.player, profile: simulation.world.life?.profiles[simulation.world.player.id], goods: simulation.world.life?.inventories[simulation.world.player.id], job: simulation.world.life?.jobs[simulation.world.player.id] },
  life: { stats: simulation.world.life?.stats, challenge: simulation.challenges.status(), expenses: simulation.world.life?.expenses },
  development: simulation.development.inspect(simulation.world.player.id),
  industry: simulation.world.industry?.stats, property: simulation.world.property?.stats, mobility: simulation.world.mobility?.stats, memoryBudget: simulation.memory.inspect(),
  economics: simulation.world.economics?.stats, demography: simulation.world.demography?.stats,
  society: simulation.world.society?.stats, autonomy: simulation.world.autonomy?.stats, ecology: simulation.world.ecology?.stats, transport: simulation.world.transport?.stats,
  ...(args.has('profile') ? { populationProfile: simulation.population.profiling.snapshot() } : {}),
  scheduler: { ...simulation.scheduler.metrics, pending: simulation.scheduler.pending.length },
  environment: Object.values(simulation.world.regions).map(r => ({ id: r.id, weather: r.weather.condition, temperature: r.weather.temperature, flood: r.flood, nextUpdateAt: r.nextUpdateAt })),
  totalMoneyCents: Object.values(simulation.world.accounts).reduce((sum, a) => sum + a.balanceCents, 0),
  serializationMs, saveBytes, stateHash, persistence: {bounded,checkpoint,journal,archived,representation:simulation.world.coldHistory?'operational-with-cold-references':'complete',hotTransactions:simulation.world.transactions.length,archivedTransactions:simulation.world.coldHistory?.archivedCount??0},
  integrity: 'passed', eventBusErrors: simulation.bus.errors.length,
}, null, 2));
simulation.dispose();
