/**
 * Opt-in: lets an OffloadPolicy decide whether cold-history pages are worth keeping in a device cache. Durable storage
 * stays authoritative and ColdHistoryStore verifies SHA-256 on both paths, so only the fetch is compared (verifyMs 0).
 *
 * How the store's calls map to "exactly one of observeCpu / observeGpu / failGpu" per decision:
 *  - Only a page read from disk again is a candidate: a cache cannot save a first read, so that one is neither decided nor
 *    counted as eligible CPU time.
 *  - admit, decision CPU: the disk read that just happened is the measured run. Nothing is evicted and nothing is stored.
 *  - admit, decision GPU: the decision stays open through `put` and the page's first hit, which closes it. A page that leaves
 *    before any hit closes it with disk read + put, because that is what the request really cost.
 *  - get after the first hit: its own decision. On CPU the store reads disk, and `onRead` reports that read. The page stays
 *    where it is ('bypass'); only a renderer that the mode gives way to takes the memory back ('released').
 *  - A decision never outlives its limits. Host memory, device budget and renderer are observed again immediately before
 *    every put and get, whoever decided it and however recently. If they forbid it, the device is not asked for anything,
 *    the page is not dropped, and an open decision stays open until the page can be used again or leaves.
 *  - Every measured disk read has exactly one decide() before it, also when no device exists or one may not be asked. So the
 *    policy's `decisions` count its answers; `cpuCalls` and `gpuCalls` count what ran. The two can differ when a limit
 *    changes after a GPU answer.
 *  - A hit is reported when the store's next lookup shows that it kept the page; `delete` of the same page after `get` means
 *    the bytes failed verification, which ends the backend. A clear in between proves neither, so the hit stays open.
 *
 * Lifetime: a device has an idle and an absolute limit. Reaching one is a planned end: every page counts as gone, reads go
 * to disk, and another device is started only after new eligible CPU work has paid for it. Any other end is a failure and
 * final, and so is a device whose end cannot be confirmed. Two devices never exist at once.
 */
import type { PlacingPageBackend } from '../../packages/core/src/storage/cold-history';
import type { CheckpointStorage } from '../../packages/core/src/storage/types';
import type {
  AdapterCapabilities, DecisionReason, GpuFailure, OffloadDecision, OffloadOperation, OffloadPolicy, OffloadRequest, SystemObservation, TransferStrategy,
} from '../../packages/simulation/src/offload/contract';
import { coldPageLayout, layoutObstacle, planLayout } from '../../packages/simulation/src/offload/layout';
import { discardHelper, startGpuPageCache, type GpuPageCache, type HelperLifetime } from '../diagnostics/gpu-page-cache';
import { adapterFacts } from './box-session';
import { hostAvailableBytes } from './host-memory';

export const coldPageOperation: OffloadOperation = { id: coldPageLayout.operation, authority: 'verified' };
/** A page buffer is kept between calls and written whole. */
export const coldPageStrategies: readonly TransferStrategy[] = ['pooled-full'];

/** Enough for choosing by cost. A put or get never relies on it: it observes again right before the device is asked. */
const observeEveryMs = 250;
/** The policy learns a loss only when a page is read again; until then it cannot limit what is already under way. */
const maxOpenCalibrations = 4;
/** Hashes only, about 100 bytes each. */
const maxSeenPages = 16_384;
/** Starts per session. The policy already demands that each is earned; this only bounds a run nobody foresaw. */
const defaultMaxStarts = 64;
/** Idle matches the 20 minutes an abandoned 17.5 helper could live. Neither figure was measured. */
export const controllerLifetime: HelperLifetime = { absoluteMs: 4 * 3_600_000, idleMs: 20 * 60_000 };

/**
 * Reasons for the CPU that leave a held page alone: cost, and memory that is short or unknown right now. The page is still
 * valid, reading it from disk needs nothing from the device, and the next read may find other conditions. Anything else
 * (a renderer that comes first, or a backend that is no longer usable) frees it.
 */
const keepsPage: ReadonlySet<DecisionReason> = new Set<DecisionReason>(['cpu-faster', 'too-small', 'dwell', 'cooldown', 'cpu-unmeasured',
  'calibrate-cpu', 'calibration-budget', 'dispatch-too-long', 'memory-unknown', 'host-pressure', 'device-budget', 'buffer-too-large']);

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

export interface PageDevice {
  /** False means the device refused the page; nothing is retained. */
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  /** After a failed call: 'planned' if the device had only reached its agreed lifetime, 'failed' if it is gone for another reason, null if it still works. */
  ended?(): Promise<'planned' | 'failed' | null>;
  /** Resolves once the device is gone. Must settle in bounded time, so it rejects if that cannot be confirmed. */
  close(): Promise<void>;
}
export interface ControlledPageOptions {
  readonly policy: OffloadPolicy;
  /** Called only when the policy asks for it, and again only after a planned end. */
  start(): Promise<{ backend: PageDevice; capabilities: AdapterCapabilities } | { unavailable: string }>;
  /** Also called before a device exists: see SystemObservation.deviceMemoryAfterStart. */
  observe(): SystemObservation | Promise<SystemObservation>;
  /** What start() gives its device. The device is then replaced shortly before a limit, not caught by it. */
  readonly lifetime?: HelperLifetime;
  readonly maxStarts?: number;
  now?(): number;
}
export interface ControlledPageBackend extends PlacingPageBackend {
  admit(key: string, bytes: number): Promise<boolean>;
  /** Give this to timedStorage; without it no disk read is measured and nothing ever starts. */
  readonly onRead: StoredRead;
  reading(key: string): void;
  /** Page bytes on the live device. The store's own figure can lag after a planned end, until it asks for those pages. */
  residentBytes(): number;
  /** False once a device could not be confirmed to have ended. Nothing is started after that. */
  deviceGone(): boolean;
  /** Settles every open decision and ends the device. Safe to call more than once, and never rejects: see deviceGone().
   * Call it after the last read has finished; a page still being verified would be counted as good. */
  close(): Promise<void>;
}

/** `open` is the put decision until the first hit. No page bytes are kept here. */
interface HeldPage { readonly bytes: number; readonly readMs: number; readonly putMs: number; hits: number; open: OffloadDecision | null }

export function controlledPageBackend(options: ControlledPageOptions): ControlledPageBackend {
  const { policy, lifetime, maxStarts = defaultMaxStarts } = options, now = options.now ?? (() => performance.now());
  const held = new Map<string, HeldPage>(), seen = new Set<string>();
  let device: PageDevice | null = null, capabilities: AdapterCapabilities | null = null, releasing: Promise<unknown> = Promise.resolve();
  let startable = policy.mode !== 'cpu-only', starts = 0, startedAt = 0, usedAt = 0, gone = true;
  let lastRead: { key: string; bytes: number; ms: number } | null = null;
  /** The disk read the store has announced. Until the next lookup it is the only one measured, and only once. */
  let announced: { key: string; measured: boolean } | null = null;
  let hit: { key: string; decision: OffloadDecision; totalMs: number } | null = null;
  /** Admitted on the GPU, `put` still to come. `at` is when the decision began. */
  let admitted: { key: string; decision: OffloadDecision; readMs: number; at: number } | null = null;
  /** A resident page's request that the GPU has not run: if a disk read of the page follows, that is its run. */
  let awaited: { key: string; request: OffloadRequest } | null = null;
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
  /** Only where a new lookup has begun, or at the very end: until then the store may still be verifying the page. */
  const settleHit = () => {
    if (!hit) return;
    const { decision, totalMs } = hit;
    hit = null;
    policy.observeGpu(decision, { totalMs, verifyMs: 0 });
  };
  /** The store never came back with the page (a clear, or a failed eviction): the disk read was all that ran. */
  const settleAdmitted = () => {
    if (!admitted) return;
    const { decision, readMs } = admitted;
    admitted = null;
    policy.observeCpu(decision.request, readMs);
  };
  const drop = (key: string) => {
    const page = held.get(key), open = page && takeOpen(page);
    held.delete(key);
    if (page && open) policy.observeGpu(open, { totalMs: page.readMs + page.putMs, verifyMs: 0 });
  };
  /** Pages given up in good order. One without a hit was a working but useless put, and is charged as one. */
  const dropAll = () => { for (const key of [...held.keys()]) drop(key); };
  /** True once the device is gone. If that is uncertain it may still hold memory, so there is no other device after it. */
  const endDevice = async (dead: PageDevice): Promise<boolean> => {
    try { await dead.close(); return true; }
    catch { gone = false; startable = false; policy.unavailable('device-not-ended'); return false; }
  };
  /** Ends the device for good. What it still held is lost with it, so no open decision has succeeded. */
  const stop = (decision: OffloadDecision | null, failure: GpuFailure, lostMs: number) => {
    const lost = decision ? [decision] : [];
    for (const page of held.values()) { const open = takeOpen(page); if (open) { lost.push(open); lostMs += page.putMs; } }
    held.clear();
    // The first report ends the session, so it carries the whole loss.
    lost.forEach((each, i) => policy.failGpu(each, failure, i ? 0 : lostMs));
    const dead = device;
    device = null; startable = false;
    if (dead) releasing = endDevice(dead);
  };
  const failureOf = (error: unknown): GpuFailure => /time(d )?-?out/i.test(error instanceof Error ? error.message : String(error)) ? 'timeout' : 'backend-error';

  // ---- lifetime ----
  /** Early by a tenth, at most a minute, so that the helper's own clock does not get there first. */
  const nearly = (sinceMs: number, limitMs: number) => now() - sinceMs >= limitMs - Math.min(60_000, limitMs / 10);
  const lifetimeOver = () => !!device && !!lifetime && (nearly(startedAt, lifetime.absoluteMs) || nearly(usedAt, lifetime.idleMs));
  const ended = async (): Promise<'planned' | 'failed' | null> => { try { return await device?.ended?.() ?? null; } catch { return null; } };
  /** The planned end. It waits for the old device to be gone, so that the next one can never share the machine with it. */
  const retire = async () => {
    const ending = device;
    if (!ending) return;
    dropAll();
    device = null; observedAt = null;
    policy.detach('lifetime-over');
    if (!await endDevice(ending)) return;
    if (starts >= maxStarts) policy.unavailable('start-limit'); else startable = true;
  };
  /** A device call that belongs to no decision. */
  const housekeeping = async (run: (target: PageDevice) => Promise<void>) => {
    if (!device) return;
    try { await run(device); usedAt = now(); }
    catch (error) { if (await ended() !== 'planned') throw error; await retire(); }
  };

  /**
   * Observes the machine, or keeps a recent view unless `always`. True if it looked. The device can be gone afterwards, so a
   * caller checks `device` again.
   */
  const refresh = async (always = false): Promise<boolean> => {
    if (!always && observedAt !== null && now() - observedAt < observeEveryMs) return false;
    let system: SystemObservation;
    try {
      system = await options.observe();
      usedAt = now();
    } catch (error) {
      const end = await ended();
      if (end === 'planned') { await retire(); return true; }
      // With pages that were never used the policy records the failure itself; without any, this is the only report.
      if (end === 'failed' && device) { stop(null, failureOf(error), 0); policy.unavailable('device-ended'); }
      // Unknown memory keeps work on the CPU.
      system = { deviceBudgetBytes: null, deviceUsageBytes: null, hostAvailableBytes: null, rendererActive };
    }
    observedAt = now(); rendererActive = system.rendererActive;
    policy.observe(system);
    return true;
  };
  const begin = async () => {
    startable = false; starts++;
    const at = now();
    let started: Awaited<ReturnType<ControlledPageOptions['start']>>;
    try { started = await options.start(); } catch { started = { unavailable: 'start-failed' }; }
    if ('unavailable' in started) { policy.unavailable(started.unavailable); return; }
    // A backend whose data format does not fit is no backend, however fast it may be.
    const obstacle = layoutObstacle(coldPageLayout, started.capabilities);
    if (obstacle) { await endDevice(started.backend); policy.unavailable(obstacle); return; }
    device = started.backend; capabilities = started.capabilities;
    startedAt = at; usedAt = now();
    observedAt = null; // the last view had no device figures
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
    reading(key) { announced = { key, measured: false }; lastRead = null; },
    onRead(key, bytes, ms) {
      if (announced) {
        // A copy or an archive check that overlaps the lookup, or a second read of the same page.
        if (announced.measured || announced.key !== key) return;
        announced.measured = true;
      }
      if (awaited?.key !== key) { lastRead = { key, bytes, ms }; return; }
      const { request: ran } = awaited;
      awaited = null; lastRead = null; // decided and reported: admit() must not count this read again
      policy.observeCpu(ran, ms);
    },
    admit: (key, size) => serial(async () => {
      settleHit(); settleAdmitted();
      const read = lastRead;
      lastRead = null; awaited = null; announced = null;
      drop(key);
      const readMs = read?.key === key && read.bytes === size ? read.ms : null, again = readAgain(key);
      if (!again || readMs === null) return false;
      if (lifetimeOver()) await retire();
      const at = now(), wanted = request(size, false);
      const looked = (device || startable) && await refresh();
      const decision = policy.decide(wanted);
      if (!device) {
        policy.observeCpu(wanted, readMs);
        // This page is offered again after its next read.
        if (startable && policy.shouldStart()) await begin();
        return false;
      }
      if (openCalibrations >= maxOpenCalibrations || !capabilities || 'refused' in planLayout(coldPageLayout, capabilities, size)) {
        policy.observeCpu(wanted, readMs);
        return false;
      }
      // An admission makes the store evict, so it is not given on an old view.
      if (decision.path === 'gpu' && !looked) await refresh(true);
      if (decision.path === 'cpu' || policy.forbids(wanted)) { policy.observeCpu(wanted, readMs); return false; }
      admitted = { key, decision, readMs, at };
      return true;
    }),
    put: (key, bytes) => serial(async () => {
      settleHit();
      if (!device || admitted?.key !== key) { settleAdmitted(); return 'skipped'; }
      const { decision, readMs, at } = admitted;
      // The store has evicted and waited since the admission.
      await refresh(true);
      const target: PageDevice | null = device;
      if (!target || policy.forbids(decision.request)) { settleAdmitted(); return 'skipped'; }
      admitted = null;
      let stored: boolean;
      try { stored = await target.put(key, bytes); usedAt = now(); }
      catch (error) {
        const lostMs = now() - at;
        if (await ended() !== 'planned') { stop(decision, failureOf(error), lostMs); throw error; }
        policy.failGpu(decision, 'declined', lostMs);
        await retire();
        return 'skipped';
      }
      const putMs = now() - at; // with the decision and the evictions that made room
      if (!stored) { policy.failGpu(decision, 'declined', putMs); return false; }
      if (decision.purpose === 'calibrate') openCalibrations++;
      held.set(key, { bytes: bytes.byteLength, readMs, putMs, hits: 0, open: decision });
      return true;
    }),
    get: key => serial(async () => {
      settleHit(); settleAdmitted();
      awaited = null; announced = null;
      if (lifetimeOver()) await retire();
      const page = held.get(key);
      if (!device || !page) return 'released';
      const at = now(), wanted = request(page.bytes, true);
      const onDisk = async (reason: DecisionReason): Promise<'bypass' | 'released'> => {
        if (keepsPage.has(reason)) return 'bypass';
        drop(key);
        await housekeeping(live => live.delete(key));
        return 'released';
      };
      awaited = { key, request: wanted };
      let looked = false, decided: OffloadDecision | null = null;
      if (!page.open) {
        looked = await refresh();
        decided = policy.decide(wanted);
        if (!held.has(key)) return 'released'; // the device ended
        if (decided.path === 'cpu') return onDisk(decided.reason);
      }
      // An open decision is as old as its put, and any other one may rest on a view that is up to 250 ms old.
      if (!looked) await refresh(true);
      const target: PageDevice | null = device;
      // An open decision stays with the page, or was closed with it. Reading disk instead is a run of its own, so it needs its
      // own decision; under these conditions that can only be the CPU.
      if (!target || !held.has(key)) { decided ??= policy.decide(wanted); return 'released'; }
      const forbidden = policy.forbids(wanted);
      if (forbidden) { decided ??= policy.decide(wanted); return onDisk(forbidden); }
      awaited = null;
      const spentMs = page.open ? page.putMs : 0, decision = takeOpen(page) ?? decided;
      if (!decision) return 'bypass'; // cannot happen: the page was either open or decided above
      let bytes: Uint8Array | undefined;
      try { bytes = await target.get(key); usedAt = now(); }
      catch (error) {
        const lostMs = now() - at + spentMs;
        if (await ended() !== 'planned') { stop(decision, failureOf(error), lostMs); throw error; }
        policy.failGpu(decision, 'declined', lostMs);
        await retire();
        return 'released';
      }
      const getMs = now() - at;
      if (!bytes) {
        // The helper dropped the page because its budget shrank. Its decision is closed, so only the index entry is left.
        policy.failGpu(decision, 'declined', getMs + spentMs);
        held.delete(key);
        return 'released';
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
      settleHit(); // an admitted page stays pending: the store evicts between admit and put
      drop(key);
      // A failure here concerns no decision; a broken device also fails the next put or get, which reports it.
      await housekeeping(live => live.delete(key));
    }),
    clear: () => serial(async () => {
      // Not settleHit(): a clear can arrive while the store is still verifying the page of the latest get.
      settleAdmitted(); dropAll();
      await housekeeping(live => live.clear());
    }),
    residentBytes: () => [...held.values()].reduce((sum, page) => sum + page.bytes, 0),
    deviceGone: () => gone,
    close: () => closing ??= serial(async () => {
      startable = false;
      settleHit(); settleAdmitted(); dropAll();
      const ending = device;
      device = null;
      await releasing;
      if (ending) await endDevice(ending);
    }),
  };
}

/** The real device: the D3D11 page cache, started only if the policy asks. A headless host has no renderer of its own. */
export function gpuPageBackend(policy: OffloadPolicy, lifetime: HelperLifetime = controllerLifetime): ControlledPageBackend & {
  usage(): ReturnType<GpuPageCache['usage']> | undefined;
  /** Highest device usage seen by a budget reading, so a peak within a request can be missed; null if never read. */
  peakDeviceBytes(): number | null;
} {
  let cache: GpuPageCache | undefined, peak: number | null = null;
  const pages = controlledPageBackend({
    policy, lifetime,
    async start() {
      const started = await startGpuPageCache(lifetime);
      if ('unavailable' in started) return started;
      try {
        // budget() has already checked that the figures belong to this very helper process.
        const caps = await started.caps(), budget = await started.budget();
        // Later a missing figure may come back; a helper that starts without one would only wait.
        const facts = budget ? adapterFacts(caps, budget, { strategies: coldPageStrategies, operations: [coldPageOperation.id] }) : { unavailable: 'budget-unreadable' };
        if ('unavailable' in facts) return await discardHelper(started, facts.unavailable);
        cache = started;
        const backend: PageDevice = {
          put: (key, bytes) => started.put(key, bytes), get: key => started.get(key), delete: key => started.delete(key), clear: () => started.clear(),
          ended: async () => !started.failure ? null : await started.expired() ? 'planned' : 'failed',
          close() { if (cache === started) cache = undefined; return started.close(); },
        };
        return { backend, capabilities: facts.capabilities };
      } catch { return discardHelper(started, 'capabilities-failed'); }
    },
    async observe() {
      // Only the helper can read a device budget, so before it exists there is nothing to wait for.
      if (!cache) return { hostAvailableBytes: hostAvailableBytes(), rendererActive: false, deviceBudgetBytes: null, deviceUsageBytes: null, deviceMemoryAfterStart: true };
      const budget = await cache.budget();
      if (budget) peak = Math.max(peak ?? 0, budget.currentUsageBytes);
      // Host memory last: waiting for the helper would already have made it old.
      return { hostAvailableBytes: hostAvailableBytes(), rendererActive: false, deviceBudgetBytes: budget?.budgetBytes ?? null, deviceUsageBytes: budget?.currentUsageBytes ?? null };
    },
  });
  return { ...pages, usage: () => cache && !cache.failure ? cache.usage() : undefined, peakDeviceBytes: () => peak };
}
