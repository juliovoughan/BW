import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MemoryCheckpointStorage, serializeSave, type CheckpointStorage } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { ColdHistoryStore } from '../packages/core/src/storage/cold-history';
import {
  OFFLOAD_MODES, type AdapterCapabilities, type GpuFailure, type OffloadDecision, type OffloadMode, type OffloadPolicy, type OffloadRequest,
  type OffloadSnapshot, type SystemObservation,
} from '../packages/simulation/src/offload/contract';
import { conservativeBoxCounts } from '../packages/simulation/src/population/proximity-accelerator';
import { pageCacheProcess } from '../tools/diagnostics/gpu-page-cache';
import { adapterFacts, BoxSessionError, boxCountSession, readBoxAdapter } from '../tools/offload/box-session';
import { controlledPageBackend, timedStorage, type ControlledPageOptions, type PageDevice } from '../tools/offload/cold-pages';
import { maxDeltaRanges, planDelta } from '../tools/offload/delta';
import { nodeSha256 } from '../tools/storage/node';

// SYNTHETIC: policy, helper, device and clock are stand-ins. No compiler or GPU is used. The ledger and its store are real.
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const bitsOf = (values: Float32Array) => [...new Uint32Array(values.slice().buffer)];

describe('offload: delta plan', () => {
  it('reproduces the next input bit for bit from ascending, separate ranges', () => {
    const random = lcg(1);
    let planned = 0;
    for (let trial = 0; trial < 300; trial++) {
      const n = 1 + Math.floor(random() * 300), dirty = random() * 0.4;
      const make = () => Float32Array.from({ length: n }, () => random() * 100 - 50);
      const old = { xs: make(), ys: make() }, next = { xs: old.xs.slice(), ys: old.ys.slice() };
      for (let i = 0; i < n; i++) if (random() < dirty) (random() < 0.5 ? next.xs : next.ys)[i] = random();
      const ranges = planDelta(old, next);
      if (!ranges) continue;
      planned++;
      expect(ranges.length).toBeLessThanOrEqual(maxDeltaRanges);
      let end = -2;
      for (const { start, count } of ranges) {
        expect(start).toBeGreaterThan(end + 1); // a gap of one point is cheaper to send than a header
        expect(count).toBeGreaterThan(0);
        end = start + count;
        expect(end).toBeLessThanOrEqual(n);
        old.xs.set(next.xs.subarray(start, end), start); old.ys.set(next.ys.subarray(start, end), start);
      }
      expect(bitsOf(old.xs)).toEqual(bitsOf(next.xs)); expect(bitsOf(old.ys)).toEqual(bitsOf(next.ys));
    }
    expect(planned).toBeGreaterThan(50);
  });

  it('compares bits, honours views and falls back to a full upload', () => {
    const zeros = (n: number) => ({ xs: new Float32Array(n), ys: new Float32Array(n) });
    const changed = (n: number, ...at: number[]) => { const input = zeros(n); for (const i of at) input.ys[i] = 1; return input; };
    expect(planDelta(zeros(8), zeros(8))).toEqual([]);
    const negative = zeros(8); negative.xs[3] = -0;
    expect(planDelta(zeros(8), negative)).toEqual([{ start: 3, count: 1 }]);
    const nan = zeros(8); nan.xs[2] = NaN;
    expect(planDelta(nan, { xs: nan.xs.slice(), ys: nan.ys.slice() })).toEqual([]);
    expect(planDelta(zeros(20), changed(20, 4, 6, 9))).toEqual([{ start: 4, count: 3 }, { start: 9, count: 1 }]);
    const wide = new Float32Array(10); wide[5] = 1;
    expect(planDelta(zeros(8), { xs: wide.subarray(1, 9), ys: new Float32Array(8) })).toEqual([{ start: 4, count: 1 }]);
    expect(planDelta(zeros(8), zeros(9))).toBeNull();
    expect(planDelta(zeros(10), changed(10, 0, 1, 2, 3, 4))).toHaveLength(1);
    expect(planDelta(zeros(10), changed(10, 0, 1, 2, 3, 4, 5))).toBeNull();
    const every = (count: number) => changed(1000, ...Array.from({ length: count }, (_, i) => i * 10));
    expect(planDelta(zeros(1000), every(64))).toHaveLength(64);
    expect(planDelta(zeros(1000), every(65))).toBeNull();
  });
});

/** Same checks and replies as BoxCount/BoxPool in gpu-d3d11.cs, on the CPU. */
function fakeHelper() {
  let pool: { version: number; xs: Float32Array; ys: Float32Array } | null = null;
  const requests: { command: string; base?: number; version?: number; ranges?: number }[] = [];
  const floats = (bytes: Buffer, at: number, count: number) => Float32Array.from({ length: count }, (_, i) => bytes.readFloatLE(at + 4 * i));
  const encode = (counts: Uint32Array) => Buffer.from(counts.buffer, counts.byteOffset, counts.byteLength).toString('base64');
  const helper = {
    requests,
    forget() { pool = null; },
    /** Replaces an honest reply. */
    tamper: undefined as ((reply: Record<string, unknown>) => unknown) | undefined,
    rawRequest(line: string): string {
      const [command = '', data = ''] = line.split(' '), reply = helper.answer(command, Buffer.from(data, 'base64'));
      const sent = helper.tamper ? helper.tamper(reply) : reply;
      return typeof sent === 'string' ? sent : JSON.stringify(sent);
    },
    answer(command: string, bytes: Buffer): Record<string, unknown> {
      if (command === 'trim') { requests.push({ command }); pool = null; return { trimmed: true }; }
      const n = bytes.readInt32LE(0), radius = bytes.readFloatLE(4);
      if (command === 'boxcount') {
        requests.push({ command });
        if (bytes.length !== 16 + 8 * n) return { error: true };
        return { completed: true, timings: { computeMs: 1, compileMs: 0 }, counts: encode(conservativeBoxCounts(floats(bytes, 16, n), floats(bytes, 16 + 4 * n, n), radius)) };
      }
      const base = bytes.readUInt32LE(16), version = bytes.readUInt32LE(20), count = bytes.readInt32LE(24);
      requests.push({ command, base, version, ranges: count });
      const ranges = base ? Array.from({ length: count }, (_, i) => ({ start: bytes.readInt32LE(32 + 8 * i), count: bytes.readInt32LE(36 + 8 * i) })) : [{ start: 0, count: n }];
      const changed = ranges.reduce((sum, range) => sum + range.count, 0), data = 32 + 8 * count;
      if (!version || count > 64 || (!base && count) || bytes.length !== data + 8 * changed) return { error: true };
      if (base && (pool?.version !== base || pool.xs.length !== n)) return { stale: true };
      const next = base && pool ? pool : { version, xs: new Float32Array(n), ys: new Float32Array(n) };
      let at = data;
      for (const values of [next.xs, next.ys]) for (const range of ranges) { values.set(floats(bytes, at, range.count), range.start); at += 4 * range.count; }
      next.version = version; pool = next;
      return { completed: true, version, timings: { computeMs: 1, compileMs: 0, kernelMs: 0.5 }, counts: encode(conservativeBoxCounts(next.xs, next.ys, radius)) };
    },
  };
  return helper;
}

describe('offload: box-count session (synthetic helper)', () => {
  const radius = 10;
  function points(n = 100) { const random = lcg(7); return { xs: Float32Array.from({ length: n }, () => random() * 100), ys: Float32Array.from({ length: n }, () => random() * 100) }; }

  it('goes full, delta, stale and full again with the right answer every time', () => {
    const helper = fakeHelper(), session = boxCountSession(helper), { xs, ys } = points();
    const run = (strategy: 'transient-full' | 'pooled-full' | 'pooled-delta') => {
      const result = session.run(strategy, xs, ys, radius);
      expect(result.counts).toEqual(conservativeBoxCounts(xs, ys, radius));
      return result;
    };
    expect(run('transient-full')).toMatchObject({ strategy: 'transient-full', stale: false, uploadBytes: 16 + 800 });
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-full', stale: false, uploadBytes: 32 + 800, outcome: { verifyMs: 0, parts: { kernelMs: 0.5 } } });
    xs[5] = 1; ys[50] = 2; // the caller reuses its arrays: the session must compare with its own copy
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-delta', stale: false, uploadBytes: 32 + 2 * 8 + 2 * 8 });
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-delta', uploadBytes: 32 }); // nothing changed
    helper.forget(); xs[6] = 3;
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-full', stale: true });
    xs[7] = 4;
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-delta', stale: false });
    xs.fill(9);
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-full', stale: false }); // too much changed
    session.trim(); xs[8] = 5;
    expect(run('pooled-delta')).toMatchObject({ strategy: 'pooled-full', stale: false });
    const pooled = helper.requests.filter(request => request.command === 'boxpool'), versions = pooled.map(request => request.version!);
    expect(versions.every((version, i) => version > (versions[i - 1] ?? 0))).toBe(true);
    expect(pooled.map(request => request.base === 0)).toEqual([true, false, false, false, true, false, true, true]);
  });

  it.each<[string, (reply: Record<string, unknown>) => unknown, GpuFailure]>([
    ['text', () => 'garbage', 'invalid-result'],
    ['array', () => [], 'invalid-result'],
    ['error', () => ({ error: true }), 'backend-error'],
    ['wrong version', reply => ({ ...reply, version: (reply.version as number) + 1 }), 'invalid-result'],
    ['extra field', reply => ({ ...reply, extra: 1 }), 'invalid-result'],
    ['stale full upload', () => ({ stale: true }), 'invalid-result'],
    ['incomplete', reply => ({ ...reply, completed: false }), 'invalid-result'],
    ['negative time', reply => ({ ...reply, timings: { computeMs: -1, compileMs: 0, kernelMs: null } }), 'invalid-result'],
    ['short counts', reply => ({ ...reply, counts: 'AQAAAA==' }), 'invalid-result'],
    ['zero counts', reply => ({ ...reply, counts: Buffer.alloc(400).toString('base64') }), 'invalid-result'],
    ['huge counts', reply => ({ ...reply, counts: Buffer.alloc(400, 1).toString('base64') }), 'invalid-result'],
  ])('rejects a bad reply (%s) and forgets the base', (_, tamper, failure) => {
    const helper = fakeHelper(), session = boxCountSession(helper), { xs, ys } = points();
    helper.tamper = tamper;
    let thrown: unknown;
    try { session.run('pooled-full', xs, ys, radius); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(BoxSessionError);
    expect((thrown as BoxSessionError).failure).toBe(failure);
    helper.tamper = undefined;
    expect(session.run('pooled-delta', xs, ys, radius).strategy).toBe('pooled-full');
    expect(helper.requests.at(-1)!.base).toBe(0);
  });

  it('tells a timeout from other backend errors', () => {
    const { xs, ys } = points();
    for (const [message, failure] of [['GPU box-count backend failed: timeout', 'timeout'], ['closed', 'backend-error']] as const) {
      const session = boxCountSession({ rawRequest() { throw new Error(message); } });
      expect(() => session.run('pooled-full', xs, ys, radius)).toThrow(expect.objectContaining({ failure }));
    }
  });
});

const caps = { api: 'd3d11', kind: 'discrete', adapterId: 'a', vendorId: 4098, unifiedMemory: false, doubles: true, maxBufferBytes: 134217728, completion: true };
const budget = { adapterId: 'a', processId: 7, segment: 'local', budgetBytes: 1000, currentUsageBytes: 10 };
const offer = { strategies: ['pooled-full'] as const, operations: ['x/1'], processId: 7 };

describe('offload: capabilities', () => {
  it('offers strategies only on a discrete adapter', () => {
    expect(adapterFacts(caps, budget, offer)).toMatchObject({ note: '', memory: { deviceBudgetBytes: 1000, deviceUsageBytes: 10 },
      capabilities: { api: 'd3d11', adapterKey: 'a', adapterClass: 'discrete', vendorId: 4098, sharedMemory: false, strategies: ['pooled-full'], operations: ['x/1'] } });
    expect(adapterFacts({ ...caps, kind: 'integrated', unifiedMemory: true }, budget, offer)).toMatchObject({ capabilities: { adapterClass: 'integrated', sharedMemory: true, strategies: [] }, note: expect.stringMatching(/UMA/) });
    for (const kind of ['software', 'unknown']) expect(adapterFacts({ ...caps, kind, unifiedMemory: null, vendorId: null }, budget, offer)).toMatchObject({ capabilities: { strategies: [] } });
    expect(adapterFacts({ ...caps, completion: false }, budget, offer)).toMatchObject({ capabilities: { strategies: [] } });
    expect(adapterFacts(caps, null, offer)).toMatchObject({ memory: { deviceBudgetBytes: null, deviceUsageBytes: null } });
  });

  it.each<[string, unknown, unknown]>([
    ['no device', null, budget], ['no reply', undefined, budget], ['array', [], budget], ['missing field', { ...caps, doubles: undefined }, budget], ['extra field', { ...caps, x: 1 }, budget],
    ['another api', { ...caps, api: 'd3d12' }, budget], ['unknown class', { ...caps, kind: 'fast' }, budget], ['no id', { ...caps, adapterId: '' }, budget],
    ['bad buffer limit', { ...caps, maxBufferBytes: 0 }, budget], ['contradiction', { ...caps, unifiedMemory: true }, budget], ['integrated without UMA', { ...caps, kind: 'integrated' }, budget],
    ['budget of another adapter', caps, { ...budget, adapterId: 'b' }], ['budget of another process', caps, { ...budget, processId: 8 }],
    ['non-local budget', caps, { ...budget, segment: 'non-local' }], ['negative budget', caps, { ...budget, budgetBytes: -1 }], ['unreadable budget', caps, undefined],
  ])('is unavailable on %s', (_, badCaps, badBudget) => {
    expect(adapterFacts(badCaps, badBudget, offer)).toEqual({ unavailable: expect.any(String) });
  });

  it('reads both replies from a line backend and survives its failure', () => {
    expect(readBoxAdapter({ rawRequest: line => JSON.stringify(line === 'caps' ? caps : budget) })).toMatchObject({ capabilities: { operations: ['proximity.box-count/1'] } });
    expect(readBoxAdapter({ rawRequest: () => 'garbage' })).toEqual({ unavailable: 'bad-capabilities' });
    expect(readBoxAdapter({ rawRequest: () => { throw new Error('dead'); } })).toEqual({ unavailable: 'backend-error' });
  });

  it('accepts only the budget of its own helper process', async () => {
    const start = (processId: string) => pageCacheProcess({ executable: process.execPath, timeoutMs: 10_000, args: ['-e', `require('node:readline').createInterface({input:process.stdin}).on('line',line=>
      process.stdout.write(JSON.stringify(line==='caps'?${JSON.stringify(caps)}:{...${JSON.stringify(budget)},processId:${processId}})+String.fromCharCode(10)))`] });
    const own = start('process.pid'), foreign = start('1');
    expect(await own.budget()).toMatchObject({ adapterId: 'a', budgetBytes: 1000 }); expect(await own.caps()).toEqual(caps);
    await expect(foreign.budget()).rejects.toThrow(/foreign/); expect(foreign.failure).toBe('foreign budget');
    await own.close(); await foreign.close();
  });
});

const capabilities: AdapterCapabilities = { api: 'd3d11', adapterKey: 'a', adapterClass: 'discrete', vendorId: null, sharedMemory: false, maxBufferBytes: 1 << 27,
  completion: true, doubles: false, strategies: ['pooled-full'], operations: ['cold-page.read/1'] };
type Placement = 'cpu' | 'work' | 'calibrate';

/** Places by a given rule and checks that every GPU decision is closed exactly once. */
function fakePolicy(options: { mode?: OffloadMode; start?: boolean; place?: (seen: { gpu: number; system: SystemObservation | null }) => Placement } = {}) {
  const mode = options.mode ?? 'maximum', open = new Set<OffloadDecision>();
  const log = { open, problems: [] as string[], cpu: [] as number[], gpu: [] as number[], failures: [] as { failure: GpuFailure; lostMs: number }[], unavailable: '', attached: 0, startupMs: -1 };
  let system: SystemObservation | null = null, cpuPending = 0;
  const close = (decision: OffloadDecision) => { if (!open.delete(decision)) log.problems.push('a decision was closed twice or never made'); };
  const policy: OffloadPolicy = {
    mode, shouldStart: () => options.start !== false && !log.attached && !log.unavailable,
    attach(_, ms) { log.attached++; log.startupMs = ms; }, unavailable(reason) { log.unavailable = reason; }, observe(latest) { system = latest; },
    decide(request: OffloadRequest) {
      if (cpuPending) log.problems.push('a CPU decision was not reported');
      const place = options.place?.({ gpu: log.gpu.length, system }) ?? 'work', gpu = place !== 'cpu';
      const decision: OffloadDecision = { path: gpu ? 'gpu' : 'cpu', purpose: place === 'calibrate' ? 'calibrate' : 'work', strategy: gpu ? 'pooled-full' : null,
        reason: gpu ? 'gpu-faster' : 'cpu-faster', predictedCpuMs: 10, predictedGpuMs: null, request };
      if (gpu) open.add(decision); else cpuPending++;
      return decision;
    },
    observeCpu(_, ms) { cpuPending = 0; log.cpu.push(ms); },
    observeGpu(decision, outcome) { close(decision); log.gpu.push(outcome.totalMs); },
    failGpu(decision, failure, lostMs = 0) { close(decision); log.failures.push({ failure, lostMs }); },
    snapshot: () => ({ mode }) as OffloadSnapshot,
  };
  return { policy, log };
}

/** Real world, real archive; reads cost 10 ms, a device put 4 ms and a device get 1 ms on a fake clock. */
async function coldWorld(fake: ReturnType<typeof fakePolicy>, device: Partial<PageDevice> = {}, start?: () => Promise<{ unavailable: string }>) {
  const s = createSimulation({ population: 20, seed: 'phase175-offload', workload: 'phase05' });
  s.advance(1440, { interruptible: false });
  const original = s.snapshot(), total = original.world.transactions.length, memory = new MemoryCheckpointStorage(), clock = { ms: 0 };
  await s.useHistoryStore(new ColdHistoryStore(memory, nodeSha256, { maxPageBytes: 2048, pageEntries: 4 }));
  await s.archiveHistory({ keepRecent: 3 });
  const disk: CheckpointStorage = { active: slot => memory.active(slot), commit: (...a) => memory.commit(...a), put: (...a) => memory.put(...a),
    async read(key, max) { clock.ms += 10; return memory.read(key, max); } };
  const pages = new Map<string, Uint8Array>(), system = { rendererActive: false };
  const backend = {
    put: vi.fn<PageDevice['put']>(device.put ?? (async (key, bytes) => { clock.ms += 4; pages.set(key, bytes.slice()); return true; })),
    get: vi.fn<PageDevice['get']>(device.get ?? (async key => { clock.ms += 1; return pages.get(key)?.slice(); })),
    delete: vi.fn<PageDevice['delete']>(async key => { pages.delete(key); }), clear: vi.fn<PageDevice['clear']>(async () => { pages.clear(); }),
    close: vi.fn<PageDevice['close']>(async () => { pages.clear(); }),
  };
  const started = vi.fn<ControlledPageOptions['start']>(start ?? (async () => { clock.ms += 500; return { backend, capabilities }; }));
  const controlled = controlledPageBackend({ policy: fake.policy, start: started, now: () => clock.ms,
    observe: () => ({ deviceBudgetBytes: 1 << 30, deviceUsageBytes: 0, hostAvailableBytes: 1 << 30, rendererActive: system.rendererActive }) });
  const store = new ColdHistoryStore(timedStorage(disk, controlled.onRead, () => clock.ms), nodeSha256, { maxPageBytes: 2048, cacheBytes: 1 << 20, pageBackend: controlled });
  const sweep = async (times = 1) => {
    for (let i = 0; i < times; i++) for (let offset = 0; offset < total; offset += 5) expect((await store.page(s.world, { offset, limit: 5 })).transactions).toEqual(original.world.transactions.slice(offset, offset + 5));
  };
  /** Same save as before archiving, every decision closed, and the device released exactly once. */
  const finish = async () => {
    await s.useHistoryStore(store);
    expect(serializeSave(await s.snapshotAsync())).toBe(serializeSave(original));
    await controlled.close(); await controlled.close();
    expect(fake.log.problems).toEqual([]); expect(fake.log.open.size).toBe(0);
    expect(backend.close).toHaveBeenCalledTimes(fake.log.attached);
    s.dispose();
  };
  return { s, memory, store, sweep, finish, controlled, backend, started, pages, system, clock };
}

describe('offload: controlled cold pages (synthetic device, real store)', () => {
  it.each(OFFLOAD_MODES)('returns identical pages and saves in mode %s', async mode => {
    const fake = fakePolicy({ mode }), world = await coldWorld(fake);
    await world.sweep(4);
    expect(world.started).toHaveBeenCalledTimes(mode === 'cpu-only' ? 0 : 1);
    if (mode === 'cpu-only') expect(world.store.cacheStats.hits).toBe(0); else expect(world.store.cacheStats.hits).toBeGreaterThan(0);
    await world.finish();
  });

  it('reports the cost of a hit with its share of the put, and an unused page as a loss', async () => {
    const fake = fakePolicy(), world = await coldWorld(fake);
    await world.sweep(4);
    expect(fake.log.startupMs).toBe(500);
    expect(fake.log.cpu.every(ms => ms === 10)).toBe(true);
    expect(fake.log.gpu[0]).toBe(5); expect(fake.log.gpu).toContain(3); // 1 + 4/1, 1 + 4/2
    expect(fake.log.gpu.every(ms => ms <= 5)).toBe(true);
    const page = new Uint8Array([1, 2, 3]);
    for (const expected of [false, true]) { world.controlled.onRead('ab', 3, 10); expect(await world.controlled.put('ab', page)).toBe(expected); }
    await world.controlled.delete('ab');
    expect(fake.log.gpu.at(-1)).toBe(14); // disk read + put, for nothing
    await world.finish();
  });

  it('never starts a device that is not worth it, and counts only repeated reads', async () => {
    const fake = fakePolicy({ start: false }), world = await coldWorld(fake);
    await world.controlled.delete('ab'); await world.controlled.clear(); expect(await world.controlled.get('ab')).toBeUndefined();
    world.controlled.onRead('ab', 1, 10); await world.controlled.put('ab', new Uint8Array(1));
    expect(fake.log.cpu).toEqual([]);
    await world.sweep(3);
    expect(world.started).not.toHaveBeenCalled(); expect(fake.log.cpu.length).toBeGreaterThan(0); expect(world.store.offloadedCacheBytes).toBe(0);
    await world.finish();
  });

  it.each([['no-compiler', async () => ({ unavailable: 'no-compiler' })], ['start-failed', async () => { throw new Error('boom'); }]] as const)('stays on disk when the start fails (%s)', async (reason, start) => {
    const fake = fakePolicy(), world = await coldWorld(fake, {}, start);
    await world.sweep(3);
    expect(world.started).toHaveBeenCalledOnce(); expect(fake.log.unavailable).toBe(reason); expect(world.store.cacheStats.hits).toBe(0);
    await world.finish();
  });

  it.each([['timeout', 'GPU page cache failed: timeout'], ['backend-error', 'helper exited']] as const)('gives up for good after a %s in the middle of a run', async (failure, message) => {
    const fake = fakePolicy(), world = await coldWorld(fake);
    await world.sweep(3);
    world.backend.get.mockRejectedValueOnce(new Error(message));
    await world.sweep(1);
    expect(fake.log.failures[0]).toMatchObject({ failure }); expect(fake.log.failures.every(entry => entry.failure === failure)).toBe(true);
    expect(world.backend.close).toHaveBeenCalledOnce(); expect(world.store.offloadedCacheBytes).toBe(0);
    const calls = world.backend.put.mock.calls.length;
    await world.sweep(2);
    expect(world.backend.put).toHaveBeenCalledTimes(calls); expect(world.started).toHaveBeenCalledOnce();
    await world.finish();
  });

  it('treats a declined put or a missing page as a pause, not a failure', async () => {
    const declinedPut = fakePolicy(), noRoom = await coldWorld(declinedPut, { put: async () => false });
    await noRoom.sweep(3);
    expect(declinedPut.log.failures.length).toBeGreaterThan(0); expect(declinedPut.log.failures.every(entry => entry.failure === 'declined')).toBe(true);
    expect(noRoom.store.cacheStats.hits).toBe(0);
    await noRoom.finish();
    const declinedGet = fakePolicy(), dropped = await coldWorld(declinedGet, { get: async () => undefined });
    await dropped.sweep(3);
    expect(declinedGet.log.failures.length).toBeGreaterThan(0); expect(declinedGet.log.failures.every(entry => entry.failure === 'declined' && entry.lostMs === 4)).toBe(true); // the wasted put
    await dropped.finish();
  });

  it.each(['flipped', 'short'] as const)('ends the device on a %s page and still returns the durable one', async damage => {
    const fake = fakePolicy(), world = await coldWorld(fake);
    await world.sweep(3);
    world.backend.get.mockImplementationOnce(async key => { const page = world.pages.get(key)!.slice(); if (damage === 'short') return page.slice(1); page[0] = page[0]! ^ 1; return page; });
    await world.sweep(2);
    expect(fake.log.failures[0]!.failure).toBe('invalid-result'); expect(world.backend.close).toHaveBeenCalledOnce();
    expect(world.store.cacheStats.rejected).toBeGreaterThan(0); expect(world.store.offloadedCacheBytes).toBe(0);
    await world.finish();
  });

  it('empties the device once the policy finds it too slow', async () => {
    const fake = fakePolicy({ place: ({ gpu }) => gpu < 3 ? 'work' : 'cpu' }), world = await coldWorld(fake);
    await world.sweep(4);
    const calls = world.backend.get.mock.calls.length, reads = fake.log.cpu.length;
    expect(world.pages.size).toBe(0); expect(world.store.offloadedCacheBytes).toBe(0);
    await world.sweep(1);
    expect(world.backend.get).toHaveBeenCalledTimes(calls); expect(fake.log.cpu.length).toBeGreaterThan(reads);
    await world.finish();
  });

  it('limits calibration that has not shown a cost yet', async () => {
    const fake = fakePolicy({ place: () => 'calibrate' }), world = await coldWorld(fake);
    for (let page = 0; page < 20; page++) for (let read = 0; read < 3; read++) { const key = page.toString(16).padStart(4, '0'); world.controlled.onRead(key, 1, 10); await world.controlled.put(key, new Uint8Array(1)); }
    expect(fake.log.open.size).toBe(4);
    await world.controlled.clear(); expect(fake.log.open.size).toBe(0);
    await world.sweep(3);
    await world.finish();
  });

  it('gives resident pages up when a renderer appears', async () => {
    const fake = fakePolicy({ place: ({ system }) => system?.rendererActive ? 'cpu' : 'work' }), world = await coldWorld(fake);
    await world.sweep(2); world.system.rendererActive = true; world.clock.ms += 1000;
    const calls = world.backend.get.mock.calls.length;
    await world.sweep(2);
    expect(world.backend.get).toHaveBeenCalledTimes(calls); expect(world.pages.size).toBe(0);
    await world.finish();
  });

  it('keeps device and index in step under concurrent reads and clears', async () => {
    const fake = fakePolicy(), world = await coldWorld(fake);
    await world.sweep(2);
    const running = Array.from({ length: 6 }, () => world.sweep(1));
    await Promise.resolve(); world.store.clearCache();
    await Promise.all(running);
    expect([...world.pages.values()].reduce((sum, page) => sum + page.byteLength, 0)).toBe(world.store.offloadedCacheBytes);
    await world.finish();
  });

  it('publishes to its own storage, although the wrapper is another object, and to a different one', async () => {
    const fake = fakePolicy(), world = await coldWorld(fake), blobs = world.memory.blobCount, elsewhere = new MemoryCheckpointStorage();
    expect(world.store.storage).not.toBe(world.memory);
    await world.store.copyTo(world.s.world, world.memory); expect(world.memory.blobCount).toBe(blobs);
    await world.store.copyTo(world.s.world, world.store.storage); expect(world.memory.blobCount).toBe(blobs);
    await world.store.copyTo(world.s.world, elsewhere); expect(elsewhere.blobCount).toBe(blobs);
    expect(world.started).not.toHaveBeenCalled(); // no cache can save these reads, so they are not a reason to start
    await world.finish();
  });

  it('times blob reads only', async () => {
    const memory = new MemoryCheckpointStorage(), onRead = vi.fn(), wrapped = timedStorage(memory, onRead);
    await wrapped.put('blobs/aa', new Uint8Array([1])); await wrapped.put('manifests/bb', new Uint8Array([2]));
    await wrapped.read('manifests/bb'); await wrapped.read('blobs/none'); expect(onRead).not.toHaveBeenCalled();
    expect(await wrapped.read('blobs/aa')).toEqual(new Uint8Array([1])); expect(onRead).toHaveBeenCalledWith('aa', 1, expect.any(Number));
  });
});

describe('offload: command lines', () => {
  const run = (script: string, ...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  const headless = (...args: string[]) => run('apps/tools/src/headless.ts', '--population', '10', '--minutes', '10', ...args);

  it('rejects conflicting or unknown modes before a world exists', () => {
    for (const extra of [['--gpu-proximity', 'true'], ['--cold-vram-mb', '1']]) {
      const both = headless('--gpu-mode', 'essential', ...extra);
      expect(both.status).not.toBe(0); expect(both.stderr).toContain('--gpu-mode cannot be combined');
    }
    const unknown = headless('--gpu-mode', 'turbo');
    expect(unknown.status).not.toBe(0); expect(unknown.stderr).toContain('--gpu-mode must be');
  });

  it('changes nothing in the world and starts nothing without cold pages', () => {
    const plain = JSON.parse(headless().stdout) as { stateHash: string; gpuOffload?: unknown };
    expect(plain.gpuOffload).toBeUndefined();
    for (const mode of OFFLOAD_MODES) {
      const report = JSON.parse(headless('--gpu-mode', mode).stdout) as { stateHash: string; gpuOffload: unknown };
      expect(report.stateHash).toBe(plain.stateHash);
      expect(report.gpuOffload).toMatchObject({ measurements: { openMs: expect.any(Number), nodePeakRssBytes: expect.any(Number), helperPeakDeviceBytes: null },
        coldPages: { status: 'no-eligible-work' }, proximity: { authority: 'advisory', offloaded: false },
        policy: { mode, state: mode === 'cpu-only' ? 'cpu-only' : 'not-started', startupMs: 0 } });
    }
  });

  it('touches no GPU without an explicit flag and confirmation', () => {
    const none = run('tools/diagnostics/gpu-offload.ts');
    expect(none.status).not.toBe(0); expect(none.stderr).toContain('Expected exactly one of --synthetic or --kernel');
    const unconfirmed = run('tools/diagnostics/gpu-offload.ts', '--kernel');
    expect(unconfirmed.status).toBe(1); expect(JSON.parse(unconfirmed.stdout)).toMatchObject({ status: 'refused' });
  });
});
