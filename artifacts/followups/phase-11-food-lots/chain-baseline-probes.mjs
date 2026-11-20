import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const revised = process.argv.includes('--revised');
assert.equal(baseline.slice(0, 7), revised ? '5c2f1ac' : 'c2f753a', 'Run from the worktree for the selected revision');
const load = relativePath => import(pathToFileURL(resolve(relativePath)).href);
const { freshFoodQuantity, nextFoodExpiry, planShipment } = await load('packages/core/src/index.ts');
const { Simulation } = await load('packages/simulation/src/index.ts');
const { externalFreightQuote } = await load('packages/simulation/src/transport/economic-logistics.ts');
const seed = 'phase11-expiry-cargo';
const simulation = Simulation.create({ workload: 'phase11', population: 100, seed });
const { world } = simulation;
const commit = (id, commands) => simulation.resolver.resolve([{ id, priority: 100, source: 'chain-baseline', commands }]);
try {
  const snapshot = simulation.snapshot();
  delete snapshot.world.life.foodShelfLife;
  snapshot.scheduler.tasks = snapshot.scheduler.tasks.filter(task => task.id !== 'food:expiry');
  assert.throws(() => Simulation.fromSave(snapshot).dispose(), /Phase11 requires canonical food shelf life/u);

  const fromId = 'work-coast-0001';
  const toId = 'work-town-0001';
  const goodId = 'bread';
  const fromAccount = world.buildings[fromId].accountId;
  const toAccount = world.buildings[toId].accountId;
  const outside = world.transport.outsideAccountId;
  // Fund the outside counterparty from existing money so price cannot explain a negative quote.
  assert.deepEqual(commit('chain-quote-funding', [{
    type: 'money.transfer', from: fromAccount, to: outside, amountCents: 10000, reason: 'Diagnostic finance',
  }]).rejected, []);

  const expiresAt = nextFoodExpiry(world, fromId, goodId);
  // Set the logical instant without running the scheduled expiry cleanup.
  world.time = expiresAt;
  const amountsAndBalances = () => ({
    source: world.life.inventories[fromId][goodId],
    destination: world.life.inventories[toId][goodId],
    sourceBalance: world.accounts[fromAccount].balanceCents,
    destinationBalance: world.accounts[toAccount].balanceCents,
  });
  const before = amountsAndBalances();
  assert(before.source > 0);
  const validFoodQuantity = freshFoodQuantity(world, fromId, goodId);
  assert.equal(validFoodQuantity, 0);
  const regionalQuote = planShipment(world, { fromId, toId, goodId, quantity: 1, unitPriceCents: 175 });
  const externalQuote = externalFreightQuote(world, fromId, goodId, 1, 'export');
  assert.equal(regionalQuote.ok, !revised);
  assert.equal(externalQuote.ok, !revised);
  const resolution = revised ? null : commit('chain-expired-freight', regionalQuote.commands);
  if (revised) {
    assert.equal(regionalQuote.reason, 'Supplier stock unavailable');
    assert.equal(externalQuote.reason, 'Finite source stock/demand exhausted.');
  } else {
    assert.deepEqual(resolution.rejected.map(item => item.reason), ['Insufficient unexpired food']);
  }
  assert.deepEqual(before, amountsAndBalances());
  console.log(JSON.stringify({
    baseline, node: process.version, seed, population: 100,
    phase11MissingShelfLife: { status: 'REJECTED', error: 'Phase11 requires canonical food shelf life' },
    freightAtExpiryBoundary: { at: world.time, expiresAt, validFoodQuantity,
      regionalQuoteOk: regionalQuote.ok, externalQuoteOk: externalQuote.ok, ...(revised && {
        regionalReason: regionalQuote.reason, externalReason: externalQuote.reason,
      }), resolution, fundsAndStockUnchanged: true, balancesAndStock: before },
  }, null, 2));
} finally { simulation.dispose(); }
