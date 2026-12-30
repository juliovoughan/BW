import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  gpuBaselinePlan, runGpuBaseline, transferPattern,
  type AdapterReport, type BudgetEvidence, type GpuBackend,
} from '../tools/diagnostics/gpu-baseline';

// SYNTHETIC: no GPU, no real timings. These tests check decision logic only.
const MiB = 1024 * 1024;
const adapter: AdapterReport = { api: 'synthetic', kind: 'discrete', adapterId: 'a',
  maxBufferBytes: 64 * MiB, upload: true, readback: true, completion: true };
const budget: BudgetEvidence = { adapterId: 'a', processId: 7, segment: 'local',
  budgetBytes: 2048 * MiB, currentUsageBytes: 128 * MiB };
const timings = { uploadMs: 1, syncMs: 2, readbackMs: 3, endToEndMs: 7 };

function fixture(overrides: Partial<GpuBackend> = {}) {
  return {
    evidence: 'synthetic' as const,
    describeAdapter: vi.fn(async (): Promise<AdapterReport | null> => adapter),
    queryBudget: vi.fn(async (): Promise<BudgetEvidence | null> => budget),
    transfer: vi.fn(async (input: Uint8Array) => ({ completed: true, output: input.slice(), timings })),
    dispose: vi.fn(),
    ...overrides,
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('17.5 GPU baseline (synthetic fixture)', () => {
  it('reports unsupported with nulls when there is no backend', async () => {
    expect(await runGpuBaseline(null, 7)).toEqual({ version: 1, status: 'unsupported', reason: 'no-backend',
      evidence: null, adapter: null, budget: null, transfers: null, gameplay: 'cpu-only' });
  });

  it('labels a complete fixture run synthetic and stays CPU-only', async () => {
    const backend = fixture();
    const report = await runGpuBaseline(backend, 7);
    expect(report).toMatchObject({ status: 'synthetic', reason: null, gameplay: 'cpu-only',
      budget: { headroomBytes: 1920 * MiB } });
    expect(report.transfers?.map(t => t.bytes)).toEqual(gpuBaselinePlan.bufferBytes);
    expect(report.transfers?.every(t => t.samples.length === gpuBaselinePlan.samples)).toBe(true);
    expect(report.transfers?.[0]?.median).toEqual(timings);
    expect(backend.transfer).toHaveBeenCalledTimes(18);
    expect(backend.dispose).toHaveBeenCalledOnce();
  });

  it.each([
    [null, 'unsupported', 'adapter-unavailable'],
    [{ ...adapter, kind: 'integrated' }, 'rejected', 'shared-memory'],
    [{ ...adapter, kind: 'software' }, 'rejected', 'software-adapter'],
    [{ ...adapter, kind: 'unknown' }, 'rejected', 'unknown-adapter'],
    [{ ...adapter, completion: false }, 'unsupported', 'transfer-unsupported'],
    [{ ...adapter, maxBufferBytes: MiB }, 'unsupported', 'transfer-unsupported'],
  ] as const)('does not transfer on adapter %o', async (described, status, reason) => {
    const backend = fixture({ describeAdapter: async () => described });
    expect(await runGpuBaseline(backend, 7)).toMatchObject({ status, reason, transfers: null });
    expect(backend.transfer).not.toHaveBeenCalled();
    expect(backend.dispose).toHaveBeenCalledOnce();
  });

  it.each([
    [null, 'unsupported', 'budget-unavailable'],
    [{ ...budget, budgetBytes: 0 }, 'failed', 'budget-invalid'],
    [{ ...budget, currentUsageBytes: NaN }, 'failed', 'budget-invalid'],
    [{ ...budget, processId: 8 }, 'failed', 'budget-foreign'],
    [{ ...budget, adapterId: 'b' }, 'failed', 'budget-foreign'],
    [{ ...budget, segment: 'non-local' }, 'rejected', 'non-local-budget'],
    [{ ...budget, currentUsageBytes: 4096 * MiB }, 'rejected', 'over-budget'],
    [{ ...budget, currentUsageBytes: 1900 * MiB }, 'rejected', 'low-headroom'],
  ] as const)('does not transfer on budget %o', async (evidence, status, reason) => {
    const backend = fixture({ queryBudget: async () => evidence });
    expect(await runGpuBaseline(backend, 7)).toMatchObject({ status, reason, transfers: null });
    expect(backend.transfer).not.toHaveBeenCalled();
  });

  it('discards earlier samples when the budget shrinks mid-run', async () => {
    const queryBudget = vi.fn<GpuBackend['queryBudget']>()
      .mockResolvedValueOnce(budget).mockResolvedValue({ ...budget, currentUsageBytes: 2040 * MiB });
    const backend = fixture({ queryBudget });
    expect(await runGpuBaseline(backend, 7)).toMatchObject({ status: 'rejected', transfers: null });
    expect(backend.transfer).toHaveBeenCalledOnce();
  });

  it.each([
    ['transfer-incomplete', { completed: false }],
    ['data-mismatch', { output: new Uint8Array(64 * 1024) }],
    ['timing-invalid', { timings: { ...timings, syncMs: NaN } }],
    ['timing-invalid', { timings: { ...timings, endToEndMs: 5 } }],
  ])('fails with %s', async (reason, patch) => {
    const backend = fixture({ transfer: async input => ({ completed: true, output: input.slice(), timings, ...patch }) });
    expect(await runGpuBaseline(backend, 7)).toMatchObject({ status: 'failed', reason, transfers: null });
  });

  it('contains backend and disposal errors', async () => {
    const thrown = fixture({ transfer: async () => { throw new Error('device removed'); } });
    expect(await runGpuBaseline(thrown, 7)).toMatchObject({ status: 'failed', reason: 'backend-error' });
    const leaky = fixture({ dispose: () => { throw new Error('dispose'); } });
    expect(await runGpuBaseline(leaky, 7)).toMatchObject({ status: 'failed', transfers: null });
  });

  it('times out a transfer that never completes', async () => {
    vi.useFakeTimers();
    const backend = fixture({ transfer: () => new Promise<never>(() => {}) });
    const pending = runGpuBaseline(backend, 7);
    await vi.advanceTimersByTimeAsync(gpuBaselinePlan.transferTimeoutMs);
    expect(await pending).toMatchObject({ status: 'failed', reason: 'timeout', transfers: null });
    expect(backend.dispose).toHaveBeenCalledOnce();
  });

  it('builds a deterministic pattern that varies with the salt', () => {
    expect(transferPattern(512, 1)).toEqual(transferPattern(512, 1));
    expect(transferPattern(512, 1)).not.toEqual(transferPattern(512, 2));
  });
});
