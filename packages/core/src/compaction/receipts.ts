import type { DevelopmentState, ReceiptArchive } from '../development-model';

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function requireValue(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
const groupPrefix = (id: string): string => id.slice(0, id.lastIndexOf(':') + 1);
const validId = (id: unknown): id is string => typeof id === 'string' && id.trim().length > 0 && !['__proto__', 'prototype', 'constructor'].includes(id);
function search<T>(values: readonly T[], compare: (entry: T) => number): T | undefined {
  let low = 0, high = values.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1, value = values[middle]!, order = compare(value);
    if (order === 0) return value;
    if (order < 0) low = middle + 1; else high = middle - 1;
  }
  return undefined;
}

/** O(log blocks + log suffixes), with no reconstructed-ID cache or world mutation. */
export function archiveHasReceipt(archive: ReceiptArchive | undefined, id: string): boolean {
  if (!archive) return false;
  const prefix = groupPrefix(id);
  const block = search(archive.blocks, entry => lexical(entry.prefix, prefix));
  if (!block) return false;
  const suffix = id.slice(prefix.length);
  return search(block.suffixes, entry => lexical(entry, suffix)) !== undefined;
}
export function hasEvidenceReceipt(state: DevelopmentState, id: string): boolean {
  return Object.hasOwn(state.receipts, id) || archiveHasReceipt(state.receiptArchive, id);
}
export function receiptCount(state: DevelopmentState): number {
  return Object.keys(state.receipts).length + (state.receiptArchive?.count ?? 0);
}
export function *archivedReceiptIds(archive: ReceiptArchive | undefined): Generator<string> {
  if (archive) for (const block of archive.blocks) for (const suffix of block.suffixes) yield block.prefix + suffix;
}

/** Canonical encoding, sorted deterministically by UTF-16 code units. Input is never modified. */
export function encodeReceiptArchive(ids: Iterable<string>): ReceiptArchive {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    requireValue(validId(id), 'Invalid archived receipt ID');
    const prefix = groupPrefix(id), suffixes = groups.get(prefix) ?? [];
    suffixes.push(id.slice(prefix.length)); groups.set(prefix, suffixes);
  }
  let count = 0;
  const blocks = [...groups].sort(([a], [b]) => lexical(a, b)).map(([prefix, entries]) => {
    const suffixes = [...new Set(entries)].sort(lexical); count += suffixes.length;
    return { prefix, suffixes };
  });
  return { version: 1, count, blocks };
}

/** Full audit is reserved for save/load and explicit compaction, not normal evidence writes. */
export function validateReceiptArchive(state: DevelopmentState): void {
  const archive = state.receiptArchive;
  if (state.version === 1) { requireValue(archive === undefined, 'Receipt archive requires development version 2'); return; }
  requireValue(state.version === 2 && archive?.version === 1, 'Development version 2 requires a supported receipt archive');
  requireValue(Number.isSafeInteger(archive.count) && archive.count >= 0 && Array.isArray(archive.blocks), 'Invalid archived receipt count/blocks');
  let count = 0, previousPrefix: string | undefined;
  for (const block of archive.blocks) {
    requireValue(block && typeof block.prefix === 'string' && Array.isArray(block.suffixes) && block.suffixes.length > 0, 'Invalid archived receipt block');
    requireValue(previousPrefix === undefined || lexical(previousPrefix, block.prefix) < 0, 'Archived receipt prefixes must be strictly sorted');
    previousPrefix = block.prefix;
    let previousSuffix: string | undefined;
    for (const suffix of block.suffixes) {
      requireValue(typeof suffix === 'string' && (previousSuffix === undefined || lexical(previousSuffix, suffix) < 0), 'Archived receipt suffixes must be strictly sorted');
      previousSuffix = suffix;
      const id = block.prefix + suffix;
      requireValue(validId(id) && groupPrefix(id) === block.prefix, 'Archived receipt prefix is not canonical');
      requireValue(!Object.hasOwn(state.receipts, id), 'Receipt duplicated between active and archived data');
      count++;
    }
  }
  requireValue(count === archive.count, 'Archived receipt count mismatch');
}
