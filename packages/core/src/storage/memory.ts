import type { CheckpointStorage } from './types';

/** Test/reference adapter. Persistent bytes are copied to prevent mutation by callers. */
export class MemoryCheckpointStorage implements CheckpointStorage {
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly slots = new Map<string, string>();
  async read(key: string, maxBytes?: number): Promise<Uint8Array | undefined> {
    const value = this.blobs.get(key);
    if (value && maxBytes !== undefined && value.byteLength > maxBytes) throw new Error('Checkpoint blob exceeds read budget');
    return value?.slice();
  }
  async put(key: string, bytes: Uint8Array): Promise<boolean> {
    const old = this.blobs.get(key);
    if (old) {
      if (old.length !== bytes.length || !old.every((byte, index) => byte === bytes[index])) throw new Error('Immutable checkpoint blob differs');
      return false;
    }
    this.blobs.set(key, bytes.slice()); return true;
  }
  async active(slot: string): Promise<string | undefined> { return this.slots.get(slot); }
  async commit(slot: string, expected: string | undefined, next: string): Promise<boolean> {
    if (this.slots.get(slot) !== expected) return false;
    this.slots.set(slot, next); return true;
  }
  get blobCount(): number { return this.blobs.size; }
  get byteLength(): number { let bytes = 0; for (const blob of this.blobs.values()) bytes += blob.byteLength; return bytes; }
}
