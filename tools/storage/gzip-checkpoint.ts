import { gzipSync, gunzipSync } from 'node:zlib';
import { CheckpointCorruption } from '@blackwater/core';
import { NodeCheckpointStorage } from './node';

/** Lossless, local encoding for a fresh analysis directory. Keys and digests
 * still refer to the uncompressed canonical bytes. Slot pointers stay plain. */
export class GzipCheckpointStorage extends NodeCheckpointStorage {
  override async read(key: string, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array | undefined> {
    const compressed = await super.read(key, maxBytes + Math.ceil(maxBytes / 100) + 64);
    if (!compressed) return undefined;
    try { return gunzipSync(compressed, { maxOutputLength: Math.max(maxBytes, 1) }); }
    catch { throw new CheckpointCorruption(`Compressed checkpoint page ${key} is invalid`); }
  }

  override async put(key: string, bytes: Uint8Array): Promise<boolean> {
    return super.put(key, gzipSync(bytes, { level: 1 }));
  }
}
