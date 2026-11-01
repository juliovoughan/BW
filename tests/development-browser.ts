import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium } from 'playwright';

const url = process.env.BROWSER_TEST_URL ?? 'http://127.0.0.1:5175';
const port = new URL(url).port || '5175';
let server: ChildProcess | undefined;
const checks: string[] = [], errors: string[] = [];
const observations: Record<string, unknown> = {};
const pass = (description: string) => { checks.push(description); console.log(`PASS ${description}`); };

if (!await fetch(url).then(response => response.ok).catch(() => false)) {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', port, '--strictPort'], { stdio: 'ignore' });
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
  await page.goto(`${url}/?seed=development-proof&population=20`);
  await page.waitForFunction(() => window.__blackwater?.ready);
  await page.locator('[data-action="tab-life"]').click();
  await page.locator('#life-creation details').first().locator('summary').click();
  const extras = await page.locator('[name="life-trait"] option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  assert.equal(extras.includes('well-connected'), false); assert.equal(extras.includes('privileged'), false); assert.equal(extras.includes('first-earner'), false);
  await page.locator('[name="life-scenario"]').selectOption('worker');
  await page.locator('[name="life-trait"]').selectOption('patient');
  await page.locator('[data-action="life-new-custom"]').click();
  await page.locator('[data-action="tab-life"]').click();
  const created = await page.evaluate(() => {
    const s = window.__blackwater.simulation;
    return { actor: s.world.life!.development!.actors.player!, profile: s.world.life!.profiles.player!, skill: s.development.skill('player', 'service') };
  });
  assert.equal(created.actor.personality.patient?.source, 'creation');
  assert.equal(created.actor.personality.diligent?.intensity, 50);
  assert.deepEqual(created.actor.backgrounds, ['working-class']);
  assert.equal(created.profile.traits.some(trait => trait.id === 'working-class'), false);
  assert.equal(created.skill.level, 1);
  assert.match(await page.locator('.development-inspector[data-actor="player"]').innerText(), /PERSONALIDADE[\s\S]*HABILIDADES[\s\S]*REPUTAÇÃO/);
  pass('debug creation offers only personality extras and inspector separates personality, skills, local reputation and background');

  const hiring = await page.evaluate(() => {
    const a = window.__blackwater, s = a.simulation, job = s.world.life!.jobs.player!;
    const object = s.world.life!.objects[`object:${job.workplaceId}:workstation`]!;
    for (let attempt = 0; attempt < 8 && Math.hypot(s.world.player.position.x - object.position.x, s.world.player.position.y - object.position.y) > 1; attempt++) {
      const moved = a.move(object.position); if (!moved.ok) throw new Error(moved.reason);
    }
    const quit = a.quitJob(); if (!quit.ok) throw new Error(quit.reason);
    const qualified = a.applyForJob(job.workplaceId, 'qualified-service');
    const entry = a.applyForJob(job.workplaceId, 'entry-service');
    return { qualified, entry, workplaceId: job.workplaceId, objectId: object.id };
  });
  assert.equal(hiring.qualified.ok, false); assert.match(hiring.qualified.reason!, /level 2/); assert.equal(hiring.entry.ok, true);
  pass('qualified hiring rejects service level 1 while entry employment remains available');

  await page.evaluate(objectId => {
    const a = window.__blackwater, s = a.simulation;
    s.advance(Math.max(0, 480 - s.world.time), { interruptible: false });
    const first = a.startObject(objectId, 'work'); if (!first.ok) throw new Error(first.reason);
    s.advance(first.durationMinutes!, { interruptible: false });
    const second = a.startObject(objectId, 'work'); if (!second.ok) throw new Error(second.reason);
    s.advance(17, { interruptible: false });
  }, hiring.objectId);
  const saved = await page.evaluate(async () => { await window.__blackwater.save(); return JSON.stringify(window.__blackwater.simulation.snapshot()); });
  await page.reload(); await page.waitForFunction(() => window.__blackwater?.ready);
  await page.evaluate(() => window.__blackwater.load());
  assert.equal(await page.evaluate(() => JSON.stringify(window.__blackwater.simulation.snapshot())), saved);
  const resumed = await page.evaluate(() => {
    const s = window.__blackwater.simulation, action = s.world.life!.activeActions.player!;
    if (!action) throw new Error('Training action missing after reload.');
    s.advance(action.endsAt - s.world.time, { interruptible: false });
    const skill = s.development.skill('player', 'service'), snapshot = JSON.stringify(s.snapshot());
    const inspect = s.development.inspect('player');
    return { skill, inspect, readIsPure: JSON.stringify(s.snapshot()) === snapshot, errors: s.bus.errors.map(error => error.message) };
  });
  assert.equal(resumed.skill.level, 2); assert.equal(resumed.skill.xp, 150); assert.equal(resumed.readIsPure, true); assert.deepEqual(resumed.errors, []);
  observations.resumedTraining = resumed;
  pass('IndexedDB reload exactly preserves in-progress work, completes it once and inspector reads leave the snapshot unchanged');

  const qualified = await page.evaluate(workplaceId => {
    const a = window.__blackwater;
    const quit = a.quitJob(); if (!quit.ok) throw new Error(quit.reason);
    const hired = a.applyForJob(workplaceId, 'qualified-service');
    return { hired, role: a.simulation.world.life!.jobs.player?.roleId };
  }, hiring.workplaceId);
  assert.equal(qualified.hired.ok, true); assert.equal(qualified.role, 'qualified-service');
  pass('two actual work sessions unlock service level 2 and qualified employment');

  const community = await page.evaluate(({ objectId }) => {
    const a = window.__blackwater, s = a.simulation;
    for (let day = 1; day < 5; day++) {
      const target = day * 1440 + 480;
      s.advance(Math.max(0, target - s.world.time), { interruptible: false });
      const work = a.startObject(objectId, 'work'); if (!work.ok) throw new Error(work.reason);
      s.advance(work.durationMinutes!, { interruptible: false });
    }
    const reputation = s.development.reputation('player', 'coast').reliable;
    const start = a.startObject(objectId, 'work'); if (!start.ok) throw new Error(start.reason);
    s.advance(10, { interruptible: false });
    // Long headless advances can produce story choices. Decline them through the narrative engine
    // before exercising an object UI button; unresolved modal choices intentionally block input.
    for (const occurrence of s.world.narrative.occurrences.filter(occurrence => !occurrence.resolved)) s.narrative.skip(occurrence.id);
    return { reputation, before: s.development.skill('player', 'service'), currentAction: s.world.life!.activeActions.player?.id };
  }, { objectId: hiring.objectId });
  assert.equal(community.reputation?.active, true); assert.equal(community.reputation?.supportDays, 5); assert.ok(community.currentAction);
  if (await page.locator('[data-action="dismiss-narrative"]').isVisible()) await page.locator('[data-action="dismiss-narrative"]').click();
  await page.locator('[data-action="tab-life"]').click();
  await page.locator('[data-action="life-cancel"]').click();
  await page.evaluate(() => window.__blackwater.advance(0));
  const cancelled = await page.evaluate(() => {
    const s = window.__blackwater.simulation;
    return { reputation: s.development.reputation('player', 'coast').reliable, skill: s.development.skill('player', 'service'), active: s.world.life!.activeActions.player, errors: s.bus.errors.map(error => error.message) };
  });
  assert.equal(cancelled.reputation?.active, false); assert.equal(cancelled.active, undefined); assert.equal(cancelled.skill.xp, community.before.xp + 10); assert.deepEqual(cancelled.errors, []);
  observations.voluntaryCancellation = cancelled;
  pass('five distinct days of real work earn local reliability; the cancel button loses it while retaining ten practiced minutes');

  const recovery = await page.evaluate(objectId => {
    const a = window.__blackwater, s = a.simulation;
    const observed: boolean[] = [];
    for (let day = 5; day < 8; day++) {
      s.advance(day * 1440 + 480 - s.world.time, { interruptible: false });
      const work = a.startObject(objectId, 'work'); if (!work.ok) throw new Error(work.reason);
      s.advance(work.durationMinutes!, { interruptible: false });
      observed.push(s.development.reputation('player', 'coast').reliable!.active);
    }
    const local = s.development.reputation('player', 'coast').reliable;
    const otherCommunities = Object.keys(s.world.regions).filter(id => id !== 'coast').map(id => ({ id, reputation: s.development.reputation('player', id) }));
    s.advance(8 * 1440, { interruptible: false });
    return { observed, local, afterInactivity: s.development.reputation('player', 'coast').reliable, otherCommunities, errors: s.bus.errors.map(error => error.message) };
  }, hiring.objectId);
  assert.deepEqual(recovery.observed, [false, false, true]); assert.equal(recovery.afterInactivity?.active, true);
  assert.equal(recovery.otherCommunities.every(community => !community.reputation.reliable), true); assert.deepEqual(recovery.errors, []);
  observations.recovery = recovery;
  pass('reliability needs three new support days to recover, remains local and survives eight inactive days');

  const study = await page.evaluate(() => {
    const a = window.__blackwater, s = a.simulation, object = s.world.life!.objects['object:public:bookshelf']!;
    for (let attempt = 0; attempt < 8 && Math.hypot(s.world.player.position.x - object.position.x, s.world.player.position.y - object.position.y) > 1; attempt++) {
      const moved = a.move(object.position); if (!moved.ok) throw new Error(moved.reason);
    }
    for (let i = 0; i < 3; i++) {
      const read = a.startObject(object.id, 'read'); if (!read.ok) throw new Error(read.reason);
      s.advance(read.durationMinutes!, { interruptible: false });
    }
    a.advance(0);
    for (const occurrence of s.world.narrative.occurrences.filter(occurrence => !occurrence.resolved)) s.narrative.skip(occurrence.id);
    return { skill: s.development.skill('player', 'study'), curious: s.world.life!.development!.actors.player!.personality.curious, errors: s.bus.errors.map(error => error.message) };
  });
  assert.equal(study.skill.xp, 135); assert.equal(study.skill.level, 2); assert.equal(study.curious?.active ?? false, false); assert.equal(study.curious?.supportDays, 1); assert.deepEqual(study.errors, []);
  observations.study = study;
  pass('three actual readings train study without farming a personality trait repeatedly on the same day');

  if (await page.locator('[data-action="dismiss-narrative"]').isVisible()) await page.locator('[data-action="dismiss-narrative"]').click();
  await page.locator('[data-action="tab-life"]').click();
  await mkdir('artifacts/browser', { recursive: true });
  await page.screenshot({ path: 'artifacts/development-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  assert.equal(await page.locator('.development-inspector[data-actor="player"]').isVisible(), true);
  await page.screenshot({ path: 'artifacts/development-mobile.png' });
  assert.deepEqual(errors, []);
  pass('development inspector fits desktop and mobile viewports with zero browser exceptions or console errors');
  await writeFile('artifacts/development-browser-checks.json', JSON.stringify({ at: new Date().toISOString(), chromium: await browser.version(), checks, errors, observations, note: 'Real Chromium software WebGL, real commands and IndexedDB; Android viewport emulated, not physical hardware.' }, null, 2) + '\n');
} finally { await browser.close(); server?.kill('SIGTERM'); }
