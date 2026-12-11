import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ADULT_AGE_MINUTES, assertWorldIntegrity, availableHousingCapacity, householdPantryId, parseSave, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
const seed='phase151-households';
const sim=Simulation.create({seed,population:300,workload:'phase13',households:true,lifeCycle:true,organizations:true});
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const bytes=(s:Simulation)=>serializeSave(s.snapshot());
const counts:Record<string,number>={};
sim.bus.on('world.changed', e=>{for(const t of e.commands) counts[t]=(counts[t]??0)+1;});
const t0=sim.world.time;
let resumed:Simulation|undefined;
try {
  const w=sim.world, home=w.buildings['home-coast-0001']!;
  const [founder,guest]=home.residents;
  assert.ok(founder && guest,'home fixture');
  const eta=[founder,guest].map(id=>{
    const v=sim.mobility!.travel(id,home.position,'home',home.id);
    assert.ok(v.ok,v.reason); return v.durationMinutes!;
  });
  sim.advance(Math.max(...eta),{interruptible:false});
  const h=sim.household({type:'household.create',actorId:founder});
  assert.ok(h.ok,h.reason);
  const hh=w.households!.membership[founder]!, pantry=householdPantryId(hh);
  const invited=sim.household({type:'household.invite',actorId:founder,guestId:guest});
  assert.ok(invited.ok,invited.reason);
  const joined=sim.household({type:'household.join',actorId:guest,householdId:hh});
  assert.ok(joined.ok,joined.reason);
  const deposited=sim.household({type:'household.store',actorId:founder,goodId:'bread',quantity:1});
  assert.ok(deposited.ok,deposited.reason);
  assert.equal(w.life!.inventories[pantry]?.bread,1);
  const owner=w.player.id;
  const org=sim.organization({type:'organization.create',actorId:owner,name:'Cooperativa conjunta'});
  assert.ok(org.ok,org.reason);
  const organizationId=org.organizationId!;
  const add=sim.organization({type:'organization.add-member',actorId:owner,organizationId,memberId:founder});
  assert.ok(add.ok,add.reason);
  const cash=sim.organization({type:'organization.contribute-money',actorId:owner,organizationId,amountCents:500});
  assert.ok(cash.ok,cash.reason);
  const transfer=sim.organization({type:'organization.transfer-authority',actorId:owner,organizationId,memberId:founder});
  assert.ok(transfer.ok,transfer.reason);
  assert.equal(w.organizations!.groups[organizationId]!.stewardId,founder);
  const childHome=Object.values(w.buildings).find(b=>b.kind==='home'&&availableHousingCapacity(w,b.id)>0&&b.residents.some(id=>w.citizens[id]?.alive))!;
  const parentId=childHome.residents.find(id=>w.citizens[id]?.alive)!;
  const due=sim.world.time+120;
  const child=sim.lifeCycle!.seedDependent({name:'Synthetic replay',bornAt:due-ADULT_AGE_MINUTES,homeId:childHome.id,parentIds:[parentId]});
  assert.ok(child.ok,child.reason);
  let checkpointHash:string|undefined;
  for(let day=1;day<=15;day++){
    const target=t0+day*1440;
    sim.advance(target-sim.world.time,{interruptible:false});
    assert.equal(sim.world.time,target);
    assertWorldIntegrity(sim.world); assert.deepEqual(sim.bus.errors,[]);
    if(day===14){
      const snapshot=bytes(sim); checkpointHash=sha(snapshot);
      resumed=Simulation.fromSave(parseSave(snapshot));
      assert.ok(bytes(resumed)===snapshot,'day-14 canonical save identity');
    }
    console.log(JSON.stringify({checkpointDay:day,minute:target}));
  }
  assert.ok(resumed);
  resumed.advance(sim.world.time-resumed.world.time,{interruptible:false});
  assert.deepEqual(resumed.bus.errors,[]); assertWorldIntegrity(resumed.world);
  const final=bytes(sim), replay=bytes(resumed);
  assert.ok(final===replay,'continuous and resumed canonical bytes differ after day 14');
  assert.equal(w.lifeCycle!.dependents[child.actorId!]?.status,'adult');
  assert.equal(w.households!.membership[child.actorId!],undefined);
  assert.equal(w.organizations!.groups[organizationId]!.memberIds.includes(child.actorId!),false);
  assert.ok(counts['household.store']&&counts['organization.transfer-authority']&&counts['lifecycle.adult']);
  console.log(JSON.stringify({status:'PASSED',seed,population:300,days:15,minutes:sim.world.time-t0,checkpointHash,finalHash:sha(final),resumedHash:sha(replay),phaseEvents:Object.fromEntries(Object.entries(counts).filter(([k])=>/^(household|organization|lifecycle)\./.test(k))),integrityChecks:16,busErrors:0}));
}finally{resumed?.dispose();sim.dispose();}
