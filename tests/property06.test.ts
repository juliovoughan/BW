import { describe, expect, it } from 'vitest';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave,
  initializeIndustry, initializeMobility, initializeProperty, housingPressure, propertyAvailableBeds,
  serializeSave, parseSave, type PropertyCommand, type PropertySettings, type SaveSnapshot,
  type WorldCommand, type WorldEventMap, type WorldState,
} from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { PropertyEngine } from '../packages/simulation/src/property';

/** A detached initial scenario supplies two genuinely contracted, located workers
 * and transfers materials from the existing finite pantry. Only the real property
 * engine, resolver and scheduler run here; the full economic chain is tested separately.
 */
function fixture(options: { workers?: number; material?: number; settings?: Partial<PropertySettings>; save?: SaveSnapshot } = {}) {
  let save = options.save;
  if (!save) {
    const source = createSimulation({ population: 24, seed: 'property06-contracts', workload: 'phase05' });
    save = source.snapshot(); source.dispose();
    save.world.time = 480;
    initializeMobility(save.world); initializeIndustry(save.world);
    initializeProperty(save.world, { constructionTickMinutes: 10, laborPerHome: 120,
      materialPerHome: 4, enableAutonomousConstruction: false, ...options.settings });
    save.scheduler = new WorldScheduler(480).snapshot();
  }
  const world = save.world, rng = RandomStreams.fromSnapshot(save.rng), scheduler = WorldScheduler.fromSnapshot(save.scheduler);
  const bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus), ctx = { world, rng, scheduler, resolver, bus };
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: `fixture:${world.time}:${world.revision}`, source: 'fixture', priority: 80, commands }]);
  const property = new PropertyEngine(ctx, { expand: (facilityId, projectId, equipmentDelta) => {
    const r = resolve([{ type: 'industry.expand', facilityId, projectId, equipmentDelta }]);
    return r.rejected.length ? { ok: false, reason: r.rejected[0]!.reason } : { ok: true };
  } });
  property.install();
  const builder = world.buildings[world.property!.builderId]!;
  if (!options.save) {
    const workers = Object.values(world.citizens).slice(0, options.workers ?? 2);
    for (const c of workers) {
      const r = resolve([
        { type: 'job.assign', actorId: c.id, contract: { actorId: c.id, workplaceId: builder.id, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' } },
        { type: 'entity.move', actorId: c.id, to: builder.position, reason: 'Initial construction crew location' },
        { type: 'citizen.update', citizenId: c.id, patch: { activity: { kind: 'working', startedAt: 480, until: 960, targetId: builder.id }, lastUpdateAt: 480, nextDecisionAt: 960 } },
      ]);
      expect(r.rejected).toEqual([]);
    }
    const material = options.material ?? 4;
    if (material) expect(resolve([
      { type: 'goods.adjust', ownerId: 'world', goodId: 'building-material', delta: -material, reason: 'Finite initial material allocation' },
      { type: 'goods.adjust', ownerId: builder.id, goodId: 'building-material', delta: material, reason: 'Finite initial material allocation' },
    ]).rejected).toEqual([]);
  }
  const advance = (n: number) => scheduler.advanceTo(world.time + n, { onTime: at => { world.time = at; } });
  return { world, property, builder, bus, resolve, advance,
    command: (command: PropertyCommand) => property.command(command),
    save: () => createSave(world, rng, scheduler), dispose: () => property.dispose() };
}
const money = (world: WorldState) => Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const material = (world: WorldState) => Object.values(world.life!.inventories).reduce((n, i) => n + (i['building-material'] ?? 0), 0)
  + Object.values(world.property!.projects).reduce((n, p) => n + p.reservedMaterial + p.materialConsumed, 0);
const firstPlot = (world: WorldState) => Object.values(world.property!.plots).find(p => p.position.regionId === 'coast')!;

describe('Phase06 property and real construction', () => {
  it('cancels ended rent immediately when a citizen departs without an active construction project', () => {
    const source = createSimulation({ population: 24, seed: 'property06-departed-rent-queue', workload: 'phase06' });
    let restored: Simulation | undefined;
    try {
      expect(Object.values(source.world.property!.projects)).toHaveLength(0);
      const actor = Object.values(source.world.citizens).find(c => source.world.accounts[c.accountId]!.balanceCents > 2 * source.world.demography!.settings.movingCostCents)!;
      const lease = Object.values(source.world.property!.leases).find(l => l.actorId === actor.id && l.status === 'active')!;
      const taskId = `property:rent:${lease.id}`;
      expect(source.scheduler.hasTask(taskId)).toBe(true);
      expect(source.demography!.depart([actor.id]).ok).toBe(true);
      expect(source.world.property!.leases[lease.id]!.status).toBe('ended');
      expect(source.scheduler.hasTask(taskId)).toBe(false);
      const saved = source.snapshot(), bytes = serializeSave(saved);
      restored = Simulation.fromSave(saved);
      expect(serializeSave(restored.snapshot())).toBe(bytes);
      source.advance(60, { interruptible: false }); restored.advance(60, { interruptible: false });
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(source.snapshot()));
      assertWorldIntegrity(source.world); expect(source.bus.errors).toEqual([]); expect(restored.bus.errors).toEqual([]);
    } finally { source.dispose(); restored?.dispose(); }
  });

  it('preserves historical ended-rent and cancelled-project tasks on load and future save/load continuity', () => {
    const historical = createSimulation({ population: 24, seed: 'property06-historical-terminal-queue', workload: 'phase06' });
    let direct: Simulation | undefined, split: Simulation | undefined, resumed: Simulation | undefined;
    try {
      expect(historical.property!.command({ type: 'property.start', kind: 'housing', investorId: 'world', plotId: firstPlot(historical.world).id }).ok).toBe(true);
      const projectId = Object.keys(historical.world.property!.projects)[0]!;
      const actor = Object.values(historical.world.citizens).find(c => historical.world.accounts[c.accountId]!.balanceCents > 2 * historical.world.demography!.settings.movingCostCents)!;
      const lease = Object.values(historical.world.property!.leases).find(l => l.actorId === actor.id && l.status === 'active')!;
      const rentTask = `property:rent:${lease.id}`, projectTask = `property:project:${projectId}`;
      // Earlier runtimes ended the canonical obligations but left these harmless
      // tasks queued until their next deadline. Reproduce that valid save with
      // real relocation/cancellation commands and the old missing synchronization.
      historical.property!.dispose();
      expect(historical.demography!.depart([actor.id]).ok).toBe(true);
      expect(historical.resolver.resolve([{ id: 'historical-terminal-obligations', source: 'historical-fixture', priority: 90, commands: [
        { type: 'property.end-lease', leaseId: lease.id },
        { type: 'property.cancel', projectId, reason: 'Historical project cancellation' },
      ] }]).rejected).toEqual([]);
      expect(historical.scheduler.hasTask(rentTask)).toBe(true); expect(historical.scheduler.hasTask(projectTask)).toBe(true);
      const fixture = historical.snapshot(), bytes = serializeSave(fixture);
      direct = Simulation.fromSave(fixture); split = Simulation.fromSave(fixture);
      expect(serializeSave(fixture)).toBe(bytes); // Input migration/activation stays pure.
      expect(serializeSave(direct.snapshot())).toBe(bytes); expect(serializeSave(split.snapshot())).toBe(bytes);
      expect(direct.scheduler.hasTask(rentTask)).toBe(true); expect(direct.scheduler.hasTask(projectTask)).toBe(true);
      direct.advance(120, { interruptible: false }); split.advance(60, { interruptible: false });
      const middle = split.snapshot(); split.dispose(); split = undefined;
      resumed = Simulation.fromSave(middle); expect(serializeSave(resumed.snapshot())).toBe(serializeSave(middle));
      resumed.advance(60, { interruptible: false });
      expect(serializeSave(resumed.snapshot())).toBe(serializeSave(direct.snapshot()));
      assertWorldIntegrity(direct.world); expect(direct.bus.errors).toEqual([]); expect(resumed.bus.errors).toEqual([]);
    } finally { historical.dispose(); direct?.dispose(); split?.dispose(); resumed?.dispose(); }
  });

  it('collects a lease once with real payment, retains arrears and never mints valuation gains', () => {
    const h = fixture({ settings: { rentPeriodMinutes: 30 } }), before = money(h.world);
    const lease = Object.values(h.world.property!.leases).find(l => !l.externalExpenseId)!;
    const actor = h.world.citizens[lease.actorId]!, owner = h.world.property!.records[lease.buildingId]!.ownerAccountId;
    const funds = h.world.accounts[actor.accountId]!.balanceCents;
    expect(h.resolve([{ type: 'money.transfer', from: actor.accountId, to: 'treasury', amountCents: funds - 100, reason: 'Initial outstanding creditor payment' }]).rejected).toEqual([]);
    const ownerBefore = h.world.accounts[owner]!.balanceCents;
    h.advance(30);
    const paid = h.world.property!.leases[lease.id]!;
    expect(paid.totalPaidCents).toBe(100); expect(paid.arrearsCents).toBe(150);
    expect(h.world.accounts[owner]!.balanceCents - ownerBefore).toBeGreaterThanOrEqual(100);
    const saved = serializeSave(h.save());
    expect(h.command({ type: 'property.collect', leaseId: lease.id }).ok).toBe(false);
    expect(serializeSave(h.save())).toBe(saved); expect(money(h.world)).toBe(before);
    expect(h.world.property!.records[lease.buildingId]!.valueCents).toBeGreaterThan(100000);
    assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]); h.dispose();
  });

  it('requires finite materials, located workers and elapsed labor before adding a persistent home', () => {
    const h = fixture(), before = { money: money(h.world), material: material(h.world), homes: Object.keys(h.world.buildings).length };
    const plot = firstPlot(h.world);
    expect(h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: plot.id }).ok).toBe(true);
    const id = Object.keys(h.world.property!.projects)[0]!;
    h.advance(1);
    expect(h.world.property!.projects[id]!.laborDone).toBe(0);
    expect(h.world.life!.inventories[h.builder.id]!['building-material']).toBe(0);
    expect(h.world.property!.projects[id]!.reservedMaterial).toBe(4);
    h.advance(59);
    expect(h.world.property!.projects[id]!.status).toBe('building');
    h.advance(1);
    const p = h.world.property!.projects[id]!;
    expect(p.status).toBe('completed'); expect(p.laborDone).toBe(120); expect(p.materialConsumed).toBe(4);
    expect(Object.keys(h.world.buildings)).toHaveLength(before.homes + 1);
    const home = h.world.buildings[p.resultBuildingId!]!;
    expect(home.ownerId).toBe('world'); expect(home.residents).toEqual([]); expect(propertyAvailableBeds(h.world, home.id)).toBe(4);
    expect(h.world.accounts[home.accountId]!.balanceCents).toBe(0);
    expect(h.world.life!.inventories[home.id]).toEqual({});
    expect(h.command({ type: 'property.tick', projectId: id }).ok).toBe(false);
    expect(money(h.world)).toBe(before.money); expect(material(h.world)).toBe(before.material);
    expect(h.world.property!.stats.constructionPaidCents).toBe(3600);
    assertWorldIntegrity(parseSave(serializeSave(h.save())).world); expect(h.bus.errors).toEqual([]); h.dispose();
  });

  it('settles elapsed services before cancellation, caps payment to real funds and never bills twice', () => {
    for (const available of [345, 45]) {
      const h = fixture(), total = money(h.world), materialBefore = material(h.world);
      expect(h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: firstPlot(h.world).id }).ok).toBe(true);
      const id = Object.keys(h.world.property!.projects)[0]!;
      h.advance(6); // Last prepared rate started at minute 481; next tick is still pending.
      const p = h.world.property!.projects[id]!;
      expect(p.laborDone).toBe(0); expect(p.laborRate).toBe(2);
      const cash = h.world.accounts.treasury!.balanceCents;
      expect(h.resolve([{ type: 'money.transfer', from: 'treasury', to: h.world.player.accountId,
        amountCents: cash - available, reason: 'Finite investor funds committed to another purpose' }]).rejected).toEqual([]);
      const labor = Math.min(10, Math.floor(available / h.world.property!.settings.constructionRateCents));
      expect(h.command({ type: 'property.cancel', projectId: id, reason: 'Investor cancelled' }).ok).toBe(true);
      const cancelled = h.world.property!.projects[id]!;
      expect(cancelled.status).toBe('cancelled'); expect(cancelled.laborDone).toBe(labor);
      expect(cancelled.paidCents).toBe(labor * 30); expect(cancelled.reservedMaterial).toBe(0);
      expect(h.world.accounts.treasury!.balanceCents).toBe(available - labor * 30);
      expect(h.world.property!.stats.constructionPaidCents).toBe(labor * 30);
      const saved = serializeSave(h.save());
      expect(h.command({ type: 'property.cancel', projectId: id, reason: 'Replay' }).ok).toBe(false);
      expect(serializeSave(h.save())).toBe(saved); expect(money(h.world)).toBe(total); expect(material(h.world)).toBe(materialBefore);
      assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]); h.dispose();
    }
  });

  it('keeps plans and pending material reservations identical across save/load and time chunks', () => {
    const h = fixture(); h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: firstPlot(h.world).id });
    h.advance(26);
    const restored = fixture({ save: parseSave(serializeSave(h.save())) });
    h.advance(50); for (let i = 0; i < 10; i++) restored.advance(5);
    expect(serializeSave(restored.save())).toBe(serializeSave(h.save()));
    expect(h.world.property!.stats.projectsCompleted).toBe(1);
    assertWorldIntegrity(h.world); assertWorldIntegrity(restored.world); h.dispose(); restored.dispose();
  });

  it('cannot produce retroactive labor after materials arrive, and blocked projects fail without losing stock', () => {
    const h = fixture({ material: 0, settings: { failureMinutes: 40 } });
    h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: firstPlot(h.world).id });
    const id = Object.keys(h.world.property!.projects)[0]!, before = material(h.world);
    h.advance(30); expect(h.world.property!.projects[id]!.laborDone).toBe(0);
    h.resolve([
      { type: 'goods.adjust', ownerId: 'world', goodId: 'building-material', delta: -2, reason: 'Finite late input transfer' },
      { type: 'goods.adjust', ownerId: h.builder.id, goodId: 'building-material', delta: 2, reason: 'Finite late input transfer' },
    ]);
    expect(h.world.property!.projects[id]!.laborDone).toBe(0);
    h.advance(20);
    const p = h.world.property!.projects[id]!;
    expect(p.status).toBe('failed'); expect(p.laborDone).toBe(0); expect(p.reservedMaterial).toBe(0);
    expect(h.world.life!.inventories[h.builder.id]!['building-material']).toBe(2);
    expect(material(h.world)).toBe(before); expect(h.world.property!.stats.materialsConsumed).toBe(0);
    assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]); h.dispose();
  });

  it('expands productive premises with the same real construction process', () => {
    const h = fixture(), target = Object.values(h.world.industry!.facilities)[0]!, b = h.world.buildings[target.buildingId]!, capacity = b.capacity, storage = target.storageCapacity;
    expect(h.command({ type: 'property.start', investorId: 'world', kind: 'productive', targetBuildingId: b.id }).ok).toBe(true);
    h.advance(61);
    expect(h.world.property!.stats.projectsCompleted).toBe(1);
    expect(h.world.buildings[b.id]!.capacity).toBe(capacity + 4);
    expect(h.world.industry!.facilities[target.id]!.storageCapacity).toBe(storage + h.world.industry!.recipes[target.recipeId]!.storageUnits);
    expect(Object.keys(h.world.industry!.facilities[target.id]!.completedExpansions)).toHaveLength(1);
    expect(h.world.property!.stats.materialsConsumed).toBe(4);
    assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]); h.dispose();
  });

  it('moves residence without teleportation, transfers ownership without changing occupancy, and rolls back invalid sales', () => {
    const h = fixture(); h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: firstPlot(h.world).id }); h.advance(61);
    const homeId = Object.values(h.world.property!.projects)[0]!.resultBuildingId!, actor = Object.values(h.world.citizens)[0]!, position = { ...actor.position }, oldHome = actor.homeId;
    expect(h.command({ type: 'property.move', actorId: actor.id, buildingId: homeId }).ok).toBe(true);
    expect(h.world.citizens[actor.id]!.position).toEqual(position);
    expect(h.world.citizens[actor.id]!.homeId).toBe(homeId); expect(h.world.life!.profiles[actor.id]!.homeId).toBe(homeId);
    expect(h.world.buildings[oldHome]!.residents).not.toContain(actor.id);
    expect(Object.values(h.world.property!.leases).filter(l => l.actorId === actor.id && l.status === 'active')).toHaveLength(1);
    const value = h.world.property!.records[homeId]!.valueCents, before = money(h.world);
    const initial = h.world.accounts[actor.accountId]!.balanceCents;
    h.resolve([{ type: 'money.transfer', from: 'treasury', to: actor.accountId, amountCents: value + 1, reason: 'Finite initial investor funding' }]);
    expect(h.command({ type: 'property.sell', buildingId: homeId, buyerId: actor.id, priceCents: value }).ok).toBe(true);
    expect(h.world.buildings[homeId]!.residents).toContain(actor.id); expect(h.world.buildings[homeId]!.ownerId).toBe(actor.id);
    expect(h.world.accounts[actor.accountId]!.balanceCents).toBe(initial + 1);
    const snapshot = serializeSave(h.save());
    expect(h.command({ type: 'property.sell', buildingId: homeId, buyerId: 'world', priceCents: value - 1 }).ok).toBe(false);
    expect(serializeSave(h.save())).toBe(snapshot); expect(money(h.world)).toBe(before);
    assertWorldIntegrity(h.world); h.dispose();
  });

  it('does not invent demand in empty regions or let a second project double-book the same crew', () => {
    const h = fixture();
    expect(housingPressure(h.world, 'island')).toBe(0);
    const plots = Object.keys(h.world.property!.plots);
    expect(h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: plots[0]! }).ok).toBe(true);
    const before = serializeSave(h.save());
    expect(h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: plots[1]! }).ok).toBe(false);
    expect(serializeSave(h.save())).toBe(before); h.dispose();
  });

  it('rolls back every residence and lease if simultaneous moves would overfill one house', () => {
    const h = fixture(); h.command({ type: 'property.start', investorId: 'world', kind: 'housing', plotId: firstPlot(h.world).id }); h.advance(61);
    const homeId = Object.values(h.world.property!.projects)[0]!.resultBuildingId!, before = serializeSave(h.save());
    const commands: WorldCommand[] = Object.keys(h.world.citizens).slice(0, 5).map(actorId => ({ type: 'property.move', actorId, buildingId: homeId }));
    expect(h.resolve(commands).rejected).toHaveLength(1);
    expect(serializeSave(h.save())).toBe(before); assertWorldIntegrity(h.world); h.dispose();
  });

  it('ends departed occupancy and gives a returning adult one fresh lease through the runtime', () => {
    const s = createSimulation({ population: 24, seed: 'property06-return', workload: 'phase06' });
    const c = Object.values(s.world.citizens).find(c => s.world.accounts[c.accountId]!.balanceCents > 2 * s.world.demography!.settings.movingCostCents)!;
    const oldHome = c.homeId, oldLease = Object.values(s.world.property!.leases).find(l => l.actorId === c.id && l.status === 'active')!;
    expect(s.demography!.depart([c.id]).ok).toBe(true);
    expect(s.world.property!.leases[oldLease.id]!.status).toBe('ended');
    assertWorldIntegrity(s.world);
    s.advance(s.world.demography!.settings.travelMinutes, { interruptible: false });
    expect(s.demography!.return([c.id], oldHome).ok).toBe(true);
    s.advance(s.world.demography!.settings.travelMinutes, { interruptible: false });
    const leases = Object.values(s.world.property!.leases).filter(l => l.actorId === c.id && l.status === 'active');
    expect(leases).toHaveLength(1); expect(leases[0]!.id).not.toBe(oldLease.id);
    expect(s.world.property!.leases[oldLease.id]!.status).toBe('ended');
    assertWorldIntegrity(parseSave(serializeSave(s.snapshot())).world); expect(s.bus.errors).toEqual([]); s.dispose();
  });
});
