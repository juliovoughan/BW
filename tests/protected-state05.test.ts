import { describe,it,expect } from 'vitest';
import { serializeSave, assertWorldIntegrity, type WorldCommand } from '@blackwater/core';
import { createSimulation,Simulation } from '@blackwater/simulation';

describe('Phase05 transactional boundaries for inactive citizens',()=>{
  it('rejects post-departure routines, object reservations, jobs and urban knowledge even inside a single atomic proposal',()=>{
    const s=createSimulation({population:8,workload:'phase05'}),id='npc-00001',c=s.world.citizens[id]!,job=structuredClone(s.world.life!.jobs[id]!);
    const object=Object.values(s.world.life!.objects).find(o=>o.condition>0)!;
    const posting:WorldCommand={type:'social.discover-job',actorId:id,workplaceId:job.workplaceId,roleId:'qualified-service',skillId:'service',minimumLevel:2};
    const departure:WorldCommand={type:'demography.depart',actorIds:[id],consentIds:[id],destination:'Mainland',cause:'Voluntary move'};
    const invalid:WorldCommand[]=[{type:'citizen.update',citizenId:id,patch:{activity:{kind:'working',startedAt:s.world.time,until:s.world.time+30,targetId:job.workplaceId}}},{type:'object.reserve',objectId:object.id,actorId:id,until:s.world.time+30},{type:'job.assign',actorId:id,contract:job},posting];
    const before=serializeSave(s.snapshot());
    invalid.forEach((cmd,i)=>{const r=s.resolver.resolve([{id:`invalid-after-departure:${i}`,source:'integration',priority:1,commands:[departure,cmd]}]);expect(r.accepted).toHaveLength(0);expect(serializeSave(s.snapshot())).toBe(before);});
    expect(s.demography!.depart([id]).ok).toBe(true);const outside=serializeSave(s.snapshot());
    expect(s.resolver.resolve([{id:'outside-posting',source:'integration',priority:1,commands:[posting]}]).accepted).toHaveLength(0);expect(serializeSave(s.snapshot())).toBe(outside);
    expect(c.alive).toBe(true);assertWorldIntegrity(s.world);s.dispose();
  });
  it('reconstructs social candidate membership identically after early IDs emigrate',()=>{
    const s=createSimulation({population:40,workload:'phase05',seed:'emigrant-candidate-continuity'});
    const first=s.world.citizens['npc-00001']!,home=s.world.buildings[first.homeId]!;
    expect(s.demography!.depart([...home.residents]).ok).toBe(true);s.advance(800,{interruptible:false});
    const r=Simulation.fromSave(s.snapshot());s.advance(800,{interruptible:false});r.advance(800,{interruptible:false});
    expect(serializeSave(r.snapshot())).toBe(serializeSave(s.snapshot()));s.dispose();r.dispose();
  });
  it('settles actual accrued wages before death and retains the estate debt when company cash is insufficient',()=>{
    const s=createSimulation({population:12,workload:'phase05'});
    const working=()=>Object.values(s.world.citizens).find(c=>c.activity.kind==='working'&&c.activity.startedAt<s.world.time&&c.activity.until>s.world.time+2&&s.world.economics!.businesses[c.workplaceId!]);
    for(let elapsed=0;!working()&&elapsed<4320;elapsed++)s.advance(1,{interruptible:false});
    const c=working();
    expect(c).toBeDefined();const company=s.world.buildings[c!.workplaceId!]!;
    // A real cash restriction is a scenario obligation to an explicit counterpart, with no money deleted.
    const cash=s.world.accounts[company.accountId]!.balanceCents;if(cash)s.resolver.resolve([{id:'estate-cash-constraint',source:'scenario',priority:1,commands:[{type:'money.transfer',from:company.accountId,to:s.world.transport!.outsideAccountId,amountCents:cash,reason:'Prior senior obligation'}]}]);
    const id=c!.id, beforeDebt=s.world.economics!.businesses[company.id]!.wageArrears[id]??0; s.advance(1,{interruptible:false});
    const result=s.resolver.resolve([{id:'employee-death',source:'scenario',priority:1,commands:[{type:'citizen.die',citizenId:id,cause:'Recorded incident',pendingConsequences:['estate wage claim']}]}]);
    expect(result.rejected).toHaveLength(0);expect(s.world.economics!.businesses[company.id]!.wageArrears[id]).toBeGreaterThan(beforeDebt);expect(s.world.archives[id]!.pendingConsequences).toContain('estate wage claim');assertWorldIntegrity(s.world);s.dispose();
  });
});
