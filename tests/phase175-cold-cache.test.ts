import { describe, expect, it, vi } from 'vitest';
import { MemoryCheckpointStorage, serializeSave, type CheckpointStorage } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { ColdHistoryStore, type ColdPageBackend } from '../packages/core/src/storage/cold-history';
import { pageCacheProcess } from '../tools/diagnostics/gpu-page-cache';
import { nodeSha256 } from '../tools/storage/node';

// SYNTHETIC backend and helper: no compiler or GPU is used. The ledger, store and runtime are real.
function fakeBackend() {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    put: vi.fn<ColdPageBackend['put']>(async (key, bytes) => { held.set(key, bytes.slice()); return true; }),
    get: vi.fn<ColdPageBackend['get']>(async key => held.get(key)?.slice()),
    delete: vi.fn<ColdPageBackend['delete']>(async key => { held.delete(key); }),
    clear: vi.fn<ColdPageBackend['clear']>(async () => { held.clear(); }),
  };
}
const heldBytes = (held: Map<string, Uint8Array>) => [...held.values()].reduce((sum, page) => sum + page.byteLength, 0);

/** A real runtime whose ledger is archived to counted storage. */
async function archived() {
  const s = createSimulation({ population: 20, seed: 'phase175-cold-cache', workload: 'phase05' });
  s.advance(1440, { interruptible: false });
  const original = s.snapshot(), memory = new MemoryCheckpointStorage(), reads = { count: 0 };
  const storage: CheckpointStorage = { active: (...a) => memory.active(...a), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a),
    read: (...a) => { reads.count++; return memory.read(...a); } };
  await s.useHistoryStore(new ColdHistoryStore(storage, nodeSha256, { maxPageBytes: 2048, pageEntries: 4 }));
  await s.archiveHistory({ keepRecent: 3 });
  const segments = s.world.coldHistory!.segments, total = original.world.transactions.length;
  const store = (options: { cacheBytes?: number; pageBackend?: ColdPageBackend }) => new ColdHistoryStore(storage, nodeSha256, { maxPageBytes: 2048, ...options });
  const readAll = async (target: ColdHistoryStore) => {
    for (let offset = 0; offset < total; offset += 5) expect((await target.page(s.world, { offset, limit: 5 })).transactions).toEqual(original.world.transactions.slice(offset, offset + 5));
  };
  return { s, original, reads, segments, store, readAll, everything: segments.reduce((sum, p) => sum + p.bytes, 0) };
}

describe('17.5 cold history page backend (synthetic backend)', () => {
  it('is never touched without a capacity, and the default store holds nothing', async () => {
    const world = await archived(), backend = fakeBackend(), off = world.store({ pageBackend: backend }), plain = world.store({});
    await world.readAll(off); await world.readAll(plain); off.clearCache();
    for (const call of [backend.put, backend.get, backend.delete, backend.clear]) expect(call).not.toHaveBeenCalled();
    expect([off.cacheBytes, off.offloadedCacheBytes, plain.cacheBytes, plain.offloadedCacheBytes]).toEqual([0, 0, 0, 0]);
    world.s.dispose();
  });

  it('matches the RAM LRU hit, miss, eviction and disk-read counts at equal capacity without keeping host copies', async () => {
    const world = await archived();
    expect(world.segments.length).toBeGreaterThan(3);
    // Room for about two pages, so more than three pages must evict.
    const small = 2 * Math.max(...world.segments.map(segment => segment.bytes));
    for (const cacheBytes of [small, world.everything]) {
      const backend = fakeBackend(), ram = world.store({ cacheBytes }), offload = world.store({ cacheBytes, pageBackend: backend });
      world.reads.count = 0; await world.readAll(ram); await world.readAll(ram); const ramReads = world.reads.count;
      world.reads.count = 0; await world.readAll(offload); await world.readAll(offload);
      expect(world.reads.count).toBe(ramReads);
      expect(offload.cacheStats).toEqual(ram.cacheStats);
      expect(offload.cacheBytes).toBe(0);
      expect(offload.offloadedCacheBytes).toBe(ram.cacheBytes);
      expect(heldBytes(backend.held)).toBe(offload.offloadedCacheBytes);
      expect(offload.offloadedCacheBytes).toBeLessThanOrEqual(cacheBytes);
      if (cacheBytes === small) expect(offload.cacheStats.evictions).toBeGreaterThan(0);
      else expect(offload.cacheStats.hits).toBeGreaterThan(0);
      offload.clearCache(); expect(offload.offloadedCacheBytes).toBe(0); expect(backend.held.size).toBe(0);
    }
    world.s.dispose();
  });

  it('keeps byte accounting exact under concurrent reads and a clear in the middle of them', async () => {
    const world = await archived(), backend = fakeBackend(), store = world.store({ cacheBytes: 4096, pageBackend: backend });
    const running = Array.from({ length: 8 }, () => world.readAll(store));
    await Promise.resolve(); store.clearCache();
    await Promise.all(running);
    expect(heldBytes(backend.held)).toBe(store.offloadedCacheBytes);
    expect(store.offloadedCacheBytes).toBeLessThanOrEqual(4096);
    world.s.dispose();
  });

  it.each(['flipped', 'short', 'missing'] as const)('rejects a %s backend page and returns the durable one', async damage => {
    const world = await archived(), backend = fakeBackend(), store = world.store({ cacheBytes: world.everything, pageBackend: backend });
    await world.readAll(store);
    const before = { ...store.cacheStats };
    backend.get.mockImplementation(async key => {
      const page = backend.held.get(key)!.slice();
      if (damage === 'missing') return undefined;
      if (damage === 'short') return page.slice(1);
      page[page.length - 2] = page[page.length - 2]! ^ 1; return page;
    });
    world.reads.count = 0; await world.readAll(store);
    expect(store.cacheStats.rejected).toBeGreaterThan(before.rejected); expect(store.cacheStats.hits).toBe(before.hits); expect(world.reads.count).toBeGreaterThan(0);
    expect(heldBytes(backend.held)).toBe(store.offloadedCacheBytes);
    world.s.dispose();
  });

  it('falls back to disk when the backend declines or fails, and reports nothing held', async () => {
    const world = await archived();
    const declining = fakeBackend(); declining.put.mockResolvedValue(false);
    const dead = fakeBackend();
    for (const call of [dead.put, dead.get, dead.delete, dead.clear]) call.mockRejectedValue(new Error('device removed'));
    for (const backend of [declining, dead]) {
      const store = world.store({ cacheBytes: world.everything, pageBackend: backend });
      await world.readAll(store); await world.readAll(store);
      expect(store.offloadedCacheBytes).toBe(0); expect(store.cacheStats.hits).toBe(0);
    }
    world.s.dispose();
  });

  it('still fails on a missing durable page instead of trusting the backend', async () => {
    const world = await archived(), broken: CheckpointStorage = { active: async () => undefined, commit: async () => false, put: async () => false, read: async () => undefined };
    const store = new ColdHistoryStore(broken, nodeSha256, { maxPageBytes: 2048, cacheBytes: world.everything, pageBackend: fakeBackend() });
    await expect(store.page(world.s.world, { limit: 5 })).rejects.toThrow(/Missing or corrupt/);
    world.s.dispose();
  });

  it('leaves saves, export, reload and future play identical when bound to the runtime', async () => {
    const world = await archived(), control = Simulation.fromSave(world.original), backend = fakeBackend();
    const store = world.store({ cacheBytes: 4096, pageBackend: backend });
    await world.s.useHistoryStore(store);
    expect(serializeSave(await world.s.snapshotAsync())).toBe(serializeSave(world.original));
    let exported = ''; const decoder = new TextDecoder();
    await world.s.exportSave({ write(chunk) { exported += decoder.decode(chunk, { stream: true }); } });
    const reloaded = Simulation.fromSave(JSON.parse(exported));
    expect(serializeSave(reloaded.snapshot())).toBe(serializeSave(world.original));
    world.s.advance(600, { interruptible: false }); control.advance(600, { interruptible: false });
    await world.s.archiveHistory({ keepRecent: 1 });
    expect(serializeSave(await world.s.snapshotAsync())).toBe(serializeSave(control.snapshot()));
    expect(backend.put).toHaveBeenCalled(); expect(world.s.bus.errors).toEqual([]);
    world.s.dispose(); reloaded.dispose(); control.dispose();
  });
});

/** Stands in for gpu-d3d11.exe: same line protocol, pages in a Map. */
const helper = `
const pages = new Map();
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const [command, key, data] = line.split(' ');
  if (key === 'dead') process.exit(3);
  if (key === 'ee') return;
  const reply = command === 'cput' ? (pages.set(key, data), { stored: true }) : command === 'cget' ? (pages.has(key) ? { found: true, data: pages.get(key) } : { found: false })
    : command === 'cdel' ? (pages.delete(key), { deleted: true }) : command === 'cclear' ? (pages.clear(), { cleared: true }) : { error: true };
  process.stdout.write(JSON.stringify(reply) + String.fromCharCode(10));
});`;
const start = (timeoutMs = 10_000) => pageCacheProcess({ executable: process.execPath, args: ['-e', helper], timeoutMs });

describe('17.5 page cache process channel (synthetic helper process)', () => {
  it('round-trips bytes in call order and ends the process on close', async () => {
    const onExit = vi.fn(), cache = pageCacheProcess({ executable: process.execPath, args: ['-e', helper], onExit });
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    const [stored, read] = await Promise.all([cache.put('ab', bytes.subarray(3)), cache.get('ab')]);
    expect(stored).toBe(true); expect(read).toEqual(bytes.slice(3));
    await cache.clear(); expect(await cache.get('ab')).toBeUndefined();
    await cache.close(); await cache.close();
    expect(onExit).toHaveBeenCalledOnce();
    await expect(cache.get('ab')).rejects.toThrow(/unavailable/);
  });

  // 'ee' hangs the stand-in helper and 'dead' ends it; keys must be hex.
  it.each([['ee', 'timeout'], ['dead', 'helper exited']])('stays unavailable after a %s request', async (key, reason) => {
    const cache = start(key === 'ee' ? 1500 : 10_000);
    await expect(cache.get(key)).rejects.toThrow(reason);
    await expect(cache.get('ab')).rejects.toThrow(/unavailable/);
    expect(cache.failure).toBe(reason);
    await cache.close();
  });

  it('treats an error reply as a failed backend', async () => {
    const cache = start();
    await expect(cache.usage()).rejects.toThrow(/error reply/);
    expect(cache.failure).not.toBe('');
    await cache.close();
  });
});
