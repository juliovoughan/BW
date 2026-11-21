import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, freshFoodQuantity, isUrbanResident, nextFoodExpiry,
  pantryInventoryId, type ActionFailure, type Citizen, type RecoveryActor, type RecoveryContext } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { isMarketOpen } from '../../packages/simulation/src/economy/planning';
import type { Intention } from '../../packages/simulation/src/population/brains';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

const REGION = 'wetland';
const FOCAL = 'npc-00723';
const SETTLEMENT_MINUTES = 21;
const [directory, hoursArg = '24'] = process.argv.slice(2);
const hours = Number(hoursArg);
assert(directory && Number.isSafeInteger(hours) && hours >= 1 && hours <= 24, 'Supply the original 30-day directory and 1–24 hours');
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
assert.equal(manifest.config.population, 3000);
assert.equal(manifest.config.workload, 'phase11');
assert(manifest.complete === true || manifest.status === 'PASSED');
const readBoundary = async (index: number) => {
  const filename = `block-${String(index).padStart(7, '0')}.json`;
  const found = [];
  for (const attempt of await readdir(join(directory, 'attempts'))) {
    try { found.push(JSON.parse(await readFile(join(directory, 'attempts', attempt, filename), 'utf8')).boundary); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  assert.equal(found.length, 1);
  return found[0];
};
const start = await readBoundary(7), oldEnd = await readBoundary(8);
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(start.slot), start.commitId);
const startedAt = new Date().toISOString();
const engine = await Simulation.fromCheckpoint(store, start.slot);
assert(engine);
const { world } = engine;
const totals = conservedTotals(world);
assert.deepEqual(totals, manifest.initialTotals);
const saveHash = async () => {
  const sha256 = createHash('sha256');
  const { bytes } = await engine.exportSave({ write(chunk) { sha256.update(chunk); } });
  return { sha256: sha256.digest('hex'), bytes };
};
const origin = await saveHash();
assert.deepEqual(origin, { sha256: start.portableSha256, bytes: start.portableBytes });
const source = await sourceProvenance();
const startedCpu = process.cpuUsage();
const availableGoods = Object.values(world.life!.goods).filter(good => good.nutrition >= 10).map(good => good.id);
const marketIds = Object.keys(world.life!.markets).filter(id => world.buildings[id]?.position.regionId === REGION);
const marketSet = new Set(marketIds);
const harvest = (id: string) => {
  const prices = world.life!.markets[id]!.prices;
  const goods = availableGoods.filter(goodId => prices[goodId]).map(goodId => ({
    goodId, priceCents: prices[goodId]!, physical: world.life!.inventories[id]?.[goodId] ?? 0,
    valid: freshFoodQuantity(world, id, goodId),
    throughMeal: freshFoodQuantity(world, id, goodId, world.time + SETTLEMENT_MINUTES),
    firstExpiry: nextFoodExpiry(world, id, goodId) ?? null,
  }));
  const raw = goods.reduce((sum, good) => sum + good.physical, 0);
  const fresh = goods.reduce((sum, good) => sum + good.valid, 0);
  const throughMeal = goods.reduce((sum, good) => sum + good.throughMeal, 0);
  const category = !raw ? 'physically-empty' : !fresh ? 'only-expired' : !throughMeal ? 'only-short-life' : 'valid-through-meal';
  return { marketId: id, open: isMarketOpen(world, id), raw, fresh, throughMeal, category, goods };
};
const focalTrace: object[] = [];
const observed = new Map<string, number>();
const tickWindows: { at: number; counters: Record<string, number>; shelf: ReturnType<typeof harvest>[] }[] = [];
const count = (key: string, n = 1) => observed.set(key, (observed.get(key) ?? 0) + n);
const counters = () => Object.fromEntries([...observed].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

// Retain all canonical arguments and return values. Inspect the actual gate so
// retry policy decisions remain distinct from a purchase attempted at a counter.
const population = engine.population as unknown as {
  mayProvision(citizen: Citizen, target?: string, staged?: RecoveryActor, routine?: Intention,
    immediate?: boolean, existingTrip?: boolean): boolean;
};
const originalGate = population.mayProvision;
population.mayProvision = function (...args) {
  const [citizen, target, staged, routine] = args;
  const allowed = originalGate.apply(this, args);
  if (!target || !marketSet.has(target)) return allowed;
  count(allowed ? 'gate.allowed' : 'gate.retry-suppressed');
  const pending = citizen.foodPurchaseRetry?.marketId === target ? citizen.foodPurchaseRetry : undefined;
  if (pending) count(`gate.pending.${allowed ? 'eligible' : 'ineligible'}`);
  if (!allowed || citizen.id === FOCAL) {
    const visible = harvest(target);
    const memory = [...((staged ?? world.recovery?.actors[citizen.id])?.failures ?? [])].reverse().find(item =>
      item.action === 'eat' && (!item.targetId || item.targetId === target));
    if (!allowed) count(`gate.${memory?.reason ?? 'UNKNOWN'}.${visible.open ? 'open' : 'closed'}.${visible.category}`);
    if (citizen.id === FOCAL && focalTrace.length < 256) {
      focalTrace.push({ kind: 'known-target-retry-gate', at: world.time, allowed, hunger: citizen.needs.hunger,
        retryAt: memory?.retryAt ?? null, rememberedReason: memory?.reason ?? null, pending: pending ?? null,
        competingRoutine: routine?.kind ?? null, diagnosticMarketTruth: visible });
    }
  }
  return allowed;
};

const recovery = engine.recovery as unknown as {
  context(id: string, failure?: ActionFailure, actor?: RecoveryActor): RecoveryContext | undefined;
};
const originalContext = recovery.context;
recovery.context = function (id, failure, actor) {
  const context = originalContext.call(this, id, failure, actor);
  if (context?.regionId !== REGION) return context;
  count('recovery.projected-context');
  for (const option of context.options) {
    if (option.kind === 'buy-known') count(`recovery.buy-option.${option.source}.${option.observedAt === world.time ? 'current' : 'previous'}`);
  }
  return context;
};

const originalFailure = engine.recovery.failureCommands;
engine.recovery.failureCommands = function (failure, previous) {
  const commands = originalFailure.call(this, failure, previous);
  const id = failure.perceivedTargetId;
  if (failure.action !== 'eat' || failure.level !== 5 || !id || !marketSet.has(id)) return commands;
  const citizen = world.citizens[failure.actorId];
  if (!citizen) return commands;
  const place = world.buildings[id]!.position;
  const distance = Math.hypot(citizen.position.x - place.x, citizen.position.y - place.y);
  const counter = citizen.position.regionId === place.regionId && distance <= 4;
  const visible = harvest(id);
  count(`failure.${counter ? 'counter' : 'other-position'}.${failure.perceivedReason}.${visible.category}`);
  if (citizen.id === FOCAL && focalTrace.length < 256) {
    focalTrace.push({ kind: 'reported-failure', at: world.time, counter, failure: failure.perceivedReason,
      actualReason: failure.trueReason, observableByActor: failure.observableByActor,
      diagnosticMarketTruth: visible });
  }
  return commands;
};

const originalResolve = engine.resolver.resolve;
engine.resolver.resolve = function (proposals) {
  const result = originalResolve.call(this, proposals);
  if (result.accepted.length) for (const proposal of proposals) {
    if (!result.accepted.includes(proposal.id)) continue;
    for (const command of proposal.commands) {
      if (command.type === 'economic.purchase' && marketSet.has(command.businessId) && availableGoods.includes(command.goodId)) {
        count(`purchases.${proposal.source}.${command.strategy ?? 'no-strategy'}`);
        count(`purchased-units.${command.goodId}`, command.quantity);
        if (world.time - start.time <= 180 && focalTrace.length < 256) {
          const totals = harvest(command.businessId);
          if (totals.fresh <= command.quantity) focalTrace.push({ kind: 'thin-stock-after-sale', at: world.time, ...totals });
        }
      } else if (command.type === 'economic.consume' && world.citizens[command.actorId]?.position.regionId === REGION) {
        count(command.pantry ? 'meals.pantry' : 'meals.carried', command.quantity);
      } else if (command.type === 'mobility.travel' && command.journey.purpose === 'shop'
        && marketSet.has(command.journey.destinationId ?? '')) {
        count(command.journey.foodStop ? 'shop-legs.consolidated' : 'shop-legs.other');
      } else if (command.type === 'citizen.update' && command.patch.foodPurchaseRetry
        && marketSet.has(command.patch.foodPurchaseRetry.marketId)) {
        count(`deferred.accepted.${command.patch.foodPurchaseRetry.reason}`);
        if (command.citizenId === FOCAL && focalTrace.length < 256) {
          focalTrace.push({ kind: 'deferred-purchase', at: world.time, ...command.patch.foodPurchaseRetry });
        }
      }
    }
  }
  return result;
};

function census() {
  let residents = 0, critical = 0, hunger = 0, criticalWithoutOwnedFood = 0, criticalWithRetry = 0, criticalWithDeferredPurchase = 0;
  for (const citizen of Object.values(world.citizens)) {
    if (!citizen.alive || citizen.position.regionId !== REGION || !isUrbanResident(world, citizen.id)) continue;
    residents++;
    hunger += citizen.needs.hunger;
    if (citizen.needs.hunger < 90) continue;
    critical++;
    const pantryId = pantryInventoryId(citizen.id, citizen.homeId);
    if (!availableGoods.some(good => freshFoodQuantity(world, citizen.id, good) || freshFoodQuantity(world, pantryId, good))) criticalWithoutOwnedFood++;
    if (world.recovery?.actors[citizen.id]?.failures.some(item => item.action === 'eat' && item.retryAt > world.time && marketSet.has(item.targetId ?? ''))) criticalWithRetry++;
    if (citizen.foodPurchaseRetry && marketSet.has(citizen.foodPurchaseRetry.marketId)) criticalWithDeferredPurchase++;
  }
  return { at: world.time, residents, critical, meanHunger: residents ? hunger / residents : null,
    criticalWithoutOwnedFood, criticalWithRetry, criticalWithDeferredPurchase, wasted: { ...world.life!.foodShelfLife!.wasteByRegion[REGION] },
    markets: marketIds.map(harvest), city: { food: { ...world.life!.stats }, journeysStarted: world.mobility!.stats.journeysStarted,
      recovery: { ...world.recovery!.stats } } };
}
const rows = [census()];
try {
  for (let hour = 1; hour <= hours; hour++) {
    engine.advance(60, { interruptible: false });
    const row = census(), window = { at: world.time, counters: counters(), shelf: row.markets };
    rows.push(row);
    tickWindows.push(window);
    console.error(JSON.stringify({ event: 'wetland-hour-observed', hour, at: row.at, residents: row.residents,
      critical: row.critical, counters: window.counters }));
    observed.clear();
  }
  assertWorldIntegrity(world);
  assertConserved(world, totals);
  assert.deepEqual(engine.bus.errors, []);
  const final = await saveHash();
  if (hours === 24 && source.runtimeSha256 === manifest.source.runtimeSha256) {
    assert.deepEqual(final, { sha256: oldEnd.portableSha256, bytes: oldEnd.portableBytes });
  }
  console.log(JSON.stringify({
    status: 'PASSED', startedAt, endedAt: new Date().toISOString(), source, seed: world.seed, region: REGION, hours,
    origin, final, startBoundary: start, historicalEnd: oldEnd, rows, tickWindows, focalTrace,
    cpuUsage: process.cpuUsage(startedCpu), processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
    provisioningMetrics: engine.population.foodMetrics(),
    note: 'Read-only diagnostic. Gate calls count decisions on selected known targets and include priority arbitration. Market truth is collected independently of perception. The failure hook counts reported failures. Purchases, meals, deferrals and mobility count accepted commands.',
  }, null, 2));
} finally {
  population.mayProvision = originalGate;
  recovery.context = originalContext;
  engine.recovery.failureCommands = originalFailure;
  engine.resolver.resolve = originalResolve;
  engine.dispose();
}
