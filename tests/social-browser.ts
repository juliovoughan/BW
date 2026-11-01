import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium } from 'playwright';

const url = process.env.BROWSER_TEST_URL ?? 'http://127.0.0.1:5176';
let server: ChildProcess | undefined;
const checks: string[] = [], errors: string[] = [];
const observations: Record<string, unknown> = {};
const pass = (message: string) => { checks.push(message); console.log(`PASS ${message}`); };

if (!await fetch(url).then(response => response.ok).catch(() => false)) {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', new URL(url).port || '5176', '--strictPort'], { stdio: 'ignore' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`${url}/?seed=social-inspector-proof&population=100`);
  await page.waitForFunction(() => window.__blackwater?.ready && !!window.__blackwater.simulation.world.society);
  const citizen = await page.evaluate(() => {
    const s = window.__blackwater.simulation;
    s.population.profiling.enabled = true;
    let selected = '', count = 0, elapsedDays = 0;
    for (let day = 0; day < 7; day++) {
      s.advance(1440, { interruptible: false }); elapsedDays++;
      for (const actor of Object.values(s.world.society!.actors)) {
        if (!s.world.citizens[actor.actorId]?.alive) continue;
        const contacts = Object.keys(actor.contacts).length;
        if (contacts > count) { selected = actor.actorId; count = contacts; }
      }
      if (count > 5) break;
    }
    for (const occurrence of s.world.narrative.occurrences.filter(occurrence => !occurrence.resolved)) s.narrative.skip(occurrence.id);
    if (!selected) throw new Error('No autonomous social contacts were created.');
    return { id: selected, contacts: count, elapsedDays, social: s.social!.inspect(selected, { limit: 5 }), socialStats: s.world.society!.stats, errors: s.bus.errors.map(error => error.message) };
  });
  assert.ok(citizen.socialStats.encounters > 0);
  assert.ok(citizen.contacts > 0);
  assert.ok(citizen.social.knowledge.length > 0);
  assert.deepEqual(citizen.errors, []);
  observations.autonomy = citizen;
  pass('NPCs create contacts and acquire information autonomously without a player conversation');

  if (await page.locator('[data-action="dismiss-narrative"]').isVisible()) await page.locator('[data-action="dismiss-narrative"]').click();
  const before = await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot()));
  await page.evaluate(id => window.__blackwater.selectCitizen(id), citizen.id);
  const inspector = page.locator(`.social-ai-inspector[data-actor="${citizen.id}"]`);
  await inspector.waitFor({ state: 'visible' });
  const rendered = await inspector.innerText();
  assert.match(rendered, /SOCIAL & IA · SÓ LEITURA/);
  assert.match(rendered, /Valores direcionais/);
  assert.match(rendered, /Informação recebida e crenças/);
  const firstContacts = await inspector.locator('[data-social-contact]').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.socialContact!));
  assert.deepEqual(firstContacts, citizen.social.contacts.map(contact => contact.actorId));
  assert.ok(firstContacts.length <= 5);
  const knownFactIds = await inspector.locator('[data-known-fact]').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.knownFact!));
  assert.deepEqual(knownFactIds, citizen.social.knowledge.slice(0, 8).map(fact => fact.factId));
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), before);
  pass('Social & AI Inspector renders actual directional contacts and received information while preserving the entire snapshot');

  const next = inspector.locator('[data-action="social-page"]').last();
  if (citizen.contacts > 5) {
    await next.click();
    const secondIds = await inspector.locator('[data-social-contact]').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.socialContact!));
    const expected = await page.evaluate(id => window.__blackwater.simulation.social!.inspect(id, { offset: 5, limit: 5 }).contacts.map(contact => contact.actorId), citizen.id);
    assert.deepEqual(secondIds, expected); assert.ok(secondIds.length <= 5);
    assert.equal(secondIds.some(id => firstContacts.includes(id)), false);
    await inspector.locator('[data-action="social-page"]').first().click();
    assert.deepEqual(await inspector.locator('[data-social-contact]').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.socialContact!)), firstContacts);
    pass('contact pagination loads a bounded second page and returns to the exact first page without advancing the simulation');
  } else {
    assert.equal(await next.isDisabled(), true);
    pass('small contact networks display a bounded first page and correctly disable the unavailable next page');
  }
  await inspector.locator('[data-inspector-section="performance"] summary').click();
  const costs = await inspector.locator('[data-inspector-section="performance"]').innerText();
  assert.match(costs, /medidas|Ainda sem decisões medidas/);
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), before);
  pass('opening social history and measured performance does not change state, RNG or scheduled tasks');

  await page.evaluate(() => window.__blackwater.save());
  await page.reload(); await page.waitForFunction(() => window.__blackwater?.ready);
  await page.evaluate(() => window.__blackwater.load());
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), before);
  await page.evaluate(id => window.__blackwater.selectCitizen(id), citizen.id);
  assert.deepEqual(await page.locator('.social-ai-inspector [data-social-contact]').evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.socialContact!)), firstContacts);
  pass('IndexedDB reload preserves the social graph, beliefs, plans and all pending tasks exactly');

  await mkdir('artifacts/browser', { recursive: true });
  await page.locator('#inspector-content').evaluate(element => { element.scrollTop = 380; });
  await page.screenshot({ path: 'artifacts/social-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  const layout = await page.locator('#inspector-content').evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
  assert.ok(layout.scroll <= layout.client + 1, JSON.stringify(layout));
  assert.equal(await page.locator('.social-ai-inspector').isVisible(), true);
  await page.screenshot({ path: 'artifacts/social-mobile.png' });
  assert.deepEqual(errors, []);
  observations.layout = layout;
  pass('social inspector fits desktop and emulated Android viewport with no horizontal overflow or browser errors');
  await writeFile('artifacts/social-browser-checks.json', JSON.stringify({ at: new Date().toISOString(), chromium: await browser.version(), checks, errors, observations, note: 'Real Chromium software WebGL and IndexedDB. Autonomous simulation uses real engines; mobile viewport is emulated, not actual Android hardware.' }, null, 2) + '\n');
} finally { await browser.close(); server?.kill('SIGTERM'); }
