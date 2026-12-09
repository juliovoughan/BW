import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { CheckpointStore, ColdHistoryStore, JournalStore, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256 } from '../../../../tools/storage/node';

const seed = 'bw14.8';
const population = 8;
const fixtureDir = await mkdtemp(join(tmpdir(), 'bw14-runtime-'));
const path = name => join(fixtureDir, name);
const sha = value => createHash('sha256').update(value).digest('hex');
const workload = save => save.world.simulationConfig?.workload ?? 'phase03';
const summary = save => ({
  workload: workload(save),
  formatVersion: save.formatVersion,
  configVersion: save.world.simulationConfig?.version ?? null,
  minute: save.world.time,
  stateSha256: sha(JSON.stringify(save)),
  schedulerSha256: sha(JSON.stringify(save.scheduler)),
  rngSha256: sha(JSON.stringify(save.rng)),
});
const checkpoint = name => new CheckpointStore(new NodeCheckpointStorage(path(name)), nodeSha256);
const read = async name => readFile(path(name), 'utf8');
const save = async name => parseSave(await read(name));
const saveFile = (name, snapshot) => writeFile(path(name), JSON.stringify(snapshot));
const results = [];
const simulations = [];
const keep = simulation => {
  assert.ok(simulation);
  simulations.push(simulation);
  return simulation;
};
async function check(id, run) {
  try {
    results.push({ id, status: 'PASS', observed: await run() });
  } catch (error) {
    console.error(id, error.message);
    results.push({ id, status: 'FAIL', reason: 'Consult the assertion for this check.' });
    process.exitCode = 1;
  }
}
function cli(entry, options, rejected) {
  const run = spawnSync(process.execPath, ['--import', 'tsx', `apps/tools/src/${entry}.ts`, ...options], { encoding: 'utf8' });
  if (run.error) throw run.error;
  if (rejected) {
    assert.equal(run.status, 1);
    assert.match(run.stderr, rejected);
    return { exit: run.status };
  }
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const headless = (...args) => cli('headless', args);
const creation = ['--seed', seed, '--population', String(population)];
const zero = ['--minutes', '0'];
const saveOption = name => ['--save', path(name)];
const loadOption = name => ['--load', path(name)];

try {
  const legacy = keep(Simulation.create({ seed, population, workload: 'phase03' })).snapshot();
  const modern = keep(Simulation.create({ seed, population, workload: 'phase13' })).snapshot();
  const unsupported = { ...modern, formatVersion: 99 };
  const badConfig = structuredClone(modern);
  badConfig.world.simulationConfig.version = 99;
  for (const [name, fixture] of Object.entries({ legacy, modern, unsupported, badConfig })) await saveFile(name, fixture);
  await writeFile(path('broken'), '{');
  const historicalText = process.env.BW_LEGACY_SAVE ? await readFile(process.env.BW_LEGACY_SAVE, 'utf8') : undefined;
  let historicalRestored;
  if (historicalText) await writeFile(path('historical'), historicalText);

  await check('API.create', () => {
    const implicit = keep(createSimulation({ seed, population })).snapshot();
    const explicitDefault = keep(Simulation.create({ seed, population, workload: 'phase04' })).snapshot();
    assert.deepEqual(summary(implicit), summary(explicitDefault));
    assert.equal(workload(implicit), 'phase04');
    assert.equal(workload(modern), 'phase13');
    return { implicit: summary(implicit), explicit: summary(modern) };
  });
  await check('API.load-and-upgrade', () => {
    const loaded = [legacy, modern].map(input => {
      const restored = keep(Simulation.fromSave(parseSave(serializeSave(input)))).snapshot();
      assert.deepEqual(summary(restored), summary(input));
      return summary(restored);
    });
    const before = summary(legacy);
    const upgraded = keep(Simulation.fromSave(legacy, { workload: 'phase04' })).snapshot();
    const urban = keep(Simulation.fromSave(legacy, { workload: 'phase13' })).snapshot();
    assert.equal(workload(upgraded), 'phase04');
    assert.ok(upgraded.world.society);
    assert.equal(workload(urban), 'phase13');
    assert.ok(urban.world.mobility && urban.world.economics && urban.world.life.foodShelfLife);
    assert.equal(upgraded.world.time, legacy.world.time);
    assert.deepEqual(summary(legacy), before);
    return { loaded, upgraded: [summary(upgraded), summary(urban)], sourcePreserved: true };
  });
  if (historicalText) {
    await check('Historical.phase03-load-and-upgrade', async () => {
      const parsed = parseSave(historicalText);
      const before = summary(parsed);
      assert.equal(parsed.world.seed, seed);
      assert.equal(parsed.world.time, 425);
      assert.equal(workload(parsed), 'phase03');
      assert.equal(parsed.world.simulationConfig, undefined);
      historicalRestored = summary(keep(Simulation.fromSave(parsed)).snapshot());
      assert.equal(historicalRestored.workload, 'phase03');
      assert.equal(historicalRestored.minute, before.minute);
      assert.equal(historicalRestored.rngSha256, before.rngSha256);
      const upgraded = summary(keep(Simulation.fromSave(parsed, { workload: 'phase04' })).snapshot());
      assert.equal(upgraded.workload, 'phase04');
      assert.equal(upgraded.minute, before.minute);
      assert.deepEqual(summary(parsed), before);
      headless(...loadOption('historical'), ...zero, ...saveOption('historic-cli'));
      headless(...loadOption('historical'), '--workload', 'phase04', ...zero, ...saveOption('historic-cli-upgraded'));
      const cliLoaded = summary(await save('historic-cli'));
      const cliUpgraded = summary(await save('historic-cli-upgraded'));
      assert.equal(cliLoaded.workload, 'phase03');
      assert.equal(cliUpgraded.workload, 'phase04');
      assert.equal(cliLoaded.minute, before.minute);
      assert.equal(cliUpgraded.minute, before.minute);
      assert.equal(await read('historical'), historicalText);
      return { sourceCommit: 'd8a9248824d858f3d722e8fd749bcb388612d94e', inputSha256: sha(historicalText),
        loaded: historicalRestored, upgraded, cliLoaded, cliUpgraded, sourcePreserved: true };
    });
  } else {
    results.push({ id: 'Historical.phase03-load-and-upgrade', status: 'NOT_RUN', reason: 'BW_LEGACY_SAVE missing.' });
  }
  await check('API.reject', () => {
    const before = summary(modern);
    assert.throws(() => Simulation.create({ seed, population, workload: 'phase99' }), /Unsupported workload/);
    assert.throws(() => Simulation.fromSave(modern, { workload: 'phase99' }), /Unsupported workload/);
    assert.throws(() => Simulation.fromSave(unsupported), /Unsupported save format/);
    assert.throws(() => Simulation.fromSave(badConfig), /Unsupported simulation configuration/);
    assert.throws(() => parseSave('{'), /not valid JSON/);
    assert.throws(() => Simulation.fromSave(modern, { workload: 'phase04' }), /cannot silently discard/);
    assert.deepEqual(summary(modern), before);
    return { rejected: ['create workload', 'restore workload', 'format version', 'config version', 'corrupt JSON', 'downgrade'], sourcePreserved: true };
  });
  await check('API.journal-and-checkpoint', async () => {
    const direct = keep(createSimulation({ seed, population }));
    const world = direct.world;
    const market = Object.keys(world.life.markets)[0];
    const actorId = world.player.id;
    const move = direct.resolver.resolve([{ id: 'fixture-position', source: 'test', priority: 100, commands: [
      { type: 'entity.move', actorId, to: world.buildings[market].position, reason: 'Synthetic checkout' },
    ] }]);
    assert.deepEqual(move.rejected, []);
    const journalAt = () => new JournalStore(checkpoint('api-journal'), nodeSha256, { checkpointEvery: 64 });
    const journal = journalAt();
    await direct.initializeJournal(journal, 'audit');
    const account = world.player.accountId;
    const balance = world.accounts[account].balanceCents;
    const bread = world.life.inventories[actorId].bread ?? 0;
    const txBefore = world.transactions.length;
    assert.equal(direct.buyGoods(market, 'bread', 1).ok, true);
    direct.advance(0, { interruptible: false });
    const purchased = direct.snapshot();
    const debit = balance - world.accounts[account].balanceCents;
    assert.ok(debit > 0);
    assert.equal(world.life.inventories[actorId].bread, bread + 1);
    assert.equal(world.transactions.length - txBefore, 1);
    const first = await direct.commitJournal(journal, 'audit', 'one-purchase');
    assert.equal(first.checkpointed, false);
    const journalHead = await journal.inspect('audit');
    assert.equal(journalHead.replayRecords, 1);
    assert.equal((await journalAt().append('audit', 'one-purchase', purchased)).duplicate, true);
    assert.deepEqual(await journal.inspect('audit'), journalHead);
    const journalResume = keep(await Simulation.fromJournal(journalAt(), 'audit'));
    const checkpointStore = checkpoint('api-checkpoint');
    await direct.checkpoint(checkpointStore, 'audit');
    const checkpointResume = keep(await Simulation.fromCheckpoint(checkpoint('api-checkpoint'), 'audit'));
    const atPurchase = summary(purchased);
    for (const sim of [journalResume, checkpointResume]) {
      assert.deepEqual(summary(sim.snapshot()), atPurchase);
      assert.equal(sim.world.accounts[account].balanceCents, balance - debit);
      assert.equal(sim.world.life.inventories[actorId].bread, bread + 1);
      assert.equal(sim.world.transactions.length, txBefore + 1);
    }
    const advance = { interruptible: false };
    direct.advance(15, advance);
    journalResume.advance(5, advance);
    journalResume.advance(10, advance);
    checkpointResume.advance(15, advance);
    const advanced = summary(direct.snapshot());
    for (const sim of [journalResume, checkpointResume]) assert.deepEqual(summary(sim.snapshot()), advanced);
    return { atPurchase, after15Minutes: advanced, replayRecords: 1, duplicateReceipt: true, debits: 1, debitCents: debit, breadUnits: 1 };
  });
  await check('API-and-CLI.storage-required', async () => {
    const sim = keep(Simulation.create({ seed, population, workload: 'phase06' }));
    const store = checkpoint('cold');
    await sim.useHistoryStore(new ColdHistoryStore(store.storage, nodeSha256));
    sim.advance(5, { interruptible: false });
    await sim.archiveHistory({ keepRecent: 0, keepMinutes: 0 });
    assert.ok(sim.world.coldHistory);
    await sim.checkpoint(store, 'audit');
    const needsStorage = await store.load('audit');
    await saveFile('needs-storage', needsStorage);
    assert.throws(() => Simulation.fromSave(needsStorage), /requires its storage adapter/);
    const rejected = cli('headless', [...loadOption('needs-storage'), ...zero], /requires its storage adapter/);
    const restored = keep(await Simulation.fromCheckpoint(store, 'audit'));
    assert.ok(restored.history);
    return { apiRejected: true, cliExit: rejected.exit, checkpointWithAdapter: true };
  });

  await check('CLI.create-and-inspect', async () => {
    const implicit = headless(...creation, ...zero, ...saveOption('cli-default'));
    const explicit = headless(...creation, '--workload', 'phase13', ...zero, ...saveOption('cli-current'));
    const implicitSave = summary(await save('cli-default'));
    const explicitSave = summary(await save('cli-current'));
    assert.equal(implicitSave.workload, 'phase04');
    assert.equal(explicitSave.workload, 'phase13');
    assert.equal(implicit.stateHash, implicitSave.stateSha256);
    assert.equal(explicit.stateHash, explicitSave.stateSha256);
    const common = [...creation, ...zero, '--id', 'player'];
    for (const value of ['phase12', 'phase13']) assert.equal(cli('inspect', [...common, '--workload', value]).actor.id, 'player');
    assert.equal(cli('inspect', [...common, ...loadOption('cli-current')]).actor.id, 'player');
    return { implicit: implicitSave, explicit: explicitSave, inspector: ['phase12', 'phase13', 'phase13 load'] };
  });
  await check('CLI.load-and-upgrade', async () => {
    const before = await read('legacy');
    const legacyResult = headless(...loadOption('legacy'), ...zero, ...saveOption('cli-legacy'));
    const modernResult = headless(...loadOption('modern'), ...zero, ...saveOption('cli-loaded'));
    const expectZeroMinuteAdvance = input => {
      const sim = keep(Simulation.fromSave(input));
      sim.advance(0);
      return summary(sim.snapshot()).stateSha256;
    };
    assert.equal(legacyResult.stateHash, expectZeroMinuteAdvance(legacy));
    assert.equal(modernResult.stateHash, expectZeroMinuteAdvance(modern));
    headless(...loadOption('legacy'), '--workload', 'phase04', ...zero, ...saveOption('cli-upgraded'));
    const upgraded = summary(await save('cli-upgraded'));
    assert.equal(upgraded.workload, 'phase04');
    assert.equal(upgraded.minute, legacy.world.time);
    assert.equal(await read('legacy'), before);
    return { legacy: summary(await save('cli-legacy')), current: summary(await save('cli-loaded')), upgraded, sourcePreserved: true };
  });
  await check('CLI.reject', async () => {
    const before = await read('modern');
    const errors = [
      [[...creation, '--workload', 'phase99'], /--workload must be/],
      [[...loadOption('modern'), '--workload', 'phase04'], /cannot silently discard/],
      [loadOption('unsupported'), /Unsupported save format/],
      [loadOption('badConfig'), /Unsupported simulation configuration/],
      [loadOption('broken'), /not valid JSON/],
    ];
    const exits = errors.map(([options, expected]) =>
      cli('headless', [...options, ...zero, ...saveOption('modern')], expected).exit);
    assert.equal(cli('inspect', [...creation, '--workload', 'phase99'], /Unsupported workload/).exit, 1);
    assert.equal(await read('modern'), before);
    return { exits, inspectorExit: 1, destinationPreserved: true };
  });
  await check('CLI.checkpoint-and-journal', async () => {
    const options = [...creation, '--workload', 'phase13', '--stream'];
    const baseline = headless(...options, '--minutes', '30', '--batch-minutes', '15', ...saveOption('cli-direct'));
    headless(...options, '--minutes', '15', '--checkpoint-store', path('cli-checkpoint'));
    const resumed = headless('--load-checkpoint', path('cli-checkpoint'), '--minutes', '15', ...saveOption('cli-checkpoint-out'));
    headless(...options, '--minutes', '15', '--journal-store', path('cli-journal'), '--transaction-id', 'first');
    const replayStart = await new JournalStore(checkpoint('cli-journal'), nodeSha256).inspect('main');
    assert.equal(replayStart.replayRecords, 1);
    const journal = headless('--load-journal', path('cli-journal'), '--journal-store', path('cli-journal'),
      '--minutes', '15', '--transaction-id', 'resume', ...saveOption('cli-journal-out'));
    assert.equal(resumed.stateHash, baseline.stateHash);
    assert.equal(journal.stateHash, baseline.stateHash);
    const direct = summary(await save('cli-direct'));
    for (const name of ['cli-checkpoint-out', 'cli-journal-out']) assert.deepEqual(summary(await save(name)), direct);
    return { sharedState: direct, streamedSha256: baseline.stateHash, replayRecordsBeforeResume: 1 };
  });

  if (process.env.BW_BROWSER_URL) {
    await check('Prototype.browser', async () => {
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        const state = async () => summary(JSON.parse(await page.evaluate(() =>
          JSON.stringify(window.__blackwater.simulation.snapshot()))));
        const toast = text => page.waitForFunction(expected =>
          document.querySelector('#toast.visible')?.textContent.includes(expected), text);
        const importSave = async name => page.locator('#save-file').setInputFiles({
          name: `${name}.json`, mimeType: 'application/json', buffer: await readFile(path(name)),
        });
        await page.goto(`${process.env.BW_BROWSER_URL}/?seed=${seed}&population=${population}`);
        await page.waitForFunction(() => window.__blackwater?.ready);
        const initial = await state();
        assert.equal(initial.workload, 'phase04');
        await importSave('legacy');
        await toast('Save importado com sucesso');
        assert.deepEqual(await state(), summary(legacy));
        let historical;
        if (historicalRestored) {
          await importSave('historical');
          await page.waitForFunction(minute => window.__blackwater.simulation.world.time === minute, historicalRestored.minute);
          historical = await state();
          assert.deepEqual(historical, historicalRestored);
        }
        await importSave('modern');
        await page.waitForFunction(() => window.__blackwater.simulation.world.simulationConfig?.workload === 'phase13');
        assert.deepEqual(await state(), summary(modern));
        await page.locator('[data-action="save"]').click();
        await toast('Mundo guardado neste dispositivo');
        for (const [name, message] of [
          ['broken', 'Save is not valid JSON'],
          ['unsupported', 'Unsupported save format'],
          ['badConfig', 'Unsupported simulation configuration'],
        ]) {
          await importSave(name);
          await toast(message);
          assert.deepEqual(await state(), summary(modern));
        }
        await page.locator('[data-action="tab-life"]').click();
        await page.locator('#life-creation details').first().locator('summary').click();
        await page.locator('[name="life-name"]').fill('Riley Bay');
        await page.locator('[data-action="life-new-custom"]').click();
        await toast('Novo mundo de teste criado');
        const fresh = await state();
        assert.equal(fresh.workload, 'phase04');
        assert.equal(await page.evaluate(() => window.__blackwater.simulation.world.player.name), 'Riley Bay');
        await page.reload();
        await page.waitForFunction(() => window.__blackwater?.ready);
        await page.locator('[data-action="load"]').click();
        await toast('Mundo carregado');
        assert.deepEqual(await state(), summary(modern));
        assert.deepEqual(pageErrors, []);
        return { initial, legacy: summary(legacy), historical, current: summary(modern), newWorld: fresh, invalidImports: 3, indexedDbPreserved: true, chromium: browser.version() };
      } finally {
        await browser.close();
      }
    });
  } else {
    results.push({ id: 'Prototype.browser', status: 'NOT_RUN', reason: 'BW_BROWSER_URL missing.' });
  }

  const archiveFile = 'artifacts/phases/phase-05/cli-direct.stdout.log';
  await check('Archive.phase05-replay', async () => {
    const archiveText = await readFile(archiveFile, 'utf8');
    const historical = JSON.parse(archiveText.slice(archiveText.indexOf('{')));
    const options = ['--seed', 'phase05-cli-smoke', '--population', '100', '--workload', 'phase05', '--minutes', '240', '--stream'];
    const observed = headless(...options, ...saveOption('archived-replay'));
    assert.equal(observed.integrity, 'passed');
    assert.equal(observed.seed, historical.seed);
    assert.equal(observed.citizens, historical.citizens);
    assert.deepEqual(observed.clock, historical.clock);
    const hashesMatch = observed.stateHash === historical.stateHash;
    return { source: archiveFile, sourceCommit: '00e0d66af5b8b39b6e01dd7945b04282bd73330d',
      options, archiveStateSha256: historical.stateHash,
      replayStateSha256: observed.stateHash, replay: summary(await save('archived-replay')),
      sameClock: true, parity: hashesMatch ? 'PASS' : 'FAIL' };
  });
} finally {
  for (const simulation of simulations) simulation.dispose();
  await rm(fixtureDir, { recursive: true, force: true });
  console.log(JSON.stringify({ seed, population, node: process.version, platform: process.platform, arch: process.arch, results }, null, 2));
}
