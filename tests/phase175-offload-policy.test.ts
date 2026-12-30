import { describe, expect, it } from 'vitest';
import type {
  AdapterCapabilities, GpuFailure, OffloadDecision, OffloadMode, OffloadPolicy, OffloadRequest, SystemObservation,
} from '../packages/simulation/src/offload/contract';
import { CostModel } from '../packages/simulation/src/offload/cost-model';
import { createOffloadPolicy, offloadTuning } from '../packages/simulation/src/offload/policy';

const MiB = 2 ** 20, GiB = 2 ** 30;

const adapter = (overrides: Partial<AdapterCapabilities> = {}): AdapterCapabilities => ({
  api: 'test', adapterKey: 'a', adapterClass: 'discrete', vendorId: null, sharedMemory: false, maxBufferBytes: 64 * MiB,
  completion: true, doubles: false, strategies: ['transient-full'], operations: ['op/1'], ...overrides,
});
const roomy = (overrides: Partial<SystemObservation> = {}): SystemObservation => ({
  deviceBudgetBytes: 8 * GiB, deviceUsageBytes: 0, hostAvailableBytes: 16 * GiB, rendererActive: false, ...overrides,
});
const request = (overrides: Partial<OffloadRequest> = {}): OffloadRequest => ({
  operation: { id: 'op/1', authority: 'verified' }, work: 1024, uploadBytes: 1000, readbackBytes: 100, deviceBytes: 0, dirtyBytes: null, ...overrides,
});

function started(mode: OffloadMode, capabilities = adapter(), system: SystemObservation | null = roomy()): OffloadPolicy {
  const policy = createOffloadPolicy({ mode });
  policy.attach(capabilities, 0);
  if (system) policy.observe(system);
  return policy;
}

type Cost = number | ((decision: OffloadDecision) => number);
/** Plays the host: decide, run at a synthetic cost, report. */
function run(policy: OffloadPolicy, steps: number, cpu: Cost, gpu: Cost, item = request(), kernelMs?: number): OffloadDecision[] {
  const cost = (value: Cost, decision: OffloadDecision) => typeof value === 'number' ? value : value(decision);
  return Array.from({ length: steps }, () => {
    const decision = policy.decide(item);
    if (decision.path === 'gpu') policy.observeGpu(decision, { totalMs: cost(gpu, decision), verifyMs: 0, parts: { kernelMs } });
    else policy.observeCpu(item, cost(cpu, decision));
    return decision;
  });
}
const last = (decisions: OffloadDecision[]) => decisions[decisions.length - 1]!;
const count = (policy: OffloadPolicy, reason: OffloadDecision['reason']) => policy.snapshot().decisions[reason] ?? 0;

/** Tiny deterministic generator, independent of the simulation RNG. */
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

describe('17.5 offload policy: what never reaches the GPU', () => {
  it('cpu-only never starts, attaches or offloads', () => {
    const policy = started('cpu-only');
    expect(new Set(run(policy, 200, 1000, 0.001).map(d => `${d.path} ${d.reason}`))).toEqual(new Set(['cpu mode-cpu-only']));
    expect(policy.shouldStart()).toBe(false);
    expect(policy.snapshot()).toMatchObject({ state: 'cpu-only', adapter: null, deviceCapBytes: 0, startupMs: 0, calibrationLimitMs: 0 });
  });

  it('advisory work never offloads or justifies a start, however cheap the GPU', () => {
    const item = request({ operation: { id: 'op/1', authority: 'advisory' } });
    const policy = started('maximum');
    expect(run(policy, 200, 1000, 0, item).every(d => d.path === 'cpu' && d.reason === 'advisory-no-saving')).toBe(true);
    const waiting = createOffloadPolicy({ mode: 'maximum', startupEstimateMs: 1 });
    waiting.observeCpu(item, 1e6);
    expect(waiting.shouldStart()).toBe(false);
  });

  it('starts only once large-enough verified CPU work has cost as much as starting', () => {
    for (const [mode, needed] of [['maximum', 10], ['essential', 20]] as const) {
      const policy = createOffloadPolicy({ mode, startupEstimateMs: 100 });
      policy.observe(roomy());
      for (let i = 0; i < 1000; i++) policy.observeCpu(request(), 0.4);
      expect(policy.decide(request()).reason).toBe('backend-not-started');
      for (let i = 1; i < needed; i++) policy.observeCpu(request(), 10);
      expect(policy.shouldStart()).toBe(false);
      policy.observeCpu(request(), 10);
      expect(policy.shouldStart()).toBe(true);
      policy.unavailable('no adapter');
      expect(policy.shouldStart()).toBe(false);
      expect(policy.decide(request()).reason).toBe('backend-unavailable');
      expect(policy.snapshot().stateReason).toBe('no adapter');
    }
  });

  it('neither starts nor saves up for a start while a known requirement is unmet, and starts after recovery', () => {
    const before = { deviceBudgetBytes: null, deviceUsageBytes: null, deviceMemoryAfterStart: true };
    const cases: [string, OffloadMode, SystemObservation | null, string | null][] = [
      ['never observed', 'maximum', null, 'never-observed'],
      ['renderer, essential', 'essential', roomy({ rendererActive: true }), 'renderer-active'],
      ['renderer, maximum', 'maximum', roomy({ rendererActive: true }), null],
      ['host unknown', 'maximum', roomy({ ...before, hostAvailableBytes: null }), 'memory-unknown'],
      ['host short', 'maximum', roomy({ ...before, hostAvailableBytes: GiB - 1 }), 'host-pressure'],
      ['device short', 'maximum', roomy({ deviceUsageBytes: 8 * GiB }), 'device-budget'],
      ['device unknown for good', 'maximum', roomy({ deviceBudgetBytes: null, deviceUsageBytes: null }), 'memory-unknown'],
      ['device half known', 'maximum', roomy({ ...before, deviceUsageBytes: 0 }), 'memory-unknown'],
      ['device known after the start', 'maximum', roomy(before), null],
    ];
    for (const [name, mode, system, obstacle] of cases) {
      const policy = createOffloadPolicy({ mode, startupEstimateMs: 100 });
      if (system) policy.observe(system);
      for (let i = 0; i < 50; i++) policy.observeCpu(request(), 10);
      expect([name, policy.shouldStart(), policy.snapshot().startObstacle, policy.snapshot().eligibleCpuMs]).toEqual([name, obstacle === null, obstacle, obstacle ? 0 : 500]);
      policy.observe(roomy());
      expect(policy.shouldStart()).toBe(obstacle === null); // the work done meanwhile was no reason to start
      for (let i = 0; i < 20; i++) policy.observeCpu(request(), 10);
      expect([name, policy.shouldStart()]).toEqual([name, true]);
    }
  });

  it('answers what forbids a request from the latest observation, without counting a decision', () => {
    const policy = started('maximum'), item = request();
    expect(last(run(policy, 20, 10, 2)).reason).toBe('gpu-faster');
    const decisions = policy.snapshot().decisions;
    expect(policy.forbids(item)).toBeNull();
    for (const [system, reason] of [[{ hostAvailableBytes: 1 }, 'host-pressure'], [{ deviceUsageBytes: 8 * GiB }, 'device-budget'], [{ deviceBudgetBytes: null }, 'memory-unknown']] as const) {
      policy.observe(roomy(system)); expect(policy.forbids(item)).toBe(reason);
      policy.observe(roomy()); expect(policy.forbids(item)).toBeNull();
    }
    expect(policy.snapshot().decisions).toEqual(decisions);
    policy.failGpu(policy.decide(item), 'timeout'); expect(policy.forbids(item)).toBe('backend-failed');
    expect(createOffloadPolicy({ mode: 'cpu-only' }).forbids(item)).toBe('mode-cpu-only');
    expect(createOffloadPolicy({ mode: 'maximum' }).forbids(item)).toBe('backend-not-started');
  });

  it('makes each new backend earn its start, twice as much after one that did not pay', () => {
    const policy = createOffloadPolicy({ mode: 'maximum', startupEstimateMs: 100 });
    policy.observe(roomy());
    const earned = () => { let calls = 0; while (!policy.shouldStart()) { policy.observeCpu(request(), 10); if (++calls > 1000) throw new Error('never'); } return calls; };
    expect(earned()).toBe(10);
    policy.attach(adapter(), 100); policy.detach('over');
    expect(policy.snapshot()).toMatchObject({ state: 'not-started', stateReason: 'over', starts: 1, eligibleCpuMs: 0 });
    expect(policy.decide(request()).reason).toBe('backend-not-started');
    expect(earned()).toBe(20);
    policy.attach(adapter(), 100); policy.detach('over');
    expect(earned()).toBe(40);
    policy.attach(adapter(), 150); // slower than expected, but this one pays
    expect(run(policy, 200, 10, 2).filter(d => d.reason === 'gpu-faster').length).toBeGreaterThan(100);
    policy.detach('over');
    expect(earned()).toBe(15);
    // The same adapter: what was learned still holds.
    policy.attach(adapter(), 100); expect(policy.decide(request()).reason).toBe('gpu-faster');
    policy.failGpu(policy.decide(request()), 'device-lost'); policy.detach('over');
    expect(policy.snapshot().state).toBe('failed');
  });

  it('keeps small work on the CPU', () => {
    const decisions = run(started('maximum'), 100, 0.4, 0.001);
    expect(decisions.every(d => d.path === 'cpu')).toBe(true);
    expect(decisions.slice(0, 5).every(d => d.reason === 'cpu-unmeasured')).toBe(true);
    expect(last(decisions).reason).toBe('too-small');
  });

  it('gates on adapter, operation, memory, renderer and request validity', () => {
    const cases: [string, OffloadMode, Partial<AdapterCapabilities>, SystemObservation | null, Partial<OffloadRequest>, string][] = [
      ['software', 'maximum', { adapterClass: 'software' }, roomy(), {}, 'adapter-unsupported'],
      ['unknown adapter', 'maximum', { adapterClass: 'unknown' }, roomy(), {}, 'adapter-unsupported'],
      ['no completion', 'maximum', { completion: false }, roomy(), {}, 'adapter-unsupported'],
      ['integrated, nothing listed', 'maximum', { adapterClass: 'integrated', strategies: [] }, roomy(), {}, 'adapter-unsupported'],
      ['integrated, listed', 'maximum', { adapterClass: 'integrated', sharedMemory: true }, roomy(), {}, 'cpu-unmeasured'],
      ['operation', 'maximum', { operations: ['op/2'] }, roomy(), {}, 'operation-unsupported'],
      ['renderer, essential', 'essential', {}, roomy({ rendererActive: true }), {}, 'renderer-active'],
      ['renderer, maximum', 'maximum', {}, roomy({ rendererActive: true }), {}, 'cpu-unmeasured'],
      ['never observed', 'maximum', {}, null, {}, 'memory-unknown'],
      ['budget unknown', 'maximum', {}, roomy({ deviceBudgetBytes: null }), {}, 'memory-unknown'],
      ['usage unknown', 'maximum', {}, roomy({ deviceUsageBytes: null }), {}, 'memory-unknown'],
      ['host unknown', 'maximum', {}, roomy({ hostAvailableBytes: null }), {}, 'memory-unknown'],
      ['NaN budget', 'maximum', {}, roomy({ deviceBudgetBytes: NaN }), {}, 'memory-unknown'],
      ['host at floor', 'maximum', {}, roomy({ hostAvailableBytes: GiB + 1100 }), {}, 'cpu-unmeasured'],
      ['host below floor', 'maximum', {}, roomy({ hostAvailableBytes: GiB + 1099 }), {}, 'host-pressure'],
      ['essential host floor', 'essential', {}, roomy({ hostAvailableBytes: 2 * GiB + 1099 }), {}, 'host-pressure'],
      ['own memory', 'maximum', { sharedMemory: false }, roomy({ hostAvailableBytes: GiB + 1100 }), { deviceBytes: 1 }, 'cpu-unmeasured'],
      ['maybe shared memory', 'maximum', { sharedMemory: null }, roomy({ hostAvailableBytes: GiB + 1100 }), { deviceBytes: 1 }, 'host-pressure'],
      ['usage over budget', 'maximum', {}, roomy({ deviceUsageBytes: 9 * GiB }), {}, 'device-budget'],
      ['reserve kept', 'maximum', {}, roomy({ deviceBudgetBytes: GiB, deviceUsageBytes: GiB - 256 * MiB }), {}, 'cpu-unmeasured'],
      ['reserve broken', 'maximum', {}, roomy({ deviceBudgetBytes: GiB, deviceUsageBytes: GiB - 256 * MiB }), { deviceBytes: 1 }, 'device-budget'],
      ['maximum at cap', 'maximum', {}, roomy(), { deviceBytes: 256 * MiB }, 'cpu-unmeasured'],
      ['maximum over cap', 'maximum', {}, roomy(), { deviceBytes: 256 * MiB + 1 }, 'device-budget'],
      ['essential at cap', 'essential', {}, roomy(), { deviceBytes: 64 * MiB }, 'cpu-unmeasured'],
      ['essential over cap', 'essential', {}, roomy(), { deviceBytes: 64 * MiB + 1 }, 'device-budget'],
      ['upload too large', 'maximum', { maxBufferBytes: 999 }, roomy(), {}, 'buffer-too-large'],
      ['readback too large', 'maximum', { maxBufferBytes: 1000 }, roomy(), { readbackBytes: 1001 }, 'buffer-too-large'],
      ...[{ work: 0 }, { work: NaN }, { work: Infinity }, { uploadBytes: -1 }, { readbackBytes: 0.5 }, { deviceBytes: NaN }, { dirtyBytes: -1 }, { dirtyBytes: 1001 }]
        .map((bad): [string, OffloadMode, Partial<AdapterCapabilities>, SystemObservation, Partial<OffloadRequest>, string] =>
          [`invalid ${JSON.stringify(bad)}`, 'maximum', {}, roomy(), bad, 'invalid-request']),
    ];
    for (const [name, mode, capabilities, system, item, reason] of cases) {
      expect([name, started(mode, adapter(capabilities), system).decide(request(item)).reason]).toEqual([name, reason]);
    }
  });

  it('refuses long kernels, and halves the limit while a renderer is active', () => {
    const policy = started('maximum');
    expect(last(run(policy, 20, 100, 10, request(), 5)).reason).toBe('gpu-faster');
    policy.observe(roomy({ rendererActive: true }));
    expect(policy.decide(request()).reason).toBe('dispatch-too-long');
    // A larger size is refused from the smaller one, before it ever runs.
    const larger = run(policy, 20, 200, 1, request({ work: 4096 }), 1);
    expect(larger.every(d => d.path === 'cpu')).toBe(true);
    expect(last(larger).reason).toBe('dispatch-too-long');
  });
});

describe('17.5 offload policy: choosing by measured cost', () => {
  const cpu = (d: OffloadDecision) => d.request.work * 1e-3, gpu = (d: OffloadDecision) => 2 + d.request.work * 1e-4;

  it('finds the crossover of a fixed plus linear GPU cost, interpolates between sizes and never extrapolates', () => {
    const policy = started('maximum');
    const reasons = [1024, 2048, 8192, 65536].map(work => last(run(policy, 40, cpu, gpu, request({ work }))).reason);
    expect(reasons).toEqual(['cpu-faster', 'cpu-faster', 'gpu-faster', 'gpu-faster']);
    const between = policy.decide(request({ work: 32768 }));
    expect(between).toMatchObject({ path: 'gpu', purpose: 'work', reason: 'gpu-faster' });
    expect(between.predictedCpuMs).toBeCloseTo(32.768, 6);
    expect(policy.decide(request({ work: 2 ** 20 })).reason).toBe('cpu-unmeasured');
  });

  it('essential needs a clearer advantage than maximum', () => {
    expect(last(run(started('maximum'), 40, 10, 7)).reason).toBe('gpu-faster');
    expect(last(run(started('essential'), 40, 10, 7)).reason).toBe('cpu-faster');
    expect(last(run(started('essential'), 40, 10, 5)).reason).toBe('gpu-faster');
  });

  it('refuses a size without trying it when a smaller one already costs the GPU more', () => {
    const policy = started('maximum');
    run(policy, 40, 2, 12);
    const larger = run(policy, 40, 4, 1, request({ work: 2048 }));
    expect(larger.every(d => d.path === 'cpu')).toBe(true);
    expect(last(larger).reason).toBe('cpu-faster');
  });

  it('uploads a delta only when at most half changed, and does not spend calibration on the full upload meanwhile', () => {
    const policy = started('maximum', adapter({ strategies: ['pooled-full', 'pooled-delta'] }));
    const cost = (d: OffloadDecision) => d.strategy === 'pooled-delta' ? 2 : 4;
    const used = (dirtyBytes: number | null) => [...new Set(run(policy, 40, 10, cost, request({ dirtyBytes })).filter(d => d.path === 'gpu').map(d => d.strategy))];
    expect(used(500)).toEqual(['pooled-delta']);
    expect(used(501)).toEqual(['pooled-full']);
    expect(used(null)).toEqual(['pooled-full']);
    expect(used(500)).toEqual(['pooled-delta']);
  });

  it('counts verification as GPU cost and reports savings net of startup and calibration', () => {
    const policy = createOffloadPolicy({ mode: 'maximum' });
    policy.attach(adapter(), 30); policy.observe(roomy());
    for (let i = 0; i < 40; i++) {
      const decision = policy.decide(request());
      if (decision.path === 'gpu') policy.observeGpu(decision, { totalMs: 2, verifyMs: 1 }); else policy.observeCpu(request(), 10);
    }
    // 5 CPU samples, 6 calibration runs (the first is not kept), then 29 runs that save 7 ms each.
    const snapshot = policy.snapshot();
    expect(snapshot.operations).toEqual([{ id: 'op/1', cpuCalls: 5, cpuMs: 50, gpuCalls: 35, gpuMs: 70, verifyMs: 35, estimatedSavedMs: 203 }]);
    expect(snapshot).toMatchObject({ startupMs: 30, calibrationMs: 0, estimatedNetMs: 173 });
  });
});

describe('17.5 offload policy: stability and bounded losses', () => {
  it('does not thrash when noisy costs straddle the thresholds', () => {
    const random = lcg(175), policy = started('maximum'), steps = 4000;
    const decisions = run(policy, steps, () => 9 + random() * 2, () => 7 + random() * 4);
    expect(policy.snapshot().switches).toBeLessThanOrEqual(steps / offloadTuning.minDwell);
    // Neither estimate is ever more than twice the other here, so no switch may cut a stay short (one decision of it may be a re-measurement).
    let side: string | null = null, stay = 0;
    for (const decision of decisions.filter(d => d.purpose === 'work' && d.predictedGpuMs !== null)) {
      if (side !== null && decision.path !== side) { expect(stay).toBeGreaterThanOrEqual(offloadTuning.minDwell - 1); stay = 0; }
      side = decision.path; stay++;
    }
  });

  it('waits out the dwell for a moderate loss', () => {
    const policy = started('maximum');
    expect(last(run(policy, 12, 10, 2)).reason).toBe('gpu-faster');
    const slower = run(policy, 40, 10, 15);
    expect(slower.filter(d => d.reason === 'dwell').length).toBeGreaterThan(0);
    expect(slower.filter(d => d.reason === 'dwell').every(d => d.path === 'gpu')).toBe(true);
    expect(last(slower).reason).toBe('cpu-faster');
    expect(policy.snapshot().switches).toBe(1);
  });

  it('leaves a GPU that became slow and returns when it is fast again', () => {
    const policy = started('maximum');
    expect(last(run(policy, 50, 10, 2)).reason).toBe('gpu-faster');
    const slow = run(policy, 20, 10, 50);
    expect(slow.filter(d => d.path === 'gpu').length).toBe(5);
    expect(last(slow).reason).toBe('cpu-faster');
    expect(last(run(policy, 700, 10, 2)).path).toBe('gpu');
    expect(policy.snapshot().switches).toBe(2);
  });

  it('re-measures the CPU while the GPU wins, and charges it as calibration', () => {
    const policy = started('maximum');
    run(policy, 300, 10, 2);
    const measured = count(policy, 'calibrate-cpu');
    expect(measured).toBeGreaterThan(0);
    expect(policy.snapshot().calibrationMs).toBeCloseTo(8 * measured, 9);
  });

  it('bounds what an always-slow GPU can cost', () => {
    for (const [mode, gpuMs, bound] of [['maximum', 12, 640], ['essential', 12, 135], ['maximum', 2002, 2000], ['essential', 2002, 2000]] as const) {
      const policy = started(mode), decisions = run(policy, 5000, 2, gpuMs), snapshot = policy.snapshot();
      expect(decisions.filter(d => d.path === 'gpu').every(d => d.purpose === 'calibrate')).toBe(true);
      expect(snapshot.calibrationMs).toBeLessThanOrEqual(snapshot.calibrationLimitMs + gpuMs - 2);
      expect(snapshot.calibrationMs).toBeLessThanOrEqual(bound);
      expect(snapshot.operations[0]!.cpuMs + snapshot.operations[0]!.gpuMs).toBeCloseTo(5000 * 2 + snapshot.calibrationMs, 6);
    }
    const tight = started('essential'); run(tight, 50, 2, 12);
    expect(count(tight, 'calibration-budget')).toBeGreaterThan(0);
  });
});

describe('17.5 offload policy: failures, adapters and bookkeeping', () => {
  it('pauses for 50 decisions after a declined request, then resumes', () => {
    const policy = started('maximum'), decision = last(run(policy, 20, 10, 2));
    policy.failGpu(decision, 'declined');
    expect(run(policy, 50, 10, 2).every(d => d.reason === 'cooldown')).toBe(true);
    expect(policy.decide(request())).toMatchObject({ path: 'gpu', reason: 'gpu-faster' });
    expect(policy.snapshot().state).toBe('active');
  });

  it('charges the time a failed or declined attempt wasted, once, and ignores invalid times', () => {
    const policy = started('maximum'), decision = last(run(policy, 20, 10, 2));
    policy.failGpu(decision, 'declined', 3); policy.failGpu(decision, 'declined', NaN); policy.failGpu(decision, 'declined', -1);
    expect(policy.snapshot().calibrationMs).toBe(3);
    policy.failGpu(decision, 'timeout', 5); policy.failGpu(decision, 'timeout', 5);
    expect(policy.snapshot()).toMatchObject({ state: 'failed', calibrationMs: 8 });
  });

  it('latches every other failure for the session', () => {
    for (const failure of ['device-lost', 'timeout', 'invalid-result', 'backend-error'] satisfies GpuFailure[]) {
      const policy = started('maximum'), decision = last(run(policy, 20, 10, 2));
      policy.failGpu(decision, failure);
      policy.attach(adapter({ adapterKey: 'b' }), 0);
      policy.unavailable('later');
      expect(run(policy, 200, 10, 2).every(d => d.reason === 'backend-failed' && d.path === 'cpu')).toBe(true);
      expect(policy.shouldStart()).toBe(false);
      expect(policy.snapshot()).toMatchObject({ state: 'failed', stateReason: failure });
    }
  });

  it('ignores invalid CPU samples and ends the session on invalid GPU samples', () => {
    for (const bad of [NaN, Infinity, -1]) {
      const policy = started('maximum');
      policy.observeCpu(request(), bad); policy.observeCpu(request({ work: bad }), 1);
      expect(policy.snapshot().operations).toEqual([]);
      const decision = last(run(policy, 20, 10, 2)), before = policy.snapshot().operations;
      policy.observeGpu({ ...decision, path: 'cpu', strategy: null }, { totalMs: bad, verifyMs: 0 });
      expect(policy.snapshot().state).toBe('active');
      policy.observeGpu(decision, { totalMs: 1, verifyMs: bad });
      expect(policy.snapshot()).toMatchObject({ state: 'failed', stateReason: 'backend-error' });
      expect(policy.snapshot().operations).toEqual(before);
    }
    expect(() => createOffloadPolicy({ mode: 'fast' as string as OffloadMode })).toThrow('Unknown offload mode');
    expect(() => createOffloadPolicy({ mode: 'maximum', presetMemoryBytes: -1 })).toThrow('Invalid offload options');
  });

  it('forgets GPU measurements when the adapter changes, and only then', () => {
    const policy = started('maximum'); run(policy, 20, 10, 2);
    policy.attach(adapter(), 5);
    expect(policy.decide(request()).reason).toBe('gpu-faster');
    policy.attach(adapter({ adapterKey: 'b' }), 7);
    expect(policy.decide(request())).toMatchObject({ reason: 'calibrate-gpu', predictedCpuMs: 10, predictedGpuMs: null });
    expect(policy.snapshot().startupMs).toBe(12);
  });

  it('gives identical decisions and snapshots for identical sequences, and hands out copies', () => {
    const play = () => {
      const random = lcg(7), policy = started('maximum', adapter({ strategies: ['transient-full', 'pooled-full', 'pooled-delta'] }));
      const decisions = Array.from({ length: 1500 }, () => {
        const item = request({ work: 2 ** Math.floor(8 + random() * 6), dirtyBytes: random() < 0.5 ? null : Math.floor(random() * 1000) });
        return last(run(policy, 1, () => item.work * (0.8 + random()) * 1e-3, () => 1 + random() * 3, item));
      });
      return { policy, decisions };
    };
    const a = play(), b = play(), snapshot = a.policy.snapshot();
    expect(a.decisions).toEqual(b.decisions); expect(snapshot).toEqual(b.policy.snapshot());
    Object.assign(snapshot.operations[0]!, { cpuCalls: -1 }); Object.assign(snapshot.adapter!.strategies, ['changed']);
    Object.assign(snapshot.decisions, { 'gpu-faster': -1 });
    expect(a.policy.snapshot()).toEqual(b.policy.snapshot());
  });

  it('keeps a bounded number of series and rows, dropping the one unused for longest', () => {
    const model = new CostModel({ window: 9, trusted: 1, discard: 0, maxSeries: 512 });
    model.add('kept', 1, 3); model.add('dropped', 1, 3);
    for (let i = 0; i < 511; i++) { model.add(`op${i}`, 1, 1); if (i === 100) model.add('kept', 1, 3); }
    expect(model.size).toBe(512);
    expect(model.estimate('kept', 1)).toBe(3); expect(model.estimate('dropped', 1)).toBeNull();
    const policy = createOffloadPolicy({ mode: 'maximum' });
    for (let i = 0; i < 2000; i++) policy.observeCpu(request({ operation: { id: `op${i}`, authority: 'verified' } }), 1);
    const rows = policy.snapshot().operations;
    expect(rows.length).toBe(513);
    expect(rows.reduce((sum, row) => sum + row.cpuCalls, 0)).toBe(2000);
  });
});
