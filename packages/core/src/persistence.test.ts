import { describe, expect, it } from 'vitest';
import { createSave, MemorySaveStore, parseSave, serializeSave } from './persistence';
import { IndexedDbSaveStore } from './indexeddb';
import { RandomStreams } from './rng';
import { WorldScheduler } from './scheduler';
import { fixtureWorld } from './test-fixture';
import { assertWorldIntegrity } from './validation';

function saveFixture() {
  const world = fixtureWorld(), rng = new RandomStreams(world.seed), scheduler = new WorldScheduler(world.time);
  rng.next('population'); scheduler.schedule({ id: 'decision:alice', kind: 'decision', dueAt: world.time + 10, payload: { citizenId: 'alice' } });
  return { world, rng, scheduler, save: createSave(world, rng, scheduler) };
}
describe('versioned persistence', () => {
  it('round trips the world, RNG and pending tasks without duplicating identities', () => {
    const { save, rng } = saveFixture(), restored = parseSave(serializeSave(save));
    expect(restored).toEqual(save); expect(Object.keys(restored.world.citizens)).toEqual(['alice', 'bob']);
    expect(RandomStreams.fromSnapshot(restored.rng).next('population')).toBe(rng.next('population'));
    expect(WorldScheduler.fromSnapshot(restored.scheduler).pending.map(t => t.id)).toEqual(['decision:alice']);
    assertWorldIntegrity(restored.world);
  });
  it('detaches snapshots from live mutations', () => {
    const { world, scheduler, save } = saveFixture();
    world.citizens.alice!.memories.push({ id: 'new', at: world.time, kind: 'new', summary: 'Later event', importance: 1 });
    scheduler.cancel('decision:alice');
    expect(save.world.citizens.alice?.memories).toHaveLength(1); expect(save.scheduler.tasks).toHaveLength(1);
  });
  it('rejects corrupt saves, unsupported versions and duplicate pending IDs', () => {
    const { save } = saveFixture();
    expect(() => parseSave('not JSON')).toThrow('JSON');
    expect(() => parseSave(JSON.stringify({ ...save, formatVersion: 8 }))).toThrow('Unsupported');
    const duplicate = structuredClone(save); duplicate.scheduler.tasks.push(structuredClone(duplicate.scheduler.tasks[0]!));
    expect(() => parseSave(JSON.stringify(duplicate))).toThrow('Duplicate');
    const badInventory = structuredClone(save); badInventory.world.citizens.bob!.inventory.push('key');
    expect(() => parseSave(JSON.stringify(badInventory))).toThrow('two inventories');
    const child = structuredClone(save); child.world.citizens.alice!.age = 17;
    expect(() => parseSave(JSON.stringify(child))).toThrow('adult');
    const clocks = structuredClone(save); clocks.world.time++;
    expect(() => parseSave(JSON.stringify(clocks))).toThrow('clocks differ');
    const schedulingOrigin = structuredClone(save); schedulingOrigin.scheduler.tasks[0]!.scheduledAt = save.world.time + 1;
    expect(() => parseSave(JSON.stringify(schedulingOrigin))).toThrow('scheduling origin in future');
    const negative = structuredClone(save); negative.world.accounts['account:player']!.balanceCents = -1;
    expect(() => parseSave(JSON.stringify(negative))).toThrow('Invalid account');
    const misowned = structuredClone(save); misowned.world.citizens.alice!.accountId = 'account:bob';
    expect(() => parseSave(JSON.stringify(misowned))).toThrow('owner mismatch');
  });
  it('isolates save slots and returns independent loaded snapshots', async () => {
    const { save } = saveFixture(), store = new MemorySaveStore();
    await store.save('a', save); const restored = await store.load('a');
    restored!.world.player.name = 'Changed'; expect((await store.load('a'))?.world.player.name).toBe('Player');
    expect(await store.load('missing')).toBeUndefined(); await store.delete('a'); expect(await store.load('a')).toBeUndefined();
  });
  it('reports browser storage unavailable in headless Node rather than crashing at import', async () => {
    if (typeof indexedDB === 'undefined') await expect(new IndexedDbSaveStore().load('test')).rejects.toThrow('unavailable');
  });
});
