export interface SegmentReference { hash: string; bytes: number }
export type SegmentTree =
  | { kind: 'leaf'; ref: SegmentReference }
  | { kind: 'record'; parts: ({ kind: 'page'; ref: SegmentReference } | { kind: 'field'; key: string; node: SegmentTree })[] }
  | { kind: 'array'; parts: ({ kind: 'page'; ref: SegmentReference } | { kind: 'item'; node: SegmentTree })[] }
  | { kind: 'string'; parts: SegmentReference[] };
export interface CheckpointManifest {
  format: 'blackwater-segmented'; version: 1; parent: string | null;
  epoch: { time: number; revision: number }; root: SegmentTree;
  segmentEntries: number; maxSegmentBytes: number;
}
/** put is immutable; commit is an atomic compare-and-swap of one slot pointer. */
export interface CheckpointStorage {
  read(key: string, maxBytes?: number): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  active(slot: string): Promise<string | undefined>;
  commit(slot: string, expected: string | undefined, next: string): Promise<boolean>;
}
export type ContentDigest = (bytes: Uint8Array) => Promise<string>;
export interface CheckpointOptions {
  segmentEntries?: number; maxSegmentBytes?: number; maxManifestBytes?: number;
  cacheBytes?: number;
}
export interface CheckpointWriteOptions {
  /** null requires an empty slot; omitting the field reads the current pointer. */
  expectedCommit?: string | null;
  signal?: AbortSignal;
}
export interface CheckpointWriteResult {
  commitId: string; previousCommit: string | null; writtenSegments: number;
  reusedSegments: number; segmentBytes: number; manifestBytes: number;
}
export class CheckpointConflict extends Error { constructor(message = 'Checkpoint slot changed before commit') { super(message); this.name = 'CheckpointConflict'; } }
export class CheckpointCorruption extends Error { constructor(message: string) { super(message); this.name = 'CheckpointCorruption'; } }

export async function webSha256(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}
