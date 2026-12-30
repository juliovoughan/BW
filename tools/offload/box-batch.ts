/**
 * One box-count batch from the host's records to the device and back, with every step timed. A layout refusal, a failed
 * session or a result that does not check out ends in the exact CPU answer for the same batch. The counts stay advisory.
 */
import type { AdapterCapabilities, DecisionReason, GpuFailure, GpuOutcome, OffloadRequest, TransferStrategy } from '../../packages/simulation/src/offload/contract';
import { checkUpperBound, cpuBoxCounts, packPoints, unpackCounts, type LayoutRefusal, type PointBatch } from '../../packages/simulation/src/offload/layout';
import { boxCountOperation, BoxSessionError, type BoxCountRun, type BoxCountSession } from './box-session';

type CpuReason = LayoutRefusal | GpuFailure | DecisionReason;

export type BoxBatchResult =
  | { readonly path: 'gpu'; readonly counts: Uint32Array; readonly outcome: GpuOutcome; readonly run: BoxCountRun }
  /** `lostMs` is what the attempt cost before the CPU did the work, packing and checks included. */
  | { readonly path: 'cpu'; readonly counts: Uint32Array; readonly cpuMs: number; readonly lostMs: number; readonly reason: CpuReason };

export interface BoxBatchOptions {
  /**
   * What forbids this request now, judged on a new observation. Asked after packing, right before anything is sent, and again
   * before the full upload that follows a stale base. In between the session does not give up control.
   */
  forbids(request: OffloadRequest): DecisionReason | null;
  /** The world revision when the result arrives. A synchronous caller can leave it out. */
  revision?(): number;
  now?(): number;
}

export function runBoxBatch(session: BoxCountSession, adapter: AdapterCapabilities, strategy: TransferStrategy, batch: PointBatch, options: BoxBatchOptions): BoxBatchResult {
  const now = options.now ?? (() => performance.now()), startedAt = now();
  const onCpu = (reason: CpuReason): BoxBatchResult => {
    const at = now(), counts = cpuBoxCounts(batch);
    return { path: 'cpu', counts, cpuMs: now() - at, lostMs: at - startedAt, reason };
  };
  const packed = packPoints(batch, adapter);
  if ('refused' in packed) return onCpu(packed.refused);
  const packMs = now() - startedAt, { items, uploadBytes, readbackBytes } = packed.plan;
  // On the device: the inputs, the counts and a staging copy of the counts. No delta is assumed, so this is the upper limit.
  const request: OffloadRequest = { operation: boxCountOperation, work: items * items, uploadBytes, readbackBytes, deviceBytes: uploadBytes + 2 * readbackBytes, dirtyBytes: null };
  const forbidden = options.forbids(request);
  if (forbidden) return onCpu(forbidden);
  const resend: { forbidden: DecisionReason | null } = { forbidden: null };
  let run: BoxCountRun;
  try { run = session.run(strategy, packed.xs, packed.ys, packed.radius, () => (resend.forbidden = options.forbids(request)) === null); }
  catch (error) { return onCpu(resend.forbidden ?? (error instanceof BoxSessionError ? error.failure : 'backend-error')); }
  const unpackAt = now(), counts = unpackCounts(packed, run.counts, options.revision?.() ?? batch.revision);
  if ('refused' in counts) return onCpu(counts.refused);
  const verifyAt = now(), sound = checkUpperBound(batch, counts), endedAt = now();
  if (!sound) return onCpu('invalid-result');
  return { path: 'gpu', counts, run,
    outcome: { totalMs: verifyAt - startedAt, verifyMs: endedAt - verifyAt, parts: { ...run.outcome.parts, packMs, unpackMs: verifyAt - unpackAt } } };
}
