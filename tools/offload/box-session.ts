/**
 * Opt-in host side of the helper's box counts: three transfer strategies over one synchronous line backend, and the strict
 * reader of the helper's capabilities. The counts stay advisory: the engine never uses them as a result.
 */
import type {
  AdapterCapabilities, AdapterClass, GpuFailure, GpuOutcome, OffloadOperation, SystemObservation, TransferStrategy,
} from '../../packages/simulation/src/offload/contract';
import { BOX_TOLERANCE } from '../../packages/simulation/src/population/proximity-accelerator';
import { planDelta, rangeHeaderBytes, type PointRange } from './delta';

/** The CPU repeats the whole query whatever the GPU answers, so this can only ever add cost. */
export const boxCountOperation: OffloadOperation = { id: 'proximity.box-count/1', authority: 'advisory' };

/** What GpuBoxCountBridge offers; tests pass a stand-in. */
export interface LineBackend { rawRequest(line: string): string }

type Reply = Record<string, unknown>;
const hasKeys = (reply: Reply, ...keys: string[]) => Object.keys(reply).length === keys.length && keys.every(key => Object.hasOwn(reply, key));
const isRecord = (value: unknown): value is Reply => !!value && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isMs = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
function parse(text: string): unknown { try { return JSON.parse(text); } catch { return undefined; } }

// ---- capabilities ----------------------------------------------------------------------------------------------------

export interface AdapterFacts {
  readonly capabilities: AdapterCapabilities;
  readonly memory: Pick<SystemObservation, 'deviceBudgetBytes' | 'deviceUsageBytes'>;
  /** Why no strategy is offered, or empty. */
  readonly note: string;
}
export interface BackendOffer { readonly strategies: readonly TransferStrategy[]; readonly operations: readonly string[]; readonly processId?: number }

const adapterClasses: readonly string[] = ['discrete', 'integrated', 'software', 'unknown'] satisfies AdapterClass[];

/** Interprets parsed `caps` and `budget` replies. Anything unexpected is unavailable; a null budget is only "not observed". */
export function adapterFacts(caps: unknown, budget: unknown, offer: BackendOffer): AdapterFacts | { unavailable: string } {
  if (caps === null) return { unavailable: 'no-device' };
  if (!isRecord(caps) || !hasKeys(caps, 'api', 'kind', 'adapterId', 'vendorId', 'unifiedMemory', 'doubles', 'maxBufferBytes', 'completion')
    || caps.api !== 'd3d11' || !adapterClasses.includes(caps.kind as string)
    || typeof caps.adapterId !== 'string' || !caps.adapterId || caps.adapterId.length > 128
    || !(caps.vendorId === null || (isCount(caps.vendorId) && caps.vendorId <= 0xffffffff))
    || !(caps.unifiedMemory === null || typeof caps.unifiedMemory === 'boolean')
    || typeof caps.doubles !== 'boolean' || typeof caps.completion !== 'boolean' || !isCount(caps.maxBufferBytes) || !caps.maxBufferBytes) return { unavailable: 'bad-capabilities' };
  const adapterClass = caps.kind as AdapterClass, sharedMemory = caps.unifiedMemory as boolean | null;
  // The helper derives the class from this flag, so a disagreement means the reply cannot be trusted.
  if ((adapterClass === 'discrete' && sharedMemory !== false) || (adapterClass === 'integrated' && sharedMemory !== true)) return { unavailable: 'inconsistent-capabilities' };
  let memory: AdapterFacts['memory'] = { deviceBudgetBytes: null, deviceUsageBytes: null };
  if (budget !== null) {
    if (!isRecord(budget) || !hasKeys(budget, 'adapterId', 'processId', 'segment', 'budgetBytes', 'currentUsageBytes')
      || budget.segment !== 'local' || !isCount(budget.budgetBytes) || !isCount(budget.currentUsageBytes) || !isCount(budget.processId)) return { unavailable: 'bad-budget' };
    if (budget.adapterId !== caps.adapterId || (offer.processId !== undefined && budget.processId !== offer.processId)) return { unavailable: 'foreign-budget' };
    memory = { deviceBudgetBytes: budget.budgetBytes, deviceUsageBytes: budget.currentUsageBytes };
  }
  const usable = adapterClass === 'discrete' && caps.completion;
  return {
    capabilities: { api: caps.api, adapterKey: caps.adapterId, adapterClass, vendorId: caps.vendorId, sharedMemory,
      maxBufferBytes: caps.maxBufferBytes, completion: caps.completion, doubles: caps.doubles,
      strategies: usable ? offer.strategies : [], operations: offer.operations },
    memory,
    note: usable ? '' : adapterClass === 'integrated' ? 'no shared-memory (UMA) path has been validated' : 'only a discrete hardware adapter with completion is supported',
  };
}

export const boxStrategies: readonly TransferStrategy[] = ['pooled-delta', 'pooled-full', 'transient-full'];

export function readBoxAdapter(backend: LineBackend, processId?: number): AdapterFacts | { unavailable: string } {
  let caps: unknown, budget: unknown;
  try { caps = parse(backend.rawRequest('caps')); budget = parse(backend.rawRequest('budget')); }
  catch { return { unavailable: 'backend-error' }; }
  return adapterFacts(caps, budget, { strategies: boxStrategies, operations: [boxCountOperation.id], ...(processId === undefined ? {} : { processId }) });
}

// ---- session ---------------------------------------------------------------------------------------------------------

export class BoxSessionError extends Error {
  constructor(readonly failure: GpuFailure, message: string) { super(`GPU box counts failed: ${message}`); this.name = 'BoxSessionError'; }
}

export interface BoxCountRun {
  readonly counts: Uint32Array;
  /** What actually ran: a delta without a usable base, or not worth it, is a full upload. */
  readonly strategy: TransferStrategy;
  readonly outcome: GpuOutcome;
  /** Input bytes sent, before base64. */
  readonly uploadBytes: number;
  /** The helper no longer held the base and one full upload followed. */
  readonly stale: boolean;
  /** Time inside the helper, and its one-off shader compilation. */
  readonly helperMs: number;
  readonly compileMs: number;
}

export interface BoxCountSession {
  /** `mayResend` is asked before the full upload that follows a stale base; false ends the run as 'declined', with nothing more sent. */
  run(strategy: TransferStrategy, xs: Float32Array, ys: Float32Array, radius: number, mayResend?: () => boolean): BoxCountRun;
  /** Releases the helper's retained buffers. The next run uploads everything. */
  trim(): void;
}

interface Answer { counts: Uint32Array; computeMs: number; compileMs: number; kernelMs: number | null }

/** Shared by all sessions of this process, so a version can never name another session's contents. */
let version = 0;
const nextVersion = () => version = version % 0xffffffff + 1; // uint32, never 0

const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/;
function decodeCounts(value: unknown, n: number): Uint32Array | null {
  if (typeof value !== 'string' || value.length !== Math.ceil(4 * n / 3) * 4 || !base64Pattern.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 4 * n) return null;
  const counts = new Uint32Array(n);
  Buffer.from(counts.buffer).set(bytes);
  // Every point passes its own box test.
  return counts.every(count => count >= 1 && count <= n) ? counts : null;
}

export function boxCountSession(backend: LineBackend, now: () => number = () => performance.now()): BoxCountSession {
  /** Host copy of the input the helper last confirmed. It is what the next diff is made against. */
  let retained: { xs: Float32Array; ys: Float32Array; version: number } | null = null;
  let sentBytes = 0, transportMs = 0;

  const ask = (line: string): Reply => {
    let text: string;
    const at = now();
    try { text = backend.rawRequest(line); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new BoxSessionError(/time(d )?-?out/i.test(message) ? 'timeout' : 'backend-error', message);
    }
    finally { transportMs += now() - at; }
    const reply = parse(text);
    if (!isRecord(reply)) throw new BoxSessionError('invalid-result', 'unreadable reply');
    if (Object.hasOwn(reply, 'error')) throw new BoxSessionError('backend-error', 'error reply');
    return reply;
  };
  const answer = (reply: Reply, n: number, expected: number | null): Answer => {
    const pooled = expected !== null, timings = reply.timings;
    const counts = decodeCounts(reply.counts, n);
    if (!hasKeys(reply, 'completed', 'timings', 'counts', ...(pooled ? ['version'] : [])) || reply.completed !== true || !counts
      || (pooled && reply.version !== expected) || !isRecord(timings) || !hasKeys(timings, 'computeMs', 'compileMs', ...(pooled ? ['kernelMs'] : []))
      || !isMs(timings.computeMs) || !isMs(timings.compileMs) || (pooled && timings.kernelMs !== null && !isMs(timings.kernelMs))) throw new BoxSessionError('invalid-result', 'unexpected reply');
    return { counts, computeMs: timings.computeMs, compileMs: timings.compileMs, kernelMs: pooled ? timings.kernelMs as number | null : null };
  };

  const send = (command: string, header: Buffer, xs: Float32Array, ys: Float32Array, ranges: readonly PointRange[]): Reply => {
    const parts = [header];
    for (const values of [xs, ys]) for (const { start, count } of ranges) parts.push(Buffer.from(values.buffer, values.byteOffset + 4 * start, 4 * count));
    const payload = Buffer.concat(parts);
    sentBytes += payload.length;
    return ask(`${command} ${payload.toString('base64')}`);
  };
  const parameters = (bytes: number, n: number, radius: number) => {
    const header = Buffer.alloc(bytes);
    header.writeInt32LE(n, 0); header.writeFloatLE(radius, 4); header.writeFloatLE(BOX_TOLERANCE, 8);
    return header;
  };
  /** Null when the helper does not hold the base. A null `ranges` uploads everything. */
  const pooled = (xs: Float32Array, ys: Float32Array, radius: number, base: number, ranges: readonly PointRange[] | null): Answer | null => {
    const n = xs.length, next = nextVersion(), header = parameters(32 + rangeHeaderBytes * (ranges?.length ?? 0), n, radius);
    header.writeUInt32LE(ranges ? base : 0, 16); header.writeUInt32LE(next, 20); header.writeInt32LE(ranges?.length ?? 0, 24);
    ranges?.forEach((range, i) => { header.writeInt32LE(range.start, 32 + 8 * i); header.writeInt32LE(range.count, 36 + 8 * i); });
    const reply = send('boxpool', header, xs, ys, ranges ?? [{ start: 0, count: n }]);
    if (ranges && hasKeys(reply, 'stale') && reply.stale === true) return null;
    const result = answer(reply, n, next);
    // Copied only once the helper has confirmed these very contents.
    retained = { xs: xs.slice(), ys: ys.slice(), version: next };
    return result;
  };

  return {
    run(strategy, xs, ys, radius, mayResend) {
      if (!xs.length || xs.length !== ys.length) throw new RangeError('Box counts need two non-empty arrays of equal length');
      const started = now(), n = xs.length, base = retained;
      sentBytes = 0; transportMs = 0;
      let ran = strategy, stale = false, result: Answer | null = null;
      try {
        if (strategy === 'transient-full') result = answer(send('boxcount', parameters(16, n, radius), xs, ys, [{ start: 0, count: n }]), n, null);
        else {
          const ranges = strategy === 'pooled-delta' && base ? planDelta(base, { xs, ys }) : null;
          if (ranges && base) { result = pooled(xs, ys, radius, base.version, ranges); stale = !result; }
          // A second transfer, larger than the one that was allowed.
          if (stale && mayResend && !mayResend()) throw new BoxSessionError('declined', 'no full upload after a stale base');
          if (!result) { ran = 'pooled-full'; result = pooled(xs, ys, radius, 0, null); }
          if (!result) throw new BoxSessionError('invalid-result', 'a full upload was called stale');
        }
      } catch (error) { retained = null; throw error; }
      const totalMs = now() - started, helperMs = result.computeMs + result.compileMs;
      return {
        counts: result.counts, strategy: ran, uploadBytes: sentBytes, stale, helperMs, compileMs: result.compileMs,
        outcome: { totalMs, verifyMs: 0, parts: { prepareMs: Math.max(0, totalMs - transportMs), transportMs: Math.max(0, transportMs - helperMs),
          ...(result.kernelMs === null ? {} : { kernelMs: result.kernelMs }) } },
      };
    },
    trim() {
      retained = null;
      const reply = ask('trim');
      if (!hasKeys(reply, 'trimmed') || reply.trimmed !== true) throw new BoxSessionError('invalid-result', 'unexpected trim reply');
    },
  };
}
