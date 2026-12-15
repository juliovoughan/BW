/** Phase 15.9: scenario inputs only; no game rule or state patched during the run. */
import assert from 'node:assert/strict';
import { assertWorldIntegrity, FORESTRY, householdPantryId, REPAIR_MINUTES, REPAIR_PART,
  SERVICE_LIFE, WATER_CLIENTS, WATER_ENDOWMENT, type WorldCommand } from '@blackwater/core';
import { Simulation, seedLifeCycleScenario } from '@blackwater/simulation';
import { assertConserved, conservedTotals, residentIds } from '../benchmark/phase05-common';

export const seed = 'phase151-households';
const [, workshop] = WATER_CLIENTS;
function resolve(s: Simulation, commands: WorldCommand[]) {
  return s.resolver.resolve([{ id: 'fixture:' + s.world.revision, source: 'criterion', priority: 50, commands }]);
}
function stage(s: Simulation, actorId: string, buildingId: string) {
  const to = { ...s.world.buildings[buildingId]!.position };
  assert.deepEqual(resolve(s, [{ type: 'entity.move', actorId, to, reason: 'walking' }]).rejected, []);
}
function transfer(from: string, to: string, goodId: string, n: number): WorldCommand[] {
  assert.ok(n >= 0 && Number.isSafeInteger(n));
  if (!n) return [];
  const reason = '15.9 controlled finite relocation';
  return [{ type: 'goods.adjust', ownerId: from, goodId, delta: -n, reason },
    { type: 'goods.adjust', ownerId: to, goodId, delta: n, reason }];
}
function family(s: Simulation) {
  const w = s.world, home = w.buildings['home-coast-0001']!, [founder, guest] = home.residents;
  assert.ok(founder && guest);
  stage(s, founder, home.id); stage(s, guest, home.id);
  assert.ok(s.household({ type: 'household.create', actorId: founder }).ok);
  const householdId = w.households!.membership[founder]!, pantry = householdPantryId(householdId);
  assert.equal(s.household({ type: 'household.join', actorId: guest, householdId }).ok, false);
  assert.ok(s.household({ type: 'household.invite', actorId: founder, guestId: guest }).ok);
  assert.ok(s.household({ type: 'household.join', actorId: guest, householdId }).ok);
  const bread = { goodId: 'bread', quantity: 1 }, prior = w.life!.inventories[guest]?.bread ?? 0;
  assert.ok(s.household({ type: 'household.store', actorId: founder, ...bread }).ok);
  assert.equal(w.life!.inventories[pantry]?.bread, 1);
  assert.ok(s.household({ type: 'household.withdraw', actorId: guest, ...bread }).ok);
  assert.equal(w.life!.inventories[pantry]?.bread ?? 0, 0);
  assert.equal(w.life!.inventories[guest]?.bread, prior + 1);

  const actorId = w.player.id;
  const organizationId = s.organization({ type: 'organization.create', actorId, name: 'Cooperativa conjunta' }).organizationId!;
  const org = { actorId, organizationId };
  assert.ok(s.organization({ type: 'organization.add-member', ...org, memberId: founder }).ok);
  assert.ok(s.organization({ type: 'organization.contribute-money', ...org, amountCents: 500 }).ok);
  assert.ok(s.organization({ type: 'organization.transfer-authority', ...org, memberId: founder }).ok);
  assert.equal(w.organizations!.groups[organizationId]!.stewardId, founder);
  const cycle = seedLifeCycleScenario(s.lifeCycle!, w, { birthOffsets: [120], transitionOffsets: [121] });
  assert.deepEqual(cycle.shortfall, { births: 0, transitions: 0 });
  return { organizationId, householdId, birth: cycle.births[0]!, minor: cycle.dependents[0]! };
}
function clinic(s: Simulation) {
  const w = s.world, def = Object.values(w.services!.definitions)[0]!, b = w.buildings[def.buildingId]!;
  assert.equal(b.kind, 'clinic');
  const entry = Object.values(w.spaces!.entrances).find(e => e.buildingId === b.id && e.from === null)!;
  const worker = [...b.employees].sort()[0]!;
  const patient = Object.keys(w.citizens).sort().find(id => !b.employees.includes(id) && w.life!.jobs[id]?.workplaceId !== b.id
    && w.accounts[w.citizens[id]!.accountId]!.balanceCents >= def.priceCents)!;
  stage(s, worker, b.id); stage(s, patient, b.id);
  assert.ok(s.spaces!.request([{ actorId: patient, entranceId: entry.id }])[0]!.ok);
  assert.ok(s.injure(patient, 1).ok);
  const cancelled = s.requestCare(patient, worker).bookingId!;
  assert.ok(s.cancelService(cancelled).ok);
  const booking = s.requestCare(patient, worker).bookingId!;
  assert.ok(booking && booking !== cancelled);
  assert.equal(s.requestCare(patient, worker).ok, false);
  return { booking, cancelled, price: def.priceCents };
}
function meter(s: Simulation) {
  const industry = s.world.industry!, water = industry.water!, sites = industry.facilities;
  const forest = sites[FORESTRY]!, wear = forest.machineWear!;
  const used = WATER_CLIENTS.reduce((n, id) => n + sites[id]!.totalBatches, 0);
  assert.equal(WATER_CLIENTS.reduce((n, id) => n + water.available[id]!, water.reserve + used), WATER_ENDOWMENT);
  // Only slot 1 wears. The other slots return after the second failure.
  const pilotBatches = Math.min(forest.totalBatches, 2 * SERVICE_LIFE);
  assert.equal(pilotBatches + wear.condition, SERVICE_LIFE * (1 + wear.repairs));
  const credits = WATER_CLIENTS.map(id => sites[id]!.productionCredit);
  const parts = industry.consumedGoods[REPAIR_PART] ?? 0;
  if (!water.online) for (const id of WATER_CLIENTS) {
    assert.equal(sites[id]!.rateMilliBatches, 0);
    assert.equal(sites[id]!.inputBudget, 0);
  }
  return { credits, parts, forest: forest.totalBatches, workshop: sites[workshop]!.totalBatches, farm: sites['industry:farm']!.totalBatches,
    reserve: water.reserve, available: { ...water.available }, online: water.online, used, condition: wear.condition, repairs: wear.repairs };
}
export function start(population: number) {
  const base = Simulation.create({ workload: 'phase13', seed, population, spaces: true, households: true, organizations: true,
    lifeCycle: true, machineWear: true, beliefRevision: true, water: true });
  const save = base.snapshot(); base.dispose();
  // The generator lacks a clinic. As in 15.4/5, convert an existing staffed public shop before provisioning services.
  const shop = Object.values(save.world.spaces!.spaces).sort((a, b) => a.id < b.id ? -1 : 1)
    .find(r => r.access.includes('public') && save.world.buildings[r.buildingId]?.kind === 'shop')!;
  save.world.buildings[shop.buildingId]!.kind = 'clinic';
  const s = Simulation.fromSave(save, { services: true, care: true }), w = s.world, initial = conservedTotals(w);
  const placeId = Object.keys(w.life!.markets).sort().find(id => !!w.buildings[id])!;
  const remote = Object.keys(w.citizens).sort().find(id => w.citizens[id]!.position.regionId !== w.buildings[placeId]!.position.regionId)!;
  assert.ok(remote && w.society!.beliefRevision);
  const revision = w.revision;
  assert.equal(resolve(s, [{ type: 'social.observe-place', placeId, witnessIds: [remote] }]).rejected.length, 1);
  assert.equal(w.revision, revision);
  const spares = w.life!.inventories[FORESTRY]!['industry-machine']! - 1;
  assert.deepEqual(resolve(s, [...transfer(FORESTRY, 'world', 'industry-machine', spares), ...transfer('world', FORESTRY, REPAIR_PART, 1)]).rejected, []);
  const ctx = { initial, origin: w.time, ...family(s), ...clinic(s), spares,
    dry: 0, cut: 0, restored: 0, sparesAt: 0, during: meter(s), meterBefore: meter(s) };
  return { s, ctx };
}
export type Scenario = ReturnType<typeof start>['ctx'];

export function step(s: Simulation, c: Scenario, h: number) {
  s.advance(60, { interruptible: false });
  const w = s.world;
  assert.equal(w.time, c.origin + 60 * h);
  assert.deepEqual(s.bus.errors, []);
  const now = meter(s);
  const refill = (facilityId: string, units: number, sequence: number) => {
    const cmd = { type: 'industry.water-refill' as const, facilityId, units, sequence };
    assert.ok(s.industry!.command(cmd).ok);
    assert.equal(s.industry!.command(cmd).ok, false);
  };
  if (!c.dry && !now.available[FORESTRY]) {
    assert.equal(now.forest, 8);
    c.dry = h;
    refill(FORESTRY, SERVICE_LIFE - 8, 1); refill(workshop, 2040, 2);
    assert.equal(meter(s).forest, now.forest);
  } else if (!c.cut && !now.condition) {
    assert.ok(c.dry && !now.available[FORESTRY]);
    assert.equal(now.forest, SERVICE_LIFE);
    assert.ok(s.industry!.command({ type: 'industry.water-switch', online: false, sequence: 3 }).ok);
    const repair = { type: 'industry.repair-start' as const, facilityId: FORESTRY, attempt: 1 };
    assert.ok(s.industry!.command(repair).ok);
    assert.equal(s.industry!.command(repair).ok, false);
    assert.equal(w.industry!.facilities[FORESTRY]!.machineWear!.pending?.dueAt, w.time + REPAIR_MINUTES);
    c.cut = h; c.during = meter(s);
  } else if (c.cut && !c.restored) {
    assert.equal(now.online, false);
    assert.deepEqual(now.credits, c.during.credits);
    assert.equal(now.parts, c.during.parts + 1);
    assert.equal(now.forest, c.during.forest); assert.equal(now.workshop, c.during.workshop);
    assert.deepEqual(now.available, c.during.available);
    assert.equal(now.repairs, 1); assert.equal(now.condition, SERVICE_LIFE);
    if (h === c.cut + 24) {
      assert.ok(now.farm > c.during.farm);
      assert.ok(s.industry!.command({ type: 'industry.water-switch', online: true, sequence: 4 }).ok);
      refill(FORESTRY, now.reserve, 5);
      assert.equal(meter(s).used, now.used);
      c.restored = h;
    }
  }
  if (c.restored && !c.sparesAt && !now.condition) {
    assert.equal(now.forest, 2 * SERVICE_LIFE);
    // Do not turn a finite one-machine fixture into a two-month production freeze.
    assert.deepEqual(resolve(s, transfer('world', FORESTRY, 'industry-machine', c.spares)).rejected, []);
    c.sparesAt = h;
  }
  for (const id of WATER_CLIENTS) {
    const total = id === FORESTRY ? 'forest' : 'workshop';
    assert.equal(c.meterBefore.available[id]! - now.available[id]!, now[total] - c.meterBefore[total]);
  }
  c.meterBefore = meter(s);
}

export function inspect(s: Simulation, c: Scenario, h: number, final: boolean) {
  const w = s.world, life = w.lifeCycle!, care = w.care!, svc = w.services!, beliefs = w.society!.beliefRevision!;
  assert.equal(w.time, c.origin + h * 60);
  assertWorldIntegrity(w); assertConserved(w, c.initial);
  assert.deepEqual(s.bus.errors, []);
  const org = w.organizations!.groups[c.organizationId]!;
  const contribution = w.transactions.filter(t => t.reason === 'Contribution: ' + c.organizationId);
  assert.equal(contribution.length, 1); assert.equal(contribution[0]!.amountCents, 500);
  assert.equal(w.accounts[org.accountId]!.balanceCents, 500);
  const signals = s.lifeCycle!.signals();
  assert.equal(signals.overdueBirths + signals.overdueTransitions + signals.invalidGuardians, 0);
  if (h >= 3) {
    assert.ok(life.births[c.birth]!.childId);
    assert.equal(life.stats.births, 1); assert.equal(life.stats.adultTransitions, 1);
    assert.equal(life.dependents[c.minor]!.status, 'adult');
  }
  assert.equal(svc.bookings[c.cancelled]!.status, 'cancelled');
  const charges = w.transactions.filter(t => t.reason.startsWith('Service: '));
  assert.equal(charges.length, svc.stats.completed);
  assert.equal(charges.length, care.stats.treated);
  assert.equal(svc.stats.chargedCents, charges.length * c.price);
  if (h >= 1) {
    assert.equal(svc.bookings[c.booking]!.status, 'completed');
    assert.equal(charges.length, 1);
    assert.equal(charges[0]!.reason, 'Service: ' + c.booking);
    assert.equal(charges[0]!.amountCents, c.price);
    assert.equal(Object.values(care.injuries).filter(i => i.treatedBy === c.booking).length, 1);
  }
  let direct = 0, reports = 0;
  for (const actor of Object.values(w.society!.actors)) {
    for (const b of Object.values(actor.placeBeliefs ?? {})) {
      const m = w.life!.markets[b.placeId]!, minute = b.observedAt % 1440;
      const closed = w.economics!.businesses[b.placeId]?.closedAt;
      assert.ok(b.observedAt <= b.receivedAt && b.receivedAt <= w.time);
      assert.equal(b.open, (closed === undefined || b.observedAt < closed) && (m.opensAt < m.closesAt
        ? minute >= m.opensAt && minute < m.closesAt : minute >= m.opensAt || minute < m.closesAt));
      if (b.hops) reports++; else direct++;
    }
  }
  const industry = meter(s);
  if (final) {
    assert.ok(c.dry && c.cut > c.dry && c.restored === c.cut + 24 && industry.online);
    assert.equal(industry.repairs, 1);
    assert.equal(industry.parts, 1);
    assert.equal(w.industry!.facilities[FORESTRY]!.machineWear!.attempts, 1);
    assert.ok(c.sparesAt > c.restored && industry.forest > 2 * SERVICE_LIFE);
    assert.ok(industry.forest > c.during.forest && industry.workshop > c.during.workshop);
    assert.equal(care.stats.healed, 1);
    assert.equal(svc.stats.cancelled, 1); assert.equal(svc.stats.booked, 2);
    assert.ok(beliefs.observations > 0 && beliefs.corrections > 0 && beliefs.reports > 0);
  }
  const residents = residentIds(w);
  return { hour: h, residents: residents.length, hunger90: residents.filter(id => w.citizens[id]!.needs.hunger >= 90).length,
    contributionCents: contribution[0]!.amountCents, pantryTransfers: 2, householdPresent: Object.values(w.households!.membership).includes(c.householdId),
    lifecycle: { ...life.stats, ...signals }, services: { ...svc.stats }, care: { ...care.stats }, charges: charges.length,
    beliefs: { ...beliefs, directHeld: direct, reportsHeld: reports }, industry,
    dry: c.dry, cut: c.cut, restored: c.restored, sparesAt: c.sparesAt, busErrors: s.bus.errors.length };
}
