import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  actionTerminal, assertWorldIntegrity, CheckpointStore, findMobilityRoute, freshFoodQuantity, hasPantryAccess,
  isInTransit, isMobilityRouteBlocked, isRoadBlocked, isUrbanResident, nextFoodExpiry, pantryInventoryId,
  type ActionIntent, type Citizen, type WorldState,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { BUY_FOOD_RANGE_METRES } from '../../packages/simulation/src/actions/interaction';
import { KnowledgeView } from '../../packages/simulation/src/actions/knowledge';
import { harmfulWeather } from '../../packages/simulation/src/actions/routine';
import { isMarketOpen } from '../../packages/simulation/src/economy/planning';
import { HouseholdBudgetPlanner } from '../../packages/simulation/src/food/budget';
import { ROUTINE_MEAL_MINUTES } from '../../packages/simulation/src/food/meals';
import { shelterContext } from '../../packages/simulation/src/population/shelter-context';
import { assertConserved, memorySample, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { confirmedPhase14Evidence } from './phase14-read';

const target = 'wetland';
const mealAndCheckoutMinutes = ROUTINE_MEAL_MINUTES + 1;
const [input, output, duration = '72', startDay = '2', observation = 'observe'] = process.argv.slice(2);
const hours = Number(duration), day = Number(startDay);
assert(input && output && [2, 3, 4].includes(day) && [24, 48, 72].includes(hours) && day + hours / 24 <= 5
  && ['observe', 'neutral'].includes(observation),
'Usage: phase142-wetland.ts OFFICIAL_PHASE13_DIRECTORY NEW_REPORT.jsonl [24|48|72] [2|3|4] [observe|neutral]');
const evidence = await confirmedPhase14Evidence(resolve(input));
const { manifest, boundaries } = evidence;
assert.equal(manifest.status, 'PASSED');
assert.equal(manifest.config.workload, 'phase13');
assert.equal(manifest.config.population, 3000);
assert.equal(manifest.config.seed, 'phase06-endurance-v1');
assert.equal(manifest.config.turnMinutes, 60);
const runtime = await sourceProvenance();
assert.equal(runtime.runtimeSha256, manifest.source.runtimeSha256, 'Focal diagnosis requires the exact baseline runtime');
const start = boundaries.find(row => row.index === day);
assert(start);
assert.equal(start.time, manifest.startTime + day * 1440);
const storage = new NodeCheckpointStorage(join(input, 'checkpoints'));
assert.equal(await storage.active(start.slot), start.commitId);
const file = await open(await mutableReportOutput(resolve(output)), 'wx');
const log = async (row: object) => { await file.writeFile(JSON.stringify(row) + '\n'); };
const clock = performance.now(), cpu = process.cpuUsage();
const store = new CheckpointStore(storage, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
let sim: Simulation | undefined;
const add = (tally: Record<string, number>, key: string, n = 1) => { tally[key] = (tally[key] ?? 0) + n; };
type Regional = { residents: number; hungerAtLeast90: number; meanHunger: number; householdNutrition: number };
type Environment = { id: string; condition: string; flood: number; fire: number; temperature: number };
interface ObservedHour { at: number; regions: Record<string, Regional>; weather: Environment[] }
const official = new Map<number, ObservedHour>();
for await (const { at, regions, weather } of evidence.rows<ObservedHour>('hourly')) official.set(at, { at, regions, weather });
assert.equal(official.size, 121);
try {
  await log({ kind: 'source', startedAt: new Date().toISOString(), runtime, command: process.argv.slice(1), manifest,
    start, days: { regional: [1, 5], focal: [day + 1, day + hours / 24] }, node: process.version, observation,
    driverSha256: createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex'),
    methodology: 'Critical resident endpoints use stored hunger >=90 at canonical position. An endpoint category reports the first observed barrier or condition, not its causal contribution to prior hunger. Secondary flags may overlap. Local market route checks use current static weather and capacity, and are provisional through arrival. One counterfactual clears only Wetland flood on a disposable read-only world projection for route/pantry feasibility; the canonical runtime receives the original world only.',
  });
  for (const [at, row] of official) if (at !== manifest.startTime) await log({ kind: 'regional', at,
    day: Math.ceil((at - manifest.startTime) / 1440), regions: row.regions, weather: row.weather });
  sim = await Simulation.fromCheckpoint(store, start.slot);
  assert(sim);
  const { world } = sim;
  const budget = new HouseholdBudgetPlanner(world, sim.bus);
  const check = async (boundary: (typeof boundaries)[number] | undefined) => {
    assert(boundary);
    assert.equal(world.time, boundary.time);
    assertWorldIntegrity(world);
    assertConserved(world, manifest.initialTotals);
    assert.deepEqual(sim!.bus.errors, []);
    const sha256 = createHash('sha256');
    const { bytes } = await sim!.exportSave({ write(chunk) { sha256.update(chunk); } });
    const outputSha256 = sha256.digest('hex');
    if (outputSha256 !== boundary.portableSha256 || bytes !== boundary.portableBytes) {
      assert.equal(await storage.active(boundary.slot), boundary.commitId);
      const expected = await store.load(boundary.slot);
      assert(expected);
      const compare = (actual: Record<string, unknown>, canonical: Record<string, unknown>) =>
        Object.fromEntries([...new Set([...Object.keys(actual), ...Object.keys(canonical)])]
          .filter(key => !isDeepStrictEqual(actual[key], canonical[key])).map(key => {
            const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex');
            const jsonObject = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
            const left = jsonObject(actual[key]), right = jsonObject(canonical[key]);
            const differences = [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(field => !isDeepStrictEqual(left[field], right[field]));
            return [key, { actualSha256: hash(actual[key]), officialSha256: hash(canonical[key]), countOfDifferingChildren: differences.length, firstDifferingChildren: differences.slice(0, 20) }];
          }));
      await log({ kind: 'boundary-mismatch', at: world.time, outputSha256, bytes, expected: boundary,
        worldDiff: compare(world as unknown as Record<string, unknown>, expected.world as unknown as Record<string, unknown>),
        rngDiff: compare({ ...sim!.rng.snapshot() }, { ...expected.rng }),
        schedulerDiff: compare(sim!.scheduler.snapshot() as unknown as Record<string, unknown>, expected.scheduler as unknown as Record<string, unknown>) });
      await file.sync();
    }
    assert.equal(outputSha256, boundary.portableSha256);
    assert.equal(bytes, boundary.portableBytes);
    await log({ kind: 'boundary-verified', at: world.time, sha256: outputSha256, bytes, memory: memorySample() });
    await file.sync();
  };
  await check(start);
  const validOwned = (owner: string) => Object.keys(world.life!.inventories[owner] ?? {}).reduce((sum, good) => sum
    + ((world.life!.goods[good]?.nutrition ?? 0) >= 10 ? freshFoodQuantity(world, owner, good, world.time + ROUTINE_MEAL_MINUTES) : 0), 0);
  const currentEvents = new Map<string, { at: number; reason: string; action: string; targetId?: string }[]>();
  const events: Record<string, number> = {};
  const meals = new Map<string, number>();
  const actions = sim.actions as unknown as {
    suspend(citizen: Citizen, queue: unknown, intent: ActionIntent, reason: string, ...args: unknown[]): boolean;
  };
  const suspend = actions.suspend;
  if (observation === 'observe') actions.suspend = function(citizen, queue, intent, reason, ...args) {
    const applied = suspend.call(this, citizen, queue, intent, reason, ...args);
    if (applied && citizen.position.regionId === target && (intent.type === 'buy-food' || intent.type === 'eat' || intent.purpose === 'shop')) {
      add(events, `${intent.type}:${reason}`);
      const rows = currentEvents.get(citizen.id) ?? [];
      if (rows.length < 12) rows.push({ at: world.time, reason, action: intent.type, ...(intent.targetId ? { targetId: intent.targetId } : {}) });
      currentEvents.set(citizen.id, rows);
    }
    return applied;
  };
  const offMeals = observation === 'observe' ? sim.bus.on('world.changed', event => {
    if (!event.commands.includes('economic.consume') || event.actorIds?.length !== 1) return;
    const who = world.citizens[event.actorIds[0]!];
    if (who?.position.regionId === target) meals.set(who.id, (meals.get(who.id) ?? 0) + 1);
  }) : () => {};
  const captureHour = () => {
    const at = world.time;
    const region = world.regions[target]!;
    const dry: WorldState | undefined = region.flood >= .60 ? { ...world, regions: { ...world.regions, [target]: { ...region, flood: 0 } } } : undefined;
    const stocks = Object.keys(world.life!.markets).sort().map(id => {
      const { position } = world.buildings[id]!;
      const market = world.life!.markets[id]!;
      const goods = Object.entries(market.prices).filter(([good, cents]) => (world.life!.goods[good]?.nutrition ?? 0) >= 10 && Number.isSafeInteger(cents) && cents > 0)
        .map(([good, cents]) => ({ good, cents, physical: world.life!.inventories[id]?.[good] ?? 0,
          fresh: freshFoodQuantity(world, id, good, at), validForMeal: freshFoodQuantity(world, id, good, at + mealAndCheckoutMinutes),
          fefoHeadExpiresAt: nextFoodExpiry(world, id, good) ?? 0 }));
      const viableOffers = goods.filter(good => good.validForMeal > 0 && good.fefoHeadExpiresAt > at + mealAndCheckoutMinutes);
      return { id, position, opensAt: market.opensAt, closesAt: market.closesAt, open: isMarketOpen(world, id), viableOffers, goods };
    });
    const chainGoods = ['standing-grain', 'wheat', 'flour', 'bread'];
    const localBuildingStocks = Object.values(world.buildings).filter(building => building.position.regionId === target
      && building.kind !== 'home' && chainGoods.some(id => (world.life!.inventories[building.id]?.[id] ?? 0) > 0))
      .map(building => ({ id: building.id, kind: building.kind,
        stocks: Object.fromEntries(chainGoods.map(id => [id, world.life!.inventories[building.id]?.[id] ?? 0])),
        breadFresh: freshFoodQuantity(world, building.id, 'bread'),
        businessStatus: world.economics?.businesses[building.id]?.status ?? null }));
    const freight: Record<string, number> = {};
    for (const load of Object.values(world.mobility!.shipments)) {
      if (world.buildings[load.toId]?.position.regionId !== target || !chainGoods.includes(load.goodId)) continue;
      if (load.placedAt > at - 60) add(freight, `${load.goodId}.departedUnits`, load.quantity);
      if ((load.deliveredAt ?? -1) > at - 60) add(freight, `${load.goodId}.deliveredUnits`, load.quantity);
      if (load.status !== 'in-transit') continue;
      add(freight, `${load.goodId}.inboundUnits`, load.cargoQuantity);
      if (isMobilityRouteBlocked(world, load.route)) add(freight, `${load.goodId}.inboundBlockedUnits`, load.cargoQuantity);
    }
    const market = stocks.filter(item => item.position.regionId === target);
    const localFresh = market.some(item => item.goods.some(good => good.fresh > 0));
    const localFefoViable = market.some(item => item.viableOffers.length > 0);
    const openViable = market.filter(item => item.open && item.viableOffers.length > 0);
    const foreignSupply = stocks.filter(item => item.position.regionId !== target && item.open && item.viableOffers.length > 0);
    const externalLinks = Object.values(world.mobility!.links).filter(link => link.fromRegionId === target || link.toRegionId === target)
      .map(link => ({ id: link.id, blocked: isRoadBlocked(world, link), blockedWithoutLocalFlood: dry ? isRoadBlocked(dry, link) : isRoadBlocked(world, link) }));
    const foreignSupplyAccess = foreignSupply.map(shop => {
      const route = findMobilityRoute(world, region.center, shop.position, 'person');
      const dryRoute = dry && findMobilityRoute(dry, region.center, shop.position, 'person');
      return { id: shop.id, routeFromRegionCentre: !!route && !isMobilityRouteBlocked(world, route),
        routeWithoutLocalFlood: dry ? !!dryRoute && !isMobilityRouteBlocked(dry, dryRoute) : null };
    });
    const counts: Record<string, number> = {}, flags: Record<string, number> = {}, activity: Record<string, number> = {}, suspended: Record<string, number> = {};
    const examples: Record<string, object> = {};
    let residents = 0, critical = 0;
    for (const citizen of Object.values(world.citizens)) {
      if (!citizen.alive || citizen.position.regionId !== target || !isUrbanResident(world, citizen.id)) continue;
      residents++;
      if (citizen.needs.hunger < 90) continue;
      critical++;
      add(activity, citizen.activity.kind);
      const pantry = validOwned(pantryInventoryId(citizen.id, citizen.homeId));
      const carried = validOwned(citizen.id);
      const pantryAccess = pantry > 0 && hasPantryAccess(world, citizen);
      const dryPantryAccess = !!dry && pantry > 0 && !pantryAccess && hasPantryAccess(dry, citizen);
      const danger = harmfulWeather(world, citizen);
      const standby = citizen.actionQueue?.intents.filter(intent => !actionTerminal(intent) && (intent.type === 'buy-food' || intent.type === 'eat' || intent.purpose === 'shop')) ?? [];
      for (const intent of standby) if (intent.state === 'suspended' && (intent.suspension?.retryAt ?? -1) > at) add(suspended, intent.suspension!.reason);
      if (carried > 0 || pantry > 0) add(flags, 'ownedValidFood');
      if (carried > 0 || pantryAccess) add(flags, 'ownedFoodAtPosition');
      if (dryPantryAccess) add(flags, 'pantryFailsOnlyLocalFloodInAccessProbe');
      if (danger) add(flags, 'harmfulWeather');
      if (isInTransit(world, citizen.id)) add(flags, 'inTransit');
      if (meals.has(citizen.id)) add(flags, 'isolatedConsumeNotificationInPastHour');
      if (foreignSupply.length) add(flags, 'openViableStockElsewhere');
      if (localFefoViable) add(flags, 'localFefoStock');
      if (openViable.length) add(flags, 'localOpenFefoStock');
      const view = new KnowledgeView(world, citizen);
      const viable = openViable.map(shop => {
        const distance = Math.hypot(citizen.position.x - shop.position.x, citizen.position.y - shop.position.y);
        const atCounter = distance <= BUY_FOOD_RANGE_METRES;
        const route = atCounter ? undefined : findMobilityRoute(world, citizen.position, shop.position, 'person');
        const accessibleWithoutHazardPolicy = atCounter || !!route && !isMobilityRouteBlocked(world, route);
        const dryRoute = dry && !atCounter && findMobilityRoute(dry, citizen.position, shop.position, 'person');
        const arrival = at + (route?.durationMinutes ?? 0);
        const minute = arrival % 1440;
        const expectedOpen = shop.opensAt < shop.closesAt ? minute >= shop.opensAt && minute < shop.closesAt : minute >= shop.opensAt || minute < shop.closesAt;
        const goods = shop.viableOffers.filter(good => good.fefoHeadExpiresAt > arrival + mealAndCheckoutMinutes);
        const known = view.knowsMarket(shop.id);
        const price = goods.length ? Math.min(...goods.map(good => good.cents)) : undefined;
        const affordable = price !== undefined && budget.plan(citizen, { knownMealPriceCents: price, mealNutrition: 40, ownedNutrition: 0,
          ...(route?.feeCents ? { plannedEssentialFareCents: route.feeCents } : {}) }).disposableCents >= price;
        return { id: shop.id, atCounter, distance, accessibleWithoutHazardPolicy,
          physicalPathIfOnlyLocalFloodCleared: !!dryRoute && !isMobilityRouteBlocked(dry!, dryRoute),
          pathAndPolicy: accessibleWithoutHazardPolicy && (atCounter || !danger), expectedOpen, viableThroughArrival: goods.length > 0,
          known, localOfferObserved: goods.some(good => (view.marketOffer(shop.id, good.good)?.quantity ?? 0) > 0), affordable, price };
      });
      const ownHere = carried > 0 || pantryAccess;
      const reachable = viable.filter(x => x.pathAndPolicy && x.expectedOpen && x.viableThroughArrival);
      const known = reachable.filter(x => x.known);
      const canAfford = known.filter(x => x.affordable);
      if (viable.some(x => x.physicalPathIfOnlyLocalFloodCleared && !x.accessibleWithoutHazardPolicy)) add(flags, 'localRouteFailsOnlyLocalFloodInPathProbe');
      if (viable.some(x => x.accessibleWithoutHazardPolicy && !x.pathAndPolicy)) add(flags, 'physicallyPassablePathButHarmfulWeatherTravelPolicy');
      if (known.some(x => x.localOfferObserved)) add(flags, 'currentLocalOfferObserved');
      if (pantry > 0 && !pantryAccess) add(flags, 'ownedPantryNotAccessibleHere');
      if (canAfford.length) add(flags, 'knownReachableAffordableOffer');
      const traced = currentEvents.get(citizen.id) ?? [];
      if (traced.length) add(flags, 'acceptedSuspensionObservedInPastHour');
      let category: string;
      if (ownHere) category = danger && !shelterContext(world, citizen).shelteredAtHome ? 'owned-food-hazard-at-endpoint' : 'owned-food-execution-unresolved';
      else if (dryPantryAccess) category = 'owned-pantry-flood-access';
      else if (!localFresh) category = 'no-fresh-local-shelf-stock';
      else if (!localFefoViable) category = 'local-stock-not-viable-through-meal';
      else if (!openViable.length) category = 'viable-local-stock-closed';
      else if (!reachable.length && viable.every(x => !x.pathAndPolicy)) category = 'local-supply-travel-barrier';
      else if (!reachable.length) category = 'arrival-window-or-fefo-barrier';
      else if (!known.length) category = 'reachable-stock-no-known-market';
      else if (!canAfford.length) category = 'cash-or-obligation-barrier';
      else category = 'UNKNOWN_OR_MULTIPLE';
      add(counts, category);
      if (examples[category] && (!traced.length || examples['observed-action-suspension'])) continue;
      const example = { actorId: citizen.id, at, hunger: citizen.needs.hunger, position: citizen.position, homeId: citizen.homeId,
        activity: citizen.activity, carried, pantry, pantryAccess, dryPantryAccess, danger, viable, traced,
        intent: standby.map(i => ({ id: i.id, source: i.source, type: i.type, targetId: i.targetId, state: i.state,
          parentIntentId: i.parentIntentId, priorityTier: i.priorityTier, suspension: i.suspension, attempts: i.attempts })) };
      examples[category] ??= example;
      if (traced.length) examples['observed-action-suspension'] ??= example;
    }
    const expected = official.get(at)!.regions[target]!;
    assert.equal(residents, expected.residents);
    assert.equal(critical, expected.hungerAtLeast90);
    assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), critical);
    const answer = { kind: 'wetland-hour', at, day: Math.ceil((at - manifest.startTime) / 1440), residents, critical, flood: region.flood,
      weather: region.weather.condition, fire: region.fire, categories: counts, flags, activity, suspendedIntents: suspended,
      acceptedSuspensionsInPastHour: { ...events }, localStores: market, localBuildingStocks, freight, externalLinks, foreignSupplyAccess, examples };
    currentEvents.clear(); meals.clear();
    for (const key of Object.keys(events)) delete events[key];
    return answer;
  };
  try {
    for (let hour = 1; hour <= hours; hour++) {
      const from = world.time;
      const advancedTo: number = sim.advance(60, { interruptible: false }).to;
      assert.equal(advancedTo, from + 60);
      if (observation === 'observe') await log(captureHour());
      if (hour % 24 === 0) await check(boundaries.find(row => row.time === world.time));
    }
  } finally { actions.suspend = suspend; offMeals(); budget.dispose(); }
  await log({ kind: 'completion', status: 'PASSED', at: world.time, hours, wallMs: performance.now() - clock,
    cpu: process.cpuUsage(cpu), memory: memorySample(), maxRssBytes: process.resourceUsage().maxRSS * 1024 });
  await file.sync();
} finally { sim?.dispose(); await file.close(); }
