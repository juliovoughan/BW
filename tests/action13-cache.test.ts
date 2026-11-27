import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ComputationalCacheSystem, MemoryComputationalCacheStorage, serializeSave, type ActionRequest } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { ActionPlanCache } from '../packages/simulation/src/actions/derived-cache';
import { planScheduledActions, scheduledActionInputs, scheduledActionKey } from '../packages/simulation/src/actions/derived-plan';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../tools/storage/cache-node';

const actorId = 'npc-00001';
const inputs = '["work-shifts-v1","shop",480,540,3]';
const epoch = 480;
const identity = { worldId: 'phase13-test-city', branchId: 'main', schemaVersion: 1, rulesVersion: 'action-plan-v1', configurationHash: 'test' };
const directories: string[] = [];

function request(id = actorId): ActionRequest {
  return { actorId: id, type: 'work', source: 'routine', priorityTier: 4, utilityScore: 100, earliestStart: 480,
    deadline: 1019, targetId: 'shop', interruptPolicy: 'none' };
}

async function directory() {
  const created = await mkdtemp(join(tmpdir(), 'blackwater-action13-cache-'));
  directories.push(created);
  return created;
}

afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('Phase 13 disposable action plans', () => {
  it('keeps a detached, stable plan and rejects a stale input for one actor only', () => {
    const cache = new ActionPlanCache();
    const action = { ...request(), destination: { x: 10, y: 20, regionId: 'coast' }, dependsOn: ['other'] };
    expect(cache.write(actorId, inputs, [action])).toBe(true);
    expect(cache.write('second', inputs, [request('second')])).toBe(true);
    action.destination.x = 50;
    action.dependsOn.push('changed');
    const cached = cache.read(actorId, inputs)!;
    expect(cached[0]).toMatchObject({ destination: { x: 10 }, dependsOn: ['other'] });
    expect(Object.isFrozen(cached)).toBe(true);
    expect(Object.isFrozen(cached[0]!.destination)).toBe(true);
    expect(Object.isFrozen(cached[0]!.dependsOn)).toBe(true);
    expect(cache.read(actorId, 'revised-shift')).toBeUndefined();
    expect(cache.read('second', inputs)).toEqual([request('second')]);
    expect(cache.metrics()).toMatchObject({ hits: 2, misses: 1, writes: 2, entries: 1, invalidations: 1 });
  });

  it('evicts by LRU under entry and byte limits and admits an empty plan', () => {
    const cache = new ActionPlanCache({ maxEntries: 2, maxBytes: 500 });
    expect(cache.write('first', inputs, [request('first')])).toBe(true);
    expect(cache.write('second', inputs, [])).toBe(true);
    expect(cache.read('second', inputs)).toEqual([]);
    expect(cache.read('first', inputs)).toEqual([request('first')]);
    expect(cache.write('third', inputs, [request('third')])).toBe(true);
    expect(cache.read('second', inputs)).toBeUndefined();
    expect(cache.read('first', inputs)).toBeDefined();
    expect(cache.metrics()).toMatchObject({ entries: 2, evictions: 1 });
    expect(cache.cacheBytes).toBeLessThanOrEqual(500);
    expect(cache.write('large', 'a'.repeat(505), [])).toBe(false);
    expect(cache.read('third', inputs)).toBeDefined();
    cache.clearCache();
    expect(cache.metrics()).toMatchObject({ entries: 0, residentBytes: 0, resets: 1, rejectedWrites: 1 });
    expect(new ActionPlanCache({ maxBytes: 0 }).write(actorId, inputs, [request()])).toBe(false);
  });

  it('reopens the Node Turn Cache, preserves request serialization order and tolerates segment corruption', async () => {
    const path = await directory(), savePath = join(path, 'canonical.json');
    await writeFile(savePath, '{"world":"still present"}');
    const storage = new NodeComputationalCacheStorage(path);
    const reopen = () => new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256);
    const writer = new ActionPlanCache({ turnCache: reopen() });
    const draft = [request()];
    expect(writer.write(actorId, inputs, draft)).toBe(true);
    expect(await writer.persist(actorId, inputs, epoch)).toBe(true);
    expect(await writer.flush()).toBe(true);

    const reader = new ActionPlanCache({ turnCache: reopen() });
    expect(await reader.hydrate(actorId, inputs, epoch + 1)).toBe(false);
    expect(await reader.hydrate(actorId, inputs, epoch)).toBe(true);
    expect(JSON.stringify(reader.read(actorId, inputs))).toBe(JSON.stringify(draft));
    expect(reader.metrics()).toMatchObject({ hydratedEntries: 1, storage: { diskHits: 1 } });

    let segment;
    for await (const file of storage.list('turn/')) { segment = file; break; }
    if (!segment) throw new Error('Missing persisted action plan segment');
    await writeFile(join(storage.directory, segment.key), '{partially written');
    const corrupted = new ActionPlanCache({ turnCache: reopen() });
    expect(await corrupted.hydrate(actorId, inputs, epoch)).toBe(false);
    expect(corrupted.read(actorId, inputs)).toBeUndefined();
    expect(corrupted.metrics()).toMatchObject({ storage: { corruptSegments: 1 } });
    expect(corrupted.write(actorId, inputs, draft)).toBe(true);
    expect(corrupted.read(actorId, inputs)).toEqual(draft);
    expect(await corrupted.reset()).toBe(true);
    expect(await readFile(savePath, 'utf8')).toBe('{"world":"still present"}');
    expect(corrupted.metrics().storage?.diskBytes.turn).toBe(0);
  });

  it('rejects a malformed stored array and cannot republish a plan after clearing RAM', async () => {
    const storage = new MemoryComputationalCacheStorage();
    const backend = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256);
    const cache = new ActionPlanCache({ turnCache: backend });
    vi.spyOn(backend, 'get').mockResolvedValueOnce({ version: 1, key: inputs, requestsJson: '[{"actorId":"npc-00001"}]' });
    expect(await cache.hydrate(actorId, inputs, epoch)).toBe(false);
    expect(cache.metrics().malformedEntries).toBe(1);

    expect(cache.write(actorId, inputs, [request()])).toBe(true);
    expect(await cache.persist(actorId, inputs, epoch)).toBe(true);
    expect(await cache.flush()).toBe(true);
    cache.clearCache();
    const loading = cache.hydrate(actorId, inputs, epoch);
    cache.clearCache();
    expect(await loading).toBe(false);
    expect(cache.cacheBytes).toBe(0);
    expect(cache.metrics().hydrationMisses).toBe(2);
  });

  it('resumes the same world with a reopened cache, a deleted cache and a reset during simulation', async () => {
    const path = await directory();
    const newCache = (maxBytes?: number) => new ActionPlanCache({ maxBytes, turnCache:
      new ComputationalCacheSystem(new NodeComputationalCacheStorage(path), identity, {}, nodeCacheSha256) });
    const cache = newCache();
    const live = Simulation.create({ workload: 'phase13', population: 12, seed: 'phase13-plan-cache-equivalence' });
    const simulations = [live];
    try {
      live.advance(30, { interruptible: false });
      const save = live.snapshot(), original = serializeSave(save);
      const coordinates: { id: string; key: string; epoch: number }[] = [];
      for (const citizen of Object.values(live.world.citizens)) {
        const inputs = scheduledActionInputs(live.world, citizen, 3);
        if (!inputs) continue;
        const key = scheduledActionKey(inputs), epoch = Math.max(0, inputs.firstShiftAt);
        expect(cache.write(citizen.id, key, planScheduledActions(inputs))).toBe(true);
        expect(await cache.persist(citizen.id, key, epoch)).toBe(true);
        coordinates.push({ id: citizen.id, key, epoch });
      }
      expect(coordinates.length).toBeGreaterThan(0);
      expect(await cache.flush()).toBe(true);

      const warmCache = newCache(), warm = Simulation.fromSave(save, { actionPlanCache: warmCache });
      simulations.push(warm);
      for (const { id, key, epoch } of coordinates) expect(await warmCache.hydrate(id, key, epoch)).toBe(true);
      expect(warmCache.metrics().storage?.diskHits).toBe(coordinates.length);
      expect(serializeSave(warm.snapshot())).toBe(original);

      const coldCache = newCache(0);
      expect(await coldCache.reset()).toBe(true);
      const cold = Simulation.fromSave(save, { actionPlanCache: coldCache });
      simulations.push(cold);
      for (const { id, key, epoch } of coordinates) expect(await coldCache.hydrate(id, key, epoch)).toBe(false);
      for (const sim of simulations) sim.advance(120, { interruptible: false });
      expect(warmCache.metrics().hits).toBeGreaterThan(0);
      expect(coldCache.metrics().misses).toBeGreaterThan(0);
      const beforeReset = serializeSave(warm.snapshot());
      expect(beforeReset).toBe(serializeSave(cold.snapshot()));
      expect(beforeReset).toBe(serializeSave(live.snapshot()));

      expect(await warmCache.reset()).toBe(true);
      expect(serializeSave(warm.snapshot())).toBe(beforeReset);
      for (const sim of simulations) sim.advance(1440, { interruptible: false });
      const expected = serializeSave(live.snapshot());
      expect(serializeSave(warm.snapshot())).toBe(expected);
      expect(serializeSave(cold.snapshot())).toBe(expected);
      expect(warm.rng.snapshot()).toEqual(cold.rng.snapshot());
      expect(warm.bus.errors).toEqual([]);
      expect(cold.bus.errors).toEqual([]);
    } finally {
      for (const sim of simulations) sim.dispose();
    }
  });
});
