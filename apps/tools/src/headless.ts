import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, ColdHistoryStore, WarmArchiveStore, JournalStore, CheckpointStore, isPredictiveFoodWorkload, jsonChunks, parseSave, serializeSave, type SaveSnapshot } from '@blackwater/core';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile, writePortableFile } from '../../../tools/storage/node';
import { createSimulation, recommendSimulationPreset, isSimulationWorkload, isSimulationPresetId, simulationPreset, inspectPresetFidelity, Simulation, calendarAt, DEFAULT_CREATION_OPTIONS, creationOptionsSchema } from '@blackwater/simulation';
import { nodeHardware } from '../../../tools/benchmark/node-hardware';
import { calibrateHardware } from '../../../packages/simulation/src/hardware/calibration';
import { isOffloadMode, type OffloadPolicy } from '../../../packages/simulation/src/offload/contract';
import type { CheckpointStorage } from '../../../packages/core/src/storage/types';
import { argumentsMap, integerArgument } from './arguments';
import { withCleanup } from './cleanup';

const args = argumentsMap();
const workload = args.get('workload');
// 17.1: opt-in Equilibrado. New worlds get its fidelity; loaded saves keep theirs and only take resource hints.
const requestedPreset = args.get('preset');
if (args.has('preset') && !isSimulationPresetId(requestedPreset)) throw new Error('--preset must be equilibrado or leve');
for (const flag of ['auto-preset', 'calibrate-preset']) {
  if (args.has(flag) && args.get(flag) !== 'true') throw new Error('--' + flag + ' must be true');
}
if (args.has('calibrate-preset') && !args.has('auto-preset')) throw new Error('--calibrate-preset requires --auto-preset');
const hardware = args.has('auto-preset') ? nodeHardware() : undefined;
const probe = hardware && args.has('calibrate-preset') ? calibrateHardware(hardware) : null;
const recommendation = hardware ? recommendSimulationPreset(hardware, probe) : undefined;
const chosen = isSimulationPresetId(requestedPreset) ? requestedPreset : recommendation?.automatic;
const preset = chosen ? simulationPreset(chosen) : undefined;
const presetOptions = preset ? { preset: preset.id } : {};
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
const loadCount = ['load','load-checkpoint','load-journal'].filter(key => args.has(key)).length;
if (loadCount > 1) throw new Error('Choose one load source.');
const checkpointAt = (directory: string) => new CheckpointStore(new NodeCheckpointStorage(directory),nodeSha256);
const checkpointStore = args.has('checkpoint-store') ? checkpointAt(args.get('checkpoint-store')!) : undefined;
const loadCheckpoint = args.has('load-checkpoint') ? checkpointAt(args.get('load-checkpoint')!) : undefined;
const journalAt = (directory: string) => new JournalStore(checkpointAt(directory),nodeSha256,{checkpointEvery:integerArgument(args,'journal-checkpoint-every',preset?.resources.journalCheckpointEvery??64)});
const journalStore = args.has('journal-store') ? journalAt(args.get('journal-store')!) : undefined;
const loadJournal = args.has('load-journal') ? journalAt(args.get('load-journal')!) : undefined;
const slot=args.get('slot')??'main';
const memoryBudget = args.has('memory-budget-mb') ? { maxBytes: integerArgument(args,'memory-budget-mb',1024) * 1024 * 1024 } : undefined;

// Flags and storage requirements are checked before a world, helper process or buffer exists.
if (args.has('gpu-proximity') && args.get('gpu-proximity') !== 'true') throw new Error('--gpu-proximity must be true');
const coldVramMb = args.has('cold-vram-mb') ? integerArgument(args, 'cold-vram-mb', 64) : undefined;
if (coldVramMb !== undefined && (coldVramMb < 1 || coldVramMb > 256)) throw new Error('--cold-vram-mb must be from 1 to 256');
const gpuMode = args.get('gpu-mode');
if (gpuMode !== undefined && !isOffloadMode(gpuMode)) throw new Error('--gpu-mode must be cpu-only, essential or maximum');
if (gpuMode !== undefined && (args.has('gpu-proximity') || coldVramMb !== undefined)) throw new Error('--gpu-mode cannot be combined with --gpu-proximity or --cold-vram-mb');
// A runtime restored from a checkpoint or journal arrives with its own stores.
const restored = args.has('load-checkpoint') || args.has('load-journal');
const persisted = restored || !!checkpointStore || !!journalStore;
if (args.has('archive-history') && !args.has('cold-store') && !persisted) throw new Error('Archiving requires --cold-store, --checkpoint-store or --journal-store.');
if (args.has('archive-warm') && !args.has('warm-store') && !persisted) throw new Error('Warm archival requires --warm-store, --checkpoint-store or --journal-store');
if (coldVramMb !== undefined && !args.has('cold-store') && !args.has('archive-history') && !restored) throw new Error('--cold-vram-mb requires cold history: --cold-store or --archive-history.');
const minutes=integerArgument(args,'minutes',1440), batchMinutes=integerArgument(args,'batch-minutes',preset?.resources.batchMinutes??1440);
if (!batchMinutes) throw new Error('--batch-minutes must be positive');
const keepRecent = integerArgument(args,'keep-recent',preset?.resources.keepRecentTransactions??256);

// Everything acquired is released on success and on any error; one failing release does not skip the others.
await withCleanup(async defer => {
  const openStarted = performance.now();
  const simulation =loadJournal ? await Simulation.fromJournal(loadJournal,slot,{workload,memoryBudget,...recovery,...households,...presetOptions})
    : loadCheckpoint ? await Simulation.fromCheckpoint(loadCheckpoint,slot,{workload,memoryBudget,...recovery,...households,...presetOptions})
    : args.has('load') ? Simulation.fromSave(parseSave(await readFile(args.get('load')!,'utf8')),{workload,memoryBudget,...recovery,...households,...presetOptions})
    : createSimulation({seed:args.get('seed')??'blackwater-headless',population:integerArgument(args,'population',100),creation,workload,memoryBudget,...recovery,...households,...presetOptions});
  if (!simulation) throw new Error('Persistence slot does not exist.');
  defer(() => simulation.dispose());
  const openMs = performance.now() - openStarted;
  // 17.5 opt-in EXPERIMENT (default off): D3D11 box counts through a synchronous worker/pipe bridge. Every claim is checked
  // against the CPU and the CPU answer is always used, so the save is unchanged; this only measures cost. Not an optimization.
  let gpuProximity: { status: string; reason?: string; bridge?: import('../../../tools/diagnostics/gpu-boxcount').BoxCountStats } | undefined;
  let gpuBridge: { dispose(): void; stats: import('../../../tools/diagnostics/gpu-boxcount').BoxCountStats } | undefined;
  if (args.has('gpu-proximity')) {
    const { startGpuBoxCountBridge } = await import('../../../tools/diagnostics/gpu-boxcount');
    const started = startGpuBoxCountBridge();
    if ('unavailable' in started) gpuProximity = { status: 'unavailable', reason: started.unavailable };
    else {
      defer(() => started.dispose());
      if (!simulation.social) gpuProximity = { status: 'unavailable', reason: 'no-social-engine' };
      else { simulation.social.setProximityAccelerator(started); gpuBridge = started; gpuProximity = { status: 'enabled' }; }
    }
  }
  // 17.5 opt-in (default off): cache verified cold-history pages in VRAM. Disk stays authoritative; saves are unchanged.
  let vramCache: import('../../../tools/diagnostics/gpu-page-cache').GpuPageCache | undefined;
  let vramStatus: { status: string; reason?: string; capacityBytes: number } | undefined;
  let coldOptions: import('../../../packages/core/src/storage/cold-history').ColdHistoryOptions = {};
  if (coldVramMb !== undefined) {
    const { startGpuPageCache } = await import('../../../tools/diagnostics/gpu-page-cache');
    const started = await startGpuPageCache();
    vramStatus = { status: 'enabled', capacityBytes: coldVramMb * 1024 * 1024 };
    if ('unavailable' in started) vramStatus = { ...vramStatus, status: 'unavailable', reason: started.unavailable };
    else { defer(() => started.close()); vramCache = started; coldOptions = { cacheBytes: vramStatus.capacityBytes, pageBackend: started }; }
    // A restored runtime already has a store without a cache; rebind the same durable storage.
    const bound = simulation.history?.store;
    if (bound && !args.has('cold-store')) await simulation.useHistoryStore(new ColdHistoryStore(bound.storage, nodeSha256, { ...coldOptions, maxPageBytes: bound.maxPageBytes }));
  }
  // Opt-in offload controller (default off): a policy decides whether cold pages are worth a device cache at all. All modes
  // use the same wiring, so they differ only in placement. The helper starts from inside a page read, if ever.
  let coldStorage = (storage: CheckpointStorage) => storage;
  let offload: { policy: OffloadPolicy; pages: ReturnType<typeof import('../../../tools/offload/cold-pages').gpuPageBackend>; cacheBytes: number } | undefined;
  if (gpuMode !== undefined) {
    const { createOffloadPolicy } = await import('../../../packages/simulation/src/offload/policy');
    const { gpuPageBackend, timedStorage } = await import('../../../tools/offload/cold-pages');
    const { maxGpuCacheBytes } = await import('../../../tools/diagnostics/gpu-page-cache');
    const policy = createOffloadPolicy({ mode: gpuMode, presetMemoryBytes: simulation.memory.maxBytes }), pages = gpuPageBackend(policy);
    defer(() => pages.close());
    offload = { policy, pages, cacheBytes: Math.min(policy.snapshot().deviceCapBytes, maxGpuCacheBytes) };
    coldOptions = { cacheBytes: offload.cacheBytes, pageBackend: pages };
    // The wrapper is not identical to the storage it wraps, so copyTo() no longer recognises a checkpoint or journal in the
    // same directory as its source. It then takes the path it already takes for any other target: put finds the identical
    // immutable blob and keeps it, and the page is read back and verified. Same result and checks, more disk reads.
    coldStorage = storage => timedStorage(storage, pages.onRead);
    const bound = simulation.history?.store;
    if (bound && !args.has('cold-store')) await simulation.useHistoryStore(new ColdHistoryStore(coldStorage(bound.storage), nodeSha256, { ...coldOptions, maxPageBytes: bound.maxPageBytes }));
  }
  if (args.has('cold-store')) await simulation.useHistoryStore(new ColdHistoryStore(coldStorage(new NodeCheckpointStorage(args.get('cold-store')!)),nodeSha256,coldOptions));
  if (args.has('archive-history') && !simulation.history) {
    const storage=checkpointStore?.storage??journalStore?.checkpoints.storage;
    if (!storage) throw new Error('Archiving requires --cold-store, --checkpoint-store or --journal-store.');
    await simulation.useHistoryStore(new ColdHistoryStore(coldStorage(storage),nodeSha256,coldOptions));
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
    if(args.has('archive-history')) archived=await simulation.archiveHistory({keepRecent});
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
  const persistMs = performance.now() - serializationStarted - serializationMs;
  const coldStore = simulation.history?.store;
  const vramUsage = vramCache && !vramCache.failure ? await vramCache.usage().catch(() => undefined) : undefined;
  let gpuOffload: Record<string, unknown> | undefined;
  if (offload) {
    const helper = await offload.pages.usage()?.catch(() => undefined);
    const deviceCacheBytes = offload.pages.residentBytes();
    await offload.pages.close(); // settles what is still open, so that the snapshot counts pages that were never reused
    const policy = offload.policy.snapshot();
    gpuOffload = {
      // The same fields in every arm. openMs is create or load; persistMs is --save plus --checkpoint-store. The Node peak
      // is the whole process so far; the helper is another process, reported under coldPages.helper.
      measurements: { openMs, advanceMs: elapsedMs, durabilityMs, serializationMs, persistMs,
        nodePeakRssBytes: process.resourceUsage().maxRSS * 1024, helperPeakDeviceBytes: offload.pages.peakDeviceBytes() },
      coldPages: coldStore ? { status: 'controlled', cacheBytes: offload.cacheBytes, deviceCacheBytes, stats: coldStore.cacheStats, helper, helperGone: offload.pages.deviceGone() } : { status: 'no-eligible-work' },
      proximity: { operation: 'proximity.box-count/1', authority: 'advisory', offloaded: false },
      // The adapter key holds a machine-local identifier (LUID) that a shared report does not need.
      policy: { ...policy, adapter: policy.adapter && { ...policy.adapter, adapterKey: 'redacted' } },
    };
  }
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
    ...(recommendation ? { recommendation: {
      ...recommendation, probe, selection: requestedPreset ? 'explicit' : 'automatic',
      fidelitySource: loadCount ? 'save' : 'new-world-preset',
    } } : {}),
    ...(preset ? { preset: { id: preset.id, version: preset.version, fidelity: inspectPresetFidelity(simulation.world, preset), resources: preset.resources } } : {}),
    ...(gpuProximity ? { gpuProximity: { ...gpuProximity, ...(gpuBridge ? { bridge: { ...gpuBridge.stats }, counters: { ...simulation.social!.proximity } } : {}),
      gpuSafety: 'cpu-result-always-used; every backend claim verified' } } : {}),
    ...(vramStatus ? { coldVram: { ...vramStatus, failure: vramCache?.failure || undefined, hostCacheBytes: coldStore?.cacheBytes ?? 0,
      vramCacheBytes: coldStore?.offloadedCacheBytes ?? 0, stats: coldStore?.cacheStats, helper: vramUsage } } : {}),
    ...(gpuOffload ? { gpuOffload } : {}),
    integrity: 'passed', eventBusErrors: simulation.bus.errors.length,
  }, null, 2));
});
