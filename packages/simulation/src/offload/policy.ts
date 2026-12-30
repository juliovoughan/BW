import { deviceCapBytes, memoryRefusal, startObstacle } from './budget';
import { isOffloadMode } from './contract';
import type {
  AdapterCapabilities, CreateOffloadPolicy, DecisionReason, GpuFailure, OffloadDecision, OffloadRequest, OffloadSnapshot,
  OperationSummary, SystemObservation, TransferStrategy,
} from './contract';
import { CostModel, sizeClass, validMs } from './cost-model';

const MiB = 2 ** 20, GiB = 2 ** 30;

/** Project heuristics: neither measured optima nor taken from a publication. Times in ms, counts in decisions. */
export const offloadTuning = Object.freeze({
  essential: Object.freeze({
    memory: Object.freeze({ capBytes: 256 * MiB, presetFraction: 1 / 16, reserveBytes: 512 * MiB, reserveFraction: 0.25, hostFloorBytes: 2 * GiB }),
    enterRatio: 0.6, minCpuMs: 1, lossFloorMs: 20, lossShare: 0.01, maxKernelMs: 4, startupFactor: 2, besideRenderer: false,
  }),
  maximum: Object.freeze({
    memory: Object.freeze({ capBytes: 256 * MiB, presetFraction: 1 / 4, reserveBytes: 256 * MiB, reserveFraction: 0.1, hostFloorBytes: GiB }),
    enterRatio: 0.85, minCpuMs: 0.5, lossFloorMs: 100, lossShare: 0.05, maxKernelMs: 8, startupFactor: 1, besideRenderer: true,
  }),
  leaveRatio: 0.95, abandonRatio: 2,
  trustedSamples: 5, sampleWindow: 9, discardedGpuSamples: 1, maxSeries: 512,
  minDwell: 20, remeasureEvery: 100, declinedCooldown: 50,
  startupEstimateMs: 1500, presetMemoryBytes: GiB,
});

/** Placement of one operation at one size. `held` counts since the last switch, `unmeasured` since the losing side last ran. */
interface Group { side: 'cpu' | 'gpu' | null; held: number; unmeasured: number }
type Summary = { -readonly [K in keyof OperationSummary]: OperationSummary[K] };

const isBytes = (value: number) => Number.isSafeInteger(value) && value >= 0;
function validRequest({ work, uploadBytes, readbackBytes, deviceBytes, dirtyBytes }: OffloadRequest): boolean {
  return Number.isFinite(work) && work > 0 && isBytes(uploadBytes) && isBytes(readbackBytes) && isBytes(deviceBytes)
    && (dirtyBytes === null || (isBytes(dirtyBytes) && dirtyBytes <= uploadBytes));
}

export const createOffloadPolicy: CreateOffloadPolicy = options => {
  const { mode, presetMemoryBytes = offloadTuning.presetMemoryBytes, startupEstimateMs = offloadTuning.startupEstimateMs } = options;
  if (!isOffloadMode(mode)) throw new RangeError('Unknown offload mode');
  if (!isBytes(presetMemoryBytes) || !validMs(startupEstimateMs)) throw new RangeError('Invalid offload options');
  const shared = offloadTuning, tuning = shared[mode === 'maximum' ? 'maximum' : 'essential'];
  const capBytes = mode === 'cpu-only' ? 0 : deviceCapBytes(presetMemoryBytes, tuning.memory);
  const limits = { window: shared.sampleWindow, trusted: shared.trustedSamples, maxSeries: shared.maxSeries };
  const cpuModel = new CostModel({ ...limits, discard: 0 }), gpuModel = new CostModel({ ...limits, discard: shared.discardedGpuSamples });
  const groups = new Map<string, Group>(), operations = new Map<string, Summary>();
  const decisions: Partial<Record<DecisionReason, number>> = {};
  let state: OffloadSnapshot['state'] = mode === 'cpu-only' ? 'cpu-only' : 'not-started', stateReason: string = state;
  let adapter: AdapterCapabilities | null = null, system: SystemObservation | null = null;
  let decided = 0, coolUntil = 0, switches = 0;
  let startupMs = 0, eligibleMs = 0, observedMs = 0, calibrationMs = 0;
  /** `unpaid` counts backends in a row that ended without having saved their own cost. */
  let starts = 0, unpaid = 0, expectedStartupMs = startupEstimateMs, netAtAttach = 0;
  /** The CPU re-measurement whose time has not been reported yet; observeCpu() does not receive the decision. */
  let pendingCpu: OffloadDecision | null = null;

  const calibrationLimitMs = () => mode === 'cpu-only' ? 0 : tuning.lossFloorMs + tuning.lossShare * observedMs;
  // Only the first runs of a size have no expected loss, so overspending is limited to the runs a host has open at once
  // (one for a synchronous host; tools/offload/cold-pages.ts bounds its own).
  const affordable = (expectedLossMs: number) => calibrationMs + Math.max(0, expectedLossMs) < calibrationLimitMs();
  const netMs = () => [...operations.values()].reduce((sum, row) => sum + row.estimatedSavedMs, 0) - startupMs - calibrationMs;
  const obstacle = () => startObstacle(system, tuning.besideRenderer, tuning.memory);
  const startNeedsMs = () => expectedStartupMs * tuning.startupFactor * 2 ** unpaid;

  function gpuKey(device: AdapterCapabilities, request: OffloadRequest, kind: TransferStrategy | 'kernel'): string {
    const key = `${device.adapterKey}|${request.operation.id}|${kind}`;
    return kind === 'pooled-delta' ? `${key}|${sizeClass(Math.max(1, request.dirtyBytes ?? 0))}` : key;
  }
  function groupOf(request: OffloadRequest): Group {
    const key = `${request.operation.id}|${sizeClass(request.work)}`;
    let group = groups.get(key);
    if (!group) {
      groups.set(key, group = { side: null, held: 0, unmeasured: 0 });
      if (groups.size > shared.maxSeries) groups.delete(groups.keys().next().value!);
    }
    return group;
  }
  function summaryOf(operationId: string): Summary {
    // Totals must survive, so operations beyond the bound share one row instead of evicting another.
    const id = operations.has(operationId) || operations.size < shared.maxSeries ? operationId : '(other)';
    let summary = operations.get(id);
    if (!summary) operations.set(id, summary = { id, cpuCalls: 0, cpuMs: 0, gpuCalls: 0, gpuMs: 0, verifyMs: 0, estimatedSavedMs: 0 });
    return summary;
  }
  function fail(failure: GpuFailure): void {
    if (state !== 'not-started' && state !== 'active') return;
    if (failure === 'declined') coolUntil = decided + shared.declinedCooldown;
    else { state = 'failed'; stateReason = failure; }
  }

  /** Everything but cost. The memory part depends only on the latest observation and this request. */
  function forbids(request: OffloadRequest): DecisionReason | null {
    if (mode === 'cpu-only') return 'mode-cpu-only';
    if (request.operation.authority !== 'verified') return 'advisory-no-saving';
    if (!validRequest(request)) return 'invalid-request';
    if (state === 'failed') return 'backend-failed';
    if (state === 'unavailable') return 'backend-unavailable';
    if (state !== 'active' || !adapter) return 'backend-not-started';
    if ((adapter.adapterClass !== 'discrete' && adapter.adapterClass !== 'integrated') || !adapter.completion || adapter.strategies.length === 0) return 'adapter-unsupported';
    if (!adapter.operations.includes(request.operation.id)) return 'operation-unsupported';
    if (system?.rendererActive && !tuning.besideRenderer) return 'renderer-active';
    return memoryRefusal(request, system, adapter, capBytes, tuning.memory);
  }

  function place(request: OffloadRequest): OffloadDecision {
    let cpuMs: number | null = null, gpuMs: number | null = null;
    const answer = (reason: DecisionReason, strategy: TransferStrategy | null = null): OffloadDecision => ({
      path: strategy ? 'gpu' : 'cpu', purpose: reason === 'calibrate-gpu' || reason === 'calibrate-cpu' ? 'calibrate' : 'work',
      strategy, reason, predictedCpuMs: cpuMs, predictedGpuMs: gpuMs, request,
    });
    const device = adapter, forbidden = forbids(request);
    if (forbidden || !device) return answer(forbidden ?? 'backend-not-started');
    const rendering = system?.rendererActive ?? false;
    if (decided <= coolUntil) return answer('cooldown');

    const { work, dirtyBytes, uploadBytes } = request;
    const cpu = cpuMs = cpuModel.estimate(request.operation.id, work);
    if (cpu === null) return answer('cpu-unmeasured');
    if (cpu < tuning.minCpuMs) return answer('too-small');
    const kernelKey = gpuKey(device, request, 'kernel');
    const kernelMs = Math.max(gpuModel.estimate(kernelKey, work) ?? 0, gpuModel.smallerCost(kernelKey, work));
    if (kernelMs > tuning.maxKernelMs / (rendering ? 2 : 1)) return answer('dispatch-too-long');

    const deltaFits = dirtyBytes !== null && dirtyBytes * 2 <= uploadBytes && device.strategies.includes('pooled-delta');
    let best: { strategy: TransferStrategy; ms: number } | null = null, untried: TransferStrategy | null = null, tooSlow = false;
    for (const strategy of device.strategies) {
      if (strategy === 'pooled-delta' && !deltaFits) continue;
      const key = gpuKey(device, request, strategy), ms = gpuModel.estimate(key, work);
      if (ms !== null) { if (!best || ms < best.ms) best = { strategy, ms }; continue; }
      // A fitting delta moves less than a full upload, so no loss is spent on learning the full one here.
      if (strategy === 'pooled-full' && deltaFits) continue;
      if (gpuModel.smallerCost(key, work) > cpu) tooSlow = true; else untried ??= strategy;
    }
    if (untried) {
      const soFar = gpuModel.provisional(gpuKey(device, request, untried), work);
      if (affordable((soFar ?? cpu) - cpu)) { gpuMs = soFar; return answer('calibrate-gpu', untried); }
    }
    if (!best) return answer(untried ? 'calibration-budget' : tooSlow ? 'cpu-faster' : 'adapter-unsupported');
    gpuMs = best.ms;

    const group = groupOf(request), ratio = best.ms / cpu;
    group.held++; group.unmeasured++;
    const wanted = group.side === 'gpu' ? (ratio > shared.leaveRatio ? 'cpu' : 'gpu') : (ratio <= tuning.enterRatio ? 'gpu' : 'cpu');
    let waiting = false;
    if (group.side === null) { group.side = wanted; group.held = 0; }
    else if (group.side !== wanted) {
      waiting = group.held < shared.minDwell && !(wanted === 'cpu' && ratio > shared.abandonRatio);
      if (!waiting) { group.side = wanted; group.held = 0; group.unmeasured = 0; switches++; }
    }
    const onGpu = group.side === 'gpu';
    // The losing side produces no samples of its own, so without this a changed machine would never be noticed.
    if (group.unmeasured >= shared.remeasureEvery && affordable(onGpu ? cpu - best.ms : best.ms - cpu)) {
      group.unmeasured = 0;
      return onGpu ? answer('calibrate-cpu') : answer('calibrate-gpu', best.strategy);
    }
    return answer(waiting ? 'dwell' : onGpu ? 'gpu-faster' : 'cpu-faster', onGpu ? best.strategy : null);
  }

  return {
    mode,
    // Rent or buy, derived here: wait until eligible CPU work has cost as much as starting is expected to. If no more work
    // follows, startup has then at most doubled the time spent (as far as the estimate holds).
    shouldStart: () => state === 'not-started' && eligibleMs >= startNeedsMs() && obstacle() === null,
    attach(capabilities, ms) {
      if (state !== 'not-started' && state !== 'active') return;
      if (adapter?.adapterKey !== capabilities.adapterKey) { gpuModel.clear(); groups.clear(); coolUntil = 0; }
      adapter = { ...capabilities, strategies: [...capabilities.strategies], operations: [...capabilities.operations] };
      netAtAttach = netMs(); // before the start is charged, so that this backend has to earn it back
      startupMs += validMs(ms) ? ms : startupEstimateMs;
      if (validMs(ms)) expectedStartupMs = Math.max(startupEstimateMs, ms);
      starts++;
      state = 'active'; stateReason = 'attached';
    },
    detach(reason) {
      if (state !== 'active') return;
      unpaid = netMs() > netAtAttach ? 0 : unpaid + 1;
      // The adapter and what was measured on it are kept: attach() drops them if another adapter answers.
      eligibleMs = 0; coolUntil = 0; pendingCpu = null;
      state = 'not-started'; stateReason = reason;
    },
    unavailable(reason) {
      if (state === 'not-started' || state === 'active') { state = 'unavailable'; stateReason = reason; }
    },
    observe(latest) { system = { ...latest }; },
    decide(request) {
      decided++;
      const decision = place(request);
      decisions[decision.reason] = (decisions[decision.reason] ?? 0) + 1;
      pendingCpu = decision.reason === 'calibrate-cpu' ? decision : null;
      return decision;
    },
    forbids,
    observeCpu(request, ms) {
      const pending = pendingCpu; pendingCpu = null;
      if (!validRequest(request) || !validMs(ms)) return;
      const summary = summaryOf(request.operation.id);
      summary.cpuCalls++; summary.cpuMs += ms;
      if (request.operation.authority !== 'verified') return;
      observedMs += ms;
      // Work that a backend could not have taken either is no reason to start one.
      if (state === 'not-started' && ms >= tuning.minCpuMs && obstacle() === null) eligibleMs += ms;
      if (pending && pending.request.operation.id === request.operation.id && pending.request.work === request.work) {
        calibrationMs += Math.max(0, ms - (pending.predictedGpuMs ?? 0));
      }
      cpuModel.add(request.operation.id, request.work, ms);
    },
    observeGpu(decision, outcome) {
      const { request, strategy } = decision;
      if (decision.path !== 'gpu' || !strategy || state !== 'active' || !adapter) return;
      const kernelMs = outcome.parts?.kernelMs;
      if (!validMs(outcome.totalMs) || !validMs(outcome.verifyMs) || (kernelMs !== undefined && !validMs(kernelMs))) {
        fail('backend-error'); return;
      }
      const ms = outcome.totalMs + outcome.verifyMs, predictedCpuMs = decision.predictedCpuMs ?? 0;
      const summary = summaryOf(request.operation.id);
      summary.gpuCalls++; summary.gpuMs += outcome.totalMs; summary.verifyMs += outcome.verifyMs;
      observedMs += ms;
      if (decision.purpose === 'calibrate') calibrationMs += Math.max(0, ms - predictedCpuMs);
      else summary.estimatedSavedMs += predictedCpuMs - ms;
      gpuModel.add(gpuKey(adapter, request, strategy), request.work, ms);
      if (kernelMs !== undefined) gpuModel.add(gpuKey(adapter, request, 'kernel'), request.work, kernelMs);
    },
    failGpu(_decision, failure, lostMs = 0) {
      if (state === 'active' && validMs(lostMs)) calibrationMs += lostMs;
      fail(failure);
    },
    snapshot() {
      const rows = [...operations.values()].map(row => ({ ...row }));
      return {
        mode, state, stateReason,
        adapter: adapter && { ...adapter, strategies: [...adapter.strategies], operations: [...adapter.operations] },
        deviceCapBytes: capBytes, decisions: { ...decisions }, switches,
        starts, startObstacle: state === 'not-started' ? obstacle() : null, eligibleCpuMs: eligibleMs, startNeedsCpuMs: mode === 'cpu-only' ? 0 : startNeedsMs(),
        startupMs, calibrationMs, calibrationLimitMs: calibrationLimitMs(),
        estimatedNetMs: netMs(),
        operations: rows,
      };
    },
  };
};
