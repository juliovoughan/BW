import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, opendir, lstat, mkdir, readFile, rm, statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { memorySample, sourceProvenance } from '../benchmark/phase05-common';
import type { EnduranceManifest } from '../benchmark/phase07-endurance';

const hashPattern = /^[a-f0-9]{64}$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
async function json<T>(path: string): Promise<T | undefined> { try { return JSON.parse(await readFile(path, 'utf8')) as T; } catch (error) { if (missing(error)) return undefined; throw error; } }
interface StoreGroup { regularFiles: number; directories: number; symlinks: number; logicalRegularFileBytes: number; fileAllocatedBytes: number; directoryAllocatedBytes: number; symlinkAllocatedBytes: number }
const group = (): StoreGroup => ({ regularFiles: 0, directories: 0, symlinks: 0, logicalRegularFileBytes: 0, fileAllocatedBytes: 0, directoryAllocatedBytes: 0, symlinkAllocatedBytes: 0 });

/** Metadata only. Does not open any checkpoint payload blob or follow symlinks. */
export async function scanCheckpointFiles08(directory: string, concurrency = 8) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) throw Error('Metadata concurrency must be1..32');
  const started = performance.now(), cpu = process.cpuUsage(), totals = group(), groups: Record<string, StoreGroup> = {};
  const directories = [resolve(directory)], pending = new Set<Promise<void>>(); let vanishedDuringScan = 0;
  const inspect = async (path: string) => {
    let st; try { st = await lstat(path); } catch (error) { if (missing(error)) { vanishedDuringScan++; return; } throw error; }
    const rel = relative(resolve(directory), path), bucket = rel ? rel.split(/[\\/]/)[0]! : '$root', set = groups[bucket] ??= group();
    for (const target of [totals, set]) {
      if (st.isDirectory()) { target.directories++; target.directoryAllocatedBytes += st.blocks * 512; }
      else if (st.isSymbolicLink()) { target.symlinks++; target.symlinkAllocatedBytes += st.blocks * 512; }
      else if (st.isFile()) { target.regularFiles++; target.logicalRegularFileBytes += st.size; target.fileAllocatedBytes += st.blocks * 512; }
    }
    if (st.isDirectory()) directories.push(path);
  };
  // The root is counted once; child directories are enqueued by inspect().
  const root = directories.pop()!; await inspect(root);
  while (directories.length) {
    const path = directories.pop()!;
    let handle; try { handle = await opendir(path); } catch (error) { if (missing(error)) { vanishedDuringScan++; continue; } throw error; }
    for await (const entry of handle) {
      const operation = inspect(join(path, entry.name)); pending.add(operation);
      void operation.finally(() => pending.delete(operation)).catch(() => undefined);
      if (pending.size >= concurrency) await Promise.race(pending);
    }
    // Discover all immediate subdirectories before deciding that the queue ended.
    await Promise.all(pending);
  }
  const used = process.cpuUsage(cpu);
  return { ...totals, allocatedBytes: totals.fileAllocatedBytes + totals.directoryAllocatedBytes + totals.symlinkAllocatedBytes,
    groups, vanishedDuringScan, wallMs: performance.now() - started, cpu: { userMs: used.user / 1000, systemMs: used.system / 1000, totalMs: (used.user + used.system) / 1000 },
    note: 'Non-atomic filesystem metadata scan during normal writes. Includes all visible historical/orphan/in-flight store files. st.blocks*512 counts allocated blocks, not a certified device-level unique physical allocation. Symlink targets are not followed.' };
}

/** Attributes immutable page-reference lengths, without reading payloads or hydrating World. */
export async function checkpointAttribution08(path: string) {
  const raw = await readFile(path), manifest = JSON.parse(raw.toString('utf8')) as { format?: string; version?: number; parent?: unknown; root?: unknown };
  if (manifest.format !== 'blackwater-segmented' || manifest.version !== 1 || !manifest.root) throw Error('Unsupported segmented manifest');
  const manifestSha256 = createHash('sha256').update(raw).digest('hex');
  if (hashPattern.test(path.split(/[\\/]/).at(-1)!) && path.split(/[\\/]/).at(-1) !== manifestSha256) throw Error('Manifest checksum mismatch');
  const owners = new Map<string, { bytes: number; fields: Set<string> }>();
  const byField = new Map<string, { occurrences: number; allReferenceBytes: number; pages: Set<string> }>();
  const visit = (node: unknown, field: string) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child, field); return; }
    const object = node as Record<string, unknown>;
    if (object.kind === 'page') {
      const ref = object.ref as { hash?: string; bytes?: number } | undefined;
      if (!ref || !ref.hash || !hashPattern.test(ref.hash) || !Number.isSafeInteger(ref.bytes) || ref.bytes! < 0) throw Error('Invalid page reference');
      const old = owners.get(ref.hash); if (old && old.bytes !== ref.bytes) throw Error('Conflicting page lengths');
      const owner = old ?? { bytes: ref.bytes!, fields: new Set<string>() }; owner.fields.add(field); owners.set(ref.hash, owner);
      const record = byField.get(field) ?? { occurrences: 0, allReferenceBytes: 0, pages: new Set<string>() };
      record.occurrences++; record.allReferenceBytes += ref.bytes!; record.pages.add(ref.hash); byField.set(field, record); return;
    }
    if (object.kind === 'field' && typeof object.key === 'string') {
      const next = field === '$root' ? object.key : field === 'world' ? `world.${object.key}` : field;
      visit(object.node, next); return;
    }
    for (const [key, child] of Object.entries(object)) if (key !== 'ref') visit(child, field);
  };
  visit(manifest.root, '$root');
  const fields = [...byField.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([field, record]) => ({
    field: field === '$root' || field === 'world' ? `${field}.$mixed` : field,
    topLevelMixed: field === '$root' || field === 'world', referenceOccurrences: record.occurrences, uniquePages: record.pages.size,
    allReferenceBytes: record.allReferenceBytes,
    uniqueReferencedPageBytes: [...record.pages].reduce((sum, hash) => sum + owners.get(hash)!.bytes, 0),
    exclusivelyOwnedUniquePageBytes: [...record.pages].reduce((sum, hash) => sum + (owners.get(hash)!.fields.size === 1 ? owners.get(hash)!.bytes : 0), 0),
  }));
  return { manifestSha256, manifestBytes: raw.byteLength, parent: manifest.parent ?? null, uniquePages: owners.size,
    uniquePageBytes: [...owners.values()].reduce((sum, value) => sum + value.bytes, 0),
    sharedAcrossFieldsUniquePageBytes: [...owners.values()].filter(value => value.fields.size > 1).reduce((sum, value) => sum + value.bytes, 0), fields,
    note: 'Exact immutable page-reference lengths; not exact portable-JSON field sizes. Manifest topology, reconstructed punctuation and mixed top-level pages prevent attributing every byte to a single canonical field. Unique page bytes may be shared across fields; do not sum those field columns as exclusive disk bytes. No payload blobs were opened.' };
}

interface Owner { pid: number; bootId?: string; startTick?: string }
async function identity(pid: number): Promise<Owner> {
  const owner: Owner = { pid };
  try { const [boot, stat] = await Promise.all([readFile('/proc/sys/kernel/random/boot_id', 'utf8'), readFile(`/proc/${pid}/stat`, 'utf8')]); owner.bootId = boot.trim(); owner.startTick = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]; } catch { /* Conservative PID fallback. */ }
  return owner;
}
async function ownerStatus(owner: Owner | undefined) {
  if (!owner) return { status: 'NO_LOCK' as const };
  if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) return { status: 'UNVERIFIABLE' as const, owner };
  try {
    process.kill(owner.pid, 0); const current = await identity(owner.pid);
    const reused = owner.bootId && owner.startTick && current.bootId && current.startTick && (owner.bootId !== current.bootId || owner.startTick !== current.startTick);
    return { status: reused ? 'STALE_REUSED_PID' as const : 'LIVE' as const, owner, current };
  } catch (error) { return { status: (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'STALE_ABSENT_PID' as const : 'UNVERIFIABLE' as const, owner }; }
}
async function monitorLock(path: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx'); await handle.writeFile(JSON.stringify(await identity(process.pid))); await handle.sync();
      return async () => { await handle.close(); await rm(path, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = await json<Owner>(path), status = await ownerStatus(owner);
      if (!status.status.startsWith('STALE')) throw Error('Another live or unverifiable monitor owns this output');
      // A recovery lock prevents recoverers from deleting a newly-created live lock.
      const recovery = await open(`${path}.recovery`, 'wx');
      try { const again = await ownerStatus(await json<Owner>(path)); if (again.status.startsWith('STALE')) await rm(path); }
      finally { await recovery.close(); await rm(`${path}.recovery`, { force: true }); }
    }
  }
  throw Error('Could not acquire monitor output lock');
}
async function existingKeys(path: string) {
  const seen = new Set<string>(), invalidLines: { line: number; bytes: number; sha256: string }[] = [];
  try {
    let line = 0;
    const input = createReadStream(path, { encoding: 'utf8' }), reader = createInterface({ input, crlfDelay: Infinity });
    for await (const text of reader) { line++; if (!text.trim()) continue;
      try { const item = JSON.parse(text) as { kind?: string; commitId?: string }; if (item.kind === 'storage-footprint' && item.commitId) seen.add(item.commitId); }
      catch { invalidLines.push({ line, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }); }
    }
  } catch (error) { if (!missing(error)) throw error; }
  return { seen, invalidLines };
}
export async function monitor08(options: { directory: string; output: string; pollSeconds?: number; once?: boolean; concurrency?: number; signal?: AbortSignal }) {
  const directory = resolve(options.directory), output = await mutableReportOutput(options.output), pollSeconds = options.pollSeconds ?? 5;
  if (!Number.isSafeInteger(pollSeconds) || pollSeconds < 1 || pollSeconds > 30) throw Error('poll-seconds must be1..30');
  await mkdir(dirname(output), { recursive: true }); const unlock = await monitorLock(`${output}.lock`);
  const started = performance.now(), initialCpu = process.cpuUsage(), source = await sourceProvenance(), previous = await existingKeys(output), handle = await open(output, 'a');
  let written = 0, terminal: string | undefined;
  const append = async (value: unknown) => { await handle.writeFile(`${JSON.stringify(value)}\n`); await handle.sync(); };
  try {
    if (previous.invalidLines.length) {
      // Preserve the raw fragment, then ensure the next valid record begins on a new line.
      await handle.writeFile('\n'); await append({ kind: 'monitor-input-warning', at: new Date().toISOString(), invalidLines: previous.invalidLines, note: 'Incomplete/corrupt prior lines remain preserved; only complete records deduplicate samples.' });
    }
    while (!options.signal?.aborted) {
      const manifest = await json<EnduranceManifest>(join(directory, 'progress.json'));
      const lock = await ownerStatus(await json<Owner>(join(directory, 'run.lock')));
      if (manifest?.boundary && !previous.seen.has(manifest.boundary.commitId)) {
        const before = performance.now(), cpu = process.cpuUsage(), checkpointDirectory = join(directory, 'checkpoints');
        const disk = await statfs(directory), scan = await scanCheckpointFiles08(checkpointDirectory, options.concurrency ?? 8);
        const attribution = [10, 30, 60].includes(manifest.completedDays) ? await checkpointAttribution08(join(checkpointDirectory, 'manifests', manifest.boundary.commitId)) : null;
        const after = await json<EnduranceManifest>(join(directory, 'progress.json')), consumed = process.cpuUsage(cpu);
        const row = { kind: 'storage-footprint', version: 'audit08-storage-monitor-v1', at: new Date().toISOString(), runId: manifest.runId, source, engineSource: manifest.source,
          commitId: manifest.boundary.commitId, boundary: manifest.boundary, completedDays: manifest.completedDays, mainStatus: manifest.status,
          checkpointStore: scan, checkpointAttribution: attribution,
          disk: { blockSize: disk.bsize, filesystemBlocks: disk.blocks, freeBytes: disk.bfree * disk.bsize, availableBytes: disk.bavail * disk.bsize },
          lock, progressChangedDuringScan: after?.boundary.commitId !== manifest.boundary.commitId, scanEndBoundary: after?.boundary ?? null,
          process: { pid: process.pid, cpuModel: cpus()[0]?.model, node: process.version, memory: memorySample(), osMemory: { free: freemem(), total: totalmem() },
            samplingCpu: { userMs: consumed.user / 1000, systemMs: consumed.system / 1000, totalMs: (consumed.user + consumed.system) / 1000 }, samplingWallMs: performance.now() - before },
          configuration: { pollSeconds, metadataConcurrency: options.concurrency ?? 8, journal: 'NOT_ACTIVE_IN_MAIN_WORKLOAD', turnCache: 'NOT_ACTIVE_CTS_OFF', worldCache: 'NOT_ACTIVE_CTS_OFF' },
          limitations: ['Collector process CPU/RSS is independent of the engine process and is reported separately. Host I/O contention is possible.', 'Physical store scan is not atomic and can include next-block writes or earlier recovery files; no historical footprint is backfilled.', 'Missing samples before this collector started remain unmeasured. No world is loaded, no payload pages are read, and the runner is never paused.'] };
        await append(row); previous.seen.add(manifest.boundary.commitId); written++;
        console.log(JSON.stringify({ kind: row.kind, completedDays: row.completedDays, commitId: row.commitId, regularFiles: scan.regularFiles, allocatedBytes: scan.allocatedBytes, scanCpuMs: row.process.samplingCpu.totalMs, scanWallMs: row.process.samplingWallMs, availableDiskBytes: row.disk.availableBytes }));
      }
      if (manifest?.status === 'PASSED' && manifest.boundary.time === manifest.targetTime && lock.status !== 'LIVE') { terminal = 'PASSED'; break; }
      if (manifest && lock.status !== 'LIVE' && lock.status !== 'UNVERIFIABLE') {
        const end = await json<{ status?: string; failure?: unknown }>(join(directory, 'attempts', manifest.lastAttemptId, 'ended.json'));
        if (end?.status && ['FAILED_INTEGRITY', 'FAILED_RUNTIME', 'FAILED_OOM', 'TIMED_OUT', 'EXTERNALLY_INTERRUPTED'].includes(end.status)) { terminal = end.status; break; }
      }
      if (options.once) { terminal = 'SINGLE_OBSERVATION'; break; }
      await new Promise<void>(done => { const timer = setTimeout(finish, pollSeconds * 1000); const abort = () => finish(); function finish() { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); done(); } options.signal?.addEventListener('abort', abort, { once: true }); });
    }
    const used = process.cpuUsage(initialCpu), result = { kind: 'monitor-ended', at: new Date().toISOString(), terminal: terminal ?? 'MONITOR_CANCELLED', samplesWritten: written, elapsedMs: performance.now() - started,
      cpu: { userMs: used.user / 1000, systemMs: used.system / 1000, totalMs: (used.user + used.system) / 1000 }, memory: memorySample(), processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
      note: 'Monitor termination is not a new engine outcome; inspect progress and attempt/controller evidence. No interrupted engine cause is inferred from an absent PID.' };
    await append(result); console.log(JSON.stringify(result)); return result;
  } finally { await handle.close(); await unlock(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = argumentsMap(), directory = args.get('directory'); if (!directory) throw Error('Use --directory RUN --output JSONL [--poll-seconds5] [--once true]');
  const controller = new AbortController(); const stop = () => controller.abort(); process.once('SIGTERM', stop); process.once('SIGINT', stop);
  try { await monitor08({ directory, output: args.get('output') ?? 'artifacts/phases/phase-08/storage-footprint.jsonl', pollSeconds: integerArgument(args, 'poll-seconds', 5), concurrency: integerArgument(args, 'concurrency', 8), once: args.get('once') === 'true', signal: controller.signal }); }
  finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
}
