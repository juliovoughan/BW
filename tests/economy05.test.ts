import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, economicCatalogSchema,
  economicSettingsSchema, parseSave, serializeSave, type EconomicCommand, type EconomicSettings, type WorldCommand, type WorldEventMap, type WorldState } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { EconomyEngine } from '../packages/simulation/src/economy/economy';
import { TransportEngine } from '../packages/simulation/src/transport';
import { ObjectEngine } from '../packages/simulation/src/objects';
import { conservedTotals } from '../tools/benchmark/phase05-common';

/** Real economy/transport/scheduler/resolver, with an explicit initial one-hour labor contract fixture. */
function economyFixture(options: { flour?: number; hungry?: boolean; working?: boolean; settings?: Partial<EconomicSettings>; setup?: (world: WorldState) => void } = {}) {
  const source = createSimulation({ population: 8, workload: 'phase05', seed: 'economy05-contracts' });
  const save = source.snapshot(); source.dispose();
  const world = save.world; world.time = 480;
  world.economics!.settings = { ...world.economics!.settings, ...options.settings };
  const businessId = Object.keys(world.economics!.businesses)[0]!, business = world.economics!.businesses[businessId]!, building = world.buildings[businessId]!;
  Object.assign(business, { lastProductionAt: 480, lastReviewAt: 480, lastPriceAt: 480, nextDecisionAt: 1920, rateValidUntil: 480,
    effectiveDemand: 500, desiredFoodPerDay: 500, potentialFoodPerDay: 500, inputTarget: 0 });
  world.life!.inventories[businessId] = { ...world.life!.inventories[businessId], flour: options.flour ?? 500, bread: 0, cracker: 0 };
  for (const citizen of Object.values(world.citizens)) {
    citizen.lastUpdateAt = 480; citizen.nextDecisionAt = 540;
    citizen.needs.hunger = options.hungry ? 90 : 0; citizen.needs.energy = 100;
    if (options.hungry) world.life!.inventories[citizen.id] = { bread: 0, cracker: 0, water: 1 };
    if (building.employees.includes(citizen.id)) {
      citizen.position = { ...building.position };
      citizen.activity = { kind: options.working === false ? 'idle' : 'working', startedAt: 480, until: 540, targetId: businessId };
    }
  }
  options.setup?.(world);
  const rng = RandomStreams.fromSnapshot(save.rng), scheduler = new WorldScheduler(world.time), bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus);
  const ctx = { world, rng, scheduler, bus, resolver }, economy = new EconomyEngine(ctx), transport = new TransportEngine(ctx, { automaticReorder: false });
  economy.install(); transport.install();
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: `fixture:${world.time}:${world.revision}`, source: 'contract-fixture', priority: 80, commands }]);
  const command = (command: EconomicCommand) => economy.business(command);
  command({ type: 'economic.tick', businessId });
  return { world, businessId, building, economy, transport, scheduler, bus, advance, resolve, command, context: ctx,
    snapshot: () => createSave(world, rng, scheduler), dispose: () => { economy.dispose(); transport.dispose(); } };
}

describe('Phase05 real time/labor/resource economic contracts', () => {
  it('produces elapsed labor capacity rather than per-update batches, and does not produce without workers', () => {
    const frequent = economyFixture({ settings: { marketIntervalMinutes: 7 } }), coarse = economyFixture({ settings: { marketIntervalMinutes: 30 } }), idle = economyFixture({ working: false });
    const before = conservedTotals(frequent.world);
    frequent.advance(60); coarse.advance(60); idle.advance(60);
    expect(frequent.world.life!.inventories[frequent.businessId]!.bread).toBe(48);
    expect(coarse.world.life!.inventories[coarse.businessId]!.bread).toBe(48);
    expect(idle.world.life!.inventories[idle.businessId]!.bread).toBe(0);
    expect(frequent.world.economics!.businesses[frequent.businessId]!.rateMilliBatches).toBe(0); // scheduled labor ended
    expect(conservedTotals(frequent.world)).toEqual(before);
    for (const h of [frequent, coarse, idle]) { assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]); h.dispose(); }
  });

  it('never manufactures retroactively when flour arrives after an idle interval', () => {
    const h = economyFixture({ flour: 0 }), before = conservedTotals(h.world);
    h.advance(30); expect(h.world.life!.stats.produced).toBe(0);
    expect(h.resolve([
      { type: 'goods.adjust', ownerId: 'world', goodId: 'flour', delta: -100, reason: 'Actual input transfer for delayed-input fixture' },
      { type: 'goods.adjust', ownerId: h.businessId, goodId: 'flour', delta: 100, reason: 'Actual input transfer for delayed-input fixture' },
    ]).rejected).toEqual([]);
    expect(h.world.life!.stats.produced).toBe(0);
    h.advance(30); expect(h.world.life!.stats.produced).toBe(24);
    expect(conservedTotals(h.world)).toEqual(before); assertWorldIntegrity(h.world); h.dispose();
  });

  it('provides a bounded staff meal from produced stock, preserving food and requiring a separate eating action', () => {
    const h = economyFixture({ hungry: true, settings: { marketIntervalMinutes: 5 } }), before = conservedTotals(h.world), workers = [...h.building.employees];
    h.advance(10);
    expect(h.world.economics!.stats.staffMealsProvided).toBeGreaterThan(0);
    expect(h.world.economics!.stats.staffMealsProvided).toBeLessThanOrEqual(workers.length);
    const recipient = workers.find(id => (h.world.life!.inventories[id]?.bread ?? 0) > 0)!;
    expect(recipient).toBeTruthy(); expect(h.world.citizens[recipient]!.needs.hunger).toBe(90);
    expect(conservedTotals(h.world)).toEqual(before);
    expect(h.economy.consume(recipient, 'bread').ok).toBe(true);
    expect(h.world.citizens[recipient]!.needs.hunger).toBe(50); expect(conservedTotals(h.world)).toEqual(before);
    h.dispose();
  });

  it('rejects replayed purchases and keeps a rejected multi-command proposal fully atomic', () => {
    const h = economyFixture(), actorId = h.building.employees[0]!;
    h.advance(10);
    const purchase: EconomicCommand = { type: 'economic.purchase', businessId: h.businessId, actorId, goodId: 'bread', quantity: 1,
      sequence: h.world.economics!.businesses[h.businessId]!.saleSequence };
    expect(h.command(purchase).ok).toBe(true);
    const before = serializeSave(h.snapshot());
    expect(h.command(purchase).ok).toBe(false); expect(serializeSave(h.snapshot())).toBe(before);
    expect(h.resolve([
      { type: 'money.transfer', from: h.building.accountId, to: h.world.transport!.outsideAccountId, amountCents: 100, reason: 'Would-be payment before invalid capital expansion' },
      { type: 'economic.invest', businessId: h.businessId, ovens: 10000 },
    ]).rejected).toHaveLength(1);
    expect(serializeSave(h.snapshot())).toBe(before); h.dispose();
  });

  it('records unpaid actual work as debt once, retaining obligations through closure and save/load', () => {
    const h = economyFixture(), actorId = h.building.employees[0]!, initialFunds = h.world.accounts[h.building.accountId]!.balanceCents;
    h.resolve([{ type: 'money.transfer', from: h.building.accountId, to: h.world.transport!.outsideAccountId, amountCents: initialFunds, reason: 'Initial creditor claim in insolvency scenario' }]);
    h.advance(10);
    const payroll: EconomicCommand = { type: 'economic.payroll', businessId: h.businessId, actorId, from: 480, to: 490, workedMinutes: 10, wageCentsPerMinute: 25 };
    expect(h.command(payroll).ok).toBe(true);
    const debt = h.world.economics!.businesses[h.businessId]!.wageArrears[actorId]!;
    expect(debt).toBe(250); expect(h.command(payroll).ok).toBe(true);
    expect(h.world.economics!.businesses[h.businessId]!.wageArrears[actorId]).toBe(debt);
    expect(h.command({ type: 'economic.close', businessId: h.businessId, reason: 'Unfunded creditor fixture' }).ok).toBe(true);
    expect(h.world.life!.jobs[actorId]).toBeUndefined(); expect(h.world.buildings[h.businessId]!.employees).toEqual([]);
    const restored = parseSave(serializeSave(h.snapshot()));
    expect(restored.world.economics!.businesses[h.businessId]!.wageArrears[actorId]).toBe(debt);
    expect(restored.world.citizens[actorId]!.alive).toBe(true); assertWorldIntegrity(h.world); h.dispose();
  });

  it('requires delivered capital goods, charges installation, and preserves pending equipment until real completion', () => {
    const h = economyFixture(), initial = conservedTotals(h.world);
    expect(h.command({ type: 'economic.invest', businessId: h.businessId, ovens: 1 }).ok).toBe(false);
    expect(h.transport.import(h.businessId, 'oven', 1).ok).toBe(true);
    expect(h.transport.import(h.businessId, 'building-material', h.world.economics!.settings.materialsPerOven).ok).toBe(true);
    const eta = Math.max(...Object.values(h.world.transport!.orders).map(o => o.eta));
    h.advance(eta - h.world.time);
    expect(h.command({ type: 'economic.invest', businessId: h.businessId, ovens: 1 }).ok).toBe(true);
    const project = h.world.economics!.businesses[h.businessId]!.project!;
    expect(project.status).toBe('building'); expect(h.world.economics!.businesses[h.businessId]!.ovens).toBe(1);
    expect(h.command({ type: 'economic.complete', businessId: h.businessId, projectId: project.id }).ok).toBe(false);
    const checkpoint = parseSave(serializeSave(h.snapshot()));
    expect(checkpoint.world.economics!.businesses[h.businessId]!.project).toEqual(project);
    expect(conservedTotals(h.world)).toEqual(initial);
    h.advance(project.readyAt - h.world.time);
    expect(h.world.economics!.businesses[h.businessId]!.ovens).toBe(2);
    expect(h.world.economics!.businesses[h.businessId]!.project!.status).toBe('completed');
    expect(h.command({ type: 'economic.complete', businessId: h.businessId, projectId: project.id }).ok).toBe(false);
    expect(conservedTotals(h.world)).toEqual(initial); h.dispose();
  });

  it('validates catalogs and rejects missing economic fields instead of silently accepting incomplete saves', () => {
    expect(economicSettingsSchema.safeParse({ machineBatchesPerHour: 1 }).success).toBe(false);
    expect(economicCatalogSchema.safeParse({ version: 1, goods: [], settings: {} }).success).toBe(false);
    const h = economyFixture(), save = h.snapshot();
    Reflect.deleteProperty(save.world.economics!.businesses[h.businessId]!, 'desiredFoodPerDay');
    expect(() => parseSave(JSON.stringify(save))).toThrow(/business/); h.dispose();
  });

  it('requires vacant unfunded premises and a real investor instead of appropriating someone else’s cash or stock', () => {
    let investorId = '';
    const h = economyFixture({ setup(world) {
      const existing = Object.values(world.buildings).find(b => b.kind !== 'home')!;
      const investor = Object.values(world.citizens).sort((a,b) => world.accounts[b.accountId]!.balanceCents - world.accounts[a.accountId]!.balanceCents)[0]!;
      investorId = investor.id;
      if (investor.workplaceId) world.buildings[investor.workplaceId]!.employees = world.buildings[investor.workplaceId]!.employees.filter(id => id !== investorId);
      delete investor.workplaceId; delete world.life!.jobs[investorId]; investor.occupation = 'unemployed'; investor.goals = investor.goals.filter(g => g.kind !== 'work');
      investor.activity = { kind: 'idle', startedAt: 480, until: 540 };
      world.accounts['vacant-account'] = { id: 'vacant-account', ownerId: 'vacant-premises', balanceCents: 0 };
      world.buildings['vacant-premises'] = { ...existing, id: 'vacant-premises', name: 'Vacant initial scenario premises', kind: 'workplace',
        accountId: 'vacant-account', employees: [], residents: [], jobs: 4 };
      delete world.buildings['vacant-premises']!.ownerId;
      world.life!.inventories['vacant-premises'] = {};
      world.economics!.businesses[Object.keys(world.economics!.businesses)[0]!]!.unmetDemand = 100;
    } });
    const before = conservedTotals(h.world), command: EconomicCommand = { type: 'economic.open', premisesId: 'vacant-premises', investorId };
    h.resolve([{ type: 'money.transfer', from: h.building.accountId, to: 'vacant-account', amountCents: 100, reason: 'Existing premises capital belongs to its previous operator' }]);
    expect(h.command(command).ok).toBe(false);
    h.resolve([{ type: 'money.transfer', from: 'vacant-account', to: h.building.accountId, amountCents: 100, reason: 'Previous operator withdraws own capital' }]);
    h.resolve([
      { type: 'goods.adjust', ownerId: investorId, goodId: 'bread', delta: -1, reason: 'Existing physical stock at premises' },
      { type: 'goods.adjust', ownerId: 'vacant-premises', goodId: 'bread', delta: 1, reason: 'Existing physical stock at premises' },
    ]);
    expect(h.command(command).ok).toBe(false);
    h.resolve([
      { type: 'goods.adjust', ownerId: 'vacant-premises', goodId: 'bread', delta: -1, reason: 'Previous stock is removed before entry' },
      { type: 'goods.adjust', ownerId: investorId, goodId: 'bread', delta: 1, reason: 'Previous stock is removed before entry' },
    ]);
    const routeId = `route:outside:${h.world.buildings['vacant-premises']!.position.regionId}`, closedUntil = h.world.time + 500;
    expect(h.transport.closeRoute(routeId, closedUntil).ok).toBe(true);
    expect(h.command(command).ok).toBe(true);
    expect(h.world.economics!.businesses['vacant-premises']!.ownerId).toBe(investorId);
    expect(h.world.economics!.businesses['vacant-premises']!.ovens).toBe(0);
    expect(h.world.economics!.businesses['vacant-premises']!.project).toBeUndefined();
    expect(h.transport.import('vacant-premises', 'oven', 1).ok).toBe(true);
    expect(h.transport.import('vacant-premises', 'building-material', h.world.economics!.settings.materialsPerOven).ok).toBe(true);
    const eta = Math.max(...Object.values(h.world.transport!.orders).map(o => o.eta));
    h.advance(eta - h.world.time);
    expect(h.world.life!.inventories['vacant-premises']?.oven ?? 0).toBe(0);
    expect(Object.values(h.world.transport!.orders).every(o => o.status === 'in-transit')).toBe(true);
    expect(h.command({ type: 'economic.invest', businessId: 'vacant-premises', ovens: 1 }).ok).toBe(false);
    h.advance(closedUntil - h.world.time);
    expect(h.world.life!.inventories['vacant-premises']!.oven).toBe(1);
    expect(h.command({ type: 'economic.invest', businessId: 'vacant-premises', ovens: 1 }).ok).toBe(true);
    const readyAt = h.world.economics!.businesses['vacant-premises']!.project!.readyAt;
    h.advance(readyAt - h.world.time);
    expect(h.world.economics!.businesses['vacant-premises']!.ovens).toBe(1);
    expect(h.world.economics!.businesses['vacant-premises']!.project!.status).toBe('completed');
    expect(conservedTotals(h.world)).toEqual(before); assertWorldIntegrity(h.world); h.dispose();
  });

  it('settles interrupted object work and returns an unconsumed prepared meal on closure', () => {
    const work = economyFixture({ working: false }), actorId = work.building.employees[0]!, objects = new ObjectEngine(work.context);
    objects.install();
    const workstation = work.world.life!.objects[`object:${work.businessId}:workstation`]!;
    work.resolve([{ type: 'entity.move', actorId, to: workstation.position, reason: 'Employee approaches actual workstation' }]);
    const cash = work.world.accounts[work.world.citizens[actorId]!.accountId]!.balanceCents;
    const use = objects.use(actorId, workstation.id, 'work'); expect(use.ok).toBe(true);
    work.advance(10);
    expect(work.command({ type: 'economic.close', businessId: work.businessId, reason: 'Operator closes while real work is underway' }).ok).toBe(true);
    expect(work.world.accounts[work.world.citizens[actorId]!.accountId]!.balanceCents - cash).toBe(250);
    expect(work.world.life!.development!.pending).toContainEqual(expect.objectContaining({ id: `${use.actionId}:practice`, minutes: 10, cause: 'system' }));
    expect(work.world.life!.activeActions[actorId]).toBeUndefined(); expect(work.world.life!.jobs[actorId]).toBeUndefined();
    assertWorldIntegrity(work.world); objects.dispose(); work.dispose();

    const meal = economyFixture({ working: false }), dinerId = meal.building.employees[0]!, kitchen = meal.world.life!.objects['object:public:fridge']!, mealObjects = new ObjectEngine(meal.context);
    mealObjects.install(); meal.resolve([{ type: 'entity.move', actorId: dinerId, to: kitchen.position, reason: 'Employee prepares an owned meal' }]);
    const initial = conservedTotals(meal.world), initialBread = meal.world.life!.inventories[dinerId]!.bread;
    expect(mealObjects.use(dinerId, kitchen.id, 'eat').ok).toBe(true);
    meal.advance(5);
    expect(meal.command({ type: 'economic.close', businessId: meal.businessId, reason: 'Closure interrupts preparation rather than consuming it' }).ok).toBe(true);
    expect(meal.world.life!.inventories[dinerId]!.bread).toBe(initialBread);
    expect(meal.world.life!.activeActions[dinerId]).toBeUndefined(); expect(meal.world.life!.stats.consumed).toBe(0);
    expect(conservedTotals(meal.world)).toEqual(initial); assertWorldIntegrity(meal.world); mealObjects.dispose(); meal.dispose();
  });

  it('escapes a food-production labor trap through actual autonomous work and earned meals', () => {
    const source = createSimulation({ population: 8, workload: 'phase05', seed: 'food-provisioning-loop' }), save = source.snapshot(); source.dispose();
    for (const c of Object.values(save.world.citizens)) {
      c.needs.hunger = 90; c.needs.energy = 90;
      c.activity = { kind: 'idle', startedAt: save.world.time, until: save.world.time };
      c.lastUpdateAt = save.world.time; c.nextDecisionAt = save.world.time;
      save.world.life!.inventories[c.id]!.bread = 0;
    }
    for (const id of Object.keys(save.world.life!.markets)) save.world.life!.inventories[id]!.bread = 0;
    const s = Simulation.fromSave(save), initial = conservedTotals(s.world);
    s.advance(240, { interruptible: false });
    expect(s.world.economics!.stats.staffMealsProvided).toBeGreaterThan(0);
    expect(s.world.life!.stats.produced).toBeGreaterThan(0); expect(s.world.life!.stats.consumed).toBeGreaterThan(0);
    expect(s.world.citizens['npc-00001']!.needs.hunger).toBeLessThan(70);
    expect(conservedTotals(s.world)).toEqual(initial); expect(s.bus.errors).toEqual([]); assertWorldIntegrity(s.world); s.dispose();
  });
});
