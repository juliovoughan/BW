import { open, readFile, mkdir, rename, unlink, link, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { writeJsonStream, type JsonSink } from '../../packages/core/src/storage/stream';
import type { CheckpointStorage, ContentDigest } from '../../packages/core/src/storage/types';
import { validateSave, type SaveSnapshot } from '../../packages/core/src/persistence';

export const nodeSha256: ContentDigest = async bytes => createHash('sha256').update(bytes).digest('hex');

async function optionalRead(path: string, maxBytes: number): Promise<Uint8Array | undefined> {
  try {
    if ((await stat(path)).size > maxBytes) throw new Error('Checkpoint file exceeds read budget');
    const data = await readFile(path); if (data.byteLength > maxBytes) throw new Error('Checkpoint file grew beyond read budget'); return data;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
async function remove(path: string): Promise<void> { try { await unlink(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
async function writeSynced(path: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(path, 'wx');
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}

/** Filesystem adapter: immutable blobs and a per-slot atomic pointer, not an economic journal. */
export class NodeCheckpointStorage implements CheckpointStorage {
  readonly directory: string;
  constructor(directory: string) { this.directory = resolve(directory); }
  async read(key: string, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array | undefined> { return optionalRead(this.path(key), maxBytes); }
  async put(key: string, bytes: Uint8Array): Promise<boolean> {
    const destination = this.path(key); await mkdir(dirname(destination), { recursive: true });
    const existing = await optionalRead(destination, bytes.byteLength);
    if (existing) { this.same(existing, bytes); return false; }
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeSynced(temporary, bytes);
      // link is atomic and cannot overwrite an existing immutable blob from another writer.
      try { await link(temporary, destination); return true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const stored = await optionalRead(destination, bytes.byteLength);
        if (!stored) throw new Error('Concurrent immutable blob vanished'); this.same(stored, bytes); return false;
      }
    } finally { await remove(temporary); }
  }
  async active(slot: string): Promise<string | undefined> {
    this.slot(slot); const data = await optionalRead(join(this.directory, 'slots', `${slot}.active`), 128);
    if (!data) return undefined;
    const id = new TextDecoder('utf-8', { fatal: true }).decode(data).trim();
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid active checkpoint pointer'); return id;
  }
  async commit(slot: string, expected: string | undefined, next: string): Promise<boolean> {
    this.slot(slot); if (!/^[a-f0-9]{64}$/.test(next)) throw new Error('Invalid next checkpoint ID');
    const directory = join(this.directory, 'slots'); await mkdir(directory, { recursive: true });
    const lockPath = join(directory, `${slot}.lock`), lock = await this.lock(lockPath);
    if (!lock) return false;
    const temporary = join(directory, `${slot}.${randomUUID()}.tmp`);
    try {
      if (await this.active(slot) !== expected) return false;
      // Caller has already stored and verified all content before entering this commit boundary.
      await writeSynced(temporary, new TextEncoder().encode(`${next}\n`));
      await rename(temporary, join(directory, `${slot}.active`)); return true;
    } finally { await remove(temporary); await lock.close(); await remove(lockPath); }
  }
  private async lock(path: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(path, 'wx');
        try { await handle.writeFile(String(process.pid)); return handle; }
        catch (error) { await handle.close(); await remove(path); throw error; }
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Serialise stale-lock recovery too. Otherwise two recoverers could remove a new live lock.
        const recoveryPath = `${path}.recovery`; let recovery;
        try { recovery = await open(recoveryPath, 'wx'); }
        catch (failure) { if ((failure as NodeJS.ErrnoException).code === 'EEXIST') return undefined; throw failure; }
        try {
          await recovery.writeFile(String(process.pid));
          const data = await optionalRead(path, 64); if (!data) continue;
          const pid = Number(new TextDecoder().decode(data));
          if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
          try { process.kill(pid, 0); return undefined; }
          catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'ESRCH') return undefined; await remove(path); }
        } finally { await recovery.close(); await remove(recoveryPath); }
      }
    }
    return undefined;
  }
  private path(key: string): string { if (!/^(blobs|manifests)\/[a-f0-9]{64}$/.test(key)) throw new Error('Invalid checkpoint storage key'); return join(this.directory, key); }
  private slot(slot: string): void { if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slot)) throw new Error('Invalid checkpoint slot'); }
  private same(a: Uint8Array, b: Uint8Array): void { if (a.length !== b.length || !a.every((byte, index) => byte === b[index])) throw new Error('Immutable checkpoint file differs'); }
}

/** Atomic replacement of a legacy JSON save with bounded write buffers and backpressure. */
export async function writeSaveFile(path: string, snapshot: SaveSnapshot, options: { chunkBytes?: number; signal?: AbortSignal } = {}): Promise<{ bytes: number; chunks: number }> {
  validateSave(snapshot); const epoch = { time: snapshot.world.time, revision: snapshot.world.revision };
  const destination = resolve(path); await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`, handle = await open(temporary, 'wx'); let closed = false;
  const sink: JsonSink = {
    async write(chunk) {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Save aborted');
      let offset = 0; while (offset < chunk.byteLength) { const written = await handle.write(chunk.subarray(offset)); if (!written.bytesWritten) throw new Error('Save write made no progress'); offset += written.bytesWritten; }
    },
  };
  try {
    const result = await writeJsonStream(snapshot, sink, options);
    if (snapshot.world.time !== epoch.time || snapshot.world.revision !== epoch.revision) throw new Error('World advanced during streaming save; prior file retained');
    await handle.sync(); await handle.close(); closed = true;
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('Save aborted');
    if (snapshot.world.time !== epoch.time || snapshot.world.revision !== epoch.revision) throw new Error('World advanced during streaming save; prior file retained');
    await rename(temporary, destination); return result;
  } finally { if (!closed) await handle.close(); await remove(temporary); }
}

/** Write a runtime's portable stream atomically; the exporter owns its world pause/budget. */
export async function writePortableFile(path: string, exporter: (sink: JsonSink) => Promise<{ bytes: number; chunks: number }>, options: { signal?: AbortSignal } = {}): Promise<{ bytes: number; chunks: number }> {
  const destination = resolve(path); await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`, handle = await open(temporary, 'wx'); let closed = false;
  try {
    const result = await exporter({ async write(chunk) {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Save aborted');
      let offset = 0;
      while (offset < chunk.byteLength) { const written = await handle.write(chunk.subarray(offset)); if (!written.bytesWritten) throw new Error('Save write made no progress'); offset += written.bytesWritten; }
    } });
    await handle.sync(); await handle.close(); closed = true;
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('Save aborted');
    await rename(temporary, destination); return result;
  } finally { if (!closed) await handle.close(); await remove(temporary); }
}
