import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ComputationalCacheReadLimitError, assertCacheKey, assertCachePrefix, cacheAbort, type ComputationalCacheFile, type ComputationalCacheStorage } from '../../packages/core/src/computational-cache/types';

/** Cache files always live in a dedicated child directory, even if given a save root. */
export class NodeComputationalCacheStorage implements ComputationalCacheStorage {
  readonly directory: string;
  constructor(root: string) { this.directory = join(resolve(root), 'blackwater-computational-cache-v1'); }
  async read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    assertCacheKey(key); cacheAbort(signal);
    try {
      const path = join(this.directory, key), info = await stat(path);
      if (info.size > maxBytes) throw new ComputationalCacheReadLimitError('Computational cache segment exceeds read budget');
      const bytes = await readFile(path, { signal });
      if (bytes.byteLength > maxBytes) throw new ComputationalCacheReadLimitError('Computational cache segment grew beyond read budget');
      return bytes;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  }
  async write(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    assertCacheKey(key); cacheAbort(signal); const path = join(this.directory, key);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`, file = await open(temporary, 'wx'); let closed = false;
    try {
      await file.writeFile(bytes, { signal }); await file.sync(); await file.close(); closed = true;
      cacheAbort(signal); await rename(temporary, path);
    } finally { if (!closed) await file.close(); await this.removePath(temporary); }
  }
  async remove(key: string, signal?: AbortSignal): Promise<void> { assertCacheKey(key); cacheAbort(signal); await this.removePath(join(this.directory, key)); }
  async *list(prefix: string, signal?: AbortSignal): AsyncIterable<ComputationalCacheFile> {
    assertCachePrefix(prefix);
    for (const namespace of ['turn', 'world']) {
      if (prefix && !prefix.startsWith(`${namespace}/`)) continue;
      let identities;
      try { identities = await readdir(join(this.directory, namespace), { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      for (const identity of identities) {
        cacheAbort(signal);
        if (!identity.isDirectory() || !/^[a-f0-9]{64}$/.test(identity.name)) continue;
        const parent = `${namespace}/${identity.name}/`;
        if (prefix && !parent.startsWith(prefix)) continue;
        const files = await readdir(join(this.directory, parent), { withFileTypes: true });
        for (const file of files) {
          cacheAbort(signal); if (!file.isFile() || !/^[a-f0-9]{2}\.json$/.test(file.name)) continue;
          const key = `${parent}${file.name}`;
          try { const info = await stat(join(this.directory, key)); yield { key, bytes: info.size, modifiedAt: info.mtimeMs }; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
      }
    }
  }
  /** Incomplete atomic writes are never read; old abandoned temporaries can be reclaimed explicitly. */
  async recoverIncompleteWrites(olderThanMs = 60 * 60 * 1000): Promise<number> {
    if (!Number.isFinite(olderThanMs) || olderThanMs < 0) throw Error('Invalid abandoned cache write age');
    let removed = 0;
    for (const namespace of ['turn', 'world']) {
      let identities;
      try { identities = await readdir(join(this.directory, namespace), { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      for (const identity of identities) {
        if (!identity.isDirectory() || !/^[a-f0-9]{64}$/.test(identity.name)) continue;
        const parent = join(this.directory, namespace, identity.name);
        for (const file of await readdir(parent, { withFileTypes: true })) {
          if (!file.isFile() || !/^[a-f0-9]{2}\.json\.[a-f0-9-]{36}\.tmp$/.test(file.name)) continue;
          const path = join(parent, file.name);
          try { if (Date.now() - (await stat(path)).mtimeMs >= olderThanMs) { await this.removePath(path); removed++; } }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
      }
    }
    return removed;
  }
  private async removePath(path: string): Promise<void> {
    try { await unlink(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

/** Helper for cache tooling without coupling the engine to Node crypto. */
export const nodeCacheSha256 = async (bytes: Uint8Array): Promise<string> => createHash('sha256').update(bytes).digest('hex');
