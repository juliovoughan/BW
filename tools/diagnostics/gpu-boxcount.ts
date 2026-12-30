/**
 * 17.5 experiment, opt-in only: a SYNCHRONOUS ProximityAccelerator backed by the D3D11 compute helper (gpu-d3d11.cs).
 *
 * The simulation calls `boxCounts` synchronously, but the helper is a child process. A worker thread owns the process;
 * the main thread posts one request and blocks on `Atomics.wait` until the worker publishes the reply or the timeout
 * expires. Every call therefore pays: float packing, base64, a worker message, pipe write, helper parse, GPU work,
 * readback, base64, pipe read and JSON parse. `stats` records the wall time of the whole call so no cost is hidden.
 *
 * It only answers a conservative question. The engine verifies every claim against the CPU and always uses the CPU
 * answer, so a wrong or dead backend cannot change a save. Windows x64 with the in-box .NET compiler and a discrete,
 * hardware adapter only; anything else yields `unavailable` and the caller stays on the CPU.
 */
import { Worker } from 'node:worker_threads';
import { BOX_TOLERANCE, type ProximityAccelerator } from '../../packages/simulation/src/population/proximity-accelerator';
import { buildD3d11Helper } from './gpu-d3d11';

/** Realistic regional batch sizes only. The kernel is O(n^2): 2048 points is about 4 million pair tests per call. */
export const boxCountLimits = { minBatch: 64, maxBatch: 2048 } as const;
const requestTimeoutMs = 5_000;
const readyTimeoutMs = 20_000;
const closeTimeoutMs = 5_000;
/** Longer than the 60 s diagnostic default, still bounded; the helper kills itself when it expires. */
const defaultHelperLifetimeMs = 20 * 60_000;
const dataBytes = 256 * 1024;

export interface BoxCountStats {
  calls: number;
  /** Wall time of whole `boxCounts` calls, including packing, base64, thread hop, pipes, GPU and parsing. */
  wallMs: number;
  /** Time the helper measured around its own resource creation, dispatch and readback (excludes pipes and base64). */
  helperMs: number;
  /** One-off HLSL compile and shader creation inside the helper. */
  compileMs: number;
  requestBytes: number;
  replyBytes: number;
  closed: boolean;
  failure: string;
}

export interface GpuBoxCountBridge extends ProximityAccelerator {
  readonly stats: BoxCountStats;
  /** Raw line request for diagnostics (adversarial payloads). Returns the helper's reply text, or throws. */
  rawRequest(line: string): string;
  dispose(): void;
}

/** Control-block state meaning the helper has exited; the owner may now clean up. */
export const closedState = 3;

/** Blocks until the state is exactly `closedState`. Any other notification (a late reply, a failure) keeps waiting. */
export function waitForClosed(ctrl: Int32Array, timeoutMs: number): boolean {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const state = Atomics.load(ctrl, 0);
    if (state === closedState) return true;
    const left = deadline - performance.now();
    if (left <= 0) return false;
    Atomics.wait(ctrl, 0, state, left);
  }
}

export interface BoxCountHelper { executable: string; directory: string; remove(): void; args?: string[] }

export function startGpuBoxCountBridge(options: { helperLifetimeMs?: number } = {}): GpuBoxCountBridge | { unavailable: string } {
  if (process.platform !== 'win32' || process.arch !== 'x64') return { unavailable: 'not-windows-x64' };
  let built: ReturnType<typeof buildD3d11Helper>;
  try { built = buildD3d11Helper(); } catch { return { unavailable: 'build-failed' }; }
  if (!built) return { unavailable: 'no-compiler' };
  return boxCountBridge(built, options);
}

/** The bridge over an already built helper. Exported so tests can stand in another process. */
export function boxCountBridge(built: BoxCountHelper, options: { helperLifetimeMs?: number } = {}): GpuBoxCountBridge | { unavailable: string } {
  const control = new SharedArrayBuffer(16), ctrl = new Int32Array(control);
  const data = new SharedArrayBuffer(dataBytes), view = new Uint8Array(data);
  const worker = new Worker(new URL('./gpu-boxcount-worker.mjs', import.meta.url), {
    workerData: { executable: built.executable, args: built.args ?? [], directory: built.directory, ctrl: control, data,
      lifetimeMs: options.helperLifetimeMs ?? defaultHelperLifetimeMs, requestTimeoutMs, readyTimeoutMs },
  });
  worker.unref();
  worker.on('error', () => { /* surfaced through the control block timeout */ });

  const stats: BoxCountStats = { calls: 0, wallMs: 0, helperMs: 0, compileMs: 0, requestBytes: 0, replyBytes: 0, closed: false, failure: '' };
  const dispose = () => {
    if (stats.closed) return;
    stats.closed = true;
    process.off('exit', dispose);
    worker.postMessage({ type: 'close' });
    let closed = waitForClosed(ctrl, closeTimeoutMs);
    if (!closed) {
      // Read now, not earlier: the worker zeroes the pid once the helper exits, so a reused pid is never signalled.
      const pid = Atomics.load(ctrl, 1);
      if (pid > 0) { try { process.kill(pid); } catch { /* already gone */ } }
      closed = waitForClosed(ctrl, closeTimeoutMs);
    }
    // The owner alone knows what it created. Never remove a caller-provided directory in the worker.
    if (closed) built.remove();
    void worker.terminate();
  };

  const fail = (reason: string): never => {
    if (!stats.failure) stats.failure = reason;
    dispose();
    throw new Error(`GPU box-count backend failed: ${reason}`);
  };

  const roundTrip = (line: string): string => {
    if (stats.closed) throw new Error('GPU box-count backend is closed.');
    Atomics.store(ctrl, 0, 0);
    worker.postMessage({ type: 'request', line });
    const result = Atomics.wait(ctrl, 0, 0, requestTimeoutMs + 1_000);
    if (result === 'timed-out') return fail('timeout');
    if (Atomics.load(ctrl, 0) !== 1) return fail('helper-error');
    const length = Atomics.load(ctrl, 2);
    stats.replyBytes += length;
    return Buffer.from(view.subarray(0, length)).toString('ascii');
  };

  // Ready only after the worker has confirmed a discrete hardware adapter and this helper's own budget.
  const ready = Atomics.wait(ctrl, 0, 0, readyTimeoutMs + 5_000);
  if (ready === 'timed-out' || Atomics.load(ctrl, 0) !== 1) {
    stats.failure = 'not-ready';
    dispose();
    return { unavailable: 'adapter-not-eligible-or-helper-failed' };
  }

  const bridge: GpuBoxCountBridge = {
    ...boxCountLimits,
    stats,
    rawRequest: roundTrip,
    boxCounts(xs, ys, radius) {
      const n = xs.length;
      if (stats.closed || n < 1 || n > boxCountLimits.maxBatch || ys.length !== n) return null;
      const started = performance.now();
      const payload = Buffer.allocUnsafe(16 + 8 * n);
      payload.writeInt32LE(n, 0);
      payload.writeFloatLE(radius, 4);
      payload.writeFloatLE(BOX_TOLERANCE, 8);
      payload.writeInt32LE(0, 12);
      Buffer.from(xs.buffer, xs.byteOffset, 4 * n).copy(payload, 16);
      Buffer.from(ys.buffer, ys.byteOffset, 4 * n).copy(payload, 16 + 4 * n);
      const line = `boxcount ${payload.toString('base64')}`;
      stats.requestBytes += line.length;
      const text = roundTrip(line);
      let reply: { completed?: boolean; counts?: string; error?: unknown; timings?: { computeMs?: number; compileMs?: number } } | null;
      try { reply = JSON.parse(text); } catch { reply = null; }
      // An unusable reply ends the helper; it is never kept for another request.
      if (!reply || typeof reply !== 'object' || reply.error || reply.completed !== true || typeof reply.counts !== 'string') return fail('bad-reply');
      const bytes = Buffer.from(reply.counts, 'base64');
      if (bytes.length !== 4 * n) return fail('bad-length');
      const counts = new Uint32Array(n);
      Buffer.from(counts.buffer).set(bytes);
      stats.calls++;
      stats.helperMs += reply.timings?.computeMs ?? 0;
      stats.compileMs += reply.timings?.compileMs ?? 0;
      stats.wallMs += performance.now() - started;
      return counts;
    },
    dispose,
  };
  process.once('exit', dispose);
  return bridge;
}
