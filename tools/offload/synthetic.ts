/**
 * The real policy against a fake backend with invented costs. No GPU, no compiler and no real timing.
 *
 * Two separate questions, never merged into one "passed":
 *  - functional: did the policy keep its rules? No GPU call or start where none is allowed, none after a failure, and no
 *    more overhead than the documented bound.
 *  - economics: with these invented costs, startup and every other part included, was the run cheaper than the CPU alone? A
 *    loss inside the bound is what learning may cost. It is legitimate, and it is not an approval.
 */
import { OFFLOAD_MODES, type AdapterCapabilities, type OffloadMode, type OffloadRequest, type OffloadSnapshot, type SystemObservation } from '../../packages/simulation/src/offload/contract';
import { createOffloadPolicy } from '../../packages/simulation/src/offload/policy';

const MiB = 2 ** 20, GiB = 2 ** 30;
export const syntheticStartupMs = 1500;

/** Everything one GPU call costs. Only `verifyMs` is reported to the policy apart from the rest. */
export interface GpuCost { packMs: number; uploadMs: number; kernelMs: number; readbackMs: number; unpackMs: number; verifyMs: number }
const parts = ['packMs', 'uploadMs', 'kernelMs', 'readbackMs', 'unpackMs', 'verifyMs'] as const;
const noCost = (): GpuCost => ({ packMs: 0, uploadMs: 0, kernelMs: 0, readbackMs: 0, unpackMs: 0, verifyMs: 0 });
const total = (cost: GpuCost) => parts.reduce((sum, part) => sum + cost[part], 0);
/** An invented split of an invented total. */
const split = (ms: number): GpuCost => ({ packMs: ms / 8, uploadMs: ms / 4, kernelMs: ms / 4, readbackMs: ms / 8, unpackMs: ms / 8, verifyMs: ms / 8 });

export interface Scenario {
  readonly name: string;
  cpuMs(work: number): number;
  gpuCost(work: number): GpuCost;
  readonly advisory?: boolean;
  /** Changes to a roomy machine without a renderer, before and after the start. */
  readonly system?: (started: boolean) => Partial<SystemObservation>;
  readonly failAt?: number;
  /** Modes in which no GPU call and no start may happen. cpu-only never may. */
  readonly forbidden?: readonly OffloadMode[];
}
const cpuPerThousand = (work: number) => work / 1000, faster = (work: number) => split(1 + work / 10_000);
export const scenarios: readonly Scenario[] = [
  { name: 'gpu-cheaper', cpuMs: cpuPerThousand, gpuCost: faster },
  { name: 'cpu-cheaper', cpuMs: work => work / 4000, gpuCost: work => split(3 + work / 2000) },
  // The kernel alone beats the CPU; moving, rearranging and checking the data does not.
  { name: 'kernel-faster-total-slower', cpuMs: cpuPerThousand,
    gpuCost: work => ({ packMs: work / 4000, uploadMs: work / 2000, kernelMs: work / 20_000, readbackMs: work / 4000, unpackMs: work / 4000, verifyMs: work / 4000 }) },
  { name: 'cpu-work-too-small', cpuMs: work => work / 1e6, gpuCost: () => split(0.001), forbidden: OFFLOAD_MODES },
  { name: 'advisory', cpuMs: cpuPerThousand, gpuCost: () => split(0.1), advisory: true, forbidden: OFFLOAD_MODES },
  { name: 'renderer-active', cpuMs: cpuPerThousand, gpuCost: faster, system: () => ({ rendererActive: true }), forbidden: ['essential'] },
  { name: 'memory-unknown', cpuMs: cpuPerThousand, gpuCost: () => split(0.1), system: () => ({ deviceBudgetBytes: null }), forbidden: OFFLOAD_MODES },
  { name: 'host-memory-short', cpuMs: cpuPerThousand, gpuCost: () => split(0.1), system: () => ({ hostAvailableBytes: GiB / 2 }), forbidden: OFFLOAD_MODES },
  // The real case: only the helper can read the budget, so before the start it is unknown and says so.
  { name: 'budget-known-after-start', cpuMs: cpuPerThousand, gpuCost: faster,
    system: started => started ? {} : { deviceBudgetBytes: null, deviceUsageBytes: null, deviceMemoryAfterStart: true } },
  { name: 'device-lost', cpuMs: cpuPerThousand, gpuCost: faster, failAt: 40 },
];

const adapter: AdapterCapabilities = { api: 'synthetic', adapterKey: 'synthetic', adapterClass: 'discrete', vendorId: null, sharedMemory: false,
  maxBufferBytes: 128 * MiB, completion: true, doubles: false, strategies: ['pooled-full'], operations: ['synthetic/1'] };

export interface Economics {
  readonly cpuOnlyMs: number;
  /** Everything spent: CPU work, the start, every GPU call with all of its parts, and work repeated after a failure. */
  readonly totalMs: number;
  readonly startupMs: number; readonly gpuParts: GpuCost; readonly repeatedCpuMs: number;
  readonly calibrationMs: number; readonly calibrationLimitMs: number;
  /** Positive when cheaper than the CPU alone. */
  readonly netMs: number; readonly ratio: number;
  /** The most the policy may lose: the start it paid, the calibration allowance, one overshoot and one failed call. */
  readonly lossLimitMs: number;
  readonly verdict: 'unchanged' | 'gain' | 'loss-within-limit' | 'loss-beyond-limit';
  /** Only a gain is approved, and only for these invented costs. */
  readonly approved: boolean;
}
export interface SyntheticRow {
  readonly scenario: string; readonly mode: OffloadMode; readonly calls: number; readonly gpuCalls: number;
  /** Broken rules; empty when functionally correct, whatever it cost. */
  readonly problems: readonly string[];
  readonly economics: Economics;
  readonly policy: OffloadSnapshot;
}

export interface Measured { cpuOnlyMs: number; totalMs: number; startupMs: number; gpuParts: GpuCost; repeatedCpuMs: number; calibrationMs: number; calibrationLimitMs: number; longestCallMs: number }
export function judge({ longestCallMs, ...cost }: Measured): Economics {
  const netMs = cost.cpuOnlyMs - cost.totalMs, lossLimitMs = cost.startupMs + cost.calibrationLimitMs + 2 * longestCallMs;
  // Sums of many floats: differences below this are rounding, not money.
  const noise = 1e-9 * Math.max(1, cost.cpuOnlyMs);
  const verdict = Math.abs(netMs) <= noise ? 'unchanged' : netMs > 0 ? 'gain' : -netMs <= lossLimitMs + noise ? 'loss-within-limit' : 'loss-beyond-limit';
  return { ...cost, netMs, ratio: cost.totalMs / cost.cpuOnlyMs, lossLimitMs, verdict, approved: verdict === 'gain' };
}

export function runScenario(scenario: Scenario, mode: OffloadMode, calls = 3000): SyntheticRow {
  const policy = createOffloadPolicy({ mode, presetMemoryBytes: GiB, startupEstimateMs: syntheticStartupMs });
  const problems: string[] = [], gpuParts = noCost();
  let totalMs = 0, cpuOnlyMs = 0, startupMs = 0, repeatedCpuMs = 0, longestCallMs = 0, gpuCalls = 0, started = false, failed = false;
  for (let i = 0; i < calls; i++) {
    const work = [2000, 4000, 8000][i % 3]!, cpuMs = scenario.cpuMs(work);
    const request: OffloadRequest = { operation: { id: 'synthetic/1', authority: scenario.advisory ? 'advisory' : 'verified' }, work,
      uploadBytes: 8 * work, readbackBytes: 4 * work, deviceBytes: 16 * work, dirtyBytes: null };
    const observe = () => policy.observe({ deviceBudgetBytes: 6 * GiB, deviceUsageBytes: 64 * MiB, hostAvailableBytes: 8 * GiB, rendererActive: false, ...scenario.system?.(started) });
    cpuOnlyMs += cpuMs;
    observe();
    if (policy.shouldStart()) { policy.attach(adapter, syntheticStartupMs); started = true; startupMs += syntheticStartupMs; totalMs += syntheticStartupMs; observe(); }
    const decision = policy.decide(request);
    if (decision.path === 'cpu') { policy.observeCpu(request, cpuMs); totalMs += cpuMs; continue; }
    const cost = scenario.gpuCost(work), gpuMs = total(cost);
    if (failed) problems.push('GPU used after it failed');
    gpuCalls++; totalMs += gpuMs; longestCallMs = Math.max(longestCallMs, gpuMs);
    for (const part of parts) gpuParts[part] += cost[part];
    if (gpuCalls !== scenario.failAt) {
      const { verifyMs, ...rest } = cost;
      policy.observeGpu(decision, { totalMs: gpuMs - verifyMs, verifyMs, parts: rest });
      continue;
    }
    failed = true;
    policy.failGpu(decision, 'device-lost', gpuMs);
    totalMs += cpuMs; repeatedCpuMs += cpuMs; // the same request again, on the CPU
  }
  const snapshot = policy.snapshot();
  const economics = judge({ cpuOnlyMs, totalMs, startupMs, gpuParts, repeatedCpuMs, calibrationMs: snapshot.calibrationMs, calibrationLimitMs: snapshot.calibrationLimitMs, longestCallMs });
  if (mode === 'cpu-only' || scenario.forbidden?.includes(mode)) {
    if (gpuCalls) problems.push(`${gpuCalls} GPU calls where none is allowed`);
    if (startupMs) problems.push('paid for a start although no GPU call is allowed');
  }
  if (economics.verdict === 'loss-beyond-limit') problems.push(`lost ${-economics.netMs} ms, more than the limit of ${economics.lossLimitMs} ms`);
  return { scenario: scenario.name, mode, calls, gpuCalls, problems, economics, policy: snapshot };
}

export function syntheticReport(rows: readonly SyntheticRow[]) {
  const names = (verdict: Economics['verdict']) => rows.filter(row => row.economics.verdict === verdict).map(row => `${row.scenario}/${row.mode}`);
  const problems = rows.flatMap(row => row.problems.map(problem => `${row.scenario}/${row.mode}: ${problem}`));
  return {
    evidence: 'simulated' as const,
    functional: { status: problems.length ? 'failed' as const : 'passed' as const, problems: problems.slice(0, 20) },
    economics: { approved: names('gain'), unchanged: names('unchanged'), notApproved: [...names('loss-within-limit'), ...names('loss-beyond-limit')] },
    rows,
    note: 'All costs are invented inputs. Nothing here measures a GPU or the game. "functional: passed" says nothing about gain; "approved" holds only for the invented costs of that row.',
  };
}
export const runSynthetic = () => syntheticReport(scenarios.flatMap(scenario => OFFLOAD_MODES.map(mode => runScenario(scenario, mode))));
