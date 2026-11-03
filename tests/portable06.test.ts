import { describe, expect, it, vi } from 'vitest';
import { MemoryCheckpointStorage, serializeSave, type CheckpointStorage, type JsonSink, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, type Simulation } from '@blackwater/simulation';
import { ColdHistoryStore, applyColdArchivePlan } from '../packages/core/src/storage/cold-history';
import { WarmArchiveStore, applyWarmArchivePlan } from '../packages/core/src/storage/warm-archive';
import { writePortableSave } from '../packages/core/src/storage/portable';
import { nodeSha256 } from '../tools/storage/node';

const view = (s: Simulation): SaveSnapshot => ({ formatVersion: 1, world: s.world, rng: s.rng.snapshot(), scheduler: s.scheduler.snapshot() });
function transfer(s: Simulation, count: number, start = 0) {
  const [a, b] = Object.values(s.world.citizens);
  for (let index = start; index < start + count; index++) {
    const result = s.resolver.resolve([{ id: `portable-transfer:${index}`, source: 'portable-verification', priority: 1, commands: [
      { type: 'money.transfer', from: a!.accountId, to: index % 9 ? b!.accountId : s.world.player.accountId, amountCents: 1, reason: `Pagamento ${index}: 🌊 café \\ \" \u0000` },
    ] }]); expect(result.rejected).toEqual([]);
  }
}
function biography(s: Simulation) {
  const id = Object.keys(s.world.citizens)[2]!;
  const result = s.resolver.resolve([{ id: 'portable-history', source: 'portable-verification', priority: 1, commands: [
    { type: 'citizen.update', citizenId: id, patch: { memories: Array.from({ length: 30 }, (_, index) => ({ id: `memory:${index}`, at: s.world.time, kind: 'biography', summary: `${index}: a biography of the coast 🌊. `.repeat(30), importance: .9 })) } },
    { type: 'citizen.die', citizenId: id, cause: 'Natural causes' },
  ] }]); expect(result.rejected).toEqual([]); return id;
}
function collector() {
  const buffers: Uint8Array[] = []; let closed = false; let aborted: unknown;
  const sink: JsonSink = { write(chunk) { buffers.push(chunk.slice()); }, close() { closed = true; }, abort(reason) { aborted = reason; } };
  return { sink, buffers, text: () => Buffer.concat(buffers).toString('utf8'), closed: () => closed, aborted: () => aborted };
}

describe('portable streaming across hot, warm and cold persistence', () => {
  it('writes exact native JSON while directly substituting archived fields without cloning or full ledger hydration', async () => {
    const s = createSimulation({ seed: 'portable06-exact', population: 12, workload: 'phase05' }), memory = new MemoryCheckpointStorage();
    transfer(s, 40); biography(s);
    const history = new ColdHistoryStore(memory, nodeSha256, { maxPageBytes: 1024, pageEntries: 3 }), warm = new WarmArchiveStore(memory, nodeSha256, { maxPageBytes: 1024 });
    applyColdArchivePlan(s.world, await history.prepare(s.world, { keepRecent: 7 }));
    transfer(s, 16, 40);
    const canonical = await history.hydrateSnapshot(view(s));
    applyColdArchivePlan(s.world, await history.prepare(s.world, { keepRecent: 2 }));
    applyWarmArchivePlan(s.world, await warm.prepare(s.world));
    const streamingView = view(s), before = JSON.stringify(streamingView), output = collector();
    const originalClone = globalThis.structuredClone;
    const clone = vi.spyOn(globalThis, 'structuredClone').mockImplementation(value => {
      if (value === streamingView || value === s.world || value === s.world.transactions) throw new Error('portable export must not clone the world or ledger');
      return originalClone(value);
    });
    const hydrate = vi.spyOn(history, 'hydrateSnapshot').mockRejectedValue(new Error('portable export must not hydrate the ledger'));
    let result;
    try { result = await writePortableSave(streamingView, output.sink, { history, warm, chunkBytes: 73 }); }
    finally { clone.mockRestore(); hydrate.mockRestore(); }
    expect(output.closed()).toBe(true); expect(output.aborted()).toBeUndefined();
    expect(output.text()).toBe(serializeSave(canonical)); expect(result.bytes).toBe(Buffer.byteLength(output.text())); expect(result.chunks).toBe(output.buffers.length);
    expect(output.buffers.every(chunk => chunk.byteLength <= 73)).toBe(true); expect(JSON.stringify(view(s))).toBe(before);
    const parsed = JSON.parse(output.text()) as SaveSnapshot; expect(parsed.world.coldHistory).toBeUndefined(); expect(parsed.world.warmArchive).toBeUndefined();
    expect(parsed.world.transactions).toEqual(canonical.world.transactions); s.dispose();
  });
  it('retains backpressure until each sink write completes and cancels before writing another buffer', async () => {
    const s = createSimulation({ population: 4, seed: 'portable06-backpressure', workload: 'phase05' });
    let release!: () => void; const gate = new Promise<void>(done => { release = done; });
    let writes = 0, closed = false, aborted: unknown; const controller = new AbortController();
    const exportPromise = writePortableSave(view(s), { async write() { writes++; await gate; }, close() { closed = true; }, abort(reason) { aborted = reason; } }, { signal: controller.signal, chunkBytes: 128 });
    await vi.waitFor(() => expect(writes).toBe(1)); controller.abort(new Error('export cancelled')); release();
    await expect(exportPromise).rejects.toThrow('export cancelled'); expect(writes).toBe(1); expect(closed).toBe(false); expect(aborted).toBeInstanceOf(Error); s.dispose();
  });
  it('requires external dependencies and aborts corrupted streams without activating a completed save', async () => {
    const s = createSimulation({ population: 5, seed: 'portable06-corrupt', workload: 'phase05' }), memory = new MemoryCheckpointStorage(); transfer(s, 20);
    const history = new ColdHistoryStore(memory, nodeSha256, { pageEntries: 2 }); applyColdArchivePlan(s.world, await history.prepare(s.world, { keepRecent: 0 }));
    const missing = collector(); await expect(writePortableSave(view(s), missing.sink)).rejects.toThrow('Cold history storage'); expect(missing.closed()).toBe(false); expect(missing.aborted()).toBeInstanceOf(Error);
    const ref = s.world.coldHistory!.segments[0]!;
    const corrupt: CheckpointStorage = { active: (...args) => memory.active(...args), commit: (...args) => memory.commit(...args), put: (...args) => memory.put(...args), async read(key, maximum) { const bytes = await memory.read(key, maximum); if (bytes && key === `blobs/${ref.hash}`) bytes[0] = bytes[0]! ^ 1; return bytes; } };
    const output = collector(); await expect(writePortableSave(view(s), output.sink, { history: new ColdHistoryStore(corrupt, nodeSha256) })).rejects.toThrow('corrupt');
    expect(output.closed()).toBe(false); expect(output.aborted()).toBeInstanceOf(Error); expect(s.world.coldHistory).toBeDefined(); s.dispose();
  });
  it('streams the ledger in bounded windows after repeated archival and yields detached transactions', async () => {
    const s = createSimulation({ population: 5, seed: 'portable06-ledger', workload: 'phase05' }), memory = new MemoryCheckpointStorage();
    transfer(s, 23); const history = new ColdHistoryStore(memory, nodeSha256, { pageEntries: 3 });
    applyColdArchivePlan(s.world, await history.prepare(s.world, { keepRecent: 5 })); transfer(s, 14, 23);
    const full = await history.hydrateSnapshot(view(s)); applyColdArchivePlan(s.world, await history.prepare(s.world, { keepRecent: 1 }));
    const streamed = []; for await (const transaction of history.streamTransactions(s.world, { windowEntries: 2 })) streamed.push(transaction);
    expect(streamed).toEqual(full.world.transactions);
    const hot = s.world.transactions[0]!, originalReason = hot.reason; streamed.find(transaction => transaction.id === hot.id)!.reason = 'external mutation'; expect(s.world.transactions[0]!.reason).toBe(originalReason);
    const iterator = history.streamTransactions(s.world, { windowEntries: 2 }); await iterator.next(); transfer(s, 1, 1000); await expect(iterator.next()).rejects.toThrow('World changed'); s.dispose();
  });
  it('rejects epoch changes during export and propagates sink failures through abort', async () => {
    const s = createSimulation({ population: 4, seed: 'portable06-conflict', workload: 'phase05' });
    const before = view(s); let aborted: unknown;
    await expect(writePortableSave(before, { write() { s.world.revision++; }, abort(reason) { aborted = reason; } })).rejects.toThrow('World changed'); expect(aborted).toBeInstanceOf(Error);
    const failed = new Error('disk full'); let reason: unknown;
    await expect(writePortableSave(view(s), { write() { throw failed; }, abort(error) { reason = error; } })).rejects.toBe(failed); expect(reason).toBe(failed); s.dispose();
  });
});
