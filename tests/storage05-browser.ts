import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const url = process.env.STORAGE_BROWSER_TEST_URL ?? 'http://127.0.0.1:4175';
const output = process.env.STORAGE_BROWSER_OUTPUT ?? 'artifacts/storage-browser-checks.json';
const databaseName = `blackwater-storage05-${Date.now()}`, errors: string[] = [];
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
  // A blank same-origin document exercises engine modules and IndexedDB without loading the game UI.
  await page.route(`${url}/__checkpoint_engine_test__`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Checkpoint engine test</title>' }));
  await page.goto(`${url}/__checkpoint_engine_test__`);
  const urls = { storageUrl: `/@fs${resolve('packages/core/src/storage/index.ts')}`, simulationUrl: `/@fs${resolve('packages/simulation/src/index.ts')}`, databaseName };
  const initial = await page.evaluate(async ({ storageUrl, simulationUrl, databaseName }) => {
    const { IndexedDbCheckpointStorage, CheckpointStore, CheckpointConflict, CheckpointCorruption } = await import(storageUrl) as typeof import('../packages/core/src/storage');
    const { createSimulation, Simulation } = await import(simulationUrl) as typeof import('@blackwater/simulation');
    const checks: string[] = [], adapter = new IndexedDbCheckpointStorage(databaseName), store = new CheckpointStore(adapter, undefined, { maxSegmentBytes: 4096, cacheBytes: 8192 });
    const simulation = createSimulation({ seed: 'browser-storage05', population: 6, workload: 'phase05' }); simulation.advance(90, { interruptible: false });
    const first = await simulation.checkpoint(store, 'main'), snapshot = simulation.snapshot();
    const loaded = (await Simulation.fromCheckpoint(store, 'main'))!;
    if (JSON.stringify(loaded.snapshot()) !== JSON.stringify(snapshot)) throw new Error('IndexedDB round-trip differs');
    simulation.advance(180, { interruptible: false }); loaded.advance(180, { interruptible: false });
    if (JSON.stringify(loaded.snapshot()) !== JSON.stringify(simulation.snapshot())) throw new Error('IndexedDB future state differs');
    checks.push('Real Phase05 runtime preserves world, RNG, scheduler and future consequences through IndexedDB checkpoint');
    let committed = await simulation.checkpoint(store, 'main');
    try { await store.save('main', simulation.snapshot(), { expectedCommit: first.commitId }); throw new Error('Stale write unexpectedly accepted'); }
    catch (error) { if (!(error instanceof CheckpointConflict)) throw error; }
    checks.push('IndexedDB rejects stale compare-and-swap activation');
    const challengerAdapter = new IndexedDbCheckpointStorage(databaseName), challenger = new CheckpointStore(challengerAdapter, undefined, { maxSegmentBytes: 4096 });
    const attempts = await Promise.allSettled([
      store.save('main', simulation.snapshot(), { expectedCommit: committed.commitId }),
      challenger.save('main', simulation.snapshot(), { expectedCommit: committed.commitId }),
    ]);
    if (attempts.filter(attempt => attempt.status === 'fulfilled').length !== 1 || attempts.filter(attempt => attempt.status === 'rejected' && attempt.reason instanceof CheckpointConflict).length !== 1) throw new Error('Concurrent IndexedDB activation violated compare-and-swap');
    const winner = attempts.find(attempt => attempt.status === 'fulfilled');
    if (!winner || winner.status !== 'fulfilled') throw new Error('No committed IndexedDB checkpoint');
    committed = winner.value; await challengerAdapter.close();
    checks.push('Two IndexedDB connections competing for one epoch activate exactly one checkpoint');
    const open = indexedDB.open(databaseName, 1);
    const database = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('slots', 'readwrite'); tx.objectStore('slots').put(first.commitId, 'main');
      tx.onabort = () => resolve(); tx.oncomplete = () => reject(new Error('Expected transaction abort')); tx.abort();
    });
    if (await adapter.active('main') !== committed.commitId) throw new Error('Aborted IndexedDB transaction changed active checkpoint');
    checks.push('An actual aborted IndexedDB pointer transaction retains the last committed epoch');
    const manifest = await store.manifest(committed.commitId);
    const references: import('../packages/core/src/storage').SegmentReference[] = [], nodes = [manifest.root];
    while (nodes.length) {
      const node = nodes.pop()!;
      if (node.kind === 'leaf') references.push(node.ref);
      else if (node.kind === 'string') references.push(...node.parts);
      else for (const part of node.parts) { if (part.kind === 'page') references.push(part.ref); else nodes.push(part.node); }
    }
    const ref = references[0]!, key = `blobs/${ref.hash}`, original = (await adapter.read(key))!;
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('blobs', 'readwrite'), corrupt = original.slice(); corrupt[0] = corrupt[0]! ^ 1; tx.objectStore('blobs').put(corrupt, key);
      tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
    });
    store.clearCache();
    try { await store.load('main'); throw new Error('Corrupt IndexedDB page accepted'); } catch (error) { if (!(error instanceof CheckpointCorruption)) throw error; }
    checks.push('Content hashes detect corrupt IndexedDB pages rather than accepting them silently');
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('blobs', 'readwrite'); tx.objectStore('blobs').put(original, key); tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
    });
    const beforeInspection = JSON.stringify(simulation.snapshot()); await store.readSegment(ref);
    if (store.cacheBytes > 8192 || JSON.stringify(simulation.snapshot()) !== beforeInspection) throw new Error('Selective inspection modified runtime or exceeded cache');
    checks.push('Selective segment inspection is bounded and leaves the live simulation unchanged');
    const saved = JSON.stringify(simulation.snapshot()); database.close(); await adapter.close(); simulation.dispose(); loaded.dispose();
    return { checks, commitId: committed.commitId, saved, segmentCount: references.length };
  }, urls);
  await page.reload();
  const reloaded = await page.evaluate(async ({ storageUrl, simulationUrl, databaseName }) => {
    const { IndexedDbCheckpointStorage, CheckpointStore } = await import(storageUrl) as typeof import('../packages/core/src/storage');
    const { Simulation } = await import(simulationUrl) as typeof import('@blackwater/simulation');
    const adapter = new IndexedDbCheckpointStorage(databaseName), store = new CheckpointStore(adapter, undefined, { maxSegmentBytes: 4096 });
    const simulation = (await Simulation.fromCheckpoint(store, 'main'))!, saved = JSON.stringify(simulation.snapshot()); simulation.dispose(); await adapter.close();
    await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(databaseName); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('Database cleanup blocked')); });
    return saved;
  }, urls);
  assert.equal(reloaded, initial.saved); assert.deepEqual(errors, []);
  initial.checks.push('A fresh document reload restores the same committed checkpoint from IndexedDB');
  const report = { at: new Date().toISOString(), engineOnly: true, browser: await browser.version(), checks: initial.checks, errors, observations: { checkpoint: initial.commitId, segments: initial.segmentCount, logicalReadback: 'identical' }, limitations: ['Chromium desktop headless, not Android hardware.', 'IndexedDB structured cloning occurs per bounded record, not zero-copy.', 'Logical transaction recovery is tested; physical power-loss durability is not promised.'] };
  await mkdir(resolve(output, '..'), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  for (const check of report.checks) console.log(`PASS ${check}`);
} finally { await browser.close(); server?.kill('SIGTERM'); }
