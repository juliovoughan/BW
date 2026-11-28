import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  assertWorldIntegrity, freshFoodQuantity, PANTRY_MIN_NUTRITION, pantryInventoryId, serializeSave,
  type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import { attachPhase14Arp } from './phase14-arp';
import { attachPhase14FoodTravel } from './phase14-food-travel';

const actorId = 'npc-00003';
const marketId = 'work-coast-0001';
const seed = 'personal-goal-action-levels';
const population = 10;
type Row = Record<string, unknown> & { channel: string };

function scene(observed: boolean) {
  const sim = Simulation.create({ workload: 'phase13', seed, population, recovery: true });
  const { world } = sim;
  const citizen = () => world.citizens[actorId]!;
  const queue = () => citizen().actionQueue?.intents ?? [];
  const at = () => world.time;
  const market = world.buildings[marketId]!;
  const accountId = citizen().accountId;
  const pantryId = pantryInventoryId(actorId, citizen().homeId);
  const original = conservedTotals(world);
  const stages: { name: string; at: number; revision: number; sha256: string }[] = [];
  const events: Row[] = [];
  let foodTravel: ReturnType<typeof attachPhase14FoodTravel> | undefined;
  let arp: ReturnType<typeof attachPhase14Arp> | undefined;

  function commit(name: string, commands: WorldCommand[]) {
    const id = `phase14-pilot:${name}:${at()}`;
    assert.deepEqual(sim.resolver.resolve([{ id, source: 'phase14-pilot-fixture', priority: 100, commands }]), { accepted: [id], rejected: [] });
  }
  function boundary(name: string) {
    assertWorldIntegrity(world);
    assertConserved(world, original);
    assert.deepEqual(sim.bus.errors, []);
    stages.push({ name, at: at(), revision: world.revision,
      sha256: createHash('sha256').update(serializeSave(sim.snapshot())).digest('hex') });
  }
  function awaitState<T>(name: string, read: () => T | undefined, maxMinutes = 16): T {
    for (let elapsed = 0; elapsed <= maxMinutes; elapsed++) {
      const state = read();
      if (state !== undefined) return state;
      if (elapsed < maxMinutes) sim.advance(1, { interruptible: false });
    }
    assert.fail(`${name} absent at ${at()}; ${JSON.stringify(queue())}`);
  }
  const paidForFood = () => world.transactions.filter(tx => tx.from === accountId && tx.to === market.accountId && tx.reason.startsWith('Purchase:'));

  try {
    assert.equal(world.buildings[citizen().homeId]?.position.regionId, market.position.regionId);
    assert(freshFoodQuantity(world, marketId, 'bread') > 0);
    assert(world.accounts[accountId]!.balanceCents > world.life!.markets[marketId]!.prices.bread!);
    const origin = { ...market.position, x: market.position.x + 20 };
    const region = world.regions[origin.regionId]!;
    const removed: WorldCommand[] = [];
    for (const ownerId of [actorId, marketId, pantryId]) {
      for (const [goodId, quantity] of Object.entries(world.life!.inventories[ownerId] ?? {})) {
        if (quantity > 0 && (world.life!.goods[goodId]?.nutrition ?? 0) >= PANTRY_MIN_NUTRITION) {
          removed.push({ type: 'food.transfer', fromId: ownerId, toId: 'world', goodId, quantity });
        }
      }
    }
    commit('configure', [
      { type: 'job.assign', actorId, contract: null },
      { type: 'entity.move', actorId, to: origin, reason: 'Only fixture position. The approach itself must use MobilityEngine.' },
      { type: 'region.update', regionId: region.id, patch: { flood: 0, fire: 0, weather: { ...region.weather, condition: 'clear', stormUntil: 0 } } },
      { type: 'citizen.update', citizenId: actorId, patch: { needs: { hunger: 96, energy: 100, social: 100, safety: 100 },
        lastUpdateAt: at(), nextDecisionAt: at() + 1, activity: { kind: 'idle', startedAt: at(), until: at() } } },
      ...removed,
    ]);
    boundary('fixture-ready');
    if (observed) {
      const sample = new Set([actorId]), emit = (channel: string, fields: object) => events.push({ channel, ...structuredClone(fields) });
      foodTravel = attachPhase14FoodTravel(sim, emit, sample);
      arp = attachPhase14Arp(sim, emit, sample);
    }

    const purchase = awaitState('PNS purchase intent', () => queue().find(intent => intent.type === 'buy-food' && intent.source === 'pns'));
    assert.equal(purchase.targetId, marketId);
    assert.equal(purchase.quantity, undefined);
    boundary('purchase-planned-by-pns');

    const traveller = awaitState('active child journey', () => {
      const child = queue().find(intent => intent.parentIntentId === purchase.id && intent.type === 'travel' && intent.state === 'active');
      const journey = world.mobility!.journeys[actorId];
      return child && journey?.status === 'in-transit' ? { child, journey } : undefined;
    });
    const { child } = traveller;
    const journey = structuredClone(traveller.journey);
    assert.deepEqual(journey.origin, origin);
    assert.equal(journey.destinationId, marketId);
    assert.equal(journey.purpose, 'shop');
    assert.equal(journey.route.distanceMeters, 20);
    assert.equal(journey.progressMeters, 0);
    boundary('journey-accepted-before-physical-start');

    const suspended = awaitState('failed physical checkout', () => queue().find(intent => intent.id === purchase.id && intent.state === 'suspended'));
    assert.equal(world.mobility!.journeys[actorId]?.id, journey.id);
    assert.equal(world.mobility!.journeys[actorId]?.status, 'arrived');
    assert.deepEqual(citizen().position, market.position);
    assert.equal(freshFoodQuantity(world, marketId, 'bread'), 0);
    assert.equal(freshFoodQuantity(world, actorId, 'bread'), 0);
    assert.equal(paidForFood().length, 0);
    const suspension = structuredClone(suspended.suspension!);
    assert.equal(suspension.reason, 'ITEM_UNAVAILABLE');
    assert(suspension.dependencies?.some(dependency => dependency.kind === 'market-stock' && dependency.targetId === marketId));
    const failure = sim.recovery.actor(actorId)?.failures.at(-1);
    assert(failure && failure.id.startsWith(`${purchase.id}:failure:`));
    assert.equal(failure.reason, 'ITEM_UNAVAILABLE');
    assert.equal(suspension.retryAt, failure.retryAt);
    boundary('empty-checkout-confirmed-arp-failure');

    sim.advance(1, { interruptible: false });
    assert(at() > suspension.evidenceAfter! && at() < suspension.retryAt);
    assert.equal(queue().find(intent => intent.id === purchase.id)?.state, 'suspended');
    assert.deepEqual(citizen().position, market.position);
    assert(freshFoodQuantity(world, 'world', 'bread') > 0);
    commit('refill-at-counter', [{ type: 'food.transfer', fromId: 'world', toId: marketId, goodId: 'bread', quantity: 1 }]);
    assert.equal(queue().find(intent => intent.id === purchase.id)?.state, 'planned');
    assert.equal(freshFoodQuantity(world, marketId, 'bread'), 1);
    boundary('same-intent-woke-on-direct-observation');

    const completed = awaitState('paid purchase', () => queue().find(intent => intent.id === purchase.id && intent.state === 'completed'));
    assert(completed.finishedAt! < suspension.retryAt);
    assert.equal(freshFoodQuantity(world, marketId, 'bread'), 0);
    assert.equal(freshFoodQuantity(world, actorId, 'bread'), 1);
    const payment = paidForFood();
    assert.equal(payment.length, 1);
    assert(payment[0]!.amountCents > 0);
    assert.equal(citizen().householdFood?.spentCents, payment[0]!.amountCents);
    assert.equal(world.mobility!.journeys[actorId]?.id, journey.id);
    boundary('same-intent-paid-once');

    const travelAndFood = foodTravel?.interval(), recovery = arp?.interval();
    if (observed) {
      assert.deepEqual(travelAndFood!.observerFaults, []);
      assert.equal(recovery!.unattributedCanonicalFailures, 0);
      const focal = events.filter(row => row.actorId === actorId);
      const leg = (stage: string) => focal.filter(row => row.channel === 'travel' && row.stage === stage && row.journeyId === journey.id);
      const admitted = leg('accepted-leg'), first = leg('first-positive-progress'), arrived = leg('arrived');
      for (const rows of [admitted, first, arrived]) {
        assert.equal(rows.length, 1);
        assert.equal(rows[0]!.intentId, child.id);
        assert.equal(rows[0]!.parentIntentId, purchase.id);
      }
      assert.equal(admitted[0]!.provenance, 'ACCEPTED_COMMAND');
      assert.equal(first[0]!.positiveCoordinates, true);
      assert.equal(first[0]!.provenance, 'CANONICAL_PHYSICAL_EVENT');
      assert(Number(first[0]!.at) >= Number(admitted[0]!.at));
      assert(Number(arrived[0]!.at) >= Number(first[0]!.at));
      assert(focal.some(row => row.channel === 'food-pns' && row.quantityStatus === 'NOT_QUOTED_AT_PNS'));
      assert(focal.some(row => row.channel === 'food-budget' && row.intentId === purchase.id && row.actualBudgetResult));
      const checkout = focal.find(row => row.channel === 'food-checkout' && row.intentId === purchase.id && row.stage === 'before');
      assert.equal(checkout?.forecastRevalidationPolicy, true);
      assert.equal(checkout?.fpsInternalOffers, null);
      const failures = focal.filter(row => row.channel === 'arp-failure' && row.intentId === purchase.id);
      assert.equal(failures.length, 1);
      assert.equal(failures[0]!.reason, 'ITEM_UNAVAILABLE');
      assert.equal(failures[0]!.intentRetryAt, suspension.retryAt);
      assert.equal(failures[0]!.arpRetryAt, suspension.retryAt);
      const wake = focal.find(row => row.channel === 'arp-wake' && row.kind === 'intent-resumed' && row.intentId === purchase.id);
      assert.equal(wake?.beforeRetryAt, true);
      assert.equal((wake?.trigger as { kind?: string } | undefined)?.kind, 'market');
      const purchases = focal.filter(row => row.channel === 'food-purchase' && row.intentId === purchase.id);
      assert.equal(purchases.length, 1);
      assert.equal(purchases[0]!.quantity, 1);
      assert.equal(purchases[0]!.actualCostCents, payment[0]!.amountCents);
      assert(focal.some(row => row.channel === 'arp-outcome' && row.kind === 'intent-terminal' && row.intentId === purchase.id && row.after === 'completed'));
    } else assert.equal(events.length, 0);
    return { stages, purchaseIntentId: purchase.id, travelIntentId: child.id, journeyId: journey.id,
      suspension, actualPayment: payment[0], observed: observed ? { events, travelAndFood, recovery } : null };
  } finally { arp?.dispose(); foodTravel?.dispose(); sim.dispose(); }
}

const args = argumentsMap();
const without = scene(false), withObservers = scene(true);
const { observed, ...observedCanonical } = withObservers;
const { observed: _unobserved, ...controlCanonical } = without;
assert.deepEqual(observedCanonical, controlCanonical, 'Observers changed the canonical state, scheduler or RNG at one or more scene boundaries');
const report = { status: 'PASSED', workload: 'phase13', seed, population, actorId, marketId,
  runtime: await sourceProvenance(), observerEquivalence: true, canonical: observedCanonical, evidence: observed,
  limits: 'Controlled checkout. The only scene interventions prepare position/needs and move existing stock. PNS and the shared action queue choose and execute the journey and purchase. Internal FPS/prediction locals unavailable to method observers remain labelled as such.' };
const output = args.get('output');
if (output) {
  const destination = await mutableReportOutput(output);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, destination, stages: observedCanonical.stages.length, observerEquivalence: true }));
} else console.log(JSON.stringify(report, null, 2));
