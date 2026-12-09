import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright';
import type { ActionCacheTransfer } from '@blackwater/simulation';

interface QuotaReceipt {
  quota: ActionCacheTransfer;
  storageErrors: number;
  errors: string[];
  failedBoundary: string;
  missedNewSequences: number;
  recovered: ActionCacheTransfer;
  restored: string;
  future: string;
}

const origin = process.env.ACTION_CACHE_TEST_URL ?? 'http://127.0.0.1:4198';
const address = `${origin}/action-cache-test`;
const output = process.argv[2];
assert(output, 'Provide a new receipt path');
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', new URL(origin).port, '--strictPort'], { stdio: 'ignore' });
let browser: Browser | undefined;
try {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (server.exitCode !== null) throw Error(`Vite exited with ${server.exitCode}`);
    if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
    await setTimeout(100);
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext();
  const page = await context.newPage();
  // tsx keeps function names using this helper, which is outside the serialized callback.
  await page.addInitScript('globalThis.__name = (value) => value');
  await page.route(address, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Action cache test</title>' }));
  await page.goto(address);
  const modules = { coreUrl: `/@fs${resolve('packages/core/src/index.ts')}`, simulationUrl: `/@fs${resolve('packages/simulation/src/index.ts')}` };
  const policy = { behavioralDepth: 3, computationalDepth: 3, cacheMode: 'enabled' } as const;
  const identity = { worldId: 'native-action-quota', branchId: 'test', schemaVersion: 1, rulesVersion: 'phase144', configurationHash: 'phase13-30' };
  const initial = await page.evaluate(async ({ coreUrl, simulationUrl, identity, policy }) => {
    const { ComputationalCacheSystem, findMobilityRoute, IndexedDbComputationalCacheStorage, IndexedDbSaveStore, PersonRouteMemo, serializeSave } = await import(coreUrl) as typeof import('@blackwater/core');
    const { ActionCacheStore, ActionPlanCache, Simulation } = await import(simulationUrl) as typeof import('@blackwater/simulation');
    const backend = new ComputationalCacheSystem(new IndexedDbComputationalCacheStorage('phase144-cache'), identity);
    const saves = new IndexedDbSaveStore('phase144-save');
    const sim = Simulation.create({ workload: 'phase13', seed: 'phase06-endurance-v1', population: 30, actionSequence: policy,
      actionPlanCache: new ActionPlanCache({ turnCache: backend }) });
    const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
    try {
      sim.advance(60, { interruptible: false });
      const source = sim.snapshot(), boundary = await hash(serializeSave(source));
      await saves.save('manual', source);
      const written = await new ActionCacheStore(backend).persist(sim, boundary);
      if (!written.durable || !written.sequences || !written.plans) throw Error(JSON.stringify({ written, sequence: sim.actionSequence?.metrics() }));
      const personRoutes = new PersonRouteMemo(), regions = sim.world.regions;
      const pair = { fromRegionId: 'forest', toRegionId: 'wetland' };
      const route = findMobilityRoute(sim.world, regions.forest!.center, regions.wetland!.center, 'person', 1, { personMemo: personRoutes });
      if (!route) throw Error('Expected a physical route to persist');
      const routes = await personRoutes.persist(backend);
      if (routes.admitted !== 1 || routes.storageErrors || routes.droppedEntries) throw Error('Failed to write physical route');
      const at = sim.world.time;
      sim.advance(90, { interruptible: false });
      return { boundary, at, written, pair, routes, diskBytes: backend.getCacheStats().diskBytes.turn, expected: await hash(serializeSave(sim.snapshot())) };
    } finally { sim.dispose(); await backend.close(); await saves.close(); }
  }, { ...modules, identity, policy });

  await page.reload();
  const reopened = await page.evaluate(async ({ coreUrl, simulationUrl, policy, identity, initial }) => {
    const { ComputationalCacheSystem, findMobilityRoute, IndexedDbComputationalCacheStorage, IndexedDbSaveStore, PersonRouteMemo, serializeSave } = await import(coreUrl) as typeof import('@blackwater/core');
    const { ActionCacheStore, ActionPlanCache, Simulation } = await import(simulationUrl) as typeof import('@blackwater/simulation');
    const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
    const errors: string[] = [];
    class ObservedAdapter extends IndexedDbComputationalCacheStorage {
      override async write(...args: Parameters<InstanceType<typeof IndexedDbComputationalCacheStorage>['write']>) {
        try { await super.write(...args); }
        catch (error) { errors.push(error instanceof DOMException ? error.name : String(error)); throw error; }
      }
    }
    const backend = new ComputationalCacheSystem(new ObservedAdapter('phase144-cache'), identity);
    const saves = new IndexedDbSaveStore('phase144-save');
    const source = await saves.load('manual');
    if (!source) throw Error('Manual save missing after reload');
    const actionStore = new ActionCacheStore(backend);
    const planCache = new ActionPlanCache({ turnCache: backend });
    const sim = Simulation.fromSave(source, { actionSequence: policy, actionPlanCache: planCache });
    const hydrated = await actionStore.hydrate(sim, initial.boundary);
    const diskHits = backend.getCacheStats().diskHits;
    const afterHydration = await hash(serializeSave(sim.snapshot()));
    // Keep this simulation at the durable boundary for the quota write.
    const personRouteMemo = new PersonRouteMemo();
    const warm = Simulation.fromSave(source, { actionSequence: policy, actionPlanCache: new ActionPlanCache({ turnCache: backend }), personRouteMemo });
    const beforeRoute = backend.getCacheStats().diskHits;
    const routes = await personRouteMemo.hydrate(backend, warm.world, [initial.pair]);
    const routeDiskHits = backend.getCacheStats().diskHits - beforeRoute;
    const from = warm.world.regions[initial.pair.fromRegionId]!.center, to = warm.world.regions[initial.pair.toRegionId]!.center;
    const route = findMobilityRoute(warm.world, from, to, 'person', 1, { personMemo: personRouteMemo });
    if (JSON.stringify(route) !== JSON.stringify(findMobilityRoute(warm.world, from, to, 'person'))) throw Error('Reopened route differs from the canonical route');
    const routeHits = personRouteMemo.metrics().hits;
    await actionStore.hydrate(warm, initial.boundary);
    const startReuses = warm.actionSequence!.metrics().stepsReused;
    warm.advance(90, { interruptible: false });
    const warmFuture = await hash(serializeSave(warm.snapshot()));
    const stepReuses = warm.actionSequence!.metrics().stepsReused - startReuses;
    warm.dispose();

    const quotaWrite = async (): Promise<QuotaReceipt> => {
      const prior = backend.getCacheStats();
      try {
        const quota = await actionStore.persist(sim, `${initial.boundary}-new`);
        const storageErrors = backend.getCacheStats().storageErrors - prior.storageErrors;
        const failedBoundary = await hash(serializeSave(sim.snapshot()));
        const comparison = new ComputationalCacheSystem(new IndexedDbComputationalCacheStorage('phase144-cache'), identity);
        const saved = await saves.load('manual');
        if (!saved) throw Error('Manual save missing after quota failure');
        const original = Simulation.fromSave(saved, { actionSequence: policy, actionPlanCache: new ActionPlanCache({ turnCache: comparison }) });
        try {
          const miss = await new ActionCacheStore(comparison).hydrate(original, `${initial.boundary}-new`);
          const recovered = await new ActionCacheStore(comparison).hydrate(original, initial.boundary);
          const restored = await hash(serializeSave(original.snapshot()));
          original.advance(90, { interruptible: false });
          return { quota, storageErrors, errors, failedBoundary, missedNewSequences: miss.sequences, recovered,
            restored, future: await hash(serializeSave(original.snapshot())) };
        } finally { original.dispose(); await comparison.close(); }
      } finally { sim.dispose(); await backend.close(); await saves.close(); }
    };
    Object.assign(globalThis, { quotaWrite });
    return { hydrated, diskHits, afterHydration, warmFuture, stepReuses, routes, routeDiskHits, routeHits };
  }, { ...modules, identity, policy, initial });

  const cdp = await context.newCDPSession(page);
  const before = await cdp.send('Storage.getUsageAndQuota', { origin });
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
  const clamped = await cdp.send('Storage.getUsageAndQuota', { origin });
  await setTimeout(35_000);
  const quota = await page.evaluate(() => (globalThis as typeof globalThis & { quotaWrite(): Promise<QuotaReceipt> }).quotaWrite());
  await writeFile(output, JSON.stringify({ browser: await browser.version(), policy, identity, initial, reopened, before, clamped, quota }, null, 2) + '\n', { flag: 'wx' });
  assert(reopened.hydrated.plans > 0 && reopened.hydrated.sequences > 0 && reopened.diskHits > 0 && reopened.stepReuses > 0);
  assert.equal(reopened.routes.restored, 1);
  assert.equal(reopened.routeDiskHits, 1);
  assert.equal(reopened.routeHits, 1);
  assert.equal(reopened.afterHydration, initial.boundary);
  assert.equal(reopened.warmFuture, initial.expected);
  assert.equal(clamped.quota, 1);
  assert(quota.errors.length > 0 && quota.errors.every((name: string) => name === 'QuotaExceededError'));
  assert(quota.storageErrors > 0 && !quota.quota.durable && quota.missedNewSequences === 0 && quota.recovered.sequences > 0);
  assert.equal(quota.failedBoundary, initial.boundary);
  assert.equal(quota.restored, initial.boundary);
  assert.equal(quota.future, initial.expected);
  console.log('PASS action memos and physical route reopen from real IndexedDB, native quota fails, save and future are identical');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
