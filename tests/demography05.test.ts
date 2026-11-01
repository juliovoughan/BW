import { describe, it, expect } from 'vitest';
import { assertWorldIntegrity, availableHousingCapacity, isUrbanResident, parseSave, projectDevelopmentMirrors, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

const totalMoney = (s: Simulation) => Object.values(s.world.accounts).reduce((n,a) => n + a.balanceCents,0);
describe('real demographic transactions and inactive exterior citizens', () => {
  it('releases jobs/housing, pays fares, preserves identity/social state and resumes a return trip after save/load', () => {
    const s = createSimulation({ population: 12, seed: 'migration-continuity', workload: 'phase05' }), id = 'npc-00001';
    const original = structuredClone(s.world.citizens[id]!), funds = totalMoney(s);
    expect(s.demography!.depart([id]).ok).toBe(true);
    expect(isUrbanResident(s.world,id)).toBe(false);
    expect(s.world.citizens[id]!.alive).toBe(true); expect(s.world.life!.jobs[id]).toBeUndefined();
    expect(s.world.buildings[original.homeId]!.residents).not.toContain(id);
    expect(s.world.citizens[id]!.memories).toEqual(original.memories);
    expect(s.world.citizens[id]!.relationships).toEqual(original.relationships);
    assertWorldIntegrity(s.world); s.advance(721,{interruptible:false});
    expect(s.world.demography!.residency[id]!.status).toBe('outside');
    const decisions = s.world.citizens[id]!.nextDecisionAt; s.advance(60,{interruptible:false}); expect(s.world.citizens[id]!.nextDecisionAt).toBe(decisions);
    expect(s.demography!.return([id],original.homeId).ok).toBe(true);
    const restored = Simulation.fromSave(parseSave(serializeSave(s.snapshot())));
    s.advance(800,{interruptible:false}); restored.advance(800,{interruptible:false});
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(s.snapshot()));
    expect(isUrbanResident(s.world,id)).toBe(true); expect(s.world.citizens[id]!.brain).toBe('individual');
    expect(s.world.buildings[original.homeId]!.residents).toContain(id); expect(totalMoney(s)).toBe(funds);
    assertWorldIntegrity(s.world); s.dispose(); restored.dispose();
  });
  it('rejects lack of consent and unaffordable moves atomically, without making an adult dead', () => {
    const s = createSimulation({population:8,workload:'phase05'}), id='npc-00002', c=s.world.citizens[id]!;
    const balance=s.world.accounts[c.accountId]!.balanceCents;
    s.resolver.resolve([{id:'initial-cash-restriction',source:'scenario',priority:1,commands:[{type:'money.transfer',from:c.accountId,to:s.world.transport!.outsideAccountId,amountCents:balance,reason:'Scenario external obligation'}]}]);
    const before=serializeSave(s.snapshot());
    expect(s.demography!.depart([id],[]).ok).toBe(false); expect(s.demography!.depart([id]).ok).toBe(false);
    expect(serializeSave(s.snapshot())).toBe(before); expect(c.alive).toBe(true); assertWorldIntegrity(s.world); s.dispose();
  });
  it('recreates an emptied population cohort on return and never revives a dead traveller', () => {
    const s=createSimulation({population:2,workload:'phase05'}), ids=Object.keys(s.world.citizens), home=s.world.citizens[ids[0]!]!.homeId;
    expect(s.demography!.depart(ids).ok).toBe(true); s.advance(800,{interruptible:false});
    expect(Object.values(s.population.brainCounts()).reduce((n,x)=>n+x,0)).toBe(0);
    expect(s.demography!.return([ids[0]!],home).ok).toBe(true);
    s.resolver.resolve([{id:'traveller-death',source:'scenario',priority:1,commands:[{type:'citizen.die',citizenId:ids[0]!,cause:'test incident during travel'}]}]);
    s.advance(800,{interruptible:false}); expect(s.world.citizens[ids[0]!]!.alive).toBe(false);
    expect(s.world.buildings[home]!.residents).not.toContain(ids[0]);
    expect(s.demography!.return([ids[1]!],home).ok).toBe(true); s.advance(800,{interruptible:false});
    expect(Object.values(s.population.brainCounts()).reduce((n,x)=>n+x,0)).toBe(1); assertWorldIntegrity(s.world); s.dispose();
  });
  it('retains prepared food, partial reading practice and expenses across interrupted object actions and return', () => {
    const s = createSimulation({ population: 4, seed: 'migration-object-continuity', workload: 'phase05' }), id = 'npc-00001', citizen = s.world.citizens[id]!, home = citizen.homeId;
    const fridge = Object.values(s.world.life!.objects).find(o => o.buildingId === home && o.definitionId === 'fridge')!;
    const book = Object.values(s.world.life!.objects).find(o => o.definitionId === 'bookshelf')!;
    const position = (objectId: string) => {
      const object = s.world.life!.objects[objectId]!;
      const result = s.resolver.resolve([{ id: `prepare-object:${s.world.revision}`, source: 'scenario', priority: 1, commands: [
        { type: 'citizen.update', citizenId: id, patch: { activity: { kind: 'idle', startedAt: s.world.time, until: s.world.time }, nextDecisionAt: s.world.time + 60 } },
        { type: 'entity.move', actorId: id, to: { ...object.position }, reason: 'Scenario approaches existing object' },
      ] }]); expect(result.rejected).toEqual([]);
    };
    position(fridge.id); const bread = s.world.life!.inventories[id]!.bread!;
    expect(s.objects.use(id, fridge.id, 'eat').ok).toBe(true);
    expect(s.world.life!.inventories[id]!.bread).toBe(bread - 1);
    expect(s.demography!.depart([id]).ok).toBe(true);
    expect(s.world.life!.inventories[id]!.bread).toBe(bread);
    expect(s.world.life!.activeActions[id]).toBeUndefined(); expect(s.world.life!.objects[fridge.id]!.reservedBy).toBeUndefined();
    expect(s.scheduler.pending.some(t => t.kind === 'objects.complete' && typeof t.payload === 'object' && t.payload && !Array.isArray(t.payload) && t.payload.actorId === id)).toBe(false);
    expect(s.objects.available(id, book.id)).toEqual([]);
    s.advance(721, { interruptible: false }); expect(s.demography!.return([id], home).ok).toBe(true); s.advance(721, { interruptible: false });
    position(book.id); const reading = s.objects.use(id, book.id, 'read'); expect(reading.ok).toBe(true);
    s.advance(15, { interruptible: false }); const xp = s.world.life!.development!.actors[id]!.skills.study?.xp ?? 0;
    const expense = { id: `obligation:${id}`, actorId: id, payeeAccountId: s.world.transport!.outsideAccountId, amountCents: 100, periodMinutes: 1440, nextDueAt: s.world.time + 60, arrearsCents: 0 };
    expect(s.resolver.resolve([{ id: 'create-real-recurring-obligation', source: 'scenario', priority: 1, commands: [{ type: 'expense.update', expense }] }]).rejected).toEqual([]);
    expect(s.demography!.depart([id]).ok).toBe(true);
    const pending = s.world.life!.development!.pending.find(e => e.id === `${reading.actionId}:practice`);
    expect(pending).toMatchObject({ minutes: 15, targetId: 'study', cause: 'system' });
    s.advance(721, { interruptible: false }); expect(s.world.life!.development!.actors[id]!.skills.study!.xp).toBeGreaterThan(xp);
    expect(s.world.life!.expenses[expense.id]).toEqual(expense);
    expect(s.demography!.return([id], home).ok).toBe(true); s.advance(721, { interruptible: false });
    expect(s.world.life!.expenses[expense.id]!.nextDueAt).toBeGreaterThan(s.world.time);
    assertWorldIntegrity(s.world); s.dispose();
  });
  it('rejects double/early arrivals and returns into the player-occupied home without changing state', () => {
    const s = createSimulation({ population: 4, seed: 'migration-reservations', workload: 'phase05' }), id = 'npc-00001', home = s.world.citizens[id]!.homeId;
    expect(s.demography!.depart([id]).ok).toBe(true); const trip = Object.values(s.world.demography!.trips)[0]!;
    let before = serializeSave(s.snapshot());
    expect(s.resolver.resolve([{ id: 'early-migration', source: 'scenario', priority: 1, commands: [{ type: 'demography.arrive', tripId: trip.id }] }]).rejected).toHaveLength(1);
    expect(serializeSave(s.snapshot())).toBe(before); s.advance(721, { interruptible: false });
    before = serializeSave(s.snapshot());
    expect(s.resolver.resolve([{ id: 'duplicate-migration', source: 'scenario', priority: 1, commands: [{ type: 'demography.arrive', tripId: trip.id }] }]).rejected).toHaveLength(1);
    expect(s.demography!.return([id], 'home-player').ok).toBe(false); expect(availableHousingCapacity(s.world, 'home-player')).toBe(0);
    expect(serializeSave(s.snapshot())).toBe(before); expect(s.demography!.return([id], home).ok).toBe(true); assertWorldIntegrity(s.world); s.dispose();
  });
  it('settles actual in-flight wages into persistent debt when an insolvent employer cannot pay before departure', () => {
    const s = createSimulation({ population: 4, seed: 'migration-wage-arrears', workload: 'phase05' }), id = 'npc-00001', citizen = s.world.citizens[id]!, job = s.world.life!.jobs[id]!, employer = s.world.buildings[job.workplaceId]!;
    const cash = s.world.accounts[employer.accountId]!.balanceCents, money = totalMoney(s);
    const result = s.resolver.resolve([{ id: 'illiquid-employer-and-real-shift', source: 'scenario', priority: 1, commands: [
      { type: 'money.transfer', from: employer.accountId, to: s.world.transport!.outsideAccountId, amountCents: cash, reason: 'Scenario external debt payment' },
      { type: 'job.assign', actorId: id, contract: { ...job, startMinute: 360 } },
      { type: 'entity.move', actorId: id, to: { ...employer.position }, reason: 'Actual shift arrival' },
      { type: 'citizen.update', citizenId: id, patch: { activity: { kind: 'working', startedAt: s.world.time, until: s.world.time + 60 }, nextDecisionAt: s.world.time + 60, lastUpdateAt: s.world.time } },
    ] }]); expect(result.rejected).toEqual([]);
    s.advance(15, { interruptible: false }); expect(s.demography!.depart([id]).ok).toBe(true);
    const business = s.world.economics!.businesses[employer.id]!;
    expect(business.wageArrears[id]).toBe(15 * job.wageCentsPerMinute);
    expect(s.world.life!.jobs[id]).toBeUndefined(); expect(totalMoney(s)).toBe(money);
    const restored = Simulation.fromSave(parseSave(serializeSave(s.snapshot())));
    expect(restored.world.economics!.businesses[employer.id]!.wageArrears[id]).toBe(business.wageArrears[id]);
    expect(restored.world.citizens[id]!.homeId).toBe(citizen.homeId); assertWorldIntegrity(restored.world); s.dispose(); restored.dispose();
  });
  it('allows a persistent resource-constrained crisis to trigger departures while an unaffordable mover remains trapped', () => {
    const initial = createSimulation({ population: 20, seed: 'migration-decline', workload: 'phase05' });
    const trappedId = Object.keys(initial.world.citizens).find(id => !initial.world.life!.jobs[id])!, trapped = initial.world.citizens[trappedId]!;
    const balance = initial.world.accounts[trapped.accountId]!.balanceCents;
    expect(initial.resolver.resolve([{ id: 'household-existing-obligation', source: 'scenario', priority: 1, commands: [{ type: 'money.transfer', from: trapped.accountId, to: initial.world.transport!.outsideAccountId, amountCents: balance, reason: 'Scenario existing external debt paid' }] }]).rejected).toEqual([]);
    const save = initial.snapshot(); initial.dispose();
    // Initial economic constraints, not commands which force the later demographic outcome.
    save.world.economics!.settings.fixedCostPerDayCents = 100_000_000; save.world.economics!.settings.insolvencyGraceDays = 1;
    for (const route of Object.values(save.world.transport!.routes)) route.closedUntil = save.world.time + 30 * 1440;
    const s = Simulation.fromSave(save), funds = totalMoney(s); s.advance(10 * 1440, { interruptible: false });
    expect(s.world.economics!.stats.closures).toBeGreaterThan(0);
    expect(s.world.demography!.stats.departures).toBeGreaterThan(0); expect(s.world.demography!.stats.blockedForFunds).toBeGreaterThan(0);
    expect(isUrbanResident(s.world, trappedId)).toBe(true); expect(s.world.accounts[trapped.accountId]!.balanceCents).toBe(0);
    expect(Object.values(s.world.buildings).filter(b => b.kind === 'home').reduce((n, b) => n + b.residents.length, 0)).toBeLessThan(20);
    expect(totalMoney(s)).toBe(funds); assertWorldIntegrity(s.world); s.dispose();
  });
  it('can lose essential productive labor and worsen food availability despite fewer consumers', () => {
    const initial = createSimulation({ population: 2, seed: 'essential-worker-departure', workload: 'phase05' }), worker = 'npc-00001', remaining = 'npc-00002';
    if (initial.world.life!.jobs[remaining]) expect(initial.employment.quit(remaining).ok).toBe(true);
    const save = initial.snapshot(); initial.dispose();
    const novice = save.world.life!.development!.actors[remaining]!; delete novice.skills.service; projectDevelopmentMirrors(save.world, novice);
    for (const actorId of [worker, remaining]) save.world.life!.inventories[actorId]!.bread = 0;
    const marketId = save.world.citizens[worker]!.workplaceId!; save.world.life!.inventories[marketId]!.bread = 2;
    const control = Simulation.fromSave(save), loss = Simulation.fromSave(save), funds = totalMoney(loss);
    expect(loss.demography!.depart([worker], [worker], 'Essential worker accepts an outside opportunity').ok).toBe(true);
    control.advance(4 * 1440, { interruptible: false }); loss.advance(4 * 1440, { interruptible: false });
    expect(loss.urban!.city().residents).toBeLessThan(control.urban!.city().residents);
    expect(loss.world.economics!.businesses[marketId]!.totalProduced).toBeLessThan(control.world.economics!.businesses[marketId]!.totalProduced);
    expect(loss.world.citizens[remaining]!.needs.hunger).toBeGreaterThan(control.world.citizens[remaining]!.needs.hunger);
    expect(totalMoney(loss)).toBe(funds); assertWorldIntegrity(loss.world); assertWorldIntegrity(control.world); control.dispose(); loss.dispose();
  });
});
