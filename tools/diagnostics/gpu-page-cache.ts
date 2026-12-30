/**
 * 17.5 opt-in: a ColdPageBackend that keeps verified cold-history pages in D3D11 buffers owned by the helper process.
 * It is a cache only. ColdHistoryStore checks length and SHA-256 of every page it gets back and re-reads durable storage
 * on any failure. A timeout, error reply or helper exit makes this backend permanently unavailable; it never restarts.
 * An owner that wants to go on after a planned end starts another one (tools/offload/cold-pages.ts).
 */
import { spawn } from 'node:child_process';
import type { ColdPageBackend } from '../../packages/core/src/storage/cold-history';
import { buildD3d11Helper } from './gpu-d3d11';

/** Matches MaxCacheEntryBytes in gpu-d3d11.cs; larger pages are declined and stay on disk only. */
export const maxGpuPageBytes = 8 * 1024 * 1024;
export const maxGpuCacheBytes = 256 * 1024 * 1024;
const requestTimeoutMs = 5_000;
const readyTimeoutMs = 20_000;
/** How long each step of ending the helper may take: end of input, then SIGTERM, then SIGKILL. */
const closeTimeoutMs = 2_000;
/** A closed input can mean that the helper is just exiting by itself, so its own exit code gets this long to arrive. */
const exitGraceMs = 500;
/** The helper kills itself after this, so an abandoned process cannot hold memory indefinitely. */
const helperLifetimeMs = 20 * 60_000;
/** Exit codes gpu-d3d11.cs uses for a planned end under a managed lifetime: idle for too long, or its total time is up. */
const plannedExitCodes: readonly (number | null)[] = [40, 41];

/**
 * Two separate limits for a long run. `idleMs` ends a helper nobody uses, `absoluteMs` one that has simply run long enough.
 * The helper enforces both itself, and also ends when its input closes, which the OS does when the parent dies.
 */
export interface HelperLifetime { readonly absoluteMs: number; readonly idleMs: number }
const maxReplyChars = Math.ceil(maxGpuPageBytes / 3) * 4 + 1024;

export interface GpuCacheUsage {
  entries: number; payloadBytes: number; localUsageBytes: number | null; hostWorkingSetBytes: number; hostPrivateBytes: number;
}

export interface HelperBudget { adapterId: string; processId: number; segment: 'local'; budgetBytes: number; currentUsageBytes: number }

export interface GpuPageCache extends ColdPageBackend {
  /** Why the backend stopped working, or empty. */
  readonly failure: string;
  usage(): Promise<GpuCacheUsage>;
  /** OS budget of the helper's own process, or null if the OS gives none right now. A foreign or malformed answer ends the cache like any bad reply. */
  budget(): Promise<HelperBudget | null>;
  /** Raw `caps` reply, only checked for its fields; tools/offload/box-session.ts interprets it. */
  caps(): Promise<Record<string, unknown>>;
  /** After a failed call: true if the helper had ended because its agreed lifetime was over, false for any other reason. */
  expired(): Promise<boolean>;
  /**
   * Ends the helper, which releases every buffer and the device. Safe to call more than once. Resolves only once the process
   * is gone. Rejects, in bounded time, if that could not be confirmed: then nothing may be started in its place.
   */
  close(): Promise<void>;
}

const keyPattern = /^[0-9a-f]{1,64}$/;
function checkKey(key: string): void {
  // The key is spliced into a line protocol: nothing that could add a field or a line may reach it.
  if (typeof key !== 'string' || !keyPattern.test(key)) throw new TypeError('Invalid GPU page cache key');
}

type Reply = Record<string, unknown>;
const hasKeys = (reply: Reply, ...keys: string[]) => Object.keys(reply).length === keys.length && keys.every(key => Object.hasOwn(reply, key));
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/;
function pageData(value: unknown): boolean {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(maxGpuPageBytes / 3) * 4 || value.length % 4 || !base64Pattern.test(value)) return false;
  return Buffer.byteLength(value, 'base64') <= maxGpuPageBytes;
}
/** The exact reply gpu-d3d11.cs sends for each request. Anything else means the helper cannot be trusted. */
const shapes = {
  put: (r: Reply) => hasKeys(r, 'stored') && typeof r.stored === 'boolean',
  get: (r: Reply) => r.found === false ? hasKeys(r, 'found') : r.found === true && hasKeys(r, 'found', 'data') && pageData(r.data),
  delete: (r: Reply) => hasKeys(r, 'deleted') && r.deleted === true,
  clear: (r: Reply) => hasKeys(r, 'cleared') && r.cleared === true,
  usage: (r: Reply) => hasKeys(r, 'entries', 'payloadBytes', 'localUsageBytes', 'hostWorkingSetBytes', 'hostPrivateBytes')
    && count(r.entries) && count(r.payloadBytes) && (r.localUsageBytes === null || count(r.localUsageBytes))
    && count(r.hostWorkingSetBytes) && count(r.hostPrivateBytes),
  budget: (r: Reply) => hasKeys(r, 'adapterId', 'processId', 'segment', 'budgetBytes', 'currentUsageBytes')
    && typeof r.adapterId === 'string' && count(r.processId) && r.segment === 'local' && count(r.budgetBytes) && count(r.currentUsageBytes),
  caps: (r: Reply) => hasKeys(r, 'api', 'kind', 'adapterId', 'vendorId', 'unifiedMemory', 'doubles', 'maxBufferBytes', 'completion'),
};

/** `onExit` runs once, and only when the process is certainly gone. */
export interface HelperProcess { executable: string; args: string[]; cwd?: string; timeoutMs?: number; closeTimeoutMs?: number; onExit?(): void }

/** Line protocol over a child process. Requests run strictly one at a time, in call order. */
export function pageCacheProcess(options: HelperProcess): GpuPageCache & { readonly pendingReplyChars: number } {
  const child = spawn(options.executable, options.args, { cwd: options.cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let failure = '', closing = false, chunks: string[] = [], length = 0;
  let waiting: { resolve(line: string): void; reject(error: Error): void } | null = null;
  // Void on purpose: a settled queue must not keep the last reply (a whole page) reachable.
  let queue: Promise<void> = Promise.resolve();
  /** Nothing is accepted from the helper any more. */
  const abandon = (reason: string) => {
    failure ||= reason;
    chunks = []; length = 0;
    waiting?.reject(new Error(`GPU page cache failed: ${failure}`));
    waiting = null;
  };
  const kill = (signal: 'SIGTERM' | 'SIGKILL') => { try { child.kill(signal); } catch { /* endsWithin() finds out whether it worked */ } };
  // The helper also ends when its input closes; this covers an ordinary exit of the parent that skipped close().
  const reap = () => kill('SIGKILL');
  process.once('exit', reap);

  let over = false, resolveExited: () => void = () => undefined;
  const exited = new Promise<void>(resolve => { resolveExited = resolve; });
  const done = () => {
    if (over) return; // a failed spawn reports both `error` and `close`
    over = true;
    process.off('exit', reap);
    try { options.onExit?.(); } finally { resolveExited(); }
  };
  const endsWithin = (ms: number): Promise<boolean> => over ? Promise.resolve(true) : new Promise(resolve => {
    const timer = setTimeout(() => resolve(over), ms);
    void exited.then(() => { clearTimeout(timer); resolve(true); });
  });
  const stepMs = options.closeTimeoutMs ?? closeTimeoutMs;
  let ending: Promise<boolean> | null = null;
  /**
   * Ends the process by force, once. False: its end could not be confirmed, so it must be treated as alive.
   * POSIX: SIGTERM can be ignored, SIGKILL cannot, but a process stuck inside the kernel outlives both for a while.
   * Windows: Node ends the process unconditionally for either signal, so the second one is only another attempt. The request
   * can be refused or, with a thread stuck in a driver, take effect much later. So the last deadline is needed on both.
   */
  const terminate = (graceMs = 0): Promise<boolean> => ending ??= (async () => {
    if (graceMs && await endsWithin(graceMs)) return true;
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) { kill(signal); if (await endsWithin(stepMs)) return true; }
    // `close` also waits for the pipes, which something else may have inherited. The exit status alone is certain.
    const gone = child.exitCode !== null || child.signalCode !== null;
    // Neither the pipes nor the process may keep this program alive. If it does end later, onExit still runs.
    child.stdin.destroy(); child.stdout.destroy(); child.unref();
    if (gone) done();
    return gone;
  })();
  const fail = (reason: string) => { abandon(reason); void terminate(); };

  let plannedEnd = false;
  // Also emitted when a kill() is refused, and then the process still exists. Only without an id was there never one.
  child.on('error', error => { abandon(error.message); if (child.pid === undefined) done(); });
  // The code is the helper's own only if it ended by itself: a kill() from here reports a signal instead.
  child.once('exit', code => { plannedEnd = !closing && plannedExitCodes.includes(code); });
  child.once('close', () => { abandon(closing ? 'closed' : plannedEnd ? 'helper lifetime over' : 'helper exited'); done(); });
  child.stdin.on('error', error => { abandon(error.message); void terminate(exitGraceMs); });
  child.stdout.setEncoding('ascii');
  child.stdout.on('data', (chunk: string) => {
    if (failure) return;
    if (!waiting) return fail('unsolicited reply');
    chunks.push(chunk); length += chunk.length;
    if (length > maxReplyChars) return fail('reply too large');
    if (!chunk.includes('\n')) return;
    const line = chunks.join('').trim(); chunks = []; length = 0;
    waiting?.resolve(line); waiting = null;
  });

  const exchange = (line: string, timeoutMs: number) => new Promise<string>((resolve, reject) => {
    if (failure || closing) return reject(new Error(`GPU page cache unavailable: ${failure || 'closed'}`));
    const timer = setTimeout(() => fail('timeout'), timeoutMs);
    waiting = { resolve: reply => { clearTimeout(timer); resolve(reply); }, reject: error => { clearTimeout(timer); reject(error); } };
    child.stdin.write(`${line}\n`);
  });
  // The first request also pays process start and device creation.
  let first = true;
  let closed: Promise<void> | null = null;
  const ask = <T>(shape: keyof typeof shapes, line: () => string): Promise<T> => {
    const result = queue.then(async () => {
      const timeoutMs = options.timeoutMs ?? (first ? readyTimeoutMs : requestTimeoutMs);
      first = false;
      const text = await exchange(line(), timeoutMs);
      let reply: unknown;
      try { reply = JSON.parse(text); } catch { reply = undefined; }
      if (shape === 'budget' && reply === null) return null as T;
      if (!reply || typeof reply !== 'object' || Array.isArray(reply) || !shapes[shape](reply as Reply)) { fail('bad or error reply'); throw new Error('GPU page cache error reply'); }
      return reply as T;
    });
    queue = result.then(() => undefined, () => undefined);
    return result;
  };

  return {
    get failure() { return failure; },
    get pendingReplyChars() { return length; },
    async put(key, bytes) {
      checkKey(key);
      if (bytes.byteLength > maxGpuPageBytes) return false;
      // Encoded before returning control, so the caller's array is not retained.
      const line = `cput ${key} ${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;
      return (await ask<{ stored: boolean }>('put', () => line)).stored;
    },
    async get(key) {
      checkKey(key);
      const reply = await ask<{ found: boolean; data: string }>('get', () => `cget ${key}`);
      return reply.found ? new Uint8Array(Buffer.from(reply.data, 'base64')) : undefined;
    },
    async delete(key) { checkKey(key); await ask('delete', () => `cdel ${key}`); },
    async clear() { await ask('clear', () => 'cclear'); },
    usage: () => ask<GpuCacheUsage>('usage', () => 'cstat'),
    async budget() {
      const reply = await ask<HelperBudget | null>('budget', () => 'budget');
      if (reply && reply.processId !== child.pid) { fail('foreign budget'); throw new Error('GPU page cache reported a foreign budget'); }
      return reply;
    },
    caps: () => ask<Record<string, unknown>>('caps', () => 'caps'),
    async expired() {
      if (!failure) return false;
      // A write can fail before the exit is reported, so the exit code decides. The process is already being ended. An exit
      // that is not reported in time counts as a fault, because only a planned end allows another start.
      await endsWithin(closeTimeoutMs);
      return plannedEnd;
    },
    close: () => closed ??= (async () => {
      await queue;
      closing = true;
      chunks = []; length = 0;
      child.stdin.end(); // end of input: the helper releases its buffers and exits
      if (ending ? await ending : await endsWithin(stepMs) || await terminate()) return;
      throw new Error('GPU page cache helper could not be confirmed to have ended');
    })(),
  };
}

/** Ends a helper that will not be used. Never rejects. */
export const discardHelper = (cache: GpuPageCache, reason: string): Promise<{ unavailable: string }> =>
  cache.close().then(() => ({ unavailable: reason }), () => ({ unavailable: 'helper-not-ended' }));

/**
 * Builds the helper and accepts only a discrete hardware adapter that reports this process's own local budget. Without a
 * `lifetime` the helper ends after 20 minutes whatever it is doing, as in 17.5.
 */
export async function startGpuPageCache(lifetime?: HelperLifetime): Promise<GpuPageCache | { unavailable: string }> {
  let built: ReturnType<typeof buildD3d11Helper>;
  try { built = buildD3d11Helper(); } catch { return { unavailable: 'build-failed' }; }
  if (!built) return { unavailable: 'no-compiler' };
  const { executable, directory, remove } = built;
  const cache = pageCacheProcess({ executable, args: lifetime ? [String(lifetime.absoluteMs), String(lifetime.idleMs)] : [String(helperLifetimeMs)], cwd: directory, onExit: remove });
  try {
    // A one-byte round trip proves eligibility, budget, allocation and readback before anything relies on the cache.
    if (!await cache.put('0', new Uint8Array([175])) || (await cache.get('0'))?.[0] !== 175) throw new Error('probe');
    await cache.delete('0');
  } catch { return discardHelper(cache, 'adapter-not-eligible-or-helper-failed'); }
  return cache;
}
