import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, migrateDevelopment, parseSave, serializeSave, type LifeState, type WorldCommand } from '@blackwater/core';
import { fixtureWorld } from '../../../core/src/test-fixture';
import { EconomyEngine, EmploymentEngine, initializeEconomy, planMeal, planWorkPayment } from './index';
import { CharacterDevelopmentEngine } from '../development';

function harness() {
  const world = fixtureWorld();
  world.life = { version: 1, profiles: {}, goods: {}, inventories: {}, markets: {}, objectDefinitions: {}, objects: {}, activeActions: {}, jobs: {}, expenses: {}, lastNeedsAt: world.time, stats: { produced: 0, consumed: 0, trades: 0, wagesCents: 0, expensesCents: 0, defaultsCents: 0 } } satisfies LifeState;
  initializeEconomy(world);
  migrateDevelopment(world);
  const bus = new EventBus(), rng = new RandomStreams(world.seed), scheduler = new WorldScheduler(world.time), resolver = new StateResolver(world, bus);
  const context = { world, bus, rng, scheduler, resolver };
  const economy = new EconomyEngine(context), employment = new EmploymentEngine(context);
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const totalMoney = () => Object.values(world.accounts).reduce((sum, a) => sum + a.balanceCents, 0);
  return { ...context, economy, employment, commit, advance, totalMoney };
}

describe('real local commerce', () => {
  it('initializes finite goods and genuine vacancies once without minting cash', () => {
    const h = harness(), funds = h.totalMoney();
    const before = structuredClone(h.world.life);
    initializeEconomy(h.world);
    expect(h.world.life).toEqual(before);
    expect(h.totalMoney()).toBe(funds);
    expect(h.world.life!.inventories.world!.flour).toBeGreaterThan(0);
    expect(h.world.buildings.shop!.jobs).toBe(5);
    assertWorldIntegrity(h.world);
  });
  it('purchases move money and goods atomically, and food consumption changes real needs', () => {
    const h = harness(), before = h.totalMoney(), stock = h.world.life!.inventories.shop!.bread!;
    expect(h.economy.buy('player', 'shop', 'bread', 2)).toEqual({ ok: true });
    expect(h.world.life!.inventories.shop!.bread).toBe(stock - 2);
    expect(h.world.life!.inventories.player!.bread).toBe(3);
    expect(h.world.accounts['account:player']!.balanceCents).toBe(600);
    expect(h.economy.consume('player', 'bread').ok).toBe(true);
    expect(h.world.player.needs.hunger).toBe(0);
    expect(h.world.life!.inventories.player!.bread).toBe(2);
    expect(h.totalMoney()).toBe(before);
    expect(h.world.transactions[0]!.reason).toMatch(/^Purchase:/);
    assertWorldIntegrity(h.world);
  });
  it('rejects insufficient money, remote purchases, closed shops and fractional quantities without changes', () => {
    const h = harness();
    let snapshot = serializeSave(createSave(h.world, h.rng, h.scheduler));
    expect(h.economy.buy('player', 'shop', 'bread', 100).ok).toBe(false);
    expect(h.economy.buy('player', 'shop', 'bread', 0.5).ok).toBe(false);
    expect(serializeSave(createSave(h.world, h.rng, h.scheduler))).toBe(snapshot);
    h.world.player.position.x = 1000;
    snapshot = serializeSave(createSave(h.world, h.rng, h.scheduler));
    expect(h.economy.buy('player', 'shop', 'bread', 1).reason).toMatch(/Approach/);
    expect(serializeSave(createSave(h.world, h.rng, h.scheduler))).toBe(snapshot);
    h.world.player.position.x = 0;
    h.advance(1000);
    expect(h.economy.buy('player', 'shop', 'bread', 1).reason).toMatch(/closed/);
  });
  it('resolves two buyers competing for the final bread with no duplicated sale or payment', () => {
    const h = harness(); h.world.life!.inventories.shop!.bread = 1;
    const a = planMeal(h.world, 'alice'), b = planMeal(h.world, 'bob');
    h.world.life!.inventories.alice!.bread = 0; h.world.life!.inventories.bob!.bread = 0;
    const p1 = planMeal(h.world, 'alice'), p2 = planMeal(h.world, 'bob');
    expect(a.fed && b.fed && p1.fed && p2.fed).toBe(true);
    const before = h.totalMoney();
    const result = h.resolver.resolve([
      { id: 'a', source: 'population', priority: 1, commands: p1.commands },
      { id: 'b', source: 'population', priority: 1, commands: p2.commands },
    ]);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(h.world.life!.inventories.shop!.bread).toBe(0);
    expect(h.world.transactions).toHaveLength(1);
    expect(h.totalMoney()).toBe(before);
  });
  it('NPC meal planning consumes stock and never fabricates food in a closed empty economy', () => {
    const h = harness();
    h.world.life!.inventories.alice!.bread = 0;
    const before = h.totalMoney();
    const plan = planMeal(h.world, 'alice', ['shop']);
    expect(plan.fed).toBe(true);
    expect(h.commit(plan.commands).rejected).toEqual([]);
    expect(h.world.life!.inventories.alice!.bread).toBe(0);
    expect(h.totalMoney()).toBe(before);
    h.advance(1000);
    expect(planMeal(h.world, 'alice', ['shop'])).toEqual({ fed: false, commands: [] });
  });
  it('produces bread only by consuming recipe inputs, imports finite stocks and conserves cash', () => {
    const h = harness();
    h.world.life!.inventories.shop = { bread: 0, flour: 0, water: 0 };
    h.world.life!.inventories.world = { bread: 0, flour: 2, water: 0 };
    const before = h.totalMoney();
    h.economy.install(); h.advance(15);
    expect(h.world.life!.inventories.world!.flour).toBe(0);
    expect(h.world.life!.inventories.shop!.bread).toBe(4);
    expect(h.world.life!.inventories.shop!.flour).toBe(0);
    expect(h.totalMoney()).toBe(before);
    expect(h.world.life!.stats.produced).toBe(4);
    h.advance(180);
    expect(h.world.life!.inventories.shop!.bread).toBe(4);
    expect(h.world.life!.markets.shop!.prices.bread).toBeGreaterThan(200);
    expect(h.bus.errors).toEqual([]);
    assertWorldIntegrity(h.world);
  });
});

describe('employment and expenses', () => {
  it('hires into real vacancies and quits without corrupting reciprocal employment links', () => {
    const h = harness();
    expect(h.employment.apply('bob', 'shop').ok).toBe(true);
    expect(h.world.citizens.bob!.workplaceId).toBe('shop');
    expect(h.world.buildings.shop!.employees).toContain('bob');
    expect(h.employment.apply('bob', 'shop').ok).toBe(false);
    expect(h.employment.quit('bob').ok).toBe(true);
    expect(h.world.citizens.bob!.workplaceId).toBeUndefined();
    expect(h.world.life!.jobs.bob).toBeUndefined();
    expect(h.world.buildings.shop!.employees).not.toContain('bob');
    assertWorldIntegrity(h.world);
  });
  it('counts player contracts against vacancy capacity', () => {
    const h = harness();
    h.world.buildings.shop!.jobs = 2;
    expect(h.employment.apply('player', 'shop').ok).toBe(true);
    expect(h.employment.apply('bob', 'shop').reason).toMatch(/vacanc/);
    assertWorldIntegrity(h.world);
  });
  it('pays only elapsed shift overlap, including overnight shifts and finite employer funds', () => {
    const h = harness(); h.employment.apply('player', 'shop');
    h.advance(180);
    const first = planWorkPayment(h.world, 'player', 420, 600);
    expect(first.find(c => c.type === 'money.transfer')).toMatchObject({ amountCents: 1000 }); // available employer cash caps120min×25
    expect(h.commit(first).rejected).toEqual([]);
    expect(planWorkPayment(h.world, 'player', 420, 600)).toEqual([]);
    h.world.accounts['account:shop']!.balanceCents = 10000;
    h.world.life!.jobs.player!.startMinute = 1320; h.world.life!.jobs.player!.endMinute = 360;
    h.advance(1000);
    expect(planWorkPayment(h.world, 'player', 1300, 1500).find(c => c.type === 'money.transfer')).toMatchObject({ amountCents: 4500 });
  });
  it('settles working NPCs on resignation and prevents subsequent routine double payment', () => {
    const h = harness();
    h.world.time = 540; h.scheduler.advanceTo(540);
    h.world.citizens.alice!.activity = { kind: 'working', startedAt: 480, until: 600 };
    const before = h.world.accounts['account:alice']!.balanceCents;
    expect(h.employment.quit('alice').ok).toBe(true);
    expect(h.world.accounts['account:alice']!.balanceCents).toBe(before + 1000);
    expect(h.world.citizens.alice!.activity.kind).toBe('idle');
    expect(h.employment.quit('alice').ok).toBe(false);
    expect(h.world.accounts['account:alice']!.balanceCents).toBe(before + 1000);
    assertWorldIntegrity(h.world);
  });
  it('preserves actual shift-overlap practice on resignation through save/load without crediting a settled routine twice', () => {
    const h = harness();
    h.world.time = 540; h.scheduler.advanceTo(540);
    h.world.citizens.alice!.activity = { kind: 'working', startedAt: 470, until: 600 };
    h.world.life!.jobs.alice!.startMinute = 500; h.world.life!.jobs.alice!.endMinute = 520;
    expect(h.employment.quit('alice').ok).toBe(true);
    const evidence = h.world.life!.development!.pending;
    expect(evidence).toEqual([expect.objectContaining({ id: 'alice:routine:work:470:600:practice', actorId: 'alice', targetId: 'service', minutes: 20 })]);
    expect(evidence.some(entry => entry.kind.startsWith('social.'))).toBe(false);
    const checkpoint = parseSave(serializeSave(createSave(h.world, h.rng, h.scheduler)));
    const world = checkpoint.world, rng = RandomStreams.fromSnapshot(checkpoint.rng), scheduler = WorldScheduler.fromSnapshot(checkpoint.scheduler), bus = new EventBus(), resolver = new StateResolver(world, bus);
    const restored = { world, rng, scheduler, bus, resolver };
    const originalDevelopment = new CharacterDevelopmentEngine(h), restoredDevelopment = new CharacterDevelopmentEngine(restored);
    originalDevelopment.install(); restoredDevelopment.install();
    h.advance(0); scheduler.advanceTo(world.time);
    expect(originalDevelopment.skill('alice', 'service').xp).toBe(50);
    expect(restoredDevelopment.skill('alice', 'service').xp).toBe(50);
    expect(serializeSave(createSave(world, rng, scheduler))).toBe(serializeSave(createSave(h.world, h.rng, h.scheduler)));
    // A producer retry using the routine's stable evidence ID cannot grant practice twice.
    expect(h.commit([{ type: 'development.record', evidence: { ...evidence[0]!, at: h.world.time } }]).rejected).toEqual([]);
    h.advance(0);
    expect(originalDevelopment.skill('alice', 'service').xp).toBe(50);
    expect(h.employment.quit('alice').ok).toBe(false);
    assertWorldIntegrity(h.world); assertWorldIntegrity(world);
    originalDevelopment.dispose(); restoredDevelopment.dispose();
  });
  it('collects recurring rent once, preserves arrears without overdraft, and wakes newly created bills', () => {
    const h = harness(); h.employment.install();
    const expense = { id: 'rent', actorId: 'player', payeeAccountId: 'account:home', amountCents: 600, periodMinutes: 60, nextDueAt: 480, arrearsCents: 0 };
    expect(h.commit([{ type: 'expense.update', expense }]).rejected).toEqual([]);
    const before = h.totalMoney();
    h.advance(60);
    expect(h.world.accounts['account:player']!.balanceCents).toBe(400);
    h.advance(60);
    expect(h.world.accounts['account:player']!.balanceCents).toBe(0);
    expect(h.world.life!.expenses.rent!.arrearsCents).toBe(200);
    h.advance(60);
    expect(h.world.life!.expenses.rent!.arrearsCents).toBe(800);
    expect(h.world.life!.stats.defaultsCents).toBe(800);
    expect(h.totalMoney()).toBe(before);
    expect(h.bus.errors).toEqual([]);
    assertWorldIntegrity(h.world);
  });
  it('keeps market/expense task schedules and results exact after JSON restoration', () => {
    const a = harness();
    a.world.life!.expenses.rent = { id: 'rent', actorId: 'player', payeeAccountId: 'account:home', amountCents: 300, periodMinutes: 1440, nextDueAt: 1860, arrearsCents: 0 };
    a.economy.install(); a.employment.install(); a.advance(199);
    const save = parseSave(serializeSave(createSave(a.world, a.rng, a.scheduler)));
    const world = save.world, rng = RandomStreams.fromSnapshot(save.rng), scheduler = WorldScheduler.fromSnapshot(save.scheduler), bus = new EventBus(), resolver = new StateResolver(world, bus);
    const b = { world, rng, scheduler, bus, resolver };
    new EconomyEngine(b).install(); new EmploymentEngine(b).install();
    expect(serializeSave(createSave(world, rng, scheduler))).toBe(serializeSave(createSave(a.world, a.rng, a.scheduler)));
    a.advance(2880);
    scheduler.advanceTo(world.time + 2880, { onTime: at => { world.time = at; } });
    expect(serializeSave(createSave(world, rng, scheduler))).toBe(serializeSave(createSave(a.world, a.rng, a.scheduler)));
    expect(bus.errors).toEqual([]);
  });
});
