/**
 * Opt-in: lets an OffloadPolicy decide whether cold-history pages are worth keeping in a device cache. Durable storage
 * stays authoritative and ColdHistoryStore verifies SHA-256 on both paths, so only the fetch is compared (verifyMs 0).
 *
 * How the store's calls map to "exactly one of observeCpu / observeGpu / failGpu" per decision:
 *  - Only a page read from disk again is a candidate: a cache cannot save a first read, so that one is neither decided nor
 *    counted as eligible CPU time.
 *  - put, decision CPU: the disk read that just happened is the measured run.
 *  - put, decision GPU: the decision stays open and also covers the page's first hit, which closes it. A page that leaves
 *    before any hit closes it with disk read + put, because that is what the request really cost.
 *  - get after the first hit: its own decision. On CPU the store reads disk and calls put, which reports that read.
 *  - A hit is reported when the next call shows that the store kept it; `delete` of the same page right after `get` means
 *    the bytes failed verification, which ends the backend.
 */
import { freemem } from 'node:os';
import type { ColdPageBackend } from '../../packages/core/src/storage/cold-history';
import type { CheckpointStorage } from '../../packages/core/src/storage/types';
import type {
  AdapterCapabilities, GpuFailure, OffloadDecision, OffloadOperation, OffloadPolicy, OffloadRequest, SystemObservation, TransferStrategy,
} from '../../packages/simulation/src/offload/contract';
import { startGpuPageCache, type GpuPageCache } from '../diagnostics/gpu-page-cache';
import { adapterFacts } from './box-session';

export const coldPageOperation: OffloadOperation = { id: 'cold-page.read/1', authority: 'verified' };
/** A page buffer is kept between calls and written whole. */
export const coldPageStrategies: readonly TransferStrategy[] = ['pooled-full'];

/** The helper checks its budget on every allocation, so this view may be slightly old. */
const observeEveryMs = 250;
/** The policy learns a loss only when a page is read again; until then it cannot limit what is already under way. */
const maxOpenCalibrations = 4;
/** Hashes only, about 100 bytes each. */
const maxSeenPages = 16_384;

export type StoredRead = (hash: string, bytes: number, ms: number) => void;

/** Reports the wall time of every successful `blobs/` read. A new object: it is not identical to the storage it wraps. */
export function timedStorage(storage: CheckpointStorage, onRead: StoredRead, now: () => number = () => performance.now()): CheckpointStorage {
  return {
    active: slot => storage.active(slot), commit: (...args) => storage.commit(...args), put: (...args) => storage.put(...args),
    async read(key, maxBytes) {
      const at = now(), bytes = await storage.read(key, maxBytes);
      if (bytes && key.startsWith('blobs/')) onRead(key.slice(6), bytes.byteLength, now() - at);
      return bytes;
    },
  };
}

export interface PageDevice extends ColdPageBackend { close(): Promise<void> }
export interface ControlledPageOptions {
  readonly policy: OffloadPolicy;
  /** Called at most once, and only when the policy asks for it. */
  start(): Promise<{ backend: PageDevice; capabilities: AdapterCapabilities } | { unavailable: string }>;
  observe(): SystemObservation | Promise<SystemObservation>;
  now?(): number;
}
export interface ControlledPageBackend extends ColdPageBackend {
  /** Give this to timedStorage; without it no disk read is measured and nothing ever starts. */
  readonly onRead: StoredRead;
  /** Settles every open decision and ends the device. Safe to call more than once. */
  close(): Promise<void>;
}

/** `open` is the put decision until the first hit. No page bytes are kept here. */
interface HeldPage { readonly bytes: number; readonly readMs: number; readonly putMs: number; readonly besideRenderer: boolean; hits: number; open: OffloadDecision | null }

export function controlledPageBackend(options: ControlledPageOptions): ControlledPageBackend {
  const { policy } = options, now = options.now ?? (() => performance.now());
  const held = new Map<string, HeldPage>(), seen = new Set<string>();
  let device: PageDevice | null = null, startable = policy.mode !== 'cpu-only', releasing: Promise<void> = Promise.resolve();
  let lastRead: { key: string; bytes: number; ms: number } | null = null;
  let hit: { key: string; decision: OffloadDecision; totalMs: number } | null = null;
  /** The disk read that follows a refused get; a null request means the decision is already closed. */
  let fallback: { key: string; request: OffloadRequest | null } | null = null;
  let observedAt: number | null = null, rendererActive = false, openCalibrations = 0;
  let closing: Promise<void> | null = null;

  // The store may clear while a put is pending and relies on call order; this also keeps decisions from interleaving.
  let queue: Promise<void> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = queue.then(run);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };

  /** Device memory: a put holds the page and a staging copy, a get only adds the staging copy. */
  const request = (bytes: number, resident: boolean): OffloadRequest => ({ operation: coldPageOperation, work: bytes,
    uploadBytes: resident ? 0 : bytes, readbackBytes: bytes, deviceBytes: resident ? bytes : 2 * bytes, dirtyBytes: resident ? 0 : null });
  const takeOpen = (page: HeldPage): OffloadDecision | null => {
    const { open } = page;
    page.open = null;
    if (open?.purpose === 'calibrate') openCalibrations--;
    return open;
  };
  const settleHit = () => {
    if (!hit) return;
    const { decision, totalMs } = hit;
    hit = null;
    policy.observeGpu(decision, { totalMs, verifyMs: 0 });
  };
  const drop = (key: string) => {
    const page = held.get(key), open = page && takeOpen(page);
    held.delete(key);
    if (page && open) policy.observeGpu(open, { totalMs: page.readMs + page.putMs, verifyMs: 0 });
  };
  /** Ends the device for good: whatever it still held is lost with it. */
  const stop = (decision: OffloadDecision, failure: GpuFailure, lostMs: number) => {
    const open: OffloadDecision[] = [];
    for (const page of held.values()) { const other = takeOpen(page); if (other) { open.push(other); lostMs += page.putMs; } }
    held.clear();
    // The first report ends the session, so it carries the whole loss.
    policy.failGpu(decision, failure, lostMs);
    for (const other of open) policy.failGpu(other, failure, 0);
    const dead = device;
    device = null;
    if (dead) releasing = dead.close().catch(() => undefined);
  };
  const failureOf = (error: unknown): GpuFailure => /time(d )?-?out/i.test(error instanceof Error ? error.message : String(error)) ? 'timeout' : 'backend-error';

  const refresh = async () => {
    if (observedAt !== null && now() - observedAt < observeEveryMs) return;
    let system: SystemObservation;
    // Unknown memory keeps work on the CPU.
    try { system = await options.observe(); } catch { system = { deviceBudgetBytes: null, deviceUsageBytes: null, hostAvailableBytes: null, rendererActive }; }
    observedAt = now(); rendererActive = system.rendererActive;
    policy.observe(system);
  };
  const begin = async () => {
    startable = false;
    const at = now();
    let started: Awaited<ReturnType<ControlledPageOptions['start']>>;
    try { started = await options.start(); } catch { started = { unavailable: 'start-failed' }; }
    if ('unavailable' in started) { policy.unavailable(started.unavailable); return; }
    device = started.backend;
    policy.attach(started.capabilities, now() - at);
  };
  /** True when this page was read from disk before. */
  const readAgain = (key: string): boolean => {
    if (seen.has(key)) return true;
    if (seen.size >= maxSeenPages) seen.delete(seen.keys().next().value!);
    seen.add(key);
    return false;
  };

  return {
    onRead(key, bytes, ms) { settleHit(); lastRead = { key, bytes, ms }; },
    put: (key, bytes) => serial(async () => {
      settleHit();
      const read = lastRead, refused = fallback, size = bytes.byteLength;
      lastRead = null; fallback = null;
      drop(key);
      const readMs = read?.key === key && read.bytes === size ? read.ms : null, again = readAgain(key);
      if (refused?.key === key) {
        if (refused.request && readMs !== null) policy.observeCpu(refused.request, readMs);
        return false;
      }
      if (!again || readMs === null) return false;
      const wanted = request(size, false);
      if (!device || openCalibrations >= maxOpenCalibrations) {
        policy.observeCpu(wanted, readMs);
        // This page is offered again after its next read.
        if (startable && policy.shouldStart()) await begin();
        return false;
      }
      const at = now();
      await refresh();
      const decision = policy.decide(wanted);
      if (decision.path === 'cpu') { policy.observeCpu(wanted, readMs); return false; }
      let stored: boolean;
      try { stored = await device.put(key, bytes); }
      catch (error) { stop(decision, failureOf(error), now() - at); throw error; }
      const putMs = now() - at;
      if (!stored) { policy.failGpu(decision, 'declined', putMs); return false; }
      if (decision.purpose === 'calibrate') openCalibrations++;
      held.set(key, { bytes: size, readMs, putMs, besideRenderer: rendererActive, hits: 0, open: decision });
      return true;
    }),
    get: key => serial(async () => {
      settleHit();
      fallback = null;
      const page = held.get(key);
      if (!device || !page) return undefined;
      const at = now();
      await refresh();
      // The put was decided without a renderer; the page is given up rather than deciding one request twice.
      if (page.open && rendererActive && !page.besideRenderer) return undefined;
      const spentMs = page.open ? page.putMs : 0;
      let decision = takeOpen(page);
      if (!decision) {
        const wanted = request(page.bytes, true);
        decision = policy.decide(wanted);
        if (decision.path === 'cpu') { fallback = { key, request: wanted }; return undefined; }
      }
      let bytes: Uint8Array | undefined;
      try { bytes = await device.get(key); }
      catch (error) { stop(decision, failureOf(error), now() - at + spentMs); throw error; }
      const getMs = now() - at;
      if (!bytes) {
        policy.failGpu(decision, 'declined', getMs + spentMs);
        fallback = { key, request: null };
        return undefined;
      }
      page.hits++;
      hit = { key, decision, totalMs: getMs + page.putMs / page.hits };
      return bytes;
    }),
    delete: key => serial(async () => {
      if (hit?.key === key) {
        const { decision, totalMs } = hit;
        hit = null;
        stop(decision, 'invalid-result', totalMs);
        return;
      }
      settleHit();
      drop(key);
      // A failure here concerns no decision; a broken device also fails the next put or get, which reports it.
      await device?.delete(key);
    }),
    clear: () => serial(async () => {
      settleHit();
      for (const key of [...held.keys()]) drop(key);
      await device?.clear();
    }),
    close: () => closing ??= serial(async () => {
      startable = false;
      settleHit();
      for (const key of [...held.keys()]) drop(key);
      const ending = device;
      device = null;
      await releasing;
      await ending?.close();
    }),
  };
}

/** The real device: the D3D11 page cache, started only if the policy asks. A headless host has no renderer of its own. */
export function gpuPageBackend(policy: OffloadPolicy): ControlledPageBackend & {
  usage(): ReturnType<GpuPageCache['usage']> | undefined;
  /** Highest device usage seen by a budget reading (at most one per 250 ms, so a short peak can be missed); null if never read. */
  peakDeviceBytes(): number | null;
} {
  let cache: GpuPageCache | undefined, peak: number | null = null;
  const pages = controlledPageBackend({
    policy,
    async start() {
      const started = await startGpuPageCache();
      if ('unavailable' in started) return started;
      try {
        // budget() has already checked that the figures belong to this very helper process.
        const facts = adapterFacts(await started.caps(), await started.budget(), { strategies: coldPageStrategies, operations: [coldPageOperation.id] });
        if (!('unavailable' in facts)) { cache = started; return { backend: started, capabilities: facts.capabilities }; }
        await started.close();
        return facts;
      } catch { await started.close(); return { unavailable: 'capabilities-failed' }; }
    },
    async observe() {
      const budget = await cache!.budget();
      peak = Math.max(peak ?? 0, budget.currentUsageBytes);
      return { deviceBudgetBytes: budget.budgetBytes, deviceUsageBytes: budget.currentUsageBytes, hostAvailableBytes: freemem(), rendererActive: false };
    },
  });
  return { ...pages, usage: () => cache && !cache.failure ? cache.usage() : undefined, peakDeviceBytes: () => peak };
}
