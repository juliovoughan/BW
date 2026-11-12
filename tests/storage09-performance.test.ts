import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CheckpointStore, MemoryCheckpointStorage, StorageBudgetExceeded, encodeJsonBounded, jsonByteLengthBounded, jsonChunks, serializeSave, writeJsonStream, type CheckpointStorage } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';

const text = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

describe('bounded persistence encoding preserves canonical bytes and admission', () => {
  it('matches exact UTF-8 JSON for receipt records, controls, numeric keys and lone surrogates', () => {
    const value = Object.assign(Object.create(null) as Record<string, unknown>, {
      '10': true, '2': false, 'receipt:citizen-3:work:120': true, __unused: undefined,
      utf8: '🌊é水\ud800\udfff\u0000\b\f\n\r\t"\\', data: [undefined, null, -0, 1e25, true],
    });
    Object.defineProperty(value, '__proto__', { enumerable: true, value: { safe: true } });
    const expected = JSON.stringify(value), bytes = new TextEncoder().encode(expected);
    expect(text(encodeJsonBounded(value, 65536))).toBe(expected);
    expect(text(encodeJsonBounded(value, bytes.length))).toBe(expected);
    expect(jsonByteLengthBounded(value, bytes.length)).toBe(bytes.length);
    expect(() => encodeJsonBounded(value, bytes.length - 1)).toThrow(StorageBudgetExceeded);
    for (const chunkBytes of [1, 7, 17, 1024]) expect(Buffer.concat([...jsonChunks(value, { chunkBytes })]).toString()).toBe(expected);
  });

  it('streams large primitive records with bounded buffers in native key order', () => {
    const value = Object.create(null) as Record<string, unknown>;
    for (let n = 1000; n >= 0; n--) value[String(n)] = n % 3 ? 'record-' + n + '🌊' : true;
    for (let n = 0; n < 500; n++) value[`receipt:citizen-${n}:meal:${120 + n}`] = true;
    Object.defineProperty(value, '__proto__', { enumerable: true, value: 'ordinary-data' });
    value.large = 'x'.repeat(10000); value.omitted = undefined;
    const expected = JSON.stringify(value);
    for (const chunkBytes of [1, 17, 16384]) {
      const chunks = [...jsonChunks(value, { chunkBytes })];
      expect(chunks.every(chunk => chunk.length <= chunkBytes)).toBe(true);
      expect(Buffer.concat(chunks).toString()).toBe(expected);
    }
    expect(() => [...jsonChunks({ child: value }, { maxDepth: 1 })]).toThrow('depth');
  });

  it('retains exact segment admission at UTF-8 byte limits', () => {
    for (const value of ['a'.repeat(4094), { ascii: 'x'.repeat(4065) }, ['🌊'.repeat(510)]]) {
      const bytes = Buffer.from(JSON.stringify(value));
      expect(encodeJsonBounded(value, bytes.length)).toEqual(new Uint8Array(bytes));
      expect(() => encodeJsonBounded(value, bytes.length - 1)).toThrow(StorageBudgetExceeded);
    }
  });

  it('never invokes JSON hooks and reads accessors only once', () => {
    let reads = 0, hooks = 0;
    const value = { before: 'a', get observed() { reads++; return `observation-${reads}`; } };
    Object.defineProperty(value, 'toJSON', { value() { hooks++; return 'different'; } });
    expect(text(encodeJsonBounded(value, 65536))).toBe('{"before":"a","observed":"observation-1"}');
    expect(reads).toBe(1); expect(hooks).toBe(0);
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
    try {
      Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value() { hooks++; return 'incorrect'; } });
      expect(text(encodeJsonBounded({ truth: true }, 65536))).toBe('{"truth":true}');
      expect(hooks).toBe(0);
    } finally {
      if (previous) Object.defineProperty(Object.prototype, 'toJSON', previous); else Reflect.deleteProperty(Object.prototype, 'toJSON');
    }
  });

  it('keeps sink backpressure before reading a later accessor and bounds every owned buffer', async () => {
    let reads = 0, release: (() => void) | undefined;
    const value = { first: 'x'.repeat(200), get later() { reads++; return 'later'; } }, buffers: Uint8Array[] = [];
    const pending = writeJsonStream(value, { async write(chunk) { buffers.push(chunk); if (buffers.length === 1) await new Promise<void>(resolve => { release = resolve; }); } }, { chunkBytes: 11 });
    expect(reads).toBe(0); expect(buffers).toHaveLength(1); release!(); await pending;
    expect(reads).toBe(1); expect(buffers.every(chunk => chunk.length <= 11)).toBe(true);
    expect(new Set(buffers.map(chunk => chunk.buffer)).size).toBe(buffers.length);
    expect(Buffer.concat(buffers).toString()).toBe('{"first":"' + 'x'.repeat(200) + '","later":"later"}');
  });

  it('rejects invalid graph values and cycles without activating a corrupt checkpoint', async () => {
    const simulation = createSimulation({ population: 4, seed: 'persistence09-source-validation', workload: 'phase06' });
    try {
      const storage = new MemoryCheckpointStorage(), store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 2048 });
      const first = await simulation.checkpoint(store, 'validated');
      simulation.world.citizens[Object.keys(simulation.world.citizens)[0]!]!.needs.hunger = NaN;
      await expect(simulation.checkpoint(store, 'validated')).rejects.toThrow();
      expect(await storage.active('validated')).toBe(first.commitId);
      const cycle: unknown[] = []; cycle.push(cycle);
      expect(() => encodeJsonBounded(cycle, 65536)).toThrow('Cyclic');
      for (const value of [new Date(), { bad: Infinity }, { bad: 1n }]) expect(() => encodeJsonBounded(value, 65536)).toThrow();
    } finally { simulation.dispose(); }
  });

  it('round-trips real scheduler, RNG and receipts with bounded writes and unchanged continuation', async () => {
    const simulation = createSimulation({ population: 8, seed: 'persistence09-continuation', workload: 'phase06' });
    let restored: Simulation | undefined;
    try {
      simulation.advance(240, { interruptible: false });
      const memory = new MemoryCheckpointStorage(), writes: number[] = [];
      let inFlight = 0, maxInFlight = 0;
      const storage: CheckpointStorage = {
        read: (...args) => memory.read(...args), active: (...args) => memory.active(...args), commit: (...args) => memory.commit(...args),
        async put(key, bytes) { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); try { if (key.startsWith('blobs/')) writes.push(bytes.length); await Promise.resolve(); return await memory.put(key, bytes); } finally { inFlight--; } },
      };
      const store = new CheckpointStore(storage, nodeSha256, { segmentEntries: 7, maxSegmentBytes: 2048, cacheBytes: 0 });
      const before = serializeSave(simulation.snapshot()), checkpoint = await simulation.checkpoint(store, 'main');
      expect(writes.length).toBeGreaterThan(1); expect(Math.max(...writes)).toBeLessThanOrEqual(2048); expect(maxInFlight).toBe(1);
      restored = await Simulation.fromCheckpoint(store, 'main');
      expect(restored).toBeDefined(); expect(serializeSave(restored!.snapshot())).toBe(before);
      const bytes: Uint8Array[] = []; await restored!.exportSave({ write(chunk) { bytes.push(chunk); } });
      expect(createHash('sha256').update(Buffer.concat(bytes)).digest('hex')).toBe(createHash('sha256').update(before).digest('hex'));
      expect((await store.manifest(checkpoint.commitId)).version).toBe(1);
      simulation.advance(180, { interruptible: false }); restored!.advance(180, { interruptible: false });
      expect(serializeSave(restored!.snapshot())).toBe(serializeSave(simulation.snapshot()));
    } finally { simulation.dispose(); restored?.dispose(); }
  });
});
