/**
 * 17.5, opt-in: node --import tsx tools/diagnostics/gpu175-coldcache.ts --cpu | --gpu
 *   [--population N] [--minutes M] [--cache-kb K] [--page-kb K] [--seed S]
 *
 * Runs the same real ColdHistoryStore page reads over durable disk storage with no cache and a RAM LRU (--cpu), plus a
 * VRAM LRU of the same capacity (--gpu). Reports disk reads, hits and measured resident bytes. Wall times are recorded,
 * but this is not a latency claim: the default has no cache at all and RAM is expected to be faster than VRAM.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeSave, type CheckpointStorage, type SaveSnapshot } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { ColdHistoryStore, applyColdArchivePlan, logicalTransactionCount, type ColdHistoryOptions } from '../../packages/core/src/storage/cold-history';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { startGpuPageCache, type GpuPageCache } from './gpu-page-cache';
import { coldCacheProblems } from './gpu175-verdict';

const args = argumentsMap();
if (args.has('cpu') === args.has('gpu')) throw new Error('Expected exactly one of --cpu or --gpu.');
for (const name of args.keys()) if (!['cpu', 'gpu', 'population', 'minutes', 'cache-kb', 'page-kb', 'seed'].includes(name)) throw new Error(`Unknown option --${name}.`);
const population = integerArgument(args, 'population', 200), minutes = integerArgument(args, 'minutes', 1440);
const cacheBytes = integerArgument(args, 'cache-kb', 512) * 1024, maxPageBytes = integerArgument(args, 'page-kb', 64) * 1024;
if (population > 2000 || minutes > 10080 || cacheBytes > 64 * 1024 * 1024) throw new Error('Bounded diagnostic: population <= 2000, minutes <= 10080, cache <= 64 MiB.');

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const simulation = createSimulation({ population, seed: args.get('seed') ?? 'phase175-coldcache', workload: 'phase05' });
simulation.advance(minutes, { interruptible: false });
const full: SaveSnapshot = simulation.snapshot(), world = structuredClone(full.world), expectedSave = sha(serializeSave(full));
simulation.dispose();

const directory = mkdtempSync(join(tmpdir(), 'blackwater-coldcache-'));
let gpu: GpuPageCache | undefined;
try {
  const disk = new NodeCheckpointStorage(directory);
  applyColdArchivePlan(world, await new ColdHistoryStore(disk, nodeSha256, { maxPageBytes }).prepare(world, { keepRecent: 64 }));
  const segments = world.coldHistory?.segments ?? [], total = logicalTransactionCount(world);
  const coldBytes = segments.reduce((sum, segment) => sum + segment.bytes, 0);

  // Two full sweeps, then twenty rereads of one window.
  const windows: { offset: number; limit: number }[] = [];
  for (let pass = 0; pass < 2; pass++) for (let offset = 0; offset < total; offset += 500) windows.push({ offset, limit: 500 });
  for (let i = 0; i < 20; i++) windows.push({ offset: Math.floor(total / 2), limit: 200 });

  const run = async (mode: string, options: ColdHistoryOptions) => {
    let diskReads = 0, diskBytes = 0;
    const counted: CheckpointStorage = { active: slot => disk.active(slot), commit: (...a) => disk.commit(...a), put: (...a) => disk.put(...a),
      async read(key, max) { const bytes = await disk.read(key, max); diskReads++; diskBytes += bytes?.byteLength ?? 0; return bytes; } };
    const store = new ColdHistoryStore(counted, nodeSha256, { maxPageBytes, ...options });
    const helperBefore = mode === 'vram' ? await gpu!.usage() : undefined;
    const pages = createHash('sha256'), started = performance.now();
    for (const window of windows) pages.update(JSON.stringify(await store.page(world, window)));
    const readsMs = performance.now() - started;
    const result = { mode, diskReads, diskBytes, stats: { ...store.cacheStats }, hostCacheBytes: store.cacheBytes,
      vramCacheBytes: store.offloadedCacheBytes, readsMs, pageDigest: pages.digest('hex'),
      ...(mode === 'vram' ? { helperBefore, helperAfter: await gpu!.usage() } : {}),
      // Noisy process-wide numbers; hostCacheBytes and vramCacheBytes are the exact payload accounting.
      nodeMemory: process.memoryUsage() };
    // Portable save from the cold world through this store, and again after a JSON reload with a fresh store.
    const snapshot: SaveSnapshot = { ...full, world };
    const reloaded = JSON.parse(JSON.stringify(snapshot)) as SaveSnapshot;
    const saveParity = sha(serializeSave(await store.hydrateSnapshot(snapshot))) === expectedSave
      && sha(serializeSave(await new ColdHistoryStore(disk, nodeSha256, { maxPageBytes }).hydrateSnapshot(reloaded))) === expectedSave;
    store.clearCache();
    return { ...result, saveParity };
  };

  const results = [await run('none', {}), await run('ram', { cacheBytes })];
  let unavailable: string | undefined;
  if (args.has('gpu')) {
    const started = await startGpuPageCache();
    if ('unavailable' in started) unavailable = started.unavailable;
    else { gpu = started; results.push(await run('vram', { cacheBytes, pageBackend: gpu })); }
  }
  const parity = results.every(result => result.saveParity && result.pageDigest === results[0]!.pageDigest);
  const problems = coldCacheProblems({ parity, coldPages: segments.length, gpuRequested: args.has('gpu'), ...(unavailable ? { unavailable } : {}), ...(gpu?.failure ? { failure: gpu.failure } : {}), ...(results.find(r => r.mode === 'vram') ? { vram: results.find(r => r.mode === 'vram')! } : {}) });
  console.log(JSON.stringify({ evidence: problems.length ? 'failed' : 'measured', problems, population, minutes, transactions: total, coldPages: segments.length, coldBytes,
    cacheCapacityBytes: cacheBytes, maxPageBytes, pageReads: windows.length, ...(unavailable ? { vramUnavailable: unavailable } : {}),
    ...(gpu ? { backendFailure: gpu.failure } : {}), parity, results }, null, 2));
  if (problems.length) process.exitCode = 1;
} finally {
  await gpu?.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
