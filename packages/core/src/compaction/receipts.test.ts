import { describe, expect, it } from 'vitest';
import type { DevelopmentState } from '../development-model';
import { archivedReceiptIds, archiveHasReceipt, encodeReceiptArchive, hasEvidenceReceipt, receiptCount, validateReceiptArchive } from './receipts';

function empty(): DevelopmentState {
  return { version: 2, actors: {}, reputations: {}, pending: [], receipts: {}, receiptArchive: { version: 1, count: 0, blocks: [] }, nextSequence: 1, processedSequence: 0, stats: { evidenceRecorded: 0, evidenceProcessed: 0, personalityChanges: 0, skillChanges: 0, reputationChanges: 0 } };
}
describe('exact receipt archives', () => {
  it('preserves exact arbitrary IDs and deterministic order without probabilistic matches', () => {
    const ids = ['npc:1:routine:work:600:660:practice', 'npc:1:routine:work:600:660:diligent', 'npc:1:routine:work:600:660:reliable', 'other', 'trailing:', ':leading', 'α:😀', 'prefix', 'prefix-longer'];
    const archive = encodeReceiptArchive(ids);
    const state = { ...empty(), receiptArchive: archive };
    validateReceiptArchive(state);
    expect(encodeReceiptArchive([...ids].reverse())).toEqual(archive);
    expect([...archivedReceiptIds(archive)].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(archiveHasReceipt(archive, id)).toBe(true);
    for (const id of ['', 'npc:1:routine:work:600:660:practic', 'other2', 'α:😃', 'prefix-long', 'trailing']) expect(hasEvidenceReceipt(state, id)).toBe(false);
    state.receipts.new = true;
    expect(receiptCount(state)).toBe(ids.length + 1);
    expect(hasEvidenceReceipt(state, 'new')).toBe(true);
  });

  it('rejects corrupt, overlapping, ambiguous and unsupported archive encodings', () => {
    const archive = encodeReceiptArchive(['a:one', 'a:two', 'b:one']);
    const state = { ...empty(), receiptArchive: archive };
    const corrupt = () => structuredClone(state);
    const count = corrupt(); count.receiptArchive!.count++; expect(() => validateReceiptArchive(count)).toThrow(/count/);
    const duplicate = corrupt(); duplicate.receipts['a:one'] = true; expect(() => validateReceiptArchive(duplicate)).toThrow(/duplicated/);
    const order = corrupt(); order.receiptArchive!.blocks.reverse(); expect(() => validateReceiptArchive(order)).toThrow(/sorted/);
    const suffix = corrupt(); suffix.receiptArchive!.blocks[0]!.suffixes.push('one'); expect(() => validateReceiptArchive(suffix)).toThrow(/sorted/);
    const prefix = corrupt(); prefix.receiptArchive!.blocks[0]!.prefix = 'a'; expect(() => validateReceiptArchive(prefix)).toThrow(/canonical/);
    const unsafe = corrupt(); unsafe.receiptArchive = { version: 1, count: 1, blocks: [{ prefix: '', suffixes: ['constructor'] }] }; expect(() => validateReceiptArchive(unsafe)).toThrow(/canonical/);
    const legacy = corrupt(); legacy.version = 1; expect(() => validateReceiptArchive(legacy)).toThrow(/version 2/);
    const missing = empty(); delete missing.receiptArchive; expect(() => validateReceiptArchive(missing)).toThrow(/requires/);
  });
});

