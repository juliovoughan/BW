import { describe, expect, it } from 'vitest';
import { MemoryCheckpointStorage, type SaveSnapshot, type Transaction, type WorldState } from '@blackwater/core';
import { ColdHistoryStore, applyColdArchivePlan, logicalTransactionCount } from '../packages/core/src/storage/cold-history';
import { nodeSha256 } from '../tools/storage/node';

// Only the fields read by the cold ledger are populated; no simulation rules run here.
const ledger = (count: number, playerEvery: number): WorldState => ({
  time: count > 0 ? Math.floor((count - 1) / 50) : 0, revision: 1, nextId: count + 1, player: { accountId: 'player' }, accounts: { player: {}, a: {}, b: {} },
  transactions: Array.from({ length: count }, (_, i): Transaction => ({
    // Equal timestamps and non-lexicographic IDs: only ledger position defines order.
    id: `tx:${count - i}`, at: Math.floor(i / 50), from: playerEvery && i % playerEvery === 0 ? 'player' : 'a', to: 'b', amountCents: 1, reason: `r${i}`,
  })),
}) as unknown as WorldState;
const snapshotOf = (world: WorldState) => ({ formatVersion: 1, world, rng: {}, scheduler: {} }) as unknown as SaveSnapshot;
const makeStore = (storage = new MemoryCheckpointStorage()) => new ColdHistoryStore(storage, nodeSha256, { pageEntries: 64 });

function countIdReads(world: WorldState): () => number {
  let reads = 0;
  for (const transaction of world.transactions) {
    const id = transaction.id;
    Object.defineProperty(transaction, 'id', { enumerable: true, configurable: true, get: () => { reads++; return id; } });
  }
  return () => reads;
}

describe('long history validation cost and unchanged results', () => {
  it('reads each hot ID a constant number of times, however many entries involve the player', async () => {
    for (const size of [1000, 4000]) {
      const world = ledger(size, 2), reads = countIdReads(world);
      await makeStore().validate(world);
      console.log(`cold-history validate: hot=${size} player=${size / 2} idReads=${reads()}`);
      expect(reads()).toBe(size * 4);
    }
  });

  it('still rejects duplicate hot IDs and invalid player entries with the same errors', async () => {
    const duplicate = ledger(20, 2); duplicate.transactions[18]!.id = duplicate.transactions[2]!.id;
    await expect(makeStore().validate(duplicate)).rejects.toThrow('Duplicate cold/hot transaction ID');
    const invalid = ledger(20, 2); invalid.transactions[18]!.amountCents = 0;
    await expect(makeStore().validate(invalid)).rejects.toThrow('Invalid archived financial transaction');
  });

  it('still rejects a player entry that exists only in a cold page', async () => {
    const world = ledger(20, 0), store = makeStore();
    applyColdArchivePlan(world, await store.prepare(world, { keepRecent: 0 }));
    // The player account now matches entries that were archived as NPC records.
    world.player.accountId = 'a';
    await expect(store.validate(world)).rejects.toThrow('Player challenge transaction was incorrectly moved to cold storage');
  });

  it('reconstructs a large ledger in order across repeated archives, reload and page limits without sharing records', async () => {
    const world = ledger(3000, 7), original = structuredClone(world.transactions), storage = new MemoryCheckpointStorage(), store = makeStore(storage);
    const first = applyColdArchivePlan(world, await store.prepare(world, { keepRecent: 1500 }));
    const second = applyColdArchivePlan(world, await store.prepare(world, { keepRecent: 10 }));
    expect(first.archivedTransactions).toBeGreaterThan(0);
    expect(second.archivedTransactions).toBeGreaterThan(0);
    expect(logicalTransactionCount(world)).toBe(3000);
    const reloaded = JSON.parse(JSON.stringify(world)) as WorldState, fresh = makeStore(storage);
    const full = await fresh.hydrateSnapshot(snapshotOf(reloaded));
    expect(full.world.transactions).toEqual(original);
    const mixed = (await fresh.page(reloaded, { offset: 1490, limit: 1000 })).transactions;
    expect(mixed).toEqual(original.slice(1490, 2490));
    const hotIds = new Set(reloaded.transactions.map(({ id }) => id));
    const present = mixed.filter(({ id }) => hotIds.has(id)).length;
    expect(present).toBeGreaterThan(0);
    expect(present).toBeLessThan(mixed.length);
    expect(await fresh.page(reloaded, { offset: 2999, limit: 1000 })).toEqual({ offset: 2999, total: 3000, transactions: original.slice(2999) });
    expect(await fresh.page(reloaded, { offset: 3000 })).toEqual({ offset: 3000, total: 3000, transactions: [] });
    await expect(fresh.page(reloaded, { limit: 1001 })).rejects.toThrow(RangeError);
    full.world.transactions[0]!.reason = 'mutated copy';
    full.world.transactions.at(-1)!.reason = 'mutated copy';
    expect((await fresh.hydrateSnapshot(snapshotOf(reloaded))).world.transactions).toEqual(original);
  });
});
