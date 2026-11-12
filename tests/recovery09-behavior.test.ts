import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, type WorldCommand, type WorldEventMap } from '@blackwater/core';
import type { ActionFailure, RecoveryOption } from '../packages/core/src/recovery/model';
import { EmploymentEngine, MobilityEngine, PopulationEngine, Simulation, SocialEngine } from '@blackwater/simulation';
import { createRecoveryContext } from '../packages/simulation/src/recovery/context';
import { executeRecoveryRoute } from '../packages/simulation/src/recovery/actions';

function fixture() {
  const original = Simulation.create({ seed: 'phase09-known-action-ports', population: 12, workload: 'phase06' });
  const save = original.snapshot(); original.dispose(); const world = save.world;
  world.time = 480;
  for (const region of Object.values(world.regions)) { region.weather.condition = 'clear'; region.flood = 0; region.fire = 0; }
  const actor = Object.values(world.citizens).sort((a, b) => a.id.localeCompare(b.id))[0]!;
  const shop = world.buildings[Object.keys(world.life!.markets).sort()[0]!]!;
  for (const building of Object.values(world.buildings)) building.employees = building.employees.filter(id => id !== actor.id);
  delete world.life!.jobs[actor.id]; delete actor.workplaceId; actor.occupation = 'unemployed';
  actor.position = { ...shop.position }; actor.needs = { hunger: 95, energy: 100, social: 80, safety: 100 };
  actor.activity = { kind: 'idle', startedAt: world.time, until: world.time }; actor.nextDecisionAt = world.time; actor.lastUpdateAt = world.time;
  world.life!.inventories[actor.id] = { bread: 0, cracker: 0, water: 1 };
  world.life!.inventories[shop.id]!.bread = 1;
  world.life!.markets[shop.id]!.prices.bread = 250;
  const bus = new EventBus<WorldEventMap>(), scheduler = new WorldScheduler(world.time), rng = RandomStreams.fromSnapshot(save.rng), resolver = new StateResolver(world, bus);
  const ctx = { world, bus, scheduler, rng, resolver }, employment = new EmploymentEngine(ctx), society = new SocialEngine(ctx);
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: `recovery09:${world.revision}`, source: 'recovery09-test', priority: 80, commands }]);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const money = () => Object.values(world.accounts).reduce((n, account) => n + account.balanceCents, 0);
  const route: RecoveryOption = { id: `food:${shop.id}:bread`, kind: 'buy-known', targetId: shop.id, goodId: 'bread', knownPriceCents: 250, estimatedMinutes: 20, confidence: 1, risk: 0, observedAt: world.time, source: 'observation' };
  return { world, actor, shop, ctx, resolve, advance, money, route, services: { employment, society } };
}

describe('Phase09 recovery knowledge boundary and existing action ports', () => {
  it('does not reveal remote stock, prices, employer funds or unreceived world facts', () => {
    const h = fixture(), remote = Object.values(h.world.buildings).find(building => building.kind !== 'home' && building.position.regionId !== h.actor.position.regionId)!;
    const before = createRecoveryContext(h.world, h.actor.id);
    h.world.accounts[remote.accountId]!.balanceCents = 0;
    h.world.life!.inventories[remote.id] = { bread: 999999 };
    if (h.world.life!.markets[remote.id]) h.world.life!.markets[remote.id]!.prices.bread = 1;
    h.world.society!.facts['unreceived-incident'] = { id: 'unreceived-incident', at: h.world.time, regionId: remote.position.regionId, entityIds: [remote.id], origin: 'observation', importance: 1, disclosure: 'public', transmissions: 0, claim: { type: 'incident', subjectId: remote.id, label: 'stock-publication' } };
    h.world.revision++;
    expect(createRecoveryContext(h.world, h.actor.id)).toEqual(before);
    expect(before!.options.some(option => option.targetId === remote.id)).toBe(false);
  });

  it('projects private cash and owned food but never uses a technical hidden failure as knowledge', () => {
    const h = fixture(), failure: ActionFailure = { id: 'observed-failure', actorId: h.actor.id, at: h.world.time, action: 'eat', level: 5, priority: 'CRITICAL', trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'UNKNOWN_FAILURE', observableByActor: false };
    const before = JSON.stringify(h.world), rng = h.ctx.rng.snapshot();
    const context = createRecoveryContext(h.world, h.actor.id, failure)!;
    expect(createRecoveryContext(h.world, h.actor.id, { ...failure, trueReason: 'INSUFFICIENT_FUNDS', perceivedTargetId: 'secret-provider' })).toEqual(context);
    expect(JSON.stringify(h.world)).toBe(before); expect(h.ctx.rng.snapshot()).toEqual(rng);
    h.world.accounts[h.actor.accountId]!.balanceCents = 0;
    h.world.life!.inventories[h.actor.id]!.bread = 2;
    const privateContext = createRecoveryContext(h.world, h.actor.id)!;
    expect(privateContext.cashCents).toBe(0); expect(privateContext.ownedFood.find(food => food.goodId === 'bread')?.quantity).toBe(2);
    expect(privateContext.options.some(option => option.kind === 'consume-owned')).toBe(true);
  });

  it('retains stale remote offers without refreshing their price or stock from truth', () => {
    const h = fixture(), known = createRecoveryContext(h.world, h.actor.id)!.options.find(option => option.id === h.route.id)!;
    const remoteRegion = Object.values(h.world.regions).find(region => region.id !== h.actor.position.regionId)!;
    h.actor.position = { ...remoteRegion.center };
    h.world.life!.markets[h.shop.id]!.prices.bread = 99999; h.world.life!.inventories[h.shop.id]!.bread = 0;
    const remote = createRecoveryContext(h.world, h.actor.id, undefined, { rememberedOptions: [known] })!;
    const stale = remote.options.find(option => option.id === known.id)!;
    expect(stale.knownPriceCents).toBe(250); expect(stale.observedAt).toBe(known.observedAt);
    expect(stale.requirements?.find(requirement => requirement.key.startsWith('observed-stock:'))?.satisfied).toBe(true);
  });

  it('uses the citizen’s received job belief without repairing it from the world fact', () => {
    const h = fixture(), target = Object.values(h.world.buildings).find(building => building.kind !== 'home' && building.position.regionId !== h.actor.position.regionId)!;
    const social = h.world.society!.actors[h.actor.id]!, id = `job:${target.id}:qualified-service`;
    const claim = { type: 'job-requirement' as const, workplaceId: target.id, roleId: 'qualified-service', skillId: 'service', minimumLevel: 4 };
    social.knowledge[id] = { factId: id, learnedAt: h.world.time, source: { kind: 'person', id: h.world.player.id }, certainty: .6, receivedClaim: claim, hops: 1, lastSharedDay: -1 };
    social.beliefs[id] = { factId: id, claim, confidence: .6, source: { kind: 'person', id: h.world.player.id }, updatedAt: h.world.time };
    const context = createRecoveryContext(h.world, h.actor.id)!;
    expect(context.options.find(option => option.id === `job:${target.id}`)).toMatchObject({ targetId: target.id, source: 'belief', confidence: .6 });
    h.world.society!.facts[id] = { id, at: h.world.time, regionId: target.position.regionId, entityIds: [target.id], claim: { ...claim, minimumLevel: 1 }, origin: 'institution', importance: .8, disclosure: 'public', transmissions: 0 };
    expect(createRecoveryContext(h.world, h.actor.id)).toEqual(context);
  });

  it('starts a real meal and lets the existing population completion consume it only after 20 minutes', () => {
    const h = fixture(), population = new PopulationEngine(h.ctx); population.install();
    try {
      const money = h.money(), before = h.actor.needs.hunger;
      const execution = executeRecoveryRoute(h.ctx, h.actor.id, h.route, h.services);
      expect(execution.startedAction).toBe('meal'); expect(execution.commands.some(command => command.type === 'economic.consume')).toBe(false);
      expect(h.resolve(execution.commands).rejected).toEqual([]);
      expect(h.world.life!.inventories[h.actor.id]!.bread).toBe(1); expect(h.world.citizens[h.actor.id]!.needs.hunger).toBe(before);
      h.advance(19); expect(h.world.life!.inventories[h.actor.id]!.bread).toBe(1);
      h.advance(1); expect(h.world.life!.inventories[h.actor.id]!.bread).toBe(0);
      expect(h.world.citizens[h.actor.id]!.needs.hunger).toBeLessThan(75);
      expect(h.money()).toBe(money); expect(h.ctx.bus.errors).toEqual([]);
    } finally { population.dispose(); }
  });

  it('resolves two prepared purchases for the last unit without duplicating goods or reducing hunger', () => {
    const h = fixture(), second = Object.values(h.world.citizens).find(citizen => citizen.id !== h.actor.id)!;
    second.position = { ...h.shop.position }; second.activity = { kind: 'idle', startedAt: h.world.time, until: h.world.time };
    h.world.life!.inventories[second.id] = { bread: 0, cracker: 0 };
    const money = h.money(), a = executeRecoveryRoute(h.ctx, h.actor.id, h.route, h.services), b = executeRecoveryRoute(h.ctx, second.id, h.route, h.services);
    const result = h.ctx.resolver.resolve([
      { id: 'first-last-bread', source: 'recovery09-test', priority: 80, commands: a.commands },
      { id: 'second-last-bread', source: 'recovery09-test', priority: 80, commands: b.commands },
    ]);
    expect(result.accepted).toHaveLength(1); expect(result.rejected).toHaveLength(1);
    expect((h.world.life!.inventories[h.actor.id]!.bread ?? 0) + (h.world.life!.inventories[second.id]!.bread ?? 0)).toBe(1);
    expect(h.world.life!.inventories[h.shop.id]!.bread).toBe(0); expect(h.money()).toBe(money);
    expect(h.world.citizens[h.actor.id]!.needs.hunger).toBe(95);
  });

  it('travels over the real paid network before a real entry application, which does not cure hunger', () => {
    const h = fixture(), target = Object.values(h.world.buildings).find(building => building.kind !== 'home' && !h.world.economics!.businesses[building.id] && building.jobs > 0 && building.position.regionId !== h.actor.position.regionId)!;
    target.jobs = Math.max(target.jobs, target.employees.length + 1);
    const route: RecoveryOption = { id: `job:${target.id}`, kind: 'seek-known-job', targetId: target.id, roleId: 'entry-service', estimatedMinutes: 60, confidence: 1, risk: 0, observedAt: h.world.time, source: 'knowledge' };
    const mobility = new MobilityEngine(h.ctx); mobility.install();
    try {
      const origin = { ...h.actor.position }, money = h.money();
      const travelling = executeRecoveryRoute(h.ctx, h.actor.id, route, h.services);
      expect(travelling.startedAction).toBe('travel'); expect(h.resolve(travelling.commands).rejected).toEqual([]);
      expect(h.world.citizens[h.actor.id]!.position).toEqual(origin); expect(h.world.life!.jobs[h.actor.id]).toBeUndefined();
      h.advance(travelling.nextAt - h.world.time);
      expect(h.world.mobility!.journeys[h.actor.id]!.status).toBe('arrived');
      const applied = executeRecoveryRoute(h.ctx, h.actor.id, route, h.services);
      expect(applied.state, applied.reason).toBe('completed'); expect(h.world.life!.jobs[h.actor.id]?.workplaceId).toBe(target.id);
      expect(h.world.citizens[h.actor.id]!.needs.hunger).toBeGreaterThanOrEqual(95); expect(h.money()).toBe(money);
      expect(h.ctx.bus.errors).toEqual([]);
    } finally { mobility.dispose(); }
  });

  it('reports a real route failure as important travel and cannot silently teleport to food', () => {
    const h = fixture(), target = Object.values(h.world.buildings).find(building => building.kind !== 'home' && building.position.regionId !== h.actor.position.regionId)!;
    for (const link of Object.values(h.world.mobility!.links)) link.closedUntil = h.world.time + 600;
    const before = JSON.stringify(h.world), result = executeRecoveryRoute(h.ctx, h.actor.id, { ...h.route, targetId: target.id }, h.services);
    expect(result).toMatchObject({ ok: false, state: 'failed', failureReason: 'ROUTE_BLOCKED', failedAction: 'travel', failedLevel: 4, commands: [] });
    expect(JSON.stringify(h.world)).toBe(before);
  });
});
