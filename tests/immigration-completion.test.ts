import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, immigrantId, isUrbanResident, reservedImmigrationJobs, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { generateImmigrant } from '../packages/simulation/src/demography/admission';

function setup(options: { fund?: boolean; population?: number; automatic?: boolean; collision?: boolean } = {}) {
  const original = createSimulation({ population: options.population ?? 4, seed: 'funded-new-adult-admission', workload: 'phase05' });
  const save = original.snapshot(); original.dispose();
  const home = Object.values(save.world.buildings).find(b => b.kind === 'home' && b.id !== 'home-player')!;
  home.capacity += 3;
  const template = Object.values(save.world.buildings).find(b => b.kind !== 'home')!;
  save.world.buildings['incoming-service'] = { ...structuredClone(template), id: 'incoming-service', kind: 'workplace', name: 'Adult training services', accountId: 'business:incoming-service', employees: [], residents: [], jobs: 1 };
  save.world.accounts['business:incoming-service'] = { id: 'business:incoming-service', ownerId: 'incoming-service', balanceCents: 0 };
  save.world.life!.inventories['incoming-service'] = {};
  save.world.demography!.settings.immigration = { enabled: options.automatic ?? false, maxPerReview: 1, capitalCents: 20000, attraction: 65 };
  save.world.demography!.settings.graceMinutes = 0;
  if (options.collision) save.world.accounts[`citizen:${immigrantId(1)}`] = { id: `citizen:${immigrantId(1)}`, ownerId: 'world', balanceCents: 0 };
  const s = Simulation.fromSave(save), treasury = template.accountId;
  const commands = [{ type: 'money.transfer' as const, from: treasury, to: 'business:incoming-service', amountCents: 200000, reason: 'Existing investor funds an actual service vacancy' }];
  if (options.fund !== false) commands.push({ type: 'money.transfer', from: treasury, to: s.world.demography!.outsideAccountId, amountCents: 100000, reason: 'Existing external earnings fund incoming adult capital' });
  expect(s.resolver.resolve([{ id: 'scenario-existing-funds', source: 'scenario', priority: 1, commands }]).rejected).toEqual([]);
  assertWorldIntegrity(s.world);
  return { s, homeId: home.id, workplaceId: 'incoming-service' };
}
const money = (s: Simulation) => Object.values(s.world.accounts).reduce((n,a) => n + a.balanceCents,0);

describe('new adult immigration through the real runtime', () => {
  it('activates immigration for an old save explicitly and rejects invalid policy atomically',()=>{
    const initial=setup({population:1});const save=initial.s.snapshot();initial.s.dispose();delete save.world.demography!.settings.immigration;
    const original=serializeSave(save),s=Simulation.fromSave(save);expect(s.world.demography!.settings.immigration).toBeUndefined();
    const before=serializeSave(s.snapshot());expect(s.demography!.configureImmigration({enabled:true,maxPerReview:-1,capitalCents:20000,attraction:65}).ok).toBe(false);expect(serializeSave(s.snapshot())).toBe(before);
    expect(s.demography!.configureImmigration({enabled:true,maxPerReview:1,capitalCents:20000,attraction:65}).ok).toBe(true);
    expect(serializeSave(save)).toBe(original);s.advance(2160,{interruptible:false});expect(s.world.citizens[immigrantId(1)]).toBeDefined();assertWorldIntegrity(s.world);s.dispose();
  });
  it('funds a new identity from the explicit exterior, reserves housing/work and creates no goods or money', () => {
    const { s, homeId, workplaceId } = setup(), initialMoney = money(s), outside = s.world.accounts[s.world.demography!.outsideAccountId]!.balanceCents;
    const goods = Object.fromEntries(Object.entries(s.world.life!.inventories).map(([id, stock]) => [id, structuredClone(stock)]));
    expect(s.demography!.admit(homeId, workplaceId).ok).toBe(true);
    const id = immigrantId(1), actor = s.world.citizens[id]!;
    expect(actor.age).toBeGreaterThanOrEqual(18); expect(actor.origin).toBe('procedural'); expect(isUrbanResident(s.world,id)).toBe(false);
    expect(s.world.accounts[actor.accountId]!.balanceCents).toBe(15000); expect(s.world.accounts[s.world.demography!.outsideAccountId]!.balanceCents).toBe(outside-20000);
    expect(money(s)).toBe(initialMoney); expect(s.world.life!.inventories[id]).toEqual({});
    for (const [owner, stock] of Object.entries(goods)) expect(s.world.life!.inventories[owner]).toEqual(stock);
    expect(s.world.buildings[homeId]!.residents).not.toContain(id); expect(s.world.demography!.housingReservations[homeId]).toContain(id); expect(reservedImmigrationJobs(s.world,workplaceId)).toBe(1);
    expect(s.world.life!.profiles[id]).toBeDefined(); expect(s.world.life!.development!.actors[id]).toBeDefined(); expect(s.world.society!.actors[id]).toBeDefined(); expect(s.world.autonomy!.actors[id]).toBeDefined();
    assertWorldIntegrity(s.world); s.dispose();
  });
  it('preserves exact future decisions, money, identity and new-actor cohorts across a save during transit', () => {
    const { s, homeId, workplaceId } = setup(), initialMoney=money(s); expect(s.demography!.admit(homeId,workplaceId).ok).toBe(true);
    s.advance(10,{interruptible:false}); const id=immigrantId(1), arrivedFrom=structuredClone(s.world.citizens[id]!), restored=Simulation.fromSave(s.snapshot());
    s.advance(3*1440,{interruptible:false}); restored.advance(3*1440,{interruptible:false});
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(s.snapshot())); expect(money(s)).toBe(initialMoney);
    expect(isUrbanResident(s.world,id)).toBe(true); expect(s.world.citizens[id]!.name).toBe(arrivedFrom.name); expect(s.world.citizens[id]!.lastUpdateAt).toBeGreaterThan(arrivedFrom.lastUpdateAt);
    expect(s.world.life!.jobs[id]?.workplaceId).toBe(workplaceId); expect(s.world.buildings[homeId]!.residents).toContain(id); expect(reservedImmigrationJobs(s.world,workplaceId)).toBe(0);
    expect(Object.values(s.population.brainCounts()).reduce((n,x)=>n+x,0)).toBe(Object.values(s.world.citizens).filter(c=>c.alive&&isUrbanResident(s.world,c.id)).length);
    assertWorldIntegrity(s.world); expect(s.bus.errors).toEqual([]); s.dispose(); restored.dispose();
  });
  it('rejects unfunded or unavailable housing without any RNG, identity, scheduler or financial changes', () => {
    const { s,homeId,workplaceId }=setup({fund:false}); let before=serializeSave(s.snapshot());
    expect(s.demography!.admit(homeId,workplaceId).ok).toBe(false); expect(serializeSave(s.snapshot())).toBe(before);
    const candidate=generateImmigrant(s.world,homeId,workplaceId); candidate.citizen.age=17;
    expect(s.resolver.resolve([{id:'invalid-minor-admission',source:'verification',priority:1,commands:[{type:'demography.admit',actorId:candidate.citizen.id,citizen:candidate.citizen,sequence:candidate.sequence,homeId,workplaceId,capitalCents:20000}]}]).rejected).toHaveLength(1);
    expect(serializeSave(s.snapshot())).toBe(before); s.dispose();
    const funded=setup(),save=funded.s.snapshot();funded.s.dispose();save.world.buildings[funded.homeId]!.capacity=save.world.buildings[funded.homeId]!.residents.length;
    const full=Simulation.fromSave(save);before=serializeSave(full.snapshot());expect(full.demography!.admit(funded.homeId,funded.workplaceId).ok).toBe(false);expect(serializeSave(full.snapshot())).toBe(before);full.dispose();
  });
  it('rolls back every new component and account when a later command in the same proposal fails', () => {
    const { s,homeId,workplaceId }=setup(),candidate=generateImmigrant(s.world,homeId,workplaceId),before=serializeSave(s.snapshot());
    const result=s.resolver.resolve([{id:'admission-rollback',source:'verification',priority:1,commands:[{type:'demography.admit',actorId:candidate.citizen.id,citizen:candidate.citizen,sequence:candidate.sequence,homeId,workplaceId,capitalCents:20000},{type:'money.transfer',from:s.world.demography!.outsideAccountId,to:s.world.player.accountId,amountCents:1000000000,reason:'Deliberately unaffordable transaction'}]}]);
    expect(result.rejected).toHaveLength(1); expect(serializeSave(s.snapshot())).toBe(before);expect(s.world.citizens[candidate.citizen.id]).toBeUndefined();s.dispose();
  });
  it('protects a reserved incoming vacancy from both employment API and raw assignment', () => {
    const { s,homeId,workplaceId }=setup();expect(s.demography!.admit(homeId,workplaceId).ok).toBe(true);
    const local=Object.keys(s.world.citizens).find(id=>id!==immigrantId(1)&&!!s.world.life!.jobs[id])!;expect(s.employment.quit(local).ok).toBe(true);
    expect(s.employment.apply(local,workplaceId).ok).toBe(false);
    const before=serializeSave(s.snapshot());expect(s.resolver.resolve([{id:'steal-incoming-job',source:'verification',priority:1,commands:[{type:'job.assign',actorId:local,contract:{actorId:local,workplaceId,wageCentsPerMinute:25,startMinute:480,endMinute:960,experience:0,roleId:'entry-service'}}]}]).rejected).toHaveLength(1);expect(serializeSave(s.snapshot())).toBe(before);s.dispose();
  });
  it('releases reservations when an incoming adult dies, without resurrection or a failing arrival task', () => {
    const { s,homeId,workplaceId }=setup();expect(s.demography!.admit(homeId,workplaceId).ok).toBe(true);const id=immigrantId(1),trip=s.world.demography!.residency[id]!.currentTripId!;
    expect(s.resolver.resolve([{id:'incoming-death',source:'verification',priority:1,commands:[{type:'citizen.die',citizenId:id,cause:'Incident during inbound travel'}]}]).rejected).toEqual([]);
    expect(s.world.demography!.trips[trip]!.status).toBe('cancelled');expect(s.world.demography!.housingReservations[homeId]).not.toContain(id);expect(reservedImmigrationJobs(s.world,workplaceId)).toBe(0);expect(s.scheduler.hasTask(`demography:arrival:${trip}`)).toBe(false);
    const restored=Simulation.fromSave(s.snapshot());restored.advance(1440,{interruptible:false});expect(restored.world.citizens[id]!.alive).toBe(false);expect(restored.world.buildings[homeId]!.residents).not.toContain(id);expect(restored.bus.errors).toEqual([]);assertWorldIntegrity(restored.world);s.dispose();restored.dispose();
  });
  it('arrives safely housed if a genuine employer closes during the incoming journey', () => {
    const {s,homeId}=setup({population:1}),local=Object.keys(s.world.citizens)[0]!,marketId=s.world.life!.jobs[local]!.workplaceId;
    expect(s.employment.quit(local).ok).toBe(true);
    expect(s.demography!.admit(homeId,marketId).ok).toBe(true);const id=immigrantId(1);
    expect(s.economy.business({type:'economic.close',businessId:marketId,reason:'Operator closes while incoming adult is already travelling'}).ok).toBe(true);
    const restored=Simulation.fromSave(s.snapshot());restored.advance(restored.world.demography!.settings.travelMinutes,{interruptible:false});
    expect(isUrbanResident(restored.world,id)).toBe(true);expect(restored.world.buildings[homeId]!.residents).toContain(id);expect(restored.world.life!.jobs[id]).toBeUndefined();expect(restored.world.log.some(entry=>entry.type==='demography.offer-lost'&&entry.entityIds.includes(id))).toBe(true);expect(restored.bus.errors).toEqual([]);assertWorldIntegrity(restored.world);s.dispose();restored.dispose();
  });
  it('keeps a live-admitted adult in development and autonomy cohorts across long-term reload', () => {
    const {s,homeId,workplaceId}=setup();expect(s.demography!.admit(homeId,workplaceId).ok).toBe(true);
    const id=immigrantId(1);s.advance(721,{interruptible:false});
    expect(s.autonomy!.assignGoal(id,'learn-service').ok).toBe(true);
    const restored=Simulation.fromSave(s.snapshot());
    s.advance(10*1440,{interruptible:false});restored.advance(10*1440,{interruptible:false});
    expect(s.development.inspect(id).nextUpdateAt).toBe(restored.development.inspect(id).nextUpdateAt);
    expect(s.world.autonomy!.actors[id]!.updates).toBeGreaterThan(0);
    expect(serializeSave(s.snapshot())).toBe(serializeSave(restored.snapshot()));
    expect(s.bus.errors).toEqual([]);assertWorldIntegrity(s.world);s.dispose();restored.dispose();
  });
  it('skips colliding authored account identities and admits autonomously only for an attractive funded vacancy', () => {
    const {s,homeId,workplaceId}=setup({population:1,automatic:true,collision:true});const oldAccount=structuredClone(s.world.accounts[`citizen:${immigrantId(1)}`]!);const beforeMoney=money(s);
    s.advance(1440+s.world.demography!.settings.travelMinutes,{interruptible:false});
    const id=immigrantId(2);expect(s.world.citizens[id]).toBeDefined();expect(s.world.accounts[`citizen:${immigrantId(1)}`]).toEqual(oldAccount);expect(isUrbanResident(s.world,id)).toBe(true);expect(s.world.life!.jobs[id]?.workplaceId).toBe(workplaceId);expect(s.world.buildings[homeId]!.residents).toContain(id);expect(money(s)).toBe(beforeMoney);expect(s.bus.errors).toEqual([]);assertWorldIntegrity(s.world);s.dispose();
  });
});
