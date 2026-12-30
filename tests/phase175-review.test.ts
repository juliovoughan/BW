import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import { CheckpointStore, JournalStore, MemoryCheckpointStorage, type CheckpointStorage, type ContentDigest } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { ColdHistoryStore, type ColdPageBackend } from '../packages/core/src/storage/cold-history';
import { applyWarmArchivePlan, WarmArchiveStore } from '../packages/core/src/storage/warm-archive';
import { withCleanup } from '../apps/tools/src/cleanup';
import { boxCountBridge, waitForClosed } from '../tools/diagnostics/gpu-boxcount';
import { engineProblems, coldCacheProblems } from '../tools/diagnostics/gpu175-verdict';
import { pageCacheProcess } from '../tools/diagnostics/gpu-page-cache';
import { nodeSha256 } from '../tools/storage/node';

// SYNTHETIC: backends, helper processes and lost pages are stand-ins. No compiler or GPU is used.
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;
const collect = async () => { await new Promise(resolve => setTimeout(resolve, 0)); gc(); };

/** Durable storage that can lose blobs, as a deleted or damaged file would. */
function losable() {
  const memory = new MemoryCheckpointStorage(), lost = new Set<string>();
  const storage: CheckpointStorage = {
    read: async (key, max) => lost.has(key) ? undefined : memory.read(key, max),
    put: (key, bytes) => memory.put(key, bytes), active: slot => memory.active(slot), commit: (...args) => memory.commit(...args),
  };
  return { storage, lost };
}
function mapBackend(): ColdPageBackend {
  const held = new Map<string, Uint8Array>();
  return { put: async (key, bytes) => { held.set(key, bytes.slice()); return true; }, get: async key => held.get(key)?.slice(),
    delete: async key => { held.delete(key); }, clear: async () => { held.clear(); } };
}
async function archived(options: { cacheBytes?: number; pageBackend?: ColdPageBackend }, storage: CheckpointStorage, digest: ContentDigest = nodeSha256) {
  const s = createSimulation({ population: 10, seed: 'phase175-review', workload: 'phase05' });
  s.advance(1440, { interruptible: false });
  const original = s.snapshot().world.transactions;
  const store = new ColdHistoryStore(storage, digest, { maxPageBytes: 2048, pageEntries: 4, ...options });
  await s.useHistoryStore(store);
  await s.archiveHistory({ keepRecent: 3 });
  const readAll = async () => expect((await store.page(s.world, { limit: 1000 })).transactions).toEqual(original.slice(0, 1000));
  return { s, store, readAll, segments: s.world.coldHistory!.segments };
}

describe.each([['RAM', false], ['VRAM (synthetic backend)', true]] as const)('17.5 review: publication needs durable pages, %s cache', (_, offload) => {
  it('refuses checkpoints and journals once a cached page is gone from disk, keeping the previous slot', async () => {
    const disk = losable(), world = await archived({ cacheBytes: 1 << 20, ...(offload ? { pageBackend: mapBackend() } : {}) }, disk.storage);
    const checkpoints = new CheckpointStore(disk.storage, nodeSha256), elsewhere = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
    const journal = new JournalStore(new CheckpointStore(disk.storage, nodeSha256), nodeSha256);
    const saved = await world.s.checkpoint(checkpoints, 'main');
    await world.s.initializeJournal(journal, 'log');
    const head = (await journal.inspect('log'))!.headId;
    await world.readAll(); // the lost page is now cached
    expect(offload ? world.store.offloadedCacheBytes : world.store.cacheBytes).toBeGreaterThan(0);
    disk.lost.add(`blobs/${world.segments[0]!.hash}`);
    world.s.advance(60, { interruptible: false });

    await expect(world.s.checkpoint(checkpoints, 'main')).rejects.toThrow(/Missing or corrupt cold history page/);
    await expect(world.s.checkpoint(elsewhere, 'main')).rejects.toThrow(/Missing or corrupt cold history page/);
    await expect(world.s.commitJournal(journal, 'log', 't1')).rejects.toThrow(/Missing or corrupt cold history page/);
    await expect(world.s.initializeJournal(journal, 'other')).rejects.toThrow(/Missing or corrupt cold history page/);
    expect(await disk.storage.active('main')).toBe(saved.commitId);
    expect((await journal.inspect('log'))!.headId).toBe(head);
    expect(await journal.inspect('other')).toBeUndefined();
    expect(await elsewhere.load('main')).toBeUndefined();
    world.s.dispose();
  });
});

describe('17.5 review: warm archive publication', () => {
  it('does not accept a cached segment that durable storage lost', async () => {
    const disk = losable(), store = new WarmArchiveStore(disk.storage, nodeSha256, { cacheBytes: 1 << 20 });
    const world = { time: 10, revision: 1, nextId: 5, archives: { a: { biography: ['x'.repeat(2000)], diedAt: 1, pendingConsequences: [] } } } as unknown as Parameters<WarmArchiveStore['prepare']>[0];
    applyWarmArchivePlan(world, await store.prepare(world, { beforeAt: 10 }));
    await store.biography(world, 'a');
    expect(store.cacheBytes).toBeGreaterThan(0);
    for (const ref of world.warmArchive!.entries[0]!.segments) disk.lost.add(`blobs/${ref.hash}`);
    await expect(store.copyTo(world, disk.storage)).rejects.toThrow(/Missing or corrupt warm/);
    await expect(store.copyTo(world, new MemoryCheckpointStorage())).rejects.toThrow(/Missing or corrupt warm/);
  });
});

describe('17.5 review: untrusted page backend', () => {
  it('cannot change verified bytes by mutating what it is given', async () => {
    const hostile: ColdPageBackend = { ...mapBackend(), put: async (_key, bytes) => { bytes.fill(57); throw new Error('boom'); } };
    const world = await archived({ cacheBytes: 1 << 20, pageBackend: hostile }, new MemoryCheckpointStorage());
    await world.readAll();
    expect(world.store.cacheStats.backendErrors).toBeGreaterThan(0);
    world.s.dispose();
  });

  it('cannot change verified bytes through an array it returned', async () => {
    const inner = mapBackend(); let returned: Uint8Array | undefined;
    const hostile: ColdPageBackend = { ...inner, get: async key => returned = await inner.get(key) };
    // Scribbles on the backend's array right after the store has hashed its own copy.
    const digest: ContentDigest = async bytes => { const hash = await nodeSha256(bytes); returned?.fill(0); return hash; };
    const world = await archived({ cacheBytes: 1 << 20, pageBackend: hostile }, new MemoryCheckpointStorage(), digest);
    await world.readAll(); await world.readAll();
    expect(world.store.cacheStats.hits).toBeGreaterThan(0);
    world.s.dispose();
  });
});

describe('17.5 review: cache retention and clear', () => {
  it('keeps no page bytes reachable once reads settle and the cache is cleared', async () => {
    const memory = new MemoryCheckpointStorage(), pages: WeakRef<Uint8Array>[] = [];
    const storage: CheckpointStorage = { active: slot => memory.active(slot), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a),
      async read(key, max) { const bytes = await memory.read(key, max); if (bytes) pages.push(new WeakRef(bytes)); return bytes; } };
    const declining: ColdPageBackend = { put: async () => false, get: async () => undefined, delete: async () => {}, clear: async () => {} };
    const world = await archived({ cacheBytes: 1, pageBackend: declining }, storage);
    pages.length = 0;
    await world.store.page(world.s.world, { offset: world.segments[0]!.firstOrdinal, limit: 1 });
    world.store.clearCache(); await collect();
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.filter(page => page.deref())).toHaveLength(0);
    world.s.dispose();
  });

  it.each([false, true])('does not let reads requested before clearCache repopulate it (backend: %s)', async offload => {
    const memory = new MemoryCheckpointStorage(); let gate: Promise<void> = Promise.resolve();
    const storage: CheckpointStorage = { active: slot => memory.active(slot), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a),
      async read(key, max) { await gate; return memory.read(key, max); } };
    const backend = mapBackend(), put = vi.spyOn(backend, 'put');
    const world = await archived({ cacheBytes: 1 << 20, ...(offload ? { pageBackend: backend } : {}) }, storage);
    const held = () => world.store.cacheBytes + world.store.offloadedCacheBytes;
    world.store.clearCache(); put.mockClear();
    let open = () => {}; gate = new Promise(resolve => { open = resolve; });
    const read = (index: number) => world.store.page(world.s.world, { offset: world.segments[index]!.firstOrdinal, limit: 1 });
    const reads = [read(0), read(1)];
    world.store.clearCache(); open();
    await Promise.all(reads);
    expect(held()).toBe(0); expect(put).not.toHaveBeenCalled();
    await read(0);
    expect(held()).toBeGreaterThan(0);
    world.s.dispose();
  });
});

/** Answers every line with the text given as its argument. */
const answering = (reply: string) => pageCacheProcess({ executable: process.execPath, timeoutMs: 10_000,
  args: ['-e', "require('node:readline').createInterface({input:process.stdin}).on('line',()=>process.stdout.write(process.argv[1]+String.fromCharCode(10)))", reply] });
const usageReply = JSON.stringify({ entries: 0, payloadBytes: 0, localUsageBytes: null, hostWorkingSetBytes: 1, hostPrivateBytes: 1 });

describe('17.5 review: page cache protocol (synthetic helper process)', () => {
  it.each([
    ['clear', '{}'], ['clear', '{"cleared":true,"extra":1}'], ['clear', '[]'], ['clear', 'not json'],
    ['put', '{"stored":"yes"}'], ['put', '{}'],
    ['get', '{"found":true}'], ['get', '{"found":true,"data":"!!!!"}'], ['get', '{"found":true,"data":"QQ"}'], ['get', '{"found":false,"data":""}'],
    ['delete', '{"deleted":false}'], ['usage', '{}'],
  ] as const)('fails closed on a bad %s reply %s', async (request, reply) => {
    const cache = answering(reply);
    const run = { clear: () => cache.clear(), put: () => cache.put('ab', new Uint8Array(1)), get: () => cache.get('ab'), delete: () => cache.delete('ab'), usage: () => cache.usage() }[request];
    await expect(run()).rejects.toThrow(/error reply/);
    expect(cache.failure).toBe('bad or error reply');
    await expect(cache.clear()).rejects.toThrow(/unavailable/);
    await cache.close();
  });

  it('never builds a command from a malformed key', async () => {
    const cache = answering('{"cleared":true}');
    for (const key of ['', 'a b', 'ab\ncclear', 'ab\r', 'G', 'a'.repeat(65)]) {
      await expect(cache.put(key, new Uint8Array(1))).rejects.toThrow(TypeError);
      await expect(cache.get(key)).rejects.toThrow(TypeError);
      await expect(cache.delete(key)).rejects.toThrow(TypeError);
    }
    await cache.clear(); // nothing was sent, so the helper is still usable
    await cache.close();
  });

  it('reports one exit when the helper cannot be spawned', async () => {
    const onExit = vi.fn(), cache = pageCacheProcess({ executable: join(tmpdir(), 'no-such-helper.exe'), args: [], onExit });
    await expect(cache.clear()).rejects.toThrow();
    await cache.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('keeps no reply reachable through the request queue', async () => {
    const cache = answering(usageReply);
    let reply: object | undefined = await cache.usage();
    const weak = new WeakRef(reply); reply = undefined;
    await collect();
    expect(weak.deref()).toBeUndefined();
    await cache.close();
  });
});

/** Stands in for gpu-d3d11.exe under the box-count worker. */
const boxHelper = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const reply = line==='describe' ? JSON.stringify({api:'d3d11',kind:'discrete',completion:true,adapterId:'a'})
    : line==='budget' ? JSON.stringify({processId:process.pid,segment:'local',adapterId:'a'})
    : line==='pid' ? String(process.pid) : 'garbage';
  process.stdout.write(reply+String.fromCharCode(10));
});`;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function bridge() {
  const directory = mkdtempSync(join(tmpdir(), 'blackwater-box-'));
  const started = boxCountBridge({ executable: process.execPath, args: ['-e', boxHelper, '--'], directory, remove: () => rmSync(directory, { recursive: true, force: true }) });
  if ('unavailable' in started) throw new Error(started.unavailable);
  return { started, directory, pid: Number(started.rawRequest('pid')) };
}

describe('17.5 review: box-count bridge shutdown (synthetic helper process)', () => {
  it('returns from dispose only after the helper is gone', () => {
    const { started, directory, pid } = bridge();
    expect(alive(pid)).toBe(true);
    started.dispose(); started.dispose();
    expect(alive(pid)).toBe(false);
    expect(existsSync(directory)).toBe(false);
  });

  it('does not keep the helper after an unusable reply', () => {
    const { started, pid } = bridge();
    expect(() => started.boxCounts(new Float32Array(64), new Float32Array(64), 1)).toThrow(/bad-reply/);
    expect(started.stats).toMatchObject({ closed: true, failure: 'bad-reply', calls: 0 });
    expect(alive(pid)).toBe(false);
  });

  it('ignores a stale notification and stays within its deadline', async () => {
    const run = async (finalState: number, timeoutMs: number) => {
      const shared = new SharedArrayBuffer(16), ctrl = new Int32Array(shared);
      const worker = new Worker(`const { workerData: w } = require('node:worker_threads'); const c = new Int32Array(w.shared);
        const set = v => { Atomics.store(c, 0, v); Atomics.notify(c, 0); };
        set(1); setTimeout(() => set(w.finalState), 100);`, { eval: true, workerData: { shared, finalState } });
      const closed = waitForClosed(ctrl, timeoutMs);
      await worker.terminate();
      return closed;
    };
    expect(await run(3, 10_000)).toBe(true);
    expect(await run(2, 500)).toBe(false);
  });
});

describe('17.5 review: diagnostic verdict', () => {
  const good = { saveIdentical: true, metricsIdentical: true, proximity: { batches: 2, mismatches: 0, disabled: false, reason: '' }, bridge: { calls: 2, failure: '' } };
  it('is measured only when the backend did the work without failing', () => {
    expect(engineProblems(good)).toEqual([]);
    for (const bad of [
      { bridge: { calls: 0, failure: '' } }, { bridge: { calls: 2, failure: 'timeout' } },
      { proximity: { ...good.proximity, disabled: true, reason: 'backend-error' } }, { proximity: { ...good.proximity, batches: 0 } },
      { proximity: { ...good.proximity, mismatches: 1 } }, { proximity: null }, { saveIdentical: false }, { metricsIdentical: false },
    ]) expect(engineProblems({ ...good, ...bad })).not.toEqual([]);
  });
});

describe('17.5 review: headless resource cleanup', () => {
  it('runs every release when the body and another release fail, and keeps the body error', async () => {
    const order: number[] = [], reported = vi.fn();
    await expect(withCleanup(async defer => {
      defer(() => { order.push(1); });
      defer(async () => { order.push(2); throw new Error('release'); });
      defer(() => { order.push(3); });
      throw new Error('startup');
    }, reported)).rejects.toThrow('startup');
    expect(order).toEqual([3, 2, 1]); expect(reported).toHaveBeenCalledOnce();
    await expect(withCleanup(async defer => { defer(() => { throw new Error('release'); }); })).rejects.toThrow('Cleanup failed');
  });

  const headless = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'apps/tools/src/headless.ts', ...args],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 60_000 });

  it('rejects missing storage before starting any GPU helper', () => {
    const run = headless('--archive-history', 'true', '--cold-vram-mb', '1', '--gpu-proximity', 'true');
    expect(run.status).not.toBe(0); expect(run.stderr).toContain('Archiving requires');
  });

  it('exits with the error when startup fails after the world exists', () => {
    const directory = mkdtempSync(join(tmpdir(), 'blackwater-headless-'));
    try {
      const args = ['--journal-store', directory, '--population', '10', '--minutes', '10'];
      execFileSync(process.execPath, ['--import', 'tsx', 'apps/tools/src/headless.ts', ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'ignore', timeout: 60_000 });
      const again = headless(...args);
      expect(again.status).not.toBe(0); expect(again.stderr).toContain('Journal already exists');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('17.5 second review: operation-wide cache generation', () => {
  it.each([false, true])('pre-clear reads never repopulate cache across segments (backend %s)', async offload => {
    const memory = new MemoryCheckpointStorage();
    let gate: Promise<void> = Promise.resolve();
    const storage: CheckpointStorage = { active: slot => memory.active(slot), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a),
      async read(key, max) { await gate; return memory.read(key, max); } };
    const backend = mapBackend(), put = vi.spyOn(backend, 'put');
    const world = await archived({ cacheBytes: 1 << 20, ...(offload ? { pageBackend: backend } : {}) }, storage);
    expect(world.segments.length).toBeGreaterThan(1);
    const held = () => world.store.cacheBytes + world.store.offloadedCacheBytes;
    const consume = async () => { for await (const transaction of world.store.streamTransactions(world.s.world, { windowEntries: 4 })) expect(transaction.id).toBeTruthy(); };
    const snapshot = { formatVersion: 1 as const, world: world.s.world, rng: world.s.rng.snapshot(), scheduler: world.s.scheduler.snapshot() };
    for (const run of [world.readAll, () => world.store.validate(world.s.world), consume, () => world.store.hydrateSnapshot(snapshot)]) {
      world.store.clearCache(); put.mockClear();
      let open = () => {}; gate = new Promise(resolve => { open = resolve; });
      const read = run();
      world.store.clearCache(); open();
      await read;
      expect(held()).toBe(0);
      expect(put).not.toHaveBeenCalled();
      await world.readAll(); expect(held()).toBeGreaterThan(0);
    }
    world.s.dispose();
  });
});

describe('17.5 second review: partial reply and GPU evidence', () => {
  it('discards an incomplete response on timeout and close', async () => {
    const cache = pageCacheProcess({ executable: process.execPath, timeoutMs: 1200,
      args: ['-e', "require('node:readline').createInterface({input:process.stdin}).on('line',()=>process.stdout.write('x'.repeat(50000)))"] });
    const read = cache.get('ab').catch(e => e as Error);
    await vi.waitFor(() => expect(cache.pendingReplyChars).toBeGreaterThan(0), { timeout: 1000, interval: 20 });
    expect(await read).toBeInstanceOf(Error);
    expect(cache.failure).toBe('timeout');
    expect(cache.pendingReplyChars).toBe(0);
    await cache.close();
    expect(cache.pendingReplyChars).toBe(0);
  });

  it('rejects fallback-only and empty GPU measurements', () => {
    const valid = { parity: true, coldPages: 1, gpuRequested: true, vram: { stats: { stored: 1, hits: 1, backendErrors: 0 }, helperAfter: { payloadBytes: 20 } } };
    expect(coldCacheProblems(valid)).toEqual([]);
    expect(coldCacheProblems({ ...valid, coldPages: 0 })).not.toEqual([]);
    expect(coldCacheProblems({ ...valid, vram: { ...valid.vram, stats: { stored: 0, hits: 0, backendErrors: 0 } } })).not.toEqual([]);
    expect(coldCacheProblems({ ...valid, vram: { ...valid.vram, stats: { stored: 1, hits: 1, backendErrors: 1 } } })).not.toEqual([]);
    expect(coldCacheProblems({ ...valid, failure: 'timeout' })).not.toEqual([]);
  });

  it('leaves caller directory cleanup exclusively to the owner', () => {
    const directory = mkdtempSync(join(tmpdir(), 'blackwater-box-owned-'));
    const remove = vi.fn();
    try {
      const started = boxCountBridge({ executable: process.execPath, args: ['-e', boxHelper, '--'], directory, remove });
      if ('unavailable' in started) throw new Error(started.unavailable);
      started.dispose(); started.dispose();
      expect(remove).toHaveBeenCalledOnce();
      expect(existsSync(directory)).toBe(true);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
