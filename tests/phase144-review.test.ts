import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ComputationalCacheSystem, findMobilityRoute, MemoryComputationalCacheStorage, PersonRouteMemo, serializeSave, type ActionIntent } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, ActionSequencePlanner, Simulation } from '@blackwater/simulation';
import { interactionTarget } from '../packages/simulation/src/actions/interaction';
import { NodeComputationalCacheStorage } from '../tools/storage/cache-node';
import { expect, it } from 'vitest';

const identity = { worldId: 'phase144-review', branchId: 'candidate', schemaVersion: 1, rulesVersion: 'phase144', configurationHash: 'phase13' };
const policy = { behavioralDepth: 3, computationalDepth: 3, cacheMode: 'enabled' } as const;
const input = { operationId: 'review', sourceVersion: 'v1', logicalAt: 420, dependencies: [] };

it('counts and reclaims a BCCS shared by actions and CTS once', async () => {
  const cache = new ComputationalCacheSystem(new MemoryComputationalCacheStorage(), identity);
  const sim = Simulation.create({ workload: 'phase13', population: 10, actionSequence: policy,
    causal: { cache }, actionPlanCache: new ActionPlanCache({ turnCache: cache }) });
  try {
    const before = sim.memory.inspect().cacheBytes;
    expect(await cache.put('turn', input, { input: 'shared' })).toBe(true);
    await cache.flush();
    expect(cache.cacheBytes).toBeGreaterThan(0);
    expect(sim.memory.inspect().cacheBytes - before).toBe(cache.cacheBytes);
    await sim.memory.run({ id: 'phase144-reclaim', estimatedBytes: sim.memory.inspect().maxBytes }, () => {
      expect(cache.cacheBytes).toBe(0);
    });
  } finally { sim.dispose(); await cache.close(); }
});

it('rejects a persisted approach with a field the live approach never generates', async () => {
  const backend = new ComputationalCacheSystem(new MemoryComputationalCacheStorage(), identity);
  const source = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 30, actionSequence: policy });
  let restored: Simulation | undefined;
  try {
    source.advance(60, { interruptible: false });
    const snapshot = source.snapshot(), boundary = 'approach-optional-field';
    const memo = source.actionSequence!.residentActors().map(id => source.actionSequence!.exportMemo(id)!)
      .find(record => record.steps.some(step => step.id.endsWith(':approach')));
    expect(memo).toBeDefined();
    const approach = memo!.steps.find(step => step.id.endsWith(':approach'))!;
    approach.request.expectedDuration = 900;
    const version = `action-sequence-v1/3/3/${boundary}`;
    const address = { operationId: `action-sequence:v1:${memo!.actorId}`, sourceVersion: version, logicalAt: source.world.time,
      dependencies: [{ kind: 'derived' as const, scope: 'action-sequence', id: memo!.actorId, version }] };
    const encoded = { version: 1, memoJson: JSON.stringify(memo) };
    expect(await backend.put('turn', address, encoded)).toBe(true);
    await backend.flush();
    backend.clearCache();
    expect(await backend.get('turn', address)).toEqual(encoded);
    expect(backend.getCacheStats().diskHits).toBe(1);
    backend.clearCache();
    restored = Simulation.fromSave(snapshot, { actionSequence: policy });
    const result = await new ActionCacheStore(backend).hydrate(restored, boundary);
    expect(result.sequences).toBe(0);
    expect(restored.actionSequence!.metrics().rejectedImports).toBe(1);
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(snapshot));
    source.advance(90, { interruptible: false });
    restored.advance(90, { interruptible: false });
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(source.snapshot()));
  } finally { source.dispose(); restored?.dispose(); await backend.close(); }
});

it('reports storage errors absorbed by the BCCS when flushing and resetting action plans', async () => {
  class FailingStorage extends MemoryComputationalCacheStorage {
    failure: 'write' | 'remove' | undefined;
    override async write(...args: Parameters<MemoryComputationalCacheStorage['write']>) {
      if (this.failure === 'write') throw Error('Cache write unavailable');
      return super.write(...args);
    }
    override async remove(...args: Parameters<MemoryComputationalCacheStorage['remove']>) {
      if (this.failure === 'remove') throw Error('Cache removal unavailable');
      return super.remove(...args);
    }
  }
  const adapter = new FailingStorage();
  const cache = new ComputationalCacheSystem(adapter, identity);
  const plans = new ActionPlanCache({ turnCache: cache });
  try {
    await cache.put('turn', input, { input: 'original' });
    expect(await plans.flush()).toBe(true);
    adapter.failure = 'write';
    await cache.put('turn', input, { input: 'replacement' });
    expect(await plans.flush()).toBe(false);
    expect(plans.metrics().storageErrors).toBe(1);
    adapter.failure = 'remove';
    expect(await plans.reset()).toBe(false);
    expect(plans.metrics().storageErrors).toBe(2);
    expect(await cache.get('turn', input)).toEqual({ input: 'original' });
    adapter.failure = undefined;
    expect(await plans.reset()).toBe(true);
    expect(await cache.get('turn', input)).toBeUndefined();
  } finally { await cache.close(); }
});

it('keeps the byte cap when a live approach expands an imported memo', () => {
  const sim = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 30, actionSequence: policy });
  try {
    sim.advance(60, { interruptible: false });
    const memo = sim.actionSequence!.residentActors().map(id => sim.actionSequence!.exportMemo(id)!)
      .find(record => record.steps.some(step => record.steps.some(child => child.id === `${step.id}:approach`)))!;
    const root = memo.steps.find(step => memo.steps.some(child => child.id === `${step.id}:approach`))!;
    const measuring = new ActionSequencePlanner(policy);
    expect(measuring.importMemo(memo)).toBe(true);
    const limit = measuring.cacheBytes;
    const cache = new ActionSequencePlanner(policy, { maxCacheBytes: limit });
    expect(cache.importMemo(memo)).toBe(true);
    const citizen = sim.world.citizens[memo.actorId]!;
    const actor = { ...citizen, position: { ...citizen.position, x: 100.12345678912345, y: 200.12345678912345 } };
    const intent: ActionIntent = { ...root.request, id: 'phase144-live-approach', state: 'planned', attempts: 0,
      interruptPolicy: root.request.interruptPolicy ?? 'safe', createdAt: sim.world.time };
    const target = interactionTarget(sim.world, actor, intent)!;
    expect(cache.approach(actor, intent, target, sim.world.time)).toMatchObject({ type: 'travel', destination: target.position });
    expect(cache.metrics().stepsRevalidated).toBe(1);
    expect(cache.cacheBytes).toBeLessThanOrEqual(limit);
  } finally { sim.dispose(); }
});

it('prunes only the matching sequence dependency across three disk openings with cold planners', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phase144-dependency-'));
  const open = () => new ComputationalCacheSystem(new NodeComputationalCacheStorage(directory), identity);
  const source = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 10, actionSequence: policy });
  const snapshot = source.snapshot(), original = serializeSave(snapshot);
  const worker = Object.values(source.world.life!.jobs)[0]!;
  const actor = source.world.citizens[worker.actorId]!;
  const second = Object.values(source.world.citizens).find(citizen => citizen.id !== actor.id)!;
  const planner = source.actionSequence!;
  const changed = `shift:${actor.id}`;
  const unaffected = `routine:${second.id}`;
  let backend = open();
  const cold = Simulation.fromSave(snapshot, { actionSequence: policy });
  const restored = Simulation.fromSave(snapshot, { actionSequence: policy });
  try {
    planner.prepare(source.world, actor, [{ actorId: actor.id, type: 'work', source: 'routine', priorityTier: 4,
      utilityScore: 100, targetId: worker.workplaceId }], []);
    planner.prepare(source.world, second, [{ actorId: second.id, type: 'rest', source: 'routine', priorityTier: 4, utilityScore: 70 }], []);
    expect(planner.exportMemo(actor.id)!.steps.flatMap(step => step.dependencies)).toContain(changed);
    const untouchedMemo = planner.exportMemo(second.id)!;
    expect(untouchedMemo.steps.flatMap(step => step.dependencies)).toContain(unaffected);
    const first = await new ActionCacheStore(backend).persist(source, 'two-dependencies');
    expect(first).toMatchObject({ sequences: 2, durable: true });

    // Keep an unrelated memo for the same actor under another boundary too.
    planner.clearCache();
    planner.prepare(source.world, actor, [{ actorId: actor.id, type: 'rest', source: 'routine', priorityTier: 4, utilityScore: 70 }], []);
    const unchangedActor = planner.exportMemo(actor.id)!;
    expect(unchangedActor.steps.flatMap(step => step.dependencies)).not.toContain(changed);
    expect(await new ActionCacheStore(backend).persist(source, 'same-actor-other-boundary')).toMatchObject({ sequences: 1, durable: true });
    await backend.close();

    backend = open();
    expect(cold.actionSequence!.residentActors()).toEqual([]);
    expect(backend.getCacheStats().hotBytes).toBe(0);
    const invalidation = await new ActionCacheStore(backend).invalidateDependency(cold, dependency => dependency === changed);
    expect(invalidation.actors).toEqual([actor.id]);
    expect(invalidation.validation).toMatchObject({ checkedEntries: 3, removedEntries: 1 });
    expect(cold.actionSequence!.residentActors()).toEqual([]);
    expect(serializeSave(cold.snapshot())).toBe(original);
    await backend.close();

    backend = open();
    const store = new ActionCacheStore(backend);
    expect(await store.hydrate(restored, 'two-dependencies')).toMatchObject({ sequences: 1 });
    expect(restored.actionSequence!.exportMemo(actor.id)).toBeUndefined();
    expect(restored.actionSequence!.exportMemo(second.id)).toEqual(untouchedMemo);
    expect(await store.hydrate(restored, 'same-actor-other-boundary')).toMatchObject({ sequences: 1 });
    expect(restored.actionSequence!.exportMemo(actor.id)).toEqual(unchangedActor);
    expect(backend.getCacheStats().diskHits).toBe(2);
    expect(serializeSave(restored.snapshot())).toBe(original);
    cold.advance(90, { interruptible: false });
    restored.advance(90, { interruptible: false });
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(cold.snapshot()));
  } finally { source.dispose(); cold.dispose(); restored.dispose(); await backend.close(); await rm(directory, { recursive: true, force: true }); }
});

it('reuses the regional path while quoting live fares, then searches again when capacity or speed changes', () => {
  const sim = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 10 });
  try {
    const world = sim.snapshot().world;
    const from = world.regions.coast!.center, to = world.regions.town!.center;
    const memo = new PersonRouteMemo();
    const route = () => findMobilityRoute(world, from, to, 'person', 1, { personMemo: memo });
    const reference = () => findMobilityRoute(world, from, to, 'person');
    const initial = route()!;
    expect(initial.linkIds.length).toBeGreaterThan(0);
    expect(initial).toEqual(reference());
    expect(route()).toEqual(initial);
    expect(memo.metrics()).toMatchObject({ hits: 1, searches: 1 });

    const link = world.mobility!.links[initial.linkIds[0]!]!;
    link.feeCents += 7;
    const updatedFare = route()!;
    expect(updatedFare).toEqual(reference());
    expect(updatedFare.feeCents).toBe(initial.feeCents + 7);
    expect(memo.metrics()).toMatchObject({ hits: 2, searches: 1 });

    world.mobility!.linkLoads[link.id] = link.capacityUnits;
    const alternate = route()!;
    expect(alternate).toEqual(reference());
    expect(alternate.linkIds).not.toContain(link.id);
    expect(memo.metrics()).toMatchObject({ hits: 2, searches: 2, invalidations: 1 });

    const slower = world.mobility!.links[alternate.linkIds[0]!]!;
    slower.personSpeedMetersPerMinute /= 2;
    expect(route()).toEqual(reference());
    expect(memo.metrics()).toMatchObject({ hits: 2, searches: 3, invalidations: 2 });
    link.closedUntil = world.time + 60;
    world.mobility!.linkLoads[link.id] = 0;
    expect(route()).toEqual(reference());
    expect(memo.metrics()).toMatchObject({ hits: 3, searches: 3, invalidations: 2 });
    world.time = link.closedUntil;
    expect(route()).toEqual(reference());
    expect(memo.metrics()).toMatchObject({ hits: 3, searches: 4, invalidations: 3 });
  } finally { sim.dispose(); }
});

it('reuses live regional paths during autonomous travel without changing the saved world or effects', () => {
  const options = { workload: 'phase13', seed: 'phase06-endurance-v1', population: 30, actionSequence: policy } as const;
  const cold = Simulation.create(options), personRouteMemo = new PersonRouteMemo();
  const warm = Simulation.fromSave(cold.snapshot(), { actionSequence: policy, personRouteMemo });
  try {
    const initial = serializeSave(cold.snapshot());
    expect(serializeSave(warm.snapshot())).toBe(initial);
    cold.advance(180, { interruptible: false });
    warm.advance(180, { interruptible: false });
    expect(personRouteMemo.metrics().hits).toBeGreaterThan(0);
    expect(warm.world.mobility!.stats.journeysArrived).toBeGreaterThan(0);
    expect(warm.world.transactions.some(row => row.reason.startsWith('Regional travel: '))).toBe(true);
    expect(serializeSave(warm.snapshot())).toBe(serializeSave(cold.snapshot()));
    personRouteMemo.clearCache();
    warm.advance(90, { interruptible: false });
    cold.advance(90, { interruptible: false });
    expect(serializeSave(warm.snapshot())).toBe(serializeSave(cold.snapshot()));
  } finally { cold.dispose(); warm.dispose(); }
});

it('reopens physical paths from the BCCS without trusting a stale path or changing confirmed travel', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phase144-routes-'));
  const open = () => new ComputationalCacheSystem(new NodeComputationalCacheStorage(directory), identity);
  const memo = new PersonRouteMemo();
  const cold = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 30, actionSequence: policy });
  const saved = cold.snapshot();
  let backend = open();
  let warm: Simulation | undefined;
  try {
    const world = cold.world;
    const quote = (live: typeof world, from: string, to: string, personMemo?: PersonRouteMemo) =>
      findMobilityRoute(live, live.regions[from]!.center, live.regions[to]!.center, 'person', 1, { personMemo });
    const pairs = Object.keys(world.regions).flatMap(from => Object.keys(world.regions).filter(to => to !== from)
      .map(to => ({ fromRegionId: from, toRegionId: to })));
    for (const { fromRegionId, toRegionId } of pairs) quote(world, fromRegionId, toRegionId, memo);
    const original = quote(world, 'coast', 'town')!;
    const persisted = await memo.persist(backend);
    const worldCacheBytes = backend.getCacheStats().diskBytes.world;
    expect(persisted).toMatchObject({ admitted: pairs.length, storageErrors: 0, droppedEntries: 0 });
    expect(worldCacheBytes).toBeGreaterThan(0);
    expect(backend.getCacheStats().diskBytes.turn).toBe(0);
    await backend.close();

    backend = open();
    const reopened = new PersonRouteMemo();
    expect(reopened.metrics().entries).toBe(0);
    const hydration = await reopened.hydrate(backend, world, pairs);
    expect(hydration.restored).toBe(pairs.length);
    expect(hydration.directProofs).toBeGreaterThan(0);
    expect(backend.getCacheStats().diskHits).toBe(pairs.length);
    expect(quote(world, 'coast', 'town', reopened)).toEqual(original);
    expect(reopened.metrics()).toMatchObject({ hits: 1, searches: 0 });

    warm = Simulation.fromSave(saved, { actionSequence: policy, personRouteMemo: reopened });
    const arrivals: string[] = [];
    const observed = warm;
    const stop = warm.bus.on('world.changed', event => {
      if (!event.commands.includes('mobility.arrive')) return;
      for (const id of event.actorIds ?? []) {
        const journey = observed.world.mobility!.journeys[id];
        if (journey?.status === 'arrived' && journey.arrivedAt === event.at) arrivals.push(journey.id);
      }
    });
    try { cold.advance(180, { interruptible: false }); warm.advance(180, { interruptible: false }); }
    finally { stop(); }
    const portable = serializeSave(warm.snapshot());
    expect(portable).toBe(serializeSave(cold.snapshot()));
    const charges = warm.world.transactions.filter(transaction => transaction.reason.startsWith('Regional travel: '));
    expect(charges.length).toBeGreaterThan(0);
    expect(new Set(charges.map(transaction => transaction.reason)).size).toBe(charges.length);
    expect(arrivals.length).toBeGreaterThan(0);
    expect(new Set(arrivals).size).toBe(arrivals.length);
    expect(arrivals.length).toBe(warm.world.mobility!.stats.journeysArrived);
    await backend.close();

    backend = open();
    const changed = saved.world;
    changed.mobility!.links[original.linkIds[0]!]!.closedUntil = changed.time + 60;
    const independent = { fromRegionId: 'forest', toRegionId: 'wetland' };
    const affected = { fromRegionId: 'coast', toRegionId: 'town' };
    const afterClosure = new PersonRouteMemo();
    const closure = await afterClosure.hydrate(backend, changed, [affected, independent]);
    expect(closure).toMatchObject({ restored: 1, rebuilt: 1, misses: 0 });
    expect(backend.getCacheStats().diskHits).toBe(2);
    expect(quote(changed, 'coast', 'town', afterClosure)).toEqual(quote(changed, 'coast', 'town'));
    expect(quote(changed, 'coast', 'town', afterClosure)!.linkIds).not.toContain(original.linkIds[0]);
    expect(quote(changed, 'forest', 'wetland', afterClosure)).toEqual(quote(changed, 'forest', 'wetland'));
    expect(afterClosure.metrics()).toMatchObject({ hits: 3, searches: 0 });
    console.log(JSON.stringify({ kind: 'phase144-persistent-route-receipt', seed: world.seed, population: 30, logicalMinutes: 180,
      checkpoint: warm.world.time, persisted, worldCacheBytes, hydration, closure, affected, independent,
      closedLink: original.linkIds[0], charges: charges.length, arrivals: arrivals.length,
      canonicalSha256: createHash('sha256').update(portable).digest('hex') }));
  } finally { cold.dispose(); warm?.dispose(); await backend.close(); await rm(directory, { recursive: true, force: true }); }
});
