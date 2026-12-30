import { describe, expect, it } from 'vitest';
import { OFFLOAD_MODES, type AdapterCapabilities, type OffloadRequest, type TransferStrategy } from '../packages/simulation/src/offload/contract';
import {
  boxCountLayout, checkUpperBound, coldPageLayout, cpuBoxCounts, layoutObstacle, packPoints, planLayout, unpackCounts, type KernelLayout, type PointBatch,
} from '../packages/simulation/src/offload/layout';
import { conservativeBoxCounts, exactBoxCounts } from '../packages/simulation/src/population/proximity-accelerator';
import { runBoxBatch } from '../tools/offload/box-batch';
import { boxCountOperation, BoxSessionError, type BoxCountSession } from '../tools/offload/box-session';
import { coldPageOperation } from '../tools/offload/cold-pages';
import { hostAvailableBytes, linuxAvailableBytes, type HostMemoryReaders } from '../tools/offload/host-memory';
import { judge, runScenario, runSynthetic, scenarios, syntheticStartupMs } from '../tools/offload/synthetic';

// SYNTHETIC: no compiler, GPU or real timing.
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const adapter = (overrides: Partial<AdapterCapabilities> = {}): AdapterCapabilities => ({
  api: 'd3d11', adapterKey: 'a', adapterClass: 'discrete', vendorId: null, sharedMemory: false, maxBufferBytes: 2 ** 27, completion: true, doubles: false,
  strategies: ['pooled-full'], operations: [boxCountLayout.operation, coldPageLayout.operation], ...overrides,
});
function batch(n: number, seed = 1): PointBatch {
  const random = lcg(seed), ids = Array.from({ length: n }, (_, i) => `c${(i * 7919) % 100_003}`); // distinct, and in no order
  return { ids, xs: Array.from({ length: n }, () => random() * 1000 - 500), ys: Array.from({ length: n }, () => random() * 1000 - 500), radius: 80, revision: 5 };
}
const packed = (input: PointBatch) => { const result = packPoints(input, adapter()); if ('refused' in result) throw new Error(result.refused); return result; };

describe('offload layout: what a backend can take', () => {
  it('names the operations the hosts really use', () => {
    expect(boxCountLayout.operation).toBe(boxCountOperation.id); expect(coldPageLayout.operation).toBe(coldPageOperation.id);
  });

  it('computes exact sizes and aligned, separate fields', () => {
    expect(planLayout(boxCountLayout, adapter(), 100)).toEqual({ items: 100, uploadBytes: 800, readbackBytes: 400,
      inputs: [{ name: 'x', device: 'float32', offset: 0, bytes: 400 }, { name: 'y', device: 'float32', offset: 400, bytes: 400 }],
      outputs: [{ name: 'count', device: 'uint32', offset: 0, bytes: 400 }] });
    const mixed: KernelLayout = { ...boxCountLayout, alignmentBytes: 16, inputs: [{ name: 'a', host: 'byte', device: 'byte', conversion: 'identical' }, ...boxCountLayout.inputs] };
    expect(planLayout(mixed, adapter(), 5)).toMatchObject({ uploadBytes: 68, inputs: [{ offset: 0, bytes: 5 }, { offset: 16, bytes: 20 }, { offset: 48, bytes: 20 }] });
  });

  it('refuses every incompatibility by name', () => {
    const box = (overrides: Partial<KernelLayout>): KernelLayout => ({ ...boxCountLayout, ...overrides });
    const input = (host: 'float64' | 'uint32', device: 'float64' | 'float32' | 'uint32', conversion: 'identical' | 'conservative') => box({ inputs: [{ name: 'x', host, device, conversion }] });
    for (const api of ['cuda', 'hip', 'vulkan', 'opencl', 'd3d12']) expect(layoutObstacle(boxCountLayout, adapter({ api }))).toBe('api-unsupported');
    expect(layoutObstacle(boxCountLayout, adapter({ operations: ['proximity.box-count/2'] }))).toBe('operation-unsupported');
    expect(layoutObstacle(input('float64', 'float64', 'identical'), adapter())).toBe('type-unsupported');
    expect(layoutObstacle(input('float64', 'float64', 'identical'), adapter({ doubles: true }))).toBeNull();
    expect(layoutObstacle(input('float64', 'float32', 'identical'), adapter())).toBe('conversion-unsupported');
    expect(layoutObstacle(input('uint32', 'float32', 'conservative'), adapter())).toBe('conversion-unsupported'); // 2^24 + 1 would change
    expect(layoutObstacle(boxCountLayout, adapter(), false)).toBe('byte-order'); expect(layoutObstacle(coldPageLayout, adapter(), false)).toBeNull();
    expect(layoutObstacle(box({ alignmentBytes: 0 }), adapter())).toBe('bad-layout');
    for (const [items, refused] of [[0, 'empty'], [-1, 'empty'], [NaN, 'empty'], [1.5, 'too-many-items'], [4097, 'too-many-items'], [Infinity, 'too-many-items']] as const) expect(planLayout(boxCountLayout, adapter(), items)).toEqual({ refused });
    expect(planLayout(boxCountLayout, adapter({ maxBufferBytes: 799 }), 100)).toEqual({ refused: 'buffer-too-large' });
    expect(planLayout(boxCountLayout, adapter({ maxBufferBytes: NaN }), 100)).toEqual({ refused: 'buffer-too-large' });
    expect(planLayout(box({ maxItems: Number.MAX_SAFE_INTEGER }), adapter({ maxBufferBytes: Number.MAX_VALUE }), Number.MAX_SAFE_INTEGER)).toEqual({ refused: 'buffer-too-large' });
    expect(planLayout(coldPageLayout, adapter(), 8 * 2 ** 20 + 1)).toEqual({ refused: 'too-many-items' });
  });
});

describe('offload layout: packing and the way back', () => {
  it('returns every result to its own entity, whatever order the caller uses, and leaves the input alone', () => {
    for (const n of [1, 2, 63, 64, 65, 500]) {
      const input = batch(n), copy = structuredClone(input), first = packed(input);
      const counts = unpackCounts(first, conservativeBoxCounts(first.xs, first.ys, first.radius), 5);
      expect(input).toEqual(copy);
      expect(counts).toEqual(conservativeBoxCounts(Float32Array.from(input.xs), Float32Array.from(input.ys), 80));
      // The caller iterates backwards: the device sees exactly the same bytes, and each id gets the same count.
      const back: PointBatch = { ...input, ids: [...input.ids].reverse(), xs: Array.from(input.xs).reverse(), ys: Array.from(input.ys).reverse() }, second = packed(back);
      expect(second.xs).toEqual(first.xs); expect(second.ys).toEqual(first.ys);
      expect(Array.from(unpackCounts(second, conservativeBoxCounts(second.xs, second.ys, 80), 5) as Uint32Array).reverse()).toEqual(Array.from(counts as Uint32Array));
    }
  });

  it('refuses input that float32 or one slot per entity cannot carry', () => {
    const pack = (change: Partial<PointBatch>) => packPoints({ ...batch(3), ...change }, adapter());
    expect(pack({ xs: [1, 2] })).toEqual({ refused: 'length-mismatch' });
    expect(pack({ ids: ['a', 'b', 'a'] })).toEqual({ refused: 'duplicate-id' });
    for (const bad of [NaN, Infinity, 1e16, 1e-31, 5e-324]) expect(pack({ xs: [0, bad, 1] })).toEqual({ refused: 'value-out-of-range' });
    expect(pack({ radius: -1 })).toEqual({ refused: 'value-out-of-range' });
    expect(packPoints(batch(0), adapter())).toEqual({ refused: 'empty' }); expect(packPoints(batch(4097), adapter())).toEqual({ refused: 'too-many-items' });
    expect(pack({ xs: [-0, 1e15, 1e-30] })).not.toHaveProperty('refused');
  });

  it('refuses stale, short and impossible results', () => {
    const points = packed(batch(10)), good = conservativeBoxCounts(points.xs, points.ys, 80);
    expect(unpackCounts(points, good, 6)).toEqual({ refused: 'stale-input' });
    expect(unpackCounts(points, good.slice(1), 5)).toEqual({ refused: 'result-invalid' });
    for (const bad of [0, 11, 0xffffffff]) { const counts = good.slice(); counts[4] = bad; expect(unpackCounts(points, counts, 5)).toEqual({ refused: 'result-invalid' }); }
  });

  it('never rounds an exact neighbour away, and notices counts below the exact answer', () => {
    const edge: PointBatch = { ids: ['a', 'b'], xs: [0.1, 0.1 + 80], ys: [0, 0], radius: 80, revision: 5 }, points = packed(edge);
    const counts = unpackCounts(points, conservativeBoxCounts(points.xs, points.ys, 80), 5) as Uint32Array, exact = exactBoxCounts(edge.xs, edge.ys, 80);
    expect(counts.every((count, i) => count >= exact[i]!)).toBe(true); expect(checkUpperBound(edge, counts)).toBe(true);
    const dense: PointBatch = { ...batch(50), radius: 5000 };
    expect(checkUpperBound(dense, cpuBoxCounts(dense))).toBe(true); expect(checkUpperBound(dense, new Uint32Array(50).fill(1))).toBe(false);
  });
});

describe('offload layout: a whole batch', () => {
  const clock = () => { let ms = 0; return { now: () => ms, spend: (cost: number) => { ms += cost; } }; };
  /** Answers with the reference kernel, or with whatever `answer` makes of it. */
  function session(spend: (ms: number) => void, answer: (counts: Uint32Array) => Uint32Array = counts => counts) {
    const calls: TransferStrategy[] = [];
    const backend: BoxCountSession = { trim() {}, run(strategy, xs, ys, radius) {
      calls.push(strategy); spend(7);
      return { counts: answer(conservativeBoxCounts(xs, ys, radius)), strategy, outcome: { totalMs: 7, verifyMs: 0, parts: { kernelMs: 2 } }, uploadBytes: 8 * xs.length, stale: false, helperMs: 3, compileMs: 0 };
    } };
    return { backend, calls };
  }
  const allowed = { forbids: () => null };

  it('gives the CPU order back and accounts for every step', () => {
    const time = clock(), { backend } = session(time.spend), input = batch(100), requests: OffloadRequest[] = [];
    const result = runBoxBatch(backend, adapter(), 'pooled-full', input, { forbids: request => { requests.push(request); time.spend(1); return null; }, now: time.now });
    if (result.path !== 'gpu') throw new Error(result.reason);
    expect(result.counts).toEqual(conservativeBoxCounts(Float32Array.from(input.xs), Float32Array.from(input.ys), 80));
    expect(result.outcome).toEqual({ totalMs: 8, verifyMs: 0, parts: { kernelMs: 2, packMs: 0, unpackMs: 0 } }); // the memory check is part of the cost
    expect(requests).toEqual([{ operation: boxCountOperation, work: 10_000, uploadBytes: 800, readbackBytes: 400, deviceBytes: 1600, dirtyBytes: null }]);
  });

  it.each(['memory-unknown', 'host-pressure', 'device-budget'] as const)('sends nothing under %s and answers from the CPU', reason => {
    const { backend, calls } = session(() => {}), input = batch(20);
    expect(runBoxBatch(backend, adapter(), 'pooled-full', input, { forbids: () => reason })).toMatchObject({ path: 'cpu', reason, counts: exactBoxCounts(input.xs, input.ys, 80) });
    expect(calls).toEqual([]);
    expect(runBoxBatch(backend, adapter(), 'pooled-full', input, allowed).path).toBe('gpu'); // recovery
  });

  it('falls back to the exact answer on a refused layout, a failure, a stale or a wrong result', () => {
    const input = batch(30), exact = exactBoxCounts(input.xs, input.ys, 80), idle = session(() => {});
    expect(runBoxBatch(idle.backend, adapter({ api: 'vulkan' }), 'pooled-full', input, allowed)).toMatchObject({ path: 'cpu', reason: 'api-unsupported', counts: exact });
    expect(idle.calls).toEqual([]);
    expect(runBoxBatch(idle.backend, adapter(), 'pooled-full', input, { ...allowed, revision: () => 6 })).toMatchObject({ path: 'cpu', reason: 'stale-input', counts: exact });
    expect(runBoxBatch(session(() => {}, counts => counts.fill(0)).backend, adapter(), 'pooled-full', input, allowed)).toMatchObject({ path: 'cpu', reason: 'result-invalid', counts: exact });
    const dense: PointBatch = { ...input, radius: 5000 };
    expect(runBoxBatch(session(() => {}, counts => counts.fill(1)).backend, adapter(), 'pooled-full', dense, allowed)).toMatchObject({ path: 'cpu', reason: 'invalid-result', counts: new Uint32Array(30).fill(30) });
    const failing: BoxCountSession = { trim() {}, run() { throw new BoxSessionError('timeout', 'x'); } };
    expect(runBoxBatch(failing, adapter(), 'pooled-full', input, allowed)).toMatchObject({ path: 'cpu', reason: 'timeout', counts: exact });
  });
});

describe('offload synthetic gate: rules and gain are separate questions', () => {
  const row = (name: string, mode: typeof OFFLOAD_MODES[number]) => runScenario(scenarios.find(scenario => scenario.name === name)!, mode);

  it('passes functionally in every row without approving every row', () => {
    const report = runSynthetic();
    expect(report.functional).toEqual({ status: 'passed', problems: [] }); expect(report).not.toHaveProperty('status');
    expect(report.rows).toHaveLength(scenarios.length * OFFLOAD_MODES.length);
    expect(report.economics.approved).toEqual(expect.arrayContaining(['gpu-cheaper/essential', 'gpu-cheaper/maximum', 'budget-known-after-start/maximum']));
    expect(report.economics.notApproved).toEqual(expect.arrayContaining(['cpu-cheaper/maximum', 'kernel-faster-total-slower/maximum']));
    for (const { mode, economics } of report.rows) if (mode === 'cpu-only') expect(economics).toMatchObject({ verdict: 'unchanged', approved: false, startupMs: 0 });
  });

  it('costs nothing at all where the GPU is not allowed', () => {
    for (const scenario of scenarios) for (const mode of scenario.forbidden ?? []) {
      expect(runScenario(scenario, mode)).toMatchObject({ gpuCalls: 0, economics: { startupMs: 0, netMs: 0, verdict: 'unchanged' }, policy: { starts: 0 } });
    }
  });

  it('charges a loss with every part and keeps it inside the limit', () => {
    for (const name of ['cpu-cheaper', 'kernel-faster-total-slower']) {
      const { economics, gpuCalls } = row(name, 'maximum'), { gpuParts } = economics;
      expect(gpuCalls).toBeGreaterThan(0); expect(economics).toMatchObject({ approved: false, verdict: 'loss-within-limit', startupMs: syntheticStartupMs });
      expect(-economics.netMs).toBeGreaterThan(syntheticStartupMs); expect(-economics.netMs).toBeLessThanOrEqual(economics.lossLimitMs);
      for (const part of Object.values(gpuParts)) expect(part).toBeGreaterThan(0);
    }
  });

  it('would notice a loss beyond the limit', () => {
    const cost = { cpuOnlyMs: 1000, startupMs: 100, gpuParts: { packMs: 0, uploadMs: 0, kernelMs: 0, readbackMs: 0, unpackMs: 0, verifyMs: 0 }, repeatedCpuMs: 0, calibrationMs: 0, calibrationLimitMs: 50, longestCallMs: 5 };
    expect([990, 1000, 1160, 1161].map(totalMs => judge({ ...cost, totalMs }).verdict)).toEqual(['gain', 'unchanged', 'loss-within-limit', 'loss-beyond-limit']);
  });
});

describe('offload host memory', () => {
  const GiB = 2 ** 30, meminfo = 'MemTotal:       16777216 kB\nMemFree:          262144 kB\nMemAvailable:   12582912 kB\nCached:         12000000 kB\n';
  const readers = (overrides: Partial<HostMemoryReaders> = {}): HostMemoryReaders => ({ platform: 'linux', totalBytes: () => 16 * GiB, freeBytes: () => GiB / 4, readText: () => meminfo,
    limitBytes: () => 0, remainingBytes: () => 0, ...overrides });

  it('counts reclaimable cache on Linux and never falls back to the free figure', () => {
    expect(hostAvailableBytes(readers())).toBe(12 * GiB);
    for (const text of ['', 'MemFree: 262144 kB\n', 'MemAvailable: x kB\n', 'MemAvailable: 5 MB\n', 'XMemAvailable: 5 kB\n']) {
      expect(linuxAvailableBytes(text)).toBeNull(); expect(hostAvailableBytes(readers({ readText: () => text }))).toBeNull();
    }
    expect(hostAvailableBytes(readers({ readText: () => { throw new Error('denied'); } }))).toBeNull();
    expect(hostAvailableBytes(readers({ platform: 'win32', readText: () => { throw new Error('not read here'); } }))).toBe(GiB / 4);
  });

  it('obeys a container limit, ignores a meaningless one and rejects impossible figures', () => {
    expect(hostAvailableBytes(readers({ limitBytes: () => 4 * GiB, remainingBytes: () => GiB }))).toBe(GiB);
    expect(hostAvailableBytes(readers({ limitBytes: () => 2 ** 63, remainingBytes: () => 1 }))).toBe(12 * GiB);
    expect(hostAvailableBytes(readers({ limitBytes: () => 4 * GiB, remainingBytes: () => NaN }))).toBeNull();
    expect(hostAvailableBytes(readers({ totalBytes: () => GiB }))).toBeNull();
  });

  it('reads this machine', () => { expect(hostAvailableBytes()).toBeGreaterThan(0); });
});
