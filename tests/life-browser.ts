import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium } from 'playwright';
const url = process.env.BROWSER_TEST_URL ?? 'http://127.0.0.1:5173';
let server: ChildProcess | undefined;
const errors: string[] = [], checks: string[] = [];
if (!await fetch(url).then(r => r.ok).catch(() => false)) {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { if (await fetch(url).then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 100)); }
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const pass = (message: string) => { checks.push(message); console.log(`PASS ${message}`); };
  await page.goto(`${url}/?seed=life-proof&population=50`);
  await page.waitForFunction(() => window.__blackwater?.ready);
  await page.locator('[data-action="tab-life"]').click();
  await page.locator('#life-creation details').first().locator('summary').click();
  await page.locator('[name="life-name"]').fill('Riley Bay');
  await page.locator('[name="life-scenario"]').selectOption('heir');
  await page.locator('[name="life-trait"]').selectOption('patient');
  await page.locator('[name="life-hair-style"]').selectOption('braids');
  await page.locator('[data-action="life-new-custom"]').click();
  const profile = await page.evaluate(() => { const w = window.__blackwater.simulation.world; return { name: w.player.name, cash: w.accounts[w.player.accountId]!.balanceCents, profile: w.life!.profiles[w.player.id]! }; });
  assert.equal(profile.name, 'Riley Bay'); assert.equal(profile.cash, 500000000);
  assert.equal(profile.profile.appearance.hairStyle, 'braids');
  assert.equal(profile.profile.traits.filter(t => t.source === 'creation').length, 1);
  pass('debug form creates configured adult millionaire with exactly one extra trait');
  await page.locator('[data-action="tab-life"]').click();
  const foodBefore = await page.evaluate(() => window.__blackwater.simulation.world.life!.inventories.player!.bread!);
  await page.locator('[data-action="life-use"][data-object="object:public:fridge"]').click();
  assert.equal(await page.evaluate(() => window.__blackwater.simulation.world.life!.inventories.player!.bread), foodBefore - 1);
  pass('object button consumes one real meal and resolves its timed action');
  const before = await page.evaluate(() => { const a = window.__blackwater; const start = a.startObject('object:public:bench', 'rest'); if (!start.ok) throw new Error(start.reason); a.advance(17); return a.simulation.world.time; });
  await page.evaluate(() => window.__blackwater.save());
  await page.reload(); await page.waitForFunction(() => window.__blackwater?.ready);
  await page.evaluate(() => window.__blackwater.load());
  assert.equal(await page.evaluate(() => window.__blackwater.simulation.world.time), before);
  assert.ok(await page.evaluate(() => window.__blackwater.simulation.world.life!.activeActions.player));
  await page.evaluate(() => window.__blackwater.advance(43));
  assert.equal(await page.evaluate(() => !!window.__blackwater.simulation.world.life!.activeActions.player), false);
  pass('IndexedDB reload restores in-progress object action and completes it once');
  const livelihood = await page.evaluate(() => {
    const a = window.__blackwater;
    a.newWorld({ mode: 'challenge', challengeId: 'first-paycheck' });
    const s = a.simulation, work = s.world.life!.jobs.player!.workplaceId;
    const object = s.world.life!.objects[`object:${work}:workstation`]!;
    for (let i = 0; i < 5 && Math.hypot(s.world.player.position.x - object.position.x, s.world.player.position.y - object.position.y) > 1; i++) { const r = a.move(object.position); if (!r.ok) throw new Error(r.reason); }
    a.advance(Math.max(0, 480 - s.world.time));
    const initial = Object.values(s.world.accounts).reduce((n, account) => n + account.balanceCents, 0);
    const started = a.startObject(object.id, 'work'); if (!started.ok) throw new Error(started.reason);
    s.advance(started.durationMinutes!, { interruptible: false });
    const purchase = a.buyGoods(work, 'bread', 1); if (!purchase.ok) throw new Error(purchase.reason);
    s.advance(0, { interruptible: false });
    return { status: s.challenges.status(), conserved: Object.values(s.world.accounts).reduce((n, account) => n + account.balanceCents, 0) === initial, errors: s.bus.errors.map(e => e.message), profile: s.world.life!.profiles.player };
  });
  assert.equal(livelihood.conserved, true); assert.equal(livelihood.status.completed, true); assert.deepEqual(livelihood.errors, []);
  pass('preset challenge completes through actual paid work and purchase with conserved cash');
  await page.locator('[data-action="tab-life"]').click();
  await mkdir('artifacts/browser', { recursive: true });
  await page.screenshot({ path: 'artifacts/life-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'artifacts/life-mobile.png' });
  assert.deepEqual(errors, []);
  pass('desktop/mobile harness has no horizontal overflow or browser errors');
  await writeFile('artifacts/life-browser-checks.json', JSON.stringify({ at: new Date().toISOString(), chromium: await browser.version(), checks, errors, note: 'Actual Chromium software WebGL; mobile viewport is emulated.' }, null, 2) + '\n');
} finally { await browser.close(); server?.kill('SIGTERM'); }
