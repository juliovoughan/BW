import type { SaveSnapshot } from '../persistence';
import { validateSave } from '../persistence';
import { archivedReceiptIds, encodeReceiptArchive, receiptCount } from './receipts';

export interface CompactionStats {
  version: 1; applied: boolean; candidateBytes: number; receipts: number; hotReceipts: number; archivedReceipts: number;
  beforeBytes: number; afterBytes: number; savedBytes: number;
  compactionMs: number; beforeSerializationMs: number; afterSerializationMs: number;
}
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/** Explicit pure v1 -> v2 migration. Nothing is deleted or reinterpreted. */
export function migrateReceiptEncoding(snapshot: SaveSnapshot): SaveSnapshot {
  validateSave(snapshot);
  const save = structuredClone(snapshot), development = save.world.life?.development;
  if (development?.version === 1) {
    development.version = 2;
    development.receiptArchive = { version: 1, count: 0, blocks: [] };
  }
  validateSave(save);
  return save;
}

/** Opt-in consolidation; preserves pending evidence, scheduler, ledger, memories and every exact ID. */
export function compactSave(snapshot: SaveSnapshot): { save: SaveSnapshot; stats: CompactionStats } {
  const beforeStart = performance.now(), before = JSON.stringify(snapshot), beforeSerializationMs = performance.now() - beforeStart;
  const started = performance.now();
  const save = migrateReceiptEncoding(snapshot), development = save.world.life?.development;
  if (development) {
    const pending = new Set(development.pending.map(e => e.id));
    const allIds = [...archivedReceiptIds(development.receiptArchive), ...Object.keys(development.receipts)];
    development.receipts = Object.fromEntries(allIds.filter(id => pending.has(id)).sort().map(id => [id, true]));
    development.receiptArchive = encodeReceiptArchive(allIds.filter(id => !pending.has(id)));
  }
  validateSave(save);
  const compactionMs = performance.now() - started;
  const afterStart = performance.now(), after = JSON.stringify(save), afterSerializationMs = performance.now() - afterStart;
  const beforeBytes = bytes(before), candidateBytes = bytes(after), applied = candidateBytes < beforeBytes;
  const output = applied ? save : structuredClone(snapshot), kept = output.world.life?.development;
  const afterBytes = applied ? candidateBytes : beforeBytes;
  return { save: output, stats: {
    version: 1, applied, candidateBytes, receipts: kept ? receiptCount(kept) : 0,
    hotReceipts: Object.keys(kept?.receipts ?? {}).length, archivedReceipts: kept?.receiptArchive?.count ?? 0,
    beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes, compactionMs, beforeSerializationMs, afterSerializationMs,
  } };
}

/** Lossless canonical expansion for audits, export and compact/uncompacted future-equivalence tests. */
export function expandSaveReceipts(snapshot: SaveSnapshot): SaveSnapshot {
  validateSave(snapshot);
  const save = structuredClone(snapshot), development = save.world.life?.development;
  if (development) {
    const ids = [...archivedReceiptIds(development.receiptArchive), ...Object.keys(development.receipts)].sort();
    development.receipts = Object.fromEntries(ids.map(id => [id, true]));
    development.version = 1; delete development.receiptArchive;
  }
  validateSave(save);
  return save;
}
