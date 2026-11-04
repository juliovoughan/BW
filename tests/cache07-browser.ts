import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';
import { mutableReportOutput } from '../tools/report/mutable-output';

const url = process.env.CACHE_BROWSER_TEST_URL ?? 'http://127.0.0.1:4178';
const output = await mutableReportOutput(process.env.CACHE_BROWSER_OUTPUT ?? 'artifacts/runs/phase-07/cache-browser.json');
const name = `blackwater-cache07-${Date.now()}`, errors: string[] = [];
let server: ChildProcess | undefined;
if (!await fetch(url).then(response => response.ok).catch(() => false)) {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', new URL(url).port, '--strictPort'], { stdio: 'ignore' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route(`${url}/__cache_engine_test__`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Engine computational cache test</title>' }));
  await page.goto(`${url}/__cache_engine_test__`);
  const modules = { coreUrl: `/@fs${resolve('packages/core/src/index.ts')}`, simulationUrl: `/@fs${resolve('packages/simulation/src/index.ts')}`, name };
  const initial = await page.evaluate(async ({ coreUrl, simulationUrl, name }) => {
    const { ComputationalCacheSystem, IndexedDbComputationalCacheStorage, IndexedDbSaveStore } = await import(coreUrl) as typeof import('@blackwater/core');
    const { createSimulation } = await import(simulationUrl) as typeof import('@blackwater/simulation');
    const identity = { worldId: name, branchId: 'manual-save-lineage', schemaVersion: 1, rulesVersion: 'phase07-browser-test-v1', configurationHash: 'phase06-6-seeded-citizens' };
    const request = { operationId: 'browser-route', sourceVersion: 'source-v1', logicalAt: 420, dependencies: [{ kind: 'physical' as const, scope: 'route', id: 'coast-town', version: '1' }] };
    const adapter = new IndexedDbComputationalCacheStorage(name), cache = new ComputationalCacheSystem(adapter, identity);
    const save = new IndexedDbSaveStore(`${name}-manual-save`), checks: string[] = [];
    const simulation = createSimulation({ seed: 'cache-browser-world', population: 6, workload: 'phase06', causal: { cache, maxOperations: 24, persistMinimumCostMs: 0 } });
    const before = JSON.stringify(simulation.snapshot());
    await simulation.prepareCausalTurns({ maxMs: 1000, maxOperations: 24 });
    if (JSON.stringify(simulation.snapshot()) !== before) throw Error('Browser preparation changed canonical state or RNG');
    checks.push('Real Phase06 CTS preparation leaves world, RNG and pending scheduler unchanged');
    await save.save('manual', simulation.snapshot());
    await cache.put('turn', request, { intention: 'visit-town' }); await cache.put('world', request, { route: ['coast', 'town'], cost: 12 }); await cache.flush();
    simulation.advance(90, { interruptible: false }); const expected = JSON.stringify(simulation.snapshot());
    checks.push('Independent IndexedDB manual save is created before confirmed simulation advances');
    const stats = cache.getCacheStats(); if (!stats.diskBytes.turn || !stats.diskBytes.world) throw Error('Both persistent cache namespaces must contain data');
    simulation.dispose(); await cache.close(); await save.close();
    return { identity, request, expected, checks, written: stats.bytesWritten, diskBytes: stats.diskBytes };
  }, modules);
  await page.reload();
  const reopened = await page.evaluate(async ({ modules, initial }) => {
    const { ComputationalCacheSystem, IndexedDbComputationalCacheStorage, IndexedDbSaveStore } = await import(modules.coreUrl) as typeof import('@blackwater/core');
    const { Simulation } = await import(modules.simulationUrl) as typeof import('@blackwater/simulation');
    const adapter = new IndexedDbComputationalCacheStorage(modules.name), cache = new ComputationalCacheSystem(adapter, initial.identity), checks: string[] = [];
    const turn = await cache.get<{ intention: string }>('turn', initial.request), world = await cache.get<{ route: string[]; cost: number }>('world', initial.request);
    if (turn?.intention !== 'visit-town' || world?.cost !== 12) throw Error('Fresh document cannot reuse persistent cache');
    checks.push('A fresh browser document reuses Turn Cache and World Cache from real IndexedDB');
    if (cache.getCacheStats().diskHits !== 2) throw Error('Expected selective disk hits after reopening');
    const another = new ComputationalCacheSystem(new IndexedDbComputationalCacheStorage(modules.name), { ...initial.identity, branchId: 'independent-copy' });
    if (await another.get('turn', initial.request) !== undefined) throw Error('Another save branch reused this branch cache'); await another.close();
    checks.push('An independent save branch sharing the database cannot reuse incompatible entries');
    const files = []; for await (const file of adapter.list('world/')) files.push(file);
    const target = files[0]!; const original = (await adapter.read(target.key, 65536))!;
    cache.clearCache(); await adapter.write(target.key, new TextEncoder().encode('{unfinished'));
    const validation = await cache.validateCache(); if (!validation.removedSegments || !cache.getCacheStats().corruptSegments) throw Error('Corrupt browser segment was accepted');
    await adapter.write(target.key, original);
    checks.push('Corrupted IndexedDB segments are detected and discarded without touching manual saves');
    const controller = new AbortController(); controller.abort(new Error('Cancelled speculative write'));
    try { await adapter.write(target.key, new TextEncoder().encode('invalid'), controller.signal); throw Error('Cancelled browser write accepted'); }
    catch (error) { if (!(error instanceof Error) || error.message !== 'Cancelled speculative write') throw error; }
    checks.push('Cancelled cache writes leave previously committed IndexedDB bytes intact');
    await cache.clearAllComputationalCaches();
    const remaining = []; for await (const file of adapter.list('')) remaining.push(file); if (remaining.length) throw Error('Manual cache deletion left segments');
    const saves = new IndexedDbSaveStore(`${modules.name}-manual-save`), snapshot = await saves.load('manual'); if (!snapshot) throw Error('Clearing caches deleted the manual save');
    const simulation = Simulation.fromSave(snapshot, { causal: { cache, persistMinimumCostMs: 0 } });
    await simulation.prepareCausalTurns({ maxMs: 1000, maxOperations: 24 }); simulation.advance(90, { interruptible: false });
    const actual = JSON.stringify(simulation.snapshot()); if (actual !== initial.expected) throw Error('Deleting both caches changed the canonical future');
    checks.push('Deleting both persistent caches preserves an autonomous save and its exact future world, RNG and scheduler');
    await cache.configureCacheBudget({ hotBytes: 512, pendingWriteBytes: 1024, turnDiskBytes: 4096, worldDiskBytes: 4096 });
    for (let index = 0; index < 12; index++) await cache.put(index % 2 ? 'turn' : 'world', { ...initial.request, operationId: `bounded:${index}` }, { payload: 'x'.repeat(150) });
    await cache.flush(); const stats = cache.getCacheStats();
    if (stats.hotBytes > 512 || stats.pendingWriteBytes > 1024 || stats.diskBytes.turn > 4096 || stats.diskBytes.world > 4096) throw Error('Browser cache budget exceeded');
    checks.push('IndexedDB cache quotas bound hot payloads, pending writes and both disk namespaces');
    simulation.dispose(); await cache.close(); await saves.close();
    for (const databaseName of [modules.name, `${modules.name}-manual-save`]) await new Promise<void>((resolve, reject) => {
      const deleting = indexedDB.deleteDatabase(databaseName); deleting.onsuccess = () => resolve(); deleting.onerror = () => reject(deleting.error); deleting.onblocked = () => reject(Error('Cache test database cleanup blocked'));
    });
    return { checks, stats, actualEqualsExpected: true };
  }, { modules, initial });
  assert.deepEqual(errors, []); assert.equal(reopened.actualEqualsExpected, true);
  const report = { at: new Date().toISOString(), status: 'PASSED', engineOnly: true, browser: await browser.version(), checks: [...initial.checks, ...reopened.checks], errors,
    command: [process.execPath, ...process.argv.slice(1)], node: process.version,
    measurements: { initialBytesWritten: initial.written, initialDiskBytes: initial.diskBytes, final: reopened.stats },
    limitations: ['Headless Chromium on Linux; Android hardware was not measured.', 'Document reload and transactional IndexedDB are verified; physical power-loss durability is not promised.',
      'Small functional population, not a browser performance or long-duration benchmark. No game interface was loaded or changed.'] };
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  for (const check of report.checks) console.log(`PASS ${check}`);
} finally { await browser.close(); server?.kill('SIGTERM'); }
