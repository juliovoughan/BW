import { describe, it, expect, vi } from 'vitest';
import { createSimulation } from '@blackwater/simulation';
import { CheckpointStore } from '../packages/core/src/storage/checkpoint';
import { MemoryCheckpointStorage } from '../packages/core/src/storage/memory';
import { jsonChunks, encodeJsonBounded } from '../packages/core/src/storage/stream';
import type { CheckpointStorage } from '../packages/core/src/storage/types';
import { nodeSha256 } from '../tools/storage/node';

const streamed = (value: unknown, chunkBytes = 31, maxDepth = 256) => Buffer.concat([...jsonChunks(value, { chunkBytes, maxDepth })]).toString();
describe('bounded native streaming subtrees', () => {
  it('serializes bounded subtrees without allowing a save-sized native stringify', () => {
    const value = { citizens: Array.from({ length: 1500 }, (_, i) => ({ id: `npc:${i}`, text: '\u0000🌊é\\"'.repeat(40), needs: [i / 17, -0, null] })) };
    const nativeSerialize = JSON.stringify.bind(JSON), expected = nativeSerialize(value), native = vi.spyOn(JSON, 'stringify');
    try {
      expect(streamed(value, 257)).toBe(expected);
      const objects = native.mock.calls.map(([arg]) => arg).filter(arg => arg !== null && typeof arg === 'object');
      expect(objects.length).toBeGreaterThan(100); expect(objects).not.toContain(value); expect(objects).not.toContain(value.citizens);
      for (const object of objects) expect(Buffer.byteLength(nativeSerialize(object))).toBeLessThanOrEqual(16384);
    } finally { native.mockRestore(); }
  });
  it('keeps custom depth limits and validation on nested objects using the native path', () => {
    expect(() => streamed({ a: { b: 2 } }, 7, 1)).toThrow('depth');
    expect(streamed({ a: { b: 2 } }, 1, 2)).toBe('{"a":{"b":2}}');
    const child: Record<string, unknown> = { padding: 'x'.repeat(18000) }; child.self = child;
    expect(() => streamed(child)).toThrow('Cyclic');
    expect(() => streamed({ records: [1, { value: NaN }] })).toThrow('Nonfinite');
  });
  it('does not invoke inherited array hooks or evaluate inherited accessors twice', () => {
    let hooks = 0, reads = 0;
    const prototype = Object.create(Array.prototype) as object;
    Object.defineProperty(prototype, 'toJSON', { value() { hooks++; return 'wrong'; } });
    Object.defineProperty(prototype, '0', { get() { reads++; return 'only-once'; } });
    const array = new Array<unknown>(1); Object.setPrototypeOf(array, prototype);
    expect(streamed(array)).toBe('["only-once"]'); expect(reads).toBe(1); expect(hooks).toBe(0);
    reads = 0; expect(Buffer.from(encodeJsonBounded(array, 1024)).toString()).toBe('["only-once"]'); expect(reads).toBe(1); expect(hooks).toBe(0);
  });
});

describe('selective checkpoint subtree hydration', () => {
  it('reads a real citizen from one epoch with far fewer bytes than a whole save and detaches the result', async () => {
    const simulation = createSimulation({ population: 300, workload: 'phase05', seed: 'selective06' }), memory = new MemoryCheckpointStorage();
    let bytes = 0;
    const storage: CheckpointStorage = { active: (...a) => memory.active(...a), put: (...a) => memory.put(...a), commit: (...a) => memory.commit(...a), async read(...args) { const value = await memory.read(...args); bytes += value?.length ?? 0; return value; } };
    const store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 8192, segmentEntries: 8, cacheBytes: 0 });
    const before = simulation.snapshot(), saved = await store.save('main', before), id = Object.keys(before.world.citizens)[100]!;
    bytes = 0; const result = await store.readPath('main', ['world', 'citizens', id]);
    expect(result).toEqual({ commitId: saved.commitId, epoch: { time: before.world.time, revision: before.world.revision }, value: before.world.citizens[id] });
    expect(bytes).toBeLessThan(Buffer.byteLength(JSON.stringify(before)) / 2);
    (result!.value as { needs: { hunger: number } }).needs.hunger = -100;
    expect((await store.readPath('main', ['world', 'citizens', id, 'needs', 'hunger']))!.value).toBe(before.world.citizens[id]!.needs.hunger);
    expect((await store.readPath('main', ['world', 'citizens', 'missing']))!.value).toBeUndefined();
    expect((await store.readPath('main', ['world', 'citizens', id, '__proto__']))!.value).toBeUndefined();
    expect(await store.readPath('missing', ['world'])).toBeUndefined();
    expect(simulation.snapshot()).toEqual(before); simulation.dispose();
  });
  it('supports array page and oversized item paths, pinned commits and cancellation', async () => {
    const simulation = createSimulation({ population: 5, workload: 'phase05' }), memory = new MemoryCheckpointStorage(), store = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 1024, segmentEntries: 2 });
    const snapshot = simulation.snapshot();
    for (let i = 0; i < 9; i++) snapshot.world.log.push({ id: `read:${i}`, at: 0, type: 'read', message: 'x'.repeat(i === 5 ? 4000 : 80), entityIds: [], important: true });
    const original = await store.save('main', snapshot), index = snapshot.world.log.length - 4;
    expect((await store.readPath('main', ['world', 'log', index, 'message']))!.value).toBe('x'.repeat(4000));
    simulation.advance(1, { interruptible: false }); await simulation.checkpoint(store, 'main');
    expect((await store.readPath('main', ['world', 'time'], { commitId: original.commitId }))!.value).toBe(snapshot.world.time);
    expect((await store.readPath('main', ['world', 'time']))!.value).toBe(snapshot.world.time + 1);
    const abort = new AbortController(); abort.abort(new Error('requested abort'));
    await expect(store.readPath('main', ['world'], { signal: abort.signal })).rejects.toThrow('requested abort');
    await expect(store.readPath('main', [])).rejects.toThrow('path'); simulation.dispose();
  });
  it('captures the active commit once and rejects a mid-read abort before exposing a value', async () => {
    const simulation = createSimulation({ population: 4, workload: 'phase05' }), memory = new MemoryCheckpointStorage();
    const originalStore = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 1024 });
    const initialTime = simulation.world.time, old = await simulation.checkpoint(originalStore, 'main');
    simulation.advance(20, { interruptible: false }); const next = await simulation.checkpoint(originalStore, 'main');
    let reads = 0;
    const changedPointer: CheckpointStorage = { read: (...a) => memory.read(...a), put: (...a) => memory.put(...a), commit: (...a) => memory.commit(...a), async active() { return ++reads === 1 ? old.commitId : next.commitId; } };
    const result = await new CheckpointStore(changedPointer, nodeSha256, { maxSegmentBytes: 1024 }).readPath('main', ['world', 'time']);
    expect(result!.commitId).toBe(old.commitId); expect(result!.value).toBe(initialTime); expect(reads).toBe(1);
    const abort = new AbortController();
    const interrupted: CheckpointStorage = { active: (...a) => memory.active(...a), put: (...a) => memory.put(...a), commit: (...a) => memory.commit(...a), async read(...a) { const data = await memory.read(...a); abort.abort(Error('mid-read abort')); return data; } };
    await expect(new CheckpointStore(interrupted, nodeSha256, { maxSegmentBytes: 1024 }).readPath('main', ['world', 'time'], { signal: abort.signal })).rejects.toThrow('mid-read abort');
    simulation.dispose();
  });

});
