/**
 * Technical prerequisite for 17.5, not a finished subphase: opt-in GPU baseline.
 * Diagnostic only; the simulation never imports this.
 * Every outcome leaves gameplay CPU-only. No offload or preset decision is made.
 */

export const gpuBaselinePlan = Object.freeze({
  version: 1,
  bufferBytes: Object.freeze([64 * 1024, 1024 * 1024, 4 * 1024 * 1024]),
  warmups: 1,
  samples: 5,
  /** Upload staging, device-local buffer and readback staging, all counted against local headroom. */
  buffersPerTransfer: 3,
  /** Headroom that must remain after the request: the larger of these two. Provisional, not measured. */
  reserveBytes: 256 * 1024 * 1024,
  reserveFraction: 0.1,
  transferTimeoutMs: 5000,
});

export type AdapterKind = 'discrete' | 'integrated' | 'software' | 'unknown';

export interface AdapterReport {
  api: string;
  kind: AdapterKind;
  adapterId: string;
  maxBufferBytes: number;
  upload: boolean;
  readback: boolean;
  /** The API can prove that submitted GPU work finished (fence or equivalent). */
  completion: boolean;
}

/**
 * The OS budget for this process on this adapter's local segment, as returned by
 * IDXGIAdapter3::QueryVideoMemoryInfo or an equivalent. It is not installed VRAM.
 * A backend without such a query returns null; it must not use nominal memory.
 */
export interface BudgetEvidence {
  adapterId: string;
  processId: number;
  segment: 'local' | 'non-local';
  budgetBytes: number;
  currentUsageBytes: number;
}

/**
 * The three parts are disjoint intervals inside endToEndMs, on one host clock.
 * uploadMs: host write and copy submission. syncMs: all waiting for GPU completion.
 * readbackMs: readback submission, map and copy into host memory, without waits.
 * None of them is a pure bus-transfer time.
 */
export interface TransferTimings {
  uploadMs: number;
  syncMs: number;
  readbackMs: number;
  endToEndMs: number;
}

export interface GpuBackend {
  /** 'synthetic' for fixtures. 'measured' only for real GPU work, never a CPU copy. */
  evidence: 'measured' | 'synthetic';
  describeAdapter(): Promise<AdapterReport | null>;
  queryBudget(): Promise<BudgetEvidence | null>;
  /** Round trip through disposable buffers, freed before resolving. */
  transfer(input: Uint8Array): Promise<{ completed: boolean; output: Uint8Array; timings: TransferTimings }>;
  dispose(): void;
}

const unsupported = ['no-backend', 'adapter-unavailable', 'transfer-unsupported', 'budget-unavailable'] as const;
const rejected = ['unknown-adapter', 'software-adapter', 'shared-memory', 'non-local-budget',
  'over-budget', 'low-headroom'] as const;
type Failure = 'budget-invalid' | 'budget-foreign' | 'transfer-incomplete' | 'data-mismatch'
  | 'timing-invalid' | 'timeout' | 'backend-error';
export type GpuReason = typeof unsupported[number] | typeof rejected[number] | Failure;

export interface TransferSummary {
  bytes: number;
  samples: TransferTimings[];
  median: TransferTimings;
}

export interface GpuBaselineReport {
  version: 1;
  /** 'probed': adapter and budget passed, nothing was transferred. */
  status: 'measured' | 'synthetic' | 'probed' | 'unsupported' | 'rejected' | 'failed';
  reason: GpuReason | null;
  evidence: GpuBackend['evidence'] | null;
  adapter: AdapterReport | null;
  /** Last observation before the run ended, including one that caused a rejection. */
  budget: (BudgetEvidence & { headroomBytes: number }) | null;
  /** All sizes or nothing. A partial run is not a baseline. */
  transfers: TransferSummary[] | null;
  gameplay: 'cpu-only';
}

class Stop extends Error {
  constructor(readonly reason: GpuReason) { super(reason); }
}

/** Same bytes for the same size and salt; no world RNG involved. */
export function transferPattern(bytes: number, salt: number): Uint8Array {
  const data = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) data[i] = (i * 31 + (i >>> 8) + salt * 17) & 0xff;
  return data;
}

function checkAdapter(adapter: AdapterReport | null): AdapterReport {
  if (!adapter) throw new Stop('adapter-unavailable');
  if (adapter.kind === 'software') throw new Stop('software-adapter');
  // An integrated GPU draws on system RAM, which the CPU presets already count.
  if (adapter.kind === 'integrated') throw new Stop('shared-memory');
  if (adapter.kind !== 'discrete' || !adapter.adapterId) throw new Stop('unknown-adapter');
  if (!adapter.upload || !adapter.readback || !adapter.completion
    || !(adapter.maxBufferBytes >= Math.max(...gpuBaselinePlan.bufferBytes))) throw new Stop('transfer-unsupported');
  return adapter;
}

async function checkBudget(backend: GpuBackend, adapter: AdapterReport, processId: number,
  bytes: number, report: GpuBaselineReport): Promise<void> {
  const budget = await backend.queryBudget();
  report.budget = null;
  if (!budget) throw new Stop('budget-unavailable');
  const { budgetBytes, currentUsageBytes } = budget;
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0
    || !Number.isSafeInteger(currentUsageBytes) || currentUsageBytes < 0) throw new Stop('budget-invalid');
  if (budget.adapterId !== adapter.adapterId || budget.processId !== processId) throw new Stop('budget-foreign');
  if (budget.segment !== 'local') throw new Stop('non-local-budget');
  const headroomBytes = budgetBytes - currentUsageBytes;
  report.budget = { ...budget, headroomBytes };
  const request = bytes * gpuBaselinePlan.buffersPerTransfer;
  if (headroomBytes < 0 || request > headroomBytes) throw new Stop('over-budget');
  const reserve = Math.max(gpuBaselinePlan.reserveBytes, budgetBytes * gpuBaselinePlan.reserveFraction);
  if (headroomBytes - request < reserve) throw new Stop('low-headroom');
}

/** A timed-out backend call is abandoned, not cancelled; dispose() must tolerate that. */
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Stop('timeout')), gpuBaselinePlan.transferTimeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

async function roundTrip(backend: GpuBackend, bytes: number, salt: number): Promise<TransferTimings> {
  const expected = transferPattern(bytes, salt);
  const result = await bounded(backend.transfer(expected.slice()));
  if (!result.completed) throw new Stop('transfer-incomplete');
  if (result.output.length !== bytes || !expected.every((value, i) => result.output[i] === value)) {
    throw new Stop('data-mismatch');
  }
  const { uploadMs, syncMs, readbackMs, endToEndMs } = result.timings;
  if (![uploadMs, syncMs, readbackMs, endToEndMs].every(ms => Number.isFinite(ms) && ms >= 0)
    || endToEndMs <= 0 || uploadMs + syncMs + readbackMs > endToEndMs + 0.001) throw new Stop('timing-invalid');
  return { uploadMs, syncMs, readbackMs, endToEndMs };
}

/** Odd sample count; each part has its own median, so medians need not add up. */
function medianOf(samples: TransferTimings[]): TransferTimings {
  const middle = (key: keyof TransferTimings) =>
    samples.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
  return { uploadMs: middle('uploadMs'), syncMs: middle('syncMs'),
    readbackMs: middle('readbackMs'), endToEndMs: middle('endToEndMs') };
}

export async function runGpuBaseline(backend: GpuBackend | null, processId: number,
  options: { probeOnly?: boolean } = {}): Promise<GpuBaselineReport> {
  const report: GpuBaselineReport = { version: 1, status: 'unsupported', reason: 'no-backend',
    evidence: backend?.evidence ?? null, adapter: null, budget: null, transfers: null, gameplay: 'cpu-only' };
  if (!backend) return report;
  const { bufferBytes, warmups, samples } = gpuBaselinePlan;
  try {
    const described = await bounded(backend.describeAdapter());
    report.adapter = described;
    const adapter = checkAdapter(described);
    if (options.probeOnly) {
      await bounded(checkBudget(backend, adapter, processId, Math.max(...bufferBytes), report));
      report.status = 'probed';
      report.reason = null;
      return report; // finally still disposes and may downgrade the report
    }
    const transfers: TransferSummary[] = [];
    for (const bytes of bufferBytes) {
      const measured: TransferTimings[] = [];
      for (let i = 0; i < warmups + samples; i++) {
        // Re-read every time: the OS can shrink a process budget at any moment.
        await bounded(checkBudget(backend, adapter, processId, bytes, report));
        const timings = await roundTrip(backend, bytes, i);
        if (i >= warmups) measured.push(timings);
      }
      transfers.push({ bytes, samples: measured, median: medianOf(measured) });
    }
    await bounded(checkBudget(backend, adapter, processId, 0, report));
    report.transfers = transfers;
    report.status = backend.evidence;
    report.reason = null;
  } catch (error) {
    const reason = error instanceof Stop ? error.reason : 'backend-error';
    report.reason = reason;
    report.status = (unsupported as readonly string[]).includes(reason) ? 'unsupported'
      : (rejected as readonly string[]).includes(reason) ? 'rejected' : 'failed';
  } finally {
    try { backend.dispose(); } catch {
      report.status = 'failed';
      report.reason = 'backend-error';
      report.transfers = null;
    }
  }
  return report;
}
