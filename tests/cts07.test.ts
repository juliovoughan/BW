import { describe, expect, it, vi } from 'vitest';
import { ComputationalCacheSystem, MemoryComputationalCacheStorage, RandomStreams, WorldScheduler, createSave,
  type ComputationalCacheRequest, type ComputationalDependency } from '@blackwater/core';
import { CausalTurnScheduler, createSimulation, validateCausalDependencies,
  type CausalComputationalCache, type CausalPreparationGroup } from '@blackwater/simulation';
import { fixtureWorld } from '../packages/core/src/test-fixture';
import { CollectiveSimpleBrain, IndividualBrain, regionalContext } from '../packages/simulation/src/population/brains';
import { calendarAt } from '../packages/simulation/src/environment/calendar';

function harness(options: ConstructorParameters<typeof CausalTurnScheduler>[1] = {}) {
  const world = fixtureWorld(), scheduler = new WorldScheduler(world.time), rng = new RandomStreams(world.seed);
  scheduler.register('test-event', () => undefined);
  for (const at of [420, 450, 480]) scheduler.schedule({ id: `boundary:${at}`, kind: 'test-event', dueAt: at });
  const causal = new CausalTurnScheduler({ world, scheduler }, { maxOperations: 256, maxPreparationMs: 2000, horizons: 3, ...options });
  const context = () => regionalContext(world, world.regions.coast!, Object.values(world.citizens));
  const save = () => createSave(world, rng, scheduler);
  return { world, scheduler, rng, causal, context, save };
}

function observingCache() {
  const written: { namespace: string; request: ComputationalCacheRequest; value: unknown }[] = [];
  const cache: CausalComputationalCache = {
    peek: () => undefined,
    get: async () => undefined,
    put: async (namespace, request, value) => { written.push({ namespace, request, value }); return true; },
    flush: async () => undefined,
  };
  return { cache, written };
}

describe('Phase07 experimental causal preparation above the ordinary scheduler', () => {
  it('prepares three event horizons without changing a canonical byte, RNG draw or queue entry', async () => {
    const h = harness(), before = h.save(), clone = vi.spyOn(globalThis, 'structuredClone');
    try {
      const result = await h.causal.prepare();
      expect(result.status).toBe('COMPLETED'); expect(result.horizons).toEqual([420, 450, 480]);
      expect(result.operations).toBeGreaterThan(3);
      expect(clone.mock.calls.every(([input]) => input !== h.world && input !== h.world.citizens)).toBe(true);
    } finally { clone.mockRestore(); }
    expect(h.save()).toEqual(before);
    expect(h.causal.metrics().preparedIntentions).toBeGreaterThan(0);
    expect(h.causal.metrics().fingerprintInputBytes).toBeGreaterThan(0);
    h.causal.dispose();
  });

  it('reuses actual prepared brain decisions and pure world calculations at their ordinary execution points', async () => {
    const h = harness(); await h.causal.prepare();
    const citizen = h.world.citizens.alice!, context = h.context(), brain = new IndividualBrain(), compute = vi.fn((ctx: typeof context) => brain.decide(citizen, ctx));
    expect(h.causal.decide(citizen, 'individual', context, compute)).toEqual(brain.decide(citizen, context));
    expect(compute).not.toHaveBeenCalled(); expect(h.causal.metrics().reusedIntentions).toBe(1);
    expect(h.causal.calendarAt(450)).toEqual(calendarAt(450)); expect(h.causal.metrics().calendarHits).toBe(1);
    expect(h.causal.metrics().worldHits).toBeGreaterThan(0); h.causal.dispose();
  });

  it('reuses decisions through the integrated real Simulation without replacing the scheduler', async () => {
    const sim = createSimulation({ seed: 'cts-reuse', population: 8, workload: 'phase06', causal: { horizons: 3, maxOperations: 256, maxPreparationMs: 2000 } });
    try {
      const before = sim.snapshot(), scheduler = sim.scheduler;
      await sim.prepareCausalTurns({ maxMs: 2000, maxOperations: 256 }); expect(sim.snapshot()).toEqual(before);
      sim.advance(0, { interruptible: false }); expect(sim.scheduler).toBe(scheduler);
      expect(sim.causal!.metrics().reusedIntentions).toBeGreaterThan(0);
    } finally { sim.dispose(); }
  });

  it('invalidates only a changed cognitive input and retains unrelated prepared decisions', async () => {
    const h = harness(); await h.causal.prepare();
    h.world.citizens.alice!.needs.hunger = 100;
    const brain = new IndividualBrain(), alice = h.world.citizens.alice!, bob = h.world.citizens.bob!;
    const a = vi.fn((context: ReturnType<typeof h.context>) => brain.decide(alice, context));
    const b = vi.fn((context: ReturnType<typeof h.context>) => brain.decide(bob, context));
    expect(h.causal.decide(alice, 'individual', h.context(), a)).toEqual(brain.decide(alice, h.context()));
    h.causal.decide(bob, 'individual', h.context(), b);
    expect(a).toHaveBeenCalledOnce(); expect(b).not.toHaveBeenCalled();
    expect(h.causal.metrics()).toMatchObject({ reusedIntentions: 1, recalculatedIntentions: 1, invalidatedIntentions: 1 }); h.causal.dispose();
  });

  it('treats a locator collision or wrong input proof as a miss, even if an intention has a valid shape', () => {
    const { cache } = observingCache();
    cache.peek = <T>(_namespace: string, request: ComputationalCacheRequest) => request.operationId.startsWith('brain-intention:')
      ? { input: 'different exact inputs', intention: { kind: 'work', priority: 999, reason: 'Incorrect speculative result' } } as T : undefined;
    const h = harness({ cache }), citizen = h.world.citizens.alice!, brain = new IndividualBrain(), context = h.context();
    const compute = vi.fn((ctx: typeof context) => brain.decide(citizen, ctx));
    expect(h.causal.decide(citizen, 'individual', context, compute)).toEqual(brain.decide(citizen, context));
    expect(compute).toHaveBeenCalledOnce(); expect(h.causal.metrics().reusedIntentions).toBe(0); h.causal.dispose();
  });

  it('distinguishes physical preconditions from the knowledge supporting a still-valid intention', () => {
    const dependencies: ComputationalDependency[] = [
      { kind: 'cognitive', scope: 'individual-knowledge', id: 'alice', version: 'heard-one-bread' },
      { kind: 'physical', scope: 'inventory', id: 'bakery', version: 'one-bread' },
      { kind: 'derived', scope: 'route', id: 'coast', version: 'open' },
    ];
    const before = structuredClone(dependencies);
    const result = validateCausalDependencies(dependencies, dependency => dependency.kind === 'physical' ? 'empty' : dependency.version);
    expect(result.intentionValid).toBe(true); expect(result.executionReady).toBe(false);
    expect(result.physicalConflicts).toEqual([dependencies[1]]); expect(result.cognitiveConflicts).toEqual([]); expect(dependencies).toEqual(before);
    const cognitive = validateCausalDependencies(dependencies, () => 'changed');
    expect(cognitive.intentionValid).toBe(false); expect(cognitive.cognitiveConflicts).toHaveLength(1);
  });

  it('uses private speculative RNG snapshots while retaining the existing canonical stream sequence', () => {
    const canonical = new RandomStreams('private-preparation'), initial = canonical.snapshot();
    const first = CausalTurnScheduler.speculativeRandom(initial), second = CausalTurnScheduler.speculativeRandom(initial);
    const predicted = [first.next('population'), first.int('environment', 0, 99), first.next('population')];
    expect(canonical.snapshot()).toEqual(initial);
    expect([second.next('population'), second.int('environment', 0, 99), second.next('population')]).toEqual(predicted);
    expect([canonical.next('population'), canonical.int('environment', 0, 99), canonical.next('population')]).toEqual(predicted);
    expect(canonical.snapshot()).toEqual(first.snapshot());
  });

  it('keeps up to three distinct logical boundaries even behind many tasks at the first instant', async () => {
    const h = harness();
    for (let i = 0; i < 90; i++) h.scheduler.schedule({ id: `simultaneous:${i}`, kind: 'test-event', dueAt: 420 });
    expect((await h.causal.prepare({ horizons: 3 })).horizons).toEqual([420, 450, 480]);
    expect((await h.causal.prepare({ horizons: 1 })).horizons).toEqual([420]); h.causal.dispose();
  });

  it('supports preparation priorities and explicit active participants without changing temporal confirmation order', async () => {
    const observed = observingCache(), priority: CausalPreparationGroup[] = ['simple', 'batch', 'individual', 'environment'];
    const h = harness({ cache: observed.cache, preparationPriority: priority, persistMinimumCostMs: 0 });
    h.world.citizens.bob!.position.x = 5000;
    const before = h.scheduler.snapshot();
    await h.causal.prepare({ maxOperations: 1 });
    expect(observed.written[0]?.request.operationId).toBe('brain-intention:v2:bob'); expect(h.scheduler.snapshot()).toEqual(before);
    const other = observingCache(), normal = harness({ cache: other.cache, persistMinimumCostMs: 0 });
    await normal.causal.prepare({ horizons: 1, maxOperations: 2, actorIds: ['bob', 'bob'] });
    expect(other.written.map(entry => entry.request.operationId)).toEqual(['calendar:v1', 'social-partner:v1:bob']);
    h.causal.dispose(); normal.causal.dispose();
  });

  it('does no work for a zero budget, background pause or an already-cancelled request', async () => {
    const h = harness();
    expect(await h.causal.prepare({ maxOperations: 0 })).toMatchObject({ status: 'BUDGET_EXHAUSTED', operations: 0 });
    expect(await h.causal.prepare({ maxMs: 0 })).toMatchObject({ status: 'BUDGET_EXHAUSTED', operations: 0 });
    h.causal.pausePreparation(); expect(await h.causal.prepare()).toMatchObject({ status: 'PAUSED', operations: 0 });
    h.causal.pausePreparation(false);
    expect(await h.causal.prepare({ signal: AbortSignal.abort() })).toMatchObject({ status: 'CANCELLED', operations: 0 });
    expect(h.causal.metrics().preparedOperations).toBe(0); h.causal.dispose();
  });

  it('yields to a real macrotask and permits confirmation to cancel unfinished CPU preparation', async () => {
    const sim = createSimulation({ population: 80, seed: 'cooperative-input', workload: 'phase03', causal: { horizons: 3 } });
    try {
      const before = sim.snapshot(), confirmation = new Promise<void>(resolve => setTimeout(() => { sim.causal!.cancelPreparation(); resolve(); }, 0));
      const preparing = sim.causal!.prepare({ maxOperations: 1000, maxMs: 5000 });
      await confirmation;
      expect(await preparing).toMatchObject({ status: 'CANCELLED', operations: 16 }); expect(sim.snapshot()).toEqual(before);
    } finally { sim.dispose(); }
  });

  it('abandons a stale source after an asynchronous cache read without applying its speculative result', async () => {
    const observed = observingCache(); let finish: (value: undefined) => void = () => { throw Error('Read did not start'); };
    observed.cache.get = async () => new Promise<undefined>(resolve => { finish = resolve; });
    const h = harness({ cache: observed.cache }), preparing = h.causal.prepare();
    h.world.revision++; const afterExternalChange = h.save(); finish(undefined);
    expect(await preparing).toMatchObject({ status: 'STATE_CHANGED', operations: 1 });
    expect(h.save()).toEqual(afterExternalChange); expect(h.causal.metrics().preparedOperations).toBe(0); h.causal.dispose();
  });

  it('bounds waits for an unresponsive optional cache and retains a synchronous conventional fallback', async () => {
    const observed = observingCache(); observed.cache.get = async () => new Promise<never>(() => undefined);
    const h = harness({ cache: observed.cache }), before = h.save();
    // Advance a controlled host clock after I/O starts. A loaded CI machine may
    // legitimately spend a real 10ms budget before the first optional read.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const preparing = h.causal.prepare({ maxMs: 10 });
      await vi.advanceTimersByTimeAsync(10);
      expect(await preparing).toMatchObject({ status: 'BUDGET_EXHAUSTED', operations: 1 });
      expect(h.causal.metrics().storageTimeouts).toBe(1); expect(h.save()).toEqual(before);
      const citizen = h.world.citizens.alice!, context = h.context(), brain = new IndividualBrain();
      expect(h.causal.decide(citizen, 'individual', context, ctx => brain.decide(citizen, ctx))).toEqual(brain.decide(citizen, context));
    } finally { h.causal.dispose(); vi.useRealTimers(); }
  });

  it('cancels even when optional storage ignores cancellation and does not wait for its promise', async () => {
    const observed = observingCache(); observed.cache.get = async () => new Promise<never>(() => undefined);
    const h = harness({ cache: observed.cache }), preparing = h.causal.prepare({ maxMs: 5000 });
    h.causal.cancelPreparation(); expect(await preparing).toMatchObject({ status: 'CANCELLED', operations: 1 }); h.causal.dispose();
  });

  it('keeps memory bounded and discards local work safely under a memory-budget reclaim', async () => {
    const h = harness({ maxResidentBytes: 2500 }); await h.causal.prepare();
    expect(h.causal.metrics().residentBytes).toBeLessThanOrEqual(2500); expect(h.causal.metrics().maxResidentBytes).toBeLessThanOrEqual(2500);
    const before = h.save(); h.causal.clearCache(); expect(h.causal.cacheBytes).toBe(0); expect(h.save()).toEqual(before); h.causal.dispose();
  });

  it('keeps both reusable classes persistable without making either a source of canonical state', async () => {
    const storage = new MemoryComputationalCacheStorage(), identity = { worldId: 'unit-world', branchId: 'unit-branch', schemaVersion: 1, rulesVersion: 'test-rules', configurationHash: 'fixture-v1' };
    const cache = new ComputationalCacheSystem(storage, identity), h = harness({ cache, persistMinimumCostMs: 0 });
    const before = h.save(); await h.causal.prepare(); await cache.flush();
    const stats = cache.getCacheStats(); expect(stats.diskBytes.turn).toBeGreaterThan(0); expect(stats.diskBytes.world).toBeGreaterThan(0);
    expect(h.save()).toEqual(before); await cache.clearAllComputationalCaches(); expect(h.save()).toEqual(before);
    h.causal.dispose(); await cache.close();
  });

  it('preserves the simple brain without performing unused social-partner searches', async () => {
    const observed = observingCache(), h = harness({ cache: observed.cache, persistMinimumCostMs: 0 });
    h.world.citizens.bob!.position.x = 5000; await h.causal.prepare();
    expect(observed.written.some(entry => entry.request.operationId === 'social-partner:v1:bob')).toBe(false);
    const citizen = h.world.citizens.bob!, context = h.context(), brain = new CollectiveSimpleBrain();
    const before = h.causal.metrics();
    expect(h.causal.decide(citizen, 'simple', context, ctx => brain.decide(citizen, ctx))).toEqual(brain.decide(citizen, context));
    expect(h.causal.metrics().worldHits).toBe(before.worldHits); expect(h.causal.metrics().worldMisses).toBe(before.worldMisses);
    expect(h.causal.metrics().reusedIntentions).toBeGreaterThan(0); h.causal.dispose();
  });

  it('rejects invalid policy/budgets while leaving a valid engine and world usable', async () => {
    const world = fixtureWorld(), scheduler = new WorldScheduler(world.time);
    expect(() => new CausalTurnScheduler({ world, scheduler }, { preparationPriority: ['environment'] })).toThrow(/priority/i);
    expect(() => new CausalTurnScheduler({ world, scheduler }, { horizons: 4 as 1 })).toThrow(/horizon/i);
    const h = harness(), before = h.save();
    await expect(h.causal.prepare({ maxMs: -1 })).rejects.toThrow(/budget/i);
    expect(h.save()).toEqual(before); expect((await h.causal.prepare({ maxOperations: 1 })).operations).toBe(1); h.causal.dispose();
  });
});
