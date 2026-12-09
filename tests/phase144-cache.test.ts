import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ComputationalCacheSystem, MemoryComputationalCacheStorage, serializeSave, type ActionRequest, type ComputationalCacheStorage } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, ActionSequencePlanner, Simulation, type ActionSequenceMemoRecord, type ActionSequenceOptions } from '@blackwater/simulation';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../tools/storage/cache-node';

const seed = 'phase06-endurance-v1';
const reference: ActionSequenceOptions = { behavioralDepth: 1, computationalDepth: 3, cacheMode: 'enabled' };
const identity = { worldId: 'phase144-test', branchId: 'main', schemaVersion: 1, rulesVersion: 'action-cache-v1', configurationHash: 'b1-c3' };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

async function directory() {
  const created = await mkdtemp(join(tmpdir(), 'blackwater-144-cache-'));
  directories.push(created);
  return created;
}

function boundary(sim: Simulation) {
  const save = sim.snapshot();
  return { save, bytes: serializeSave(save), rng: digest(JSON.stringify(save.rng)), scheduler: digest(JSON.stringify(save.scheduler)) };
}

/** Advance until at least `count` actors hold a sequence memo (an action/route memo exists). */
function warmed(sim: Simulation, count = 5) {
  for (let step = 0; step < 48 && sim.actionSequence!.residentActors().length < count; step++) sim.advance(30, { interruptible: false });
  expect(sim.actionSequence!.residentActors().length).toBeGreaterThanOrEqual(count);
}

/** Memory adapter whose writes or removals fail like a full volume while armed. */
class FullVolume implements ComputationalCacheStorage {
  failWrites = false; failRemovals = false;
  readonly inner = new MemoryComputationalCacheStorage();
  read(key: string, maxBytes: number, signal?: AbortSignal) { return this.inner.read(key, maxBytes, signal); }
  list(prefix: string, signal?: AbortSignal) { return this.inner.list(prefix, signal); }
  async write(key: string, bytes: Uint8Array, signal?: AbortSignal) {
    if (this.failWrites) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    return this.inner.write(key, bytes, signal);
  }
  async remove(key: string, signal?: AbortSignal) {
    if (this.failRemovals) throw Object.assign(new Error('EIO: i/o error, unlink'), { code: 'EIO' });
    return this.inner.remove(key, signal);
  }
}

describe('Phase 14.4 sequence memo persistence contract', () => {
  it('exports and re-imports every resident memo exactly, and refuses semantically altered or foreign memos', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference });
    try {
      warmed(sim);
      const planner = sim.actionSequence!;
      const memos = planner.residentActors().map(id => planner.exportMemo(id)!);
      expect(memos.some(memo => memo.steps.some(step => step.kind === 'travel'))).toBe(true);
      const copy = new ActionSequencePlanner(reference);
      for (const memo of memos) expect(copy.importMemo(JSON.parse(JSON.stringify(memo)))).toBe(true);
      for (const memo of memos) expect(copy.inspect(memo.actorId)).toEqual({ ...planner.inspect(memo.actorId)!, reusedStepIds: [], changedStepIds: [],
        lastApproachReuse: undefined });
      expect(copy.cacheBytes).toBe(planner.cacheBytes);
      expect(copy.importMemo(memos[0])).toBe(false); // a resident memo wins

      const travel = memos.find(memo => memo.steps.some(step => step.kind === 'travel'))!;
      const work = memos.find(memo => memo.steps.some(step => step.kind !== 'travel'))!;
      const tampered: [string, ActionSequenceMemoRecord][] = [];
      const edit = (label: string, source: ActionSequenceMemoRecord, change: (memo: ActionSequenceMemoRecord) => void) => {
        const memo = structuredClone(source); change(memo); tampered.push([label, memo]);
      };
      const travelIndex = travel.steps.findIndex(step => step.kind === 'travel');
      const rootIndex = work.steps.findIndex(step => step.kind !== 'travel');
      edit('moved route target', travel, memo => { memo.steps[travelIndex]!.request.destination!.x += 25; });
      edit('changed approach purpose', travel, memo => { memo.steps[travelIndex]!.request.purpose = 'elsewhere'; });
      edit('changed approach priority', travel, memo => { memo.steps[travelIndex]!.request.utilityScore += 1; });
      edit('foreign parent', travel, memo => { memo.steps[travelIndex]!.request.parentIntentId = 'npc-99999:intent:1'; });
      edit('changed deadline in request only', work, memo => { const r = memo.steps[rootIndex]!.request; r.deadline = (r.deadline ?? r.earliestStart ?? 0) + 60; });
      edit('changed dependency', work, memo => { memo.steps[rootIndex]!.dependencies = ['offer:nowhere']; });
      edit('other actor', work, memo => { memo.actorId = 'npc-99999'; });
      edit('other computational depth', work, memo => { memo.computationalDepth = 5; });
      edit('future version', work, memo => { (memo as { version: number }).version = 2; });
      edit('prepared after decision', work, memo => { memo.steps[rootIndex]!.preparedAt = memo.lastDecisionAt + 1; });
      const blank = new ActionSequencePlanner(reference);
      for (const [label, memo] of tampered) expect(blank.importMemo(memo), label).toBe(false);
      expect(blank.metrics()).toMatchObject({ residentPlans: 0, rejectedImports: tampered.length, imports: 0 });
      expect(new ActionSequencePlanner({ ...reference, cacheMode: 'disabled' }).importMemo(work)).toBe(false);
    } finally { sim.dispose(); }
  }, 60_000);

  it('retires only the memos using a changed input, and enforces hard entry and byte caps', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference });
    try {
      warmed(sim, 10);
      const planner = sim.actionSequence!;
      const users = new Map<string, Set<string>>();
      for (const id of planner.residentActors()) for (const step of planner.inspect(id)!.steps) {
        for (const dependency of step.dependencies) users.set(dependency, (users.get(dependency) ?? new Set()).add(id));
      }
      const [changed, affected] = [...users].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))[0]!;
      const before = planner.residentActors();
      expect(planner.invalidateWhere(dependency => dependency === changed).sort()).toEqual([...affected].sort());
      expect(planner.residentActors().sort()).toEqual(before.filter(id => !affected.has(id)).sort());
      expect(planner.residentActors().length).toBeGreaterThan(0);
      expect(planner.metrics().invalidations).toBe(affected.size);

      const fresh = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference });
      try {
        warmed(fresh, 10);
        const all = fresh.actionSequence!.residentActors().map(id => fresh.actionSequence!.exportMemo(id)!);
        const byEntries = new ActionSequencePlanner(reference, { maxResidentPlans: 3 });
        for (const memo of all) byEntries.importMemo(memo);
        expect(byEntries.residentActors()).toEqual(all.slice(-3).map(memo => memo.actorId));
        expect(byEntries.metrics().evictions).toBe(all.length - 3);
        const single = new ActionSequencePlanner(reference);
        single.importMemo(all[0]);
        const cap = single.cacheBytes * 2 + 1;
        const byBytes = new ActionSequencePlanner(reference, { maxCacheBytes: cap });
        for (const memo of all) { byBytes.importMemo(memo); expect(byBytes.cacheBytes).toBeLessThanOrEqual(cap); }
        expect(byBytes.metrics().evictions).toBeGreaterThan(0);
        expect(new ActionSequencePlanner(reference, { maxCacheBytes: 1 }).importMemo(all[0])).toBe(false);
      } finally { fresh.dispose(); }
    } finally { sim.dispose(); }
  }, 60_000);
});

describe('Phase 14.4 BCCS action cache store', () => {
  it('binds sequence memos to the exact boundary and reports ENOSPC and failed removal as non-durable', async () => {
    const volume = new FullVolume();
    const backend = new ComputationalCacheSystem(volume, identity, {}, nodeCacheSha256);
    const store = new ActionCacheStore(backend);
    const plans = new ActionPlanCache({ turnCache: backend });
    const sim = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference, actionPlanCache: plans });
    const restored: Simulation[] = [];
    try {
      warmed(sim);
      const at = boundary(sim), id = digest(at.bytes);
      volume.failWrites = true;
      const full = await store.persist(sim, id);
      expect(full).toMatchObject({ durable: false });
      expect(full.plans + full.sequences).toBeGreaterThan(0); // accepted into the pending batch, then lost on write
      expect(backend.getCacheStats().storageErrors).toBeGreaterThan(0);
      plans.write('npc-00001', 'probe', []);
      expect(await plans.persist('npc-00001', 'probe', 0)).toBe(true);
      expect(await plans.flush()).toBe(false);
      let files = 0;
      for await (const _ of volume.list('turn/')) files++;
      expect(files).toBe(0);
      volume.failWrites = false;
      const ok = await store.persist(sim, id);
      expect(ok).toMatchObject({ durable: true });
      expect(ok.sequences).toBe(sim.actionSequence!.residentActors().length);

      const stale = Simulation.fromSave(at.save, { actionSequence: reference, actionPlanCache: new ActionPlanCache({ turnCache: backend }) });
      restored.push(stale);
      expect(await store.hydrate(stale, digest('another boundary'))).toMatchObject({ sequences: 0 });
      const exact = await store.hydrate(stale, id);
      expect(exact.sequences).toBe(ok.sequences);
      expect(exact.plans).toBeGreaterThan(0);
      expect(serializeSave(stale.snapshot())).toBe(at.bytes);

      volume.failRemovals = true;
      expect(await store.clear(stale)).toBe(false);
      expect(await plans.reset()).toBe(false);
      volume.failRemovals = false;
      expect(await store.clear(stale)).toBe(true);
      files = 0;
      for await (const _ of volume.list('turn/')) files++;
      expect(files).toBe(0);
    } finally { sim.dispose(); for (const item of restored) item.dispose(); }
  }, 60_000);

  it('keeps the previous Node segment and no temporary file when the real adapter hits ENOSPC mid-write', async () => {
    const path = await directory();
    const storage = new NodeComputationalCacheStorage(path);
    const backend = new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256);
    const plans = new ActionPlanCache({ turnCache: backend });
    const request: ActionRequest = { actorId: 'npc-00001', type: 'work', source: 'routine', priorityTier: 4, utilityScore: 100,
      earliestStart: 480, deadline: 1019, targetId: 'shop', interruptPolicy: 'none' };
    expect(plans.write('npc-00001', 'k1', [request])).toBe(true);
    expect(await plans.persist('npc-00001', 'k1', 480)).toBe(true);
    expect(await plans.flush()).toBe(true);
    const segments = async () => {
      const found: string[] = [];
      const walk = async (dir: string): Promise<void> => { for (const entry of await readdir(dir, { withFileTypes: true })) {
        const child = join(dir, entry.name); if (entry.isDirectory()) await walk(child); else found.push(child);
      } };
      await walk(storage.directory);
      return found.sort();
    };
    const [segment] = await segments();
    const original = await readFile(segment!);

    // Patch the FileHandle prototype used by the adapter: half the bytes land, then the volume is full.
    const { open } = await import('node:fs/promises');
    const probe = await open(join(path, 'probe'), 'w');
    const prototype = Object.getPrototypeOf(probe) as { writeFile: (data: Uint8Array, options?: unknown) => Promise<void> };
    await probe.close();
    const writeFileOriginal = prototype.writeFile;
    let failures = 0;
    prototype.writeFile = async function (this: unknown, data: Uint8Array, options?: unknown) {
      failures++;
      await writeFileOriginal.call(this, data.subarray(0, Math.floor(data.byteLength / 2)), options);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -28, syscall: 'write' });
    };
    try {
      expect(plans.write('npc-00001', 'k2', [{ ...request, deadline: 1020 }])).toBe(true);
      expect(await plans.persist('npc-00001', 'k2', 480)).toBe(true);
      expect(await plans.flush()).toBe(false);
    } finally { prototype.writeFile = writeFileOriginal; }
    expect(failures).toBeGreaterThan(0);
    expect(backend.getCacheStats().storageErrors).toBeGreaterThan(0);
    expect((await segments()).filter(file => file.endsWith('.tmp'))).toEqual([]);
    expect(await readFile(segment!)).toEqual(original);
    const reader = new ActionPlanCache({ turnCache: new ComputationalCacheSystem(storage, identity, {}, nodeCacheSha256) });
    expect(await reader.hydrate('npc-00001', 'k1', 480)).toBe(true);
    expect(await reader.hydrate('npc-00001', 'k2', 480)).toBe(false);
    // Space is back: the same call is durable again.
    expect(plans.write('npc-00001', 'k2', [{ ...request, deadline: 1020 }])).toBe(true);
    expect(await plans.persist('npc-00001', 'k2', 480)).toBe(true);
    expect(await plans.flush()).toBe(true);
  });

  it('accounts BCCS residency in the runtime memory budget and reclaims it under pressure without changing the world', async () => {
    const make = (maxBytes?: number) => {
      const backend = new ComputationalCacheSystem(new MemoryComputationalCacheStorage(), identity, {}, nodeCacheSha256);
      const sim = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference,
        actionPlanCache: new ActionPlanCache({ turnCache: backend }), ...(maxBytes ? { memoryBudget: { maxBytes, maxConcurrent: 1 } } : {}) });
      return { sim, backend, store: new ActionCacheStore(backend) };
    };
    const control = make(), pressured = make(16384 * 8 + 1024);
    try {
      for (const run of [control, pressured]) { warmed(run.sim); await run.store.persist(run.sim, 'b0'); }
      for (const run of [control, pressured]) await run.store.hydrate(run.sim, 'b0');
      const before = pressured.sim.memory.inspect();
      expect(pressured.backend.cacheBytes).toBeGreaterThan(0);
      expect(before.cacheBytes).toBeGreaterThanOrEqual(pressured.backend.cacheBytes + pressured.sim.actionPlans!.cacheBytes + pressured.sim.actionSequence!.cacheBytes);
      let exported = 0;
      await pressured.sim.exportSave({ write: chunk => { exported += chunk.byteLength; } });
      const after = pressured.sim.memory.inspect();
      expect(after.reclaimCalls).toBeGreaterThan(before.reclaimCalls);
      expect(pressured.backend.cacheBytes).toBe(0);
      expect(pressured.sim.actionSequence!.cacheBytes).toBe(0);
      expect(exported).toBeGreaterThan(0);
      for (const run of [control, pressured]) run.sim.advance(720, { interruptible: false });
      const a = boundary(control.sim), b = boundary(pressured.sim);
      expect(b.bytes).toBe(a.bytes);
      expect([b.rng, b.scheduler]).toEqual([a.rng, a.scheduler]);
    } finally { control.sim.dispose(); pressured.sim.dispose(); }
  }, 60_000);

  it('keeps one day canonical with warm, deleted, corrupted and mid-run cleared Node caches after save/load', async () => {
    const path = await directory();
    const open = () => {
      const backend = new ComputationalCacheSystem(new NodeComputationalCacheStorage(path), identity, {}, nodeCacheSha256);
      return { backend, store: new ActionCacheStore(backend), plans: new ActionPlanCache({ turnCache: backend }) };
    };
    const writer = open();
    const live = Simulation.create({ workload: 'phase13', population: 30, seed, actionSequence: reference, actionPlanCache: writer.plans });
    const runs: Simulation[] = [live];
    try {
      warmed(live);
      const start = boundary(live), id = digest(start.bytes);
      expect((await writer.store.persist(live, id)).durable).toBe(true);
      const restore = async (prepare?: () => Promise<void>) => {
        await prepare?.();
        const caches = open();
        const sim = Simulation.fromSave(start.save, { actionSequence: reference, actionPlanCache: caches.plans });
        runs.push(sim);
        return { sim, caches, hydrated: await caches.store.hydrate(sim, id) };
      };
      const warm = await restore();
      expect(warm.hydrated.sequences).toBeGreaterThan(0);
      // Corrupt a copy-in-place after the warm read, then delete for the cold run.
      const cacheRoot = join(path, 'blackwater-computational-cache-v1');
      const segments: string[] = [];
      const walk = async (dir: string): Promise<void> => { for (const entry of await readdir(dir, { withFileTypes: true })) {
        const child = join(dir, entry.name); if (entry.isDirectory()) await walk(child); else if (child.endsWith('.json')) segments.push(child);
      } };
      await walk(cacheRoot);
      const corrupted = await restore(async () => { for (const file of segments) await writeFile(file, (await readFile(file)).subarray(0, 40)); });
      expect(corrupted.hydrated).toMatchObject({ plans: 0, sequences: 0 });
      expect(corrupted.caches.backend.getCacheStats().corruptSegments).toBeGreaterThan(0);
      const deleted = await restore(async () => { await rm(cacheRoot, { recursive: true, force: true }); });
      expect(deleted.hydrated).toMatchObject({ plans: 0, sequences: 0 });

      for (const sim of runs) sim.advance(720, { interruptible: false });
      expect(await warm.caches.store.clear(warm.sim)).toBe(true);
      expect(warm.sim.actionSequence!.residentActors()).toEqual([]);
      for (const sim of runs) sim.advance(720, { interruptible: false });
      const expected = boundary(live);
      for (const sim of runs.slice(1)) {
        const got = boundary(sim);
        expect(got.bytes).toBe(expected.bytes);
        expect([got.rng, got.scheduler]).toEqual([expected.rng, expected.scheduler]);
        expect(sim.bus.errors).toEqual([]);
      }
      expect(warm.sim.actionSequence!.metrics().stepsReused).toBeGreaterThan(deleted.sim.actionSequence!.metrics().stepsReused);
    } finally { for (const sim of runs) sim.dispose(); }
  }, 120_000);
});

describe('Phase 14.4 fresh-process fault matrix', () => {
  it('restores an admitted paid journey with each cache fault and reproduces the control exactly once', async () => {
    const path = await directory();
    const tool = 'tools/audit/phase144-cache-faults.ts';
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', tool, ...args],
      { encoding: 'utf8', timeout: 120_000 })) as { status: string; processId: number; final: { sha256: string; fees: number; arrivals: number }; result?: { final: { sha256: string } } };
    const prepared = run('--action', 'prepare', '--directory', path, '--population', '30') as unknown as { processId: number; result: { final: { sha256: string } } };
    const seen = new Set([prepared.processId]);
    for (const variant of ['warm', 'deleted', 'corrupted', 'incompatible', 'depth5', 'enospc', 'maintenance', 'disabled']) {
      const replay = run('--action', 'replay', '--directory', path, '--variant', variant);
      expect(replay.status, variant).toBe('PASSED');
      expect(seen.has(replay.processId), variant).toBe(false);
      seen.add(replay.processId);
      expect(replay.final.sha256, variant).toBe(prepared.result.final.sha256);
      expect([replay.final.fees, replay.final.arrivals], variant).toEqual([1, 1]);
    }
  }, 300_000);
});
