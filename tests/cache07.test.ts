import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ComputationalCacheBackpressureError, ComputationalCacheSystem, MemoryComputationalCacheStorage,
  type ComputationalCacheIdentity, type ComputationalCacheRequest, type ComputationalCacheStorage,
} from '../packages/core/src/computational-cache';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../tools/storage/cache-node';

const identity: ComputationalCacheIdentity = { worldId: 'world:one', branchId: 'save-branch:A', schemaVersion: 1, rulesVersion: 'rules-v1', configurationHash: 'configured-seed-population-workload-hash' };
const request = (operation = 'local-route:1', at = 420): ComputationalCacheRequest => ({ operationId: operation, sourceVersion: 'route-revision-3', logicalAt: at,
  dependencies: [{ kind: 'physical', scope: 'route', id: 'coast-town', version: '3' }] });
const directories: string[] = [];
const execute = promisify(execFile);
async function directory() { const path = await mkdtemp(join(tmpdir(), 'blackwater-cache07-')); directories.push(path); return path; }
const files = async (storage: ComputationalCacheStorage, prefix = '') => {
  const result = []; for await (const file of storage.list(prefix)) result.push(file); return result;
};
const cache = (storage = new MemoryComputationalCacheStorage(), lineage = identity) => new ComputationalCacheSystem(storage, lineage, {}, nodeCacheSha256);
function deferred() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('Phase07 disposable persistent computational caches', () => {
  it('reuses persisted Turn and World computations in an independent Node process', async () => {
    const root = await directory();
    const setup = `import {ComputationalCacheSystem} from './packages/core/src/computational-cache/index.ts';
      import {NodeComputationalCacheStorage,nodeCacheSha256} from './tools/storage/cache-node.ts';
      const cache=new ComputationalCacheSystem(new NodeComputationalCacheStorage(process.argv[1]),${JSON.stringify(identity)},{},nodeCacheSha256);
      const request=${JSON.stringify(request())};`;
    await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `${setup}
      await cache.put('turn',request,{intention:'visit'}); await cache.put('world',request,{route:['coast','town']}); await cache.close();`, root]);
    const second = await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `${setup}
      const result={turn:await cache.get('turn',request),world:await cache.get('world',request),stats:cache.getCacheStats()}; await cache.close(); console.log(JSON.stringify(result));`, root]);
    const result = JSON.parse(second.stdout) as { turn: unknown; world: unknown; stats: { diskHits: number } };
    expect(result.turn).toEqual({ intention: 'visit' }); expect(result.world).toEqual({ route: ['coast', 'town'] }); expect(result.stats.diskHits).toBe(2);
  });

  it('persists both namespaces over actual Node close/reopen and keeps save files outside its root', async () => {
    const root = await directory(), savePath = join(root, 'manual-save.json'); await writeFile(savePath, 'canonical-save-is-independent');
    const adapter = new NodeComputationalCacheStorage(root), first = new ComputationalCacheSystem(adapter, identity, {}, nodeCacheSha256);
    const input = request(), value = { route: ['coast', 'town'], cost: 12 };
    expect(await first.put('turn', input, { intention: 'visit-town' })).toBe(true);
    expect(await first.put('world', input, value)).toBe(true); await first.close();
    const second = new ComputationalCacheSystem(new NodeComputationalCacheStorage(root), identity, {}, nodeCacheSha256);
    expect(await second.get('turn', input)).toEqual({ intention: 'visit-town' }); expect(await second.get('world', input)).toEqual(value);
    expect(second.getCacheStats().diskHits).toBe(2); expect(second.getCacheStats().bytesRead).toBeGreaterThan(0);
    await second.clearAllComputationalCaches(); expect(await files(adapter)).toEqual([]);
    expect(await readFile(savePath, 'utf8')).toBe('canonical-save-is-independent'); await second.close();
  });

  it('detaches values and dependency input so readers cannot mutate stored results', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = cache(storage), input = request(), original = structuredClone(input), value = { path: ['coast'] };
    await system.put('world', input, value); value.path.push('false-destination'); input.dependencies[0]!.version = 'modified';
    const read = system.peek<{ path: string[] }>('world', original)!; expect(read.path).toEqual(['coast']); read.path.push('also-false');
    expect(system.peek('world', original)).toEqual({ path: ['coast'] }); await system.flush(); system.clearCache();
    expect(await system.get('world', original)).toEqual({ path: ['coast'] }); expect(await system.get('world', input)).toBeUndefined();
  });

  it('isolates different save branches, schemas, rules, worlds and configurations even with identical inputs', async () => {
    const storage = new MemoryComputationalCacheStorage(), first = cache(storage); await first.put('world', request(), { quoted: 12 }); await first.flush();
    const identities = [{ ...identity, worldId: 'world:two' }, { ...identity, branchId: 'copied-save:independent-branch' }, { ...identity, schemaVersion: 2 },
      { ...identity, rulesVersion: 'rules-v2' }, { ...identity, configurationHash: 'different-configuration' }];
    for (const lineage of identities) expect(await cache(storage, lineage).get('world', request())).toBeUndefined();
    expect(await cache(storage).get('world', request())).toEqual({ quoted: 12 });
  });

  it('rejects stale source/component/logical revisions after rollback while retaining compatible operations', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = cache(storage); await system.put('turn', request(), { intent: 'visit' }); await system.flush(); system.clearCache();
    expect(await system.get('turn', { ...request(), logicalAt: 419 })).toBeUndefined();
    expect(await system.get('turn', { ...request(), sourceVersion: 'older-source' })).toBeUndefined();
    expect(await system.get('turn', { ...request(), dependencies: [{ ...request().dependencies[0]!, version: '4' }] })).toBeUndefined();
    expect(await system.get('turn', request())).toEqual({ intent: 'visit' });
  });

  it('selectively clears turn/world identities without deleting the other namespace or another world', async () => {
    const storage = new MemoryComputationalCacheStorage(), first = cache(storage), second = cache(storage, { ...identity, worldId: 'another-world' });
    await first.put('turn', request(), 1); await first.put('world', request(), 2); await second.put('turn', request(), 3); await second.put('world', request(), 4);
    await first.flush(); await second.flush(); await first.clearTurnCache();
    expect(await first.get('turn', request())).toBeUndefined(); expect(await first.get('world', request())).toBe(2);
    second.clearCache(); expect(await second.get('turn', request())).toBe(3);
    await first.clearWorldCache(); expect(await first.get('world', request())).toBeUndefined(); second.clearCache(); expect(await second.get('world', request())).toBe(4);
    await first.clearAllComputationalCaches({ allIdentities: true }); expect(await files(storage)).toEqual([]);
  });

  it('detects corrupted and oversized segments, removes only disposable data and supports rebuilding', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = cache(storage), input = request();
    await system.put('world', input, { cost: 12 }); await system.flush(); system.clearCache();
    const file = (await files(storage, 'world/'))[0]!; await storage.write(file.key, new TextEncoder().encode('{partially-written'));
    expect(await system.get('world', input)).toBeUndefined(); expect(system.getCacheStats().corruptSegments).toBe(1); expect(await files(storage)).toEqual([]);
    expect(await system.rebuildCache('world', [{ request: input, value: { cost: 12 } }])).toBe(1); system.clearCache();
    expect(await system.get('world', input)).toEqual({ cost: 12 }); system.clearCache();
    await storage.write(file.key, new Uint8Array(system.getCacheBudget().maxSegmentBytes + 1));
    expect(await system.get('world', input)).toBeUndefined(); expect(system.getCacheStats().corruptSegments).toBe(2); expect(await files(storage)).toEqual([]);
  });

  it('ignores incomplete Node temporary files and recovers abandoned writes without losing the confirmed segment', async () => {
    const root = await directory(), storage = new NodeComputationalCacheStorage(root), system = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256);
    await system.put('world', request(), { cost: 12 }); await system.close(); const file = (await files(storage))[0]!;
    const temporary = join(storage.directory, `${file.key}.00000000-0000-0000-0000-000000000000.tmp`); await mkdir(dirname(temporary), { recursive: true }); await writeFile(temporary, '{unfinished');
    const reopened = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256); expect(await reopened.get('world', request())).toEqual({ cost: 12 });
    expect(await storage.recoverIncompleteWrites(0)).toBe(1); expect((await files(storage)).length).toBe(1);
    await expect(storage.read('../manual-save.json', 100)).rejects.toThrow('Invalid computational cache key'); await reopened.close();
  });

  it('bounds hot, pending, per-segment and per-namespace disk storage and applies smaller budgets immediately', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = new ComputationalCacheSystem(storage, identity,
      { hotBytes: 1024, pendingWriteBytes: 1800, maxEntryBytes: 768, maxSegmentBytes: 4096, turnDiskBytes: 8192, worldDiskBytes: 8192 }, nodeCacheSha256);
    for (let index = 0; index < 36; index++) {
      await system.put(index % 2 ? 'turn' : 'world', request(`operation:${index}`), { route: 'x'.repeat(200) });
      const stats = system.getCacheStats(); expect(stats.hotBytes).toBeLessThanOrEqual(1024); expect(stats.pendingWriteBytes).toBeLessThanOrEqual(1800);
      // Complete each batch so this scenario measures retained-disk eviction;
      // concurrent admission/drop behaviour has its own independent test below.
      await system.flush();
    }
    await system.flush(); const stats = system.getCacheStats(); expect(stats.diskBytes.turn).toBeLessThanOrEqual(8192); expect(stats.diskBytes.world).toBeLessThanOrEqual(8192);
    expect((await files(storage)).every(file => file.bytes <= 4096)).toBe(true); expect(stats.evictedSegments).toBeGreaterThan(0);
    await system.configureCacheBudget({ hotBytes: 0, pendingWriteBytes: 0, turnDiskBytes: 0, worldDiskBytes: 0 });
    expect(system.cacheBytes).toBe(0); expect(await files(storage)).toEqual([]);
  });

  it('prunes selected dependency revisions and logical history without erasing unrelated entries', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = cache(storage), stale = request('stale', 420), retained = request('retained', 421);
    await system.put('world', stale, 1); await system.put('world', retained, 2); await system.flush();
    const validation = await system.validateCache({ namespace: 'world', beforeLogicalAt: 421 });
    expect(validation.checkedEntries).toBe(2); expect(validation.removedEntries).toBe(1);
    expect(await system.get('world', stale)).toBeUndefined(); expect(await system.get('world', retained)).toBe(2);
    const changed = await system.validateCache({ dependencyIsObsolete: dependency => dependency.scope === 'route' && dependency.version === '3' });
    expect(changed.removedEntries).toBe(1); expect(await system.get('world', retained)).toBeUndefined();
  });

  it('falls back to bounded hot computations when persistent storage or hashing is unavailable', async () => {
    const fail = async (): Promise<never> => { throw Error('Device storage unavailable'); };
    const storage: ComputationalCacheStorage = { read: fail, write: fail, remove: fail, async *list() { throw Error('Device storage unavailable'); } };
    const system = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256);
    expect(await system.put('turn', request(), { selected: 'work' })).toBe(true); await system.flush();
    expect(system.peek('turn', request())).toEqual({ selected: 'work' }); expect(system.getCacheStats().storageErrors).toBeGreaterThan(0);
    const digestFailure = new ComputationalCacheSystem(undefined, identity, {}, fail);
    expect(await digestFailure.put('world', request(), 12)).toBe(true); expect(digestFailure.peek('world', request())).toBe(12);
    await digestFailure.flush(); expect(digestFailure.getCacheStats().storageErrors).toBeGreaterThan(0);
  });

  it('rejects executable/non-JSON/oversized values without evaluating getters or growing the buffers', async () => {
    const system = cache(); let observed = 0; const object = Object.defineProperty({}, 'value', { enumerable: true, get() { observed++; return 1; } });
    const array: unknown[] = []; Object.defineProperty(array, '0', { enumerable: true, get() { observed++; return 1; } });
    for (const value of [object, array, [undefined], { value: Number.NaN }, new Map(), { body: 'x'.repeat(20000) }]) expect(await system.put('turn', request(), value)).toBe(false);
    expect(observed).toBe(0); expect(system.cacheBytes).toBe(0); expect(system.getCacheStats().pendingWriteBytes).toBe(0);
  });

  it('enforces admission backpressure for regular and maintenance operations', async () => {
    const gate = deferred(), entered = deferred(), base = new MemoryComputationalCacheStorage();
    const storage: ComputationalCacheStorage = { ...base, read: async (key, maxBytes, signal) => { entered.release(); await gate.promise; return base.read(key, maxBytes, signal); },
      write: base.write.bind(base), remove: base.remove.bind(base), list: base.list.bind(base) };
    const system = new ComputationalCacheSystem(storage, identity, { maxQueuedOperations: 1 }, nodeCacheSha256);
    const reading = system.get('turn', request()); await entered.promise;
    expect(await system.put('turn', request('discarded'), 1)).toBe(false);
    await expect(system.flush()).rejects.toBeInstanceOf(ComputationalCacheBackpressureError);
    expect(system.getCacheStats().queuedOperations).toBe(1); gate.release(); expect(await reading).toBeUndefined();
    await system.flush(); expect(system.getCacheStats().queuedOperations).toBe(0);
  });

  it('counts queued write payloads against the same byte budget before asynchronous hashing completes', async () => {
    const gate = deferred(), entered = deferred(), storage = new MemoryComputationalCacheStorage();
    let slow = true;
    const digest = async (bytes: Uint8Array) => { if (slow) { entered.release(); await gate.promise; } return nodeCacheSha256(bytes); };
    const system = new ComputationalCacheSystem(storage, identity, { hotBytes: 1024, pendingWriteBytes: 1800 }, digest);
    const writes = Array.from({ length: 24 }, (_, index) => system.put('world', request(`concurrent:${index}`), { body: 'x'.repeat(250) }));
    await entered.promise;
    expect(system.getCacheStats().pendingWriteBytes).toBeGreaterThan(0);
    expect(system.getCacheStats().pendingWriteBytes).toBeLessThanOrEqual(1800);
    expect(system.cacheBytes).toBeLessThanOrEqual(2824);
    slow = false; gate.release(); const results = await Promise.all(writes);
    expect(results.filter(Boolean).length).toBeGreaterThan(0); expect(results.filter(Boolean).length).toBeLessThan(24);
    await system.flush(); expect(system.getCacheStats().pendingWriteBytes).toBe(0);
  });

  it('does not republish an in-flight disk read after the user clears caches while the session is open', async () => {
    const base = new MemoryComputationalCacheStorage(), initial = cache(base); await initial.put('world', request(), { cost: 12 }); await initial.close();
    const gate = deferred(), entered = deferred();
    const storage: ComputationalCacheStorage = { read: async (key, maxBytes, signal) => { const value = await base.read(key, maxBytes, signal); entered.release(); await gate.promise; return value; },
      write: base.write.bind(base), remove: base.remove.bind(base), list: base.list.bind(base) };
    const system = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256), reading = system.get('world', request()); await entered.promise;
    const clearing = system.clearAllComputationalCaches(); gate.release(); expect(await reading).toBeUndefined(); await clearing;
    expect(system.peek('world', request())).toBeUndefined(); expect(await files(base)).toEqual([]);
  });

  it('cancels pending operations safely and leaves previously committed data reusable', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = cache(storage); await system.put('world', request(), { cost: 12 }); await system.flush(); system.clearCache();
    const controller = new AbortController(); controller.abort(new Error('Preparation cancelled'));
    await expect(system.get('world', request(), { signal: controller.signal })).rejects.toThrow('Preparation cancelled');
    await expect(system.put('world', request('new'), 3, { signal: controller.signal })).rejects.toThrow('Preparation cancelled');
    await expect(system.flush({ signal: controller.signal })).rejects.toThrow('Preparation cancelled');
    expect(await system.get('world', request())).toEqual({ cost: 12 }); expect(system.getCacheStats().queuedOperations).toBe(0);
  });

  it('drains its own bounded background flush on normal shutdown with a one-slot queue', async () => {
    const storage = new MemoryComputationalCacheStorage(), system = new ComputationalCacheSystem(storage, identity,
      { pendingWriteBytes: 1100, maxQueuedOperations: 1 }, nodeCacheSha256);
    expect(await system.put('world', request('first'), { body: 'x'.repeat(250) })).toBe(true);
    expect(await system.put('world', request('second'), { body: 'y'.repeat(250) })).toBe(false);
    await system.close(); expect(system.getCacheStats().queuedOperations).toBe(0);
    expect(await cache(storage).get('world', request('first'))).toEqual({ body: 'x'.repeat(250) });
  });
});
