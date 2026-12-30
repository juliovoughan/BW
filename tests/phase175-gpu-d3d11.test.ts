import { describe, expect, it, vi } from 'vitest';
import { gpuBaselinePlan, runGpuBaseline } from '../tools/diagnostics/gpu-baseline';
import { helperBackend, type HelperChannel } from '../tools/diagnostics/gpu-d3d11';

// SYNTHETIC: a fake helper channel. No compiler, process or GPU is used.
const adapter = { api: 'd3d11', kind: 'discrete', adapterId: 'a', maxBufferBytes: 128 * 1024 * 1024,
  upload: true, readback: true, completion: true };
const budget = { adapterId: 'a', processId: 7, segment: 'local', budgetBytes: 2 ** 31, currentUsageBytes: 0 };
const timings = { uploadMs: 1, syncMs: 2, readbackMs: 3, endToEndMs: 7 };

function channel(replies: { describe?: unknown; budget?: unknown; transfer?: (data: string) => unknown } = {}) {
  return {
    request: vi.fn<HelperChannel['request']>(async line => {
      if (line === 'describe') return JSON.stringify('describe' in replies ? replies.describe : adapter);
      if (line === 'budget') return JSON.stringify('budget' in replies ? replies.budget : budget);
      const data = line.slice('transfer '.length);
      return JSON.stringify(replies.transfer?.(data) ?? { completed: true, output: data, timings });
    }),
    close: vi.fn(),
  };
}

describe('D3D11 helper protocol (synthetic channel)', () => {
  it('round-trips bytes through the line protocol', async () => {
    const fake = channel();
    const report = await runGpuBaseline(helperBackend(fake, 'synthetic'), 7);
    expect(report).toMatchObject({ status: 'synthetic', reason: null });
    expect(report.transfers?.map(t => t.bytes)).toEqual(gpuBaselinePlan.bufferBytes);
    expect(fake.close).toHaveBeenCalledOnce();
  });

  it('probes without sending any transfer', async () => {
    const fake = channel();
    const report = await runGpuBaseline(helperBackend(fake, 'synthetic'), 7, { probeOnly: true });
    expect(report).toMatchObject({ status: 'probed', reason: null, transfers: null });
    expect(fake.request.mock.calls.map(call => call[0])).toEqual(['describe', 'budget']);
    expect(fake.close).toHaveBeenCalledOnce();
  });

  it.each([
    [{ describe: null }, 'adapter-unavailable'],
    [{ describe: { ...adapter, kind: 'integrated' } }, 'shared-memory'],
    [{ budget: null }, 'budget-unavailable'],
    [{ budget: { error: true } }, 'backend-error'],
    [{ transfer: () => ({ completed: false }) }, 'transfer-incomplete'],
    [{ transfer: () => ({ completed: true, output: '', timings }) }, 'data-mismatch'],
    [{ transfer: () => ({ error: true }) }, 'backend-error'],
  ])('keeps no timings for %o', async (replies, reason) => {
    expect(await runGpuBaseline(helperBackend(channel(replies), 'synthetic'), 7))
      .toMatchObject({ reason, transfers: null, gameplay: 'cpu-only' });
  });
});
