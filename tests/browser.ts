import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium } from 'playwright';

const baseUrl = process.env.BROWSER_TEST_URL ?? 'http://127.0.0.1:5173';
let server: ChildProcess | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [];
const checks: string[] = [];
const check = (description: string) => { checks.push(description); console.log(`PASS ${description}`); };

try {
  if (!await fetch(baseUrl).then(r => r.ok).catch(() => false)) {
    server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { stdio: 'ignore' });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await fetch(baseUrl).then(r => r.ok).catch(() => false)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  await mkdir('artifacts/browser', { recursive: true });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await desktop.newPage();
  page.on('pageerror', error => errors.push(`desktop: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`desktop console: ${message.text()}`); });
  await page.goto(`${baseUrl}/?seed=browser-proof&population=100`);
  await page.waitForFunction(() => window.__blackwater?.ready);
  assert.equal(await page.locator('canvas').count(), 1);
  assert.equal(await page.locator('#fatal').isVisible(), false);
  assert.equal(await page.evaluate(() => Object.keys(window.__blackwater.simulation.world.citizens).length), 100);
  await page.screenshot({ path: 'artifacts/browser/desktop.png' });
  check('desktop: PixiJS canvas and real 100-citizen world initialize');

  const initial = await page.evaluate(() => ({ ...window.__blackwater.simulation.world.player.position, time: window.__blackwater.simulation.world.time }));
  await page.keyboard.down('d');
  await page.waitForFunction(time => window.__blackwater.simulation.world.time > time, initial.time);
  await page.keyboard.up('d');
  const moved = await page.evaluate(() => window.__blackwater.simulation.world.player.position);
  assert.notDeepEqual(moved, { x: initial.x, y: initial.y, regionId: initial.regionId });
  check('desktop: actual keyboard input moves player and advances logical time');

  const saved = await page.evaluate(async () => { await window.__blackwater.save(); return JSON.stringify(window.__blackwater.simulation.snapshot()); });
  const savedTime = await page.evaluate(() => window.__blackwater.simulation.world.time);
  await page.locator('[data-action="advance-15"]').click();
  assert.ok(await page.evaluate(() => window.__blackwater.simulation.world.time) > savedTime);
  await page.evaluate(() => window.__blackwater.load());
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), saved);
  await page.reload();
  await page.waitForFunction(() => window.__blackwater?.ready);
  await page.evaluate(() => window.__blackwater.load());
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), saved);
  check('desktop: IndexedDB save/load restores exact state across time advance and page reload');

  const interaction = await page.evaluate(() => {
    const move = window.__blackwater.move({ x: 440, y: 390, regionId: 'coast' });
    if (!move.ok) throw new Error(move.reason);
    window.__blackwater.selectCitizen('npc-00001');
    return window.__blackwater.interact('npc-00001');
  });
  assert.equal(interaction.ok, true, interaction.reason);
  await page.locator('#narrative-modal').waitFor({ state: 'visible' });
  await page.locator('[data-action="choose"][data-choice="introduce"]').click();
  const consequence = await page.evaluate(id => {
    const world = window.__blackwater.simulation.world;
    return { occurrence: world.narrative.occurrences.find(o => o.id === id), relationship: world.citizens['npc-00001']!.relationships[world.player.id], errors: window.__blackwater.simulation.bus.errors.map(e => e.message) };
  }, interaction.occurrenceId!);
  assert.equal(consequence.occurrence?.resolved, true);
  assert.ok((consequence.relationship?.affinity ?? 0) > 0);
  assert.deepEqual(consequence.errors, []);
  check('desktop: greeting choice commits persistent relationship consequence');

  await page.locator('[data-action="tab-scheduler"]').click();
  await page.locator('[data-action="storm"]').click();
  assert.equal(await page.evaluate(() => window.__blackwater.simulation.world.regions.coast!.weather.condition), 'storm');
  const report = await page.evaluate(() => { window.__blackwater.advance(20); const s = window.__blackwater.simulation; return { flood: s.world.regions.coast!.flood, sheltering: Object.values(s.world.citizens).filter(c => c.position.regionId === 'coast' && c.activity.kind === 'sheltering').length, errors: s.bus.errors.map(e => e.message) }; });
  assert.ok(report.flood > 0);
  assert.ok(report.sheltering > 0);
  assert.deepEqual(report.errors, []);
  await page.screenshot({ path: 'artifacts/browser/storm.png' });
  check('desktop: weather control changes real region, flooding and citizen shelter behavior');

  // Desktop and mobile assertions are independent. Release the software WebGL
  // renderer before opening another context on CPU-limited cloud hosts.
  await desktop.close();
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const touchPage = await mobile.newPage();
  touchPage.on('pageerror', error => errors.push(`mobile: ${error.message}`));
  await touchPage.goto(`${baseUrl}/?seed=browser-touch&population=100`);
  await touchPage.waitForFunction(() => window.__blackwater?.ready);
  assert.equal(await touchPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const touchBefore = await touchPage.evaluate(() => window.__blackwater.simulation.world.time);
  const button = touchPage.locator('[data-direction="arrowright"]');
  assert.equal(await button.isVisible(), true);
  // A physical pointer press exercises capture/release; the layout uses the same handlers for touch.
  const bounds = await button.boundingBox(); assert.ok(bounds);
  await touchPage.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await touchPage.mouse.down();
  await touchPage.waitForFunction(time => window.__blackwater.simulation.world.time > time, touchBefore);
  await touchPage.mouse.up();
  await touchPage.screenshot({ path: 'artifacts/browser/mobile.png' });
  assert.deepEqual(await touchPage.evaluate(() => window.__blackwater.simulation.bus.errors.map(e => e.message)), []);
  check('mobile viewport: touch controls visible, no horizontal overflow, pointer movement advances world');
  assert.deepEqual(errors, []);
  check('no uncaught browser exceptions or desktop console errors');
  await writeFile('artifacts/browser-checks.json', JSON.stringify({ at: new Date().toISOString(), chromium: await browser.version(), checks, errors, note: 'Desktop Chromium with software WebGL; mobile emulation checks layout/pointer controls, not actual Android hardware.' }, null, 2) + '\n');
  await mobile.close();
} finally {
  await browser?.close();
  server?.kill('SIGTERM');
}
