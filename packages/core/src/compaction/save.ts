import { jsonByteLength } from '../memory/json-size';
import type { SaveSnapshot } from '../persistence';
import { validateSave } from '../persistence';
import { archivedReceiptIds, encodeReceiptArchive, receiptCount } from './receipts';

export interface CompactionStats {
  version: 1; applied: boolean; candidateBytes: number; receipts: number; hotReceipts: number; archivedReceipts: number;
  beforeBytes: number; afterBytes: number; savedBytes: number;
  compactionMs: number; beforeSerializationMs: number; afterSerializationMs: number;
  measurementMethod: 'json-byte-count'; beforeSizingMs: number; afterSizingMs: number;
}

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
  const beforeStart = performance.now(), beforeBytes = jsonByteLength(snapshot), beforeSerializationMs = performance.now() - beforeStart;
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
  const afterStart = performance.now(), candidateBytes = jsonByteLength(save), afterSerializationMs = performance.now() - afterStart;
  const applied = candidateBytes < beforeBytes;
  if (!applied && save.world.life?.development && snapshot.world.life?.development) save.world.life.development = structuredClone(snapshot.world.life.development);
  const output = save, kept = output.world.life?.development;
  const afterBytes = applied ? candidateBytes : beforeBytes;
  return { save: output, stats: {
    version: 1, applied, candidateBytes, receipts: kept ? receiptCount(kept) : 0,
    hotReceipts: Object.keys(kept?.receipts ?? {}).length, archivedReceipts: kept?.receiptArchive?.count ?? 0,
    beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes, compactionMs, beforeSerializationMs, afterSerializationMs,
    measurementMethod: 'json-byte-count', beforeSizingMs: beforeSerializationMs, afterSizingMs: afterSerializationMs,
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
