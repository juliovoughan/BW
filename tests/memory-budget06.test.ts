import { describe, expect, it } from 'vitest';
import { MemoryBudgetExceeded, MemoryBudgetManager, MemoryBudgetQueueFull } from '../packages/core/src/memory/budget';

function latch() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

describe('temporary-memory admission without changing logical simulation', () => {
  it('queues real asynchronous work by both byte budget and concurrency with FIFO backpressure', async () => {
    const manager = new MemoryBudgetManager({ maxBytes: 100, maxConcurrent: 2, maxQueued: 4 }), gates = [latch(), latch(), latch()], starts: string[] = [];
    const operation = (id: string, bytes: number, index: number) => manager.run({ id, estimatedBytes: bytes }, async lease => { starts.push(lease.id); await gates[index]!.promise; return id; });
    const first = operation('save', 70, 0), second = operation('load', 40, 1), third = operation('inspect', 10, 2);
    await Promise.resolve(); expect(starts).toEqual(['save']); expect(manager.inspect()).toMatchObject({ active: 1, queued: 2, reservedBytes: 70 });
    gates[0]!.resolve(); await first; await Promise.resolve(); expect(starts).toEqual(['save', 'load', 'inspect']);
    expect(manager.inspect()).toMatchObject({ active: 2, queued: 0, reservedBytes: 50, peakReservedBytes: 70, peakActive: 2 });
    gates[1]!.resolve(); gates[2]!.resolve(); await Promise.all([second, third]);
    expect(manager.inspect()).toMatchObject({ active: 0, reservedBytes: 0, started: 3, completed: 3 });
  });
  it('bounds queues, refuses oversized allocations, and releases after failed operations', async () => {
    const manager = new MemoryBudgetManager({ maxBytes: 10, maxQueued: 1 }), lease = await manager.acquire({ id: 'held', estimatedBytes: 10 });
    const queued = manager.acquire({ id: 'pending', estimatedBytes: 1 });
    await expect(manager.acquire({ id: 'overflow', estimatedBytes: 1 })).rejects.toBeInstanceOf(MemoryBudgetQueueFull);
    await expect(manager.acquire({ id: 'too-large', estimatedBytes: 11 })).rejects.toBeInstanceOf(MemoryBudgetExceeded);
    lease.release(); lease.release(); const next = await queued; next.release();
    await expect(manager.run({ id: 'failing-write', estimatedBytes: 5 }, async () => { throw new Error('storage failed'); })).rejects.toThrow('storage failed');
    expect(manager.inspect()).toMatchObject({ active: 0, queued: 0, reservedBytes: 0, completed: 3, rejected: 2, failedOperations: 1 });
    const noQueue = new MemoryBudgetManager({ maxBytes: 10, maxQueued: 0 }); const direct = await noQueue.acquire({ id: 'immediate', estimatedBytes: 1 }); direct.release();
  });
  it('cancels a queued reservation, keeps active memory reserved until settlement, and never starts a cancelled waiter', async () => {
    const manager = new MemoryBudgetManager({ maxBytes: 10 }), active = new AbortController(), waiting = new AbortController(), gate = latch(); let ran = false;
    const first = manager.run({ id: 'active', estimatedBytes: 10, signal: active.signal }, async () => { await gate.promise; });
    const second = manager.run({ id: 'cancelled', estimatedBytes: 5, signal: waiting.signal }, () => { ran = true; });
    waiting.abort(new Error('user cancelled queued export')); await expect(second).rejects.toThrow('queued export');
    active.abort(); expect(manager.inspect()).toMatchObject({ active: 1, reservedBytes: 10, queued: 0, cancelled: 1 });
    gate.resolve(); await first; expect(ran).toBe(false); expect(manager.inspect().reservedBytes).toBe(0);
    const prior = new AbortController(); prior.abort(new Error('already cancelled'));
    await expect(manager.acquire({ id: 'prior', estimatedBytes: 0, signal: prior.signal })).rejects.toThrow('already cancelled');
  });
  it('reclaims only registered derived caches before admission and reports exact observed accounting', async () => {
    const manager = new MemoryBudgetManager({ maxBytes: 100 }); let bytes = 60, clears = 0;
    const unregister = manager.registerCache({ id: 'checkpoint-lru', bytes: () => bytes, clear() { bytes = 0; clears++; } });
    const lease = await manager.acquire({ id: 'hydrate', estimatedBytes: 70 });
    expect(clears).toBe(1); expect(manager.inspect()).toMatchObject({ cacheBytes: 0, reservedBytes: 70, reclaimCalls: 1, reclaimedBytes: 60, peakAccountedBytes: 70 }); lease.release();
    const inspection = manager.inspect(); inspection.queue.push({ id: 'fake', estimatedBytes: 1 }); expect(manager.inspect().queue).toEqual([]);
    unregister(); bytes = 1000; expect(manager.inspect().cacheBytes).toBe(0);
    manager.registerCache({ id: 'broken-cache', bytes: () => 100, clear() { throw new Error('cannot clear'); } });
    await expect(manager.acquire({ id: 'blocked', estimatedBytes: 1 })).rejects.toThrow('could not release');
    expect(manager.inspect()).toMatchObject({ reclaimFailures: 1, active: 0, queued: 0 });
  });
  it('validates configuration, request mutation and cache accounting rather than silently overcommitting', async () => {
    expect(() => new MemoryBudgetManager({ maxBytes: 0 })).toThrow('configuration');
    expect(() => new MemoryBudgetManager({ maxBytes: 10, maxConcurrent: 0 })).toThrow('configuration');
    const manager = new MemoryBudgetManager({ maxBytes: 10 });
    await expect(manager.acquire({ id: '', estimatedBytes: 1 })).rejects.toThrow('request');
    await expect(manager.acquire({ id: 'negative', estimatedBytes: -1 })).rejects.toThrow('request');
    expect(() => manager.registerCache({ id: 'invalid', bytes: () => -1, clear() {} })).toThrow('accounting');
    const first = await manager.acquire({ id: 'first', estimatedBytes: 10 }), request = { id: 'copied', estimatedBytes: 5 }, pending = manager.acquire(request);
    request.id = 'tampered'; request.estimatedBytes = 1000; first.release(); const lease = await pending;
    expect(lease.id).toBe('copied'); expect(lease.estimatedBytes).toBe(5); lease.release();
  });
});
