import { describe, it, expect, afterEach } from 'vitest';
import { type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
const sims: Simulation[]=[];
afterEach(()=>{for(const s of sims.splice(0))s.dispose()});
function init(storeCapacity=2){const sim=Simulation.create({seed:'phase154-fix',population:30,workload:'phase13',spaces:{storeCapacity},services:true});sims.push(sim);const def=Object.values(sim.world.services!.definitions)[0]!;const b=sim.world.buildings[def.buildingId]!;const workers=[...b.employees].sort();const clients=Object.keys(sim.world.citizens).sort().filter(id=>!b.employees.includes(id)&&sim.world.life!.jobs[id]?.workplaceId!==b.id);const ent=Object.values(sim.world.spaces!.entrances).find(e=>e.buildingId===b.id&&e.from===null)!;return {sim,def,b,workers,clients,ent}}
const apply=(sim:Simulation,commands:WorldCommand[],id:string)=>expect(sim.resolver.resolve([{id,source:'fixture',priority:100,commands}]).rejected).toEqual([]);
function arrive(f:ReturnType<typeof init>,id:string){apply(f.sim,[{type:'entity.move',actorId:id,to:{...f.b.position},reason:'walking'}],id);}
function fund(f:ReturnType<typeof init>,id:string){const a=f.sim.world.citizens[id]!.accountId;if(f.sim.world.accounts[a]!.balanceCents<f.def.priceCents*4)apply(f.sim,[{type:'money.transfer',from:f.sim.world.player.accountId,to:a,amountCents:f.def.priceCents*4,reason:'fixture'}],'fund-'+id);}
describe('15.4 review: concurrent capacity and service-owned decisions',()=>{
it('admits a booking that overlaps two nonconcurrent reservations in a two-seat room',()=>{
const f=init(),{sim,workers,clients}=f; const [w1,w2]=workers,[c1,c2,c3]=clients; expect(w2).toBeTruthy();expect(f.def.durationMinutes).toBe(30);
for(const id of [w1!,w2!,c1!,c2!,c3!])arrive(f,id);
for(const id of [c1!,c2!,c3!])fund(f,id);
const [a,b,c]=[[w1!,c1!,60],[w1!,c2!,90],[w2!,c3!,75]].map(([w,k,d])=>sim.bookService({workerId:String(w),customerId:String(k),scheduledAt:sim.world.time+Number(d)}));
expect(a!.ok,a!.reason).toBe(true);expect(b!.ok,b!.reason).toBe(true);expect(c!.ok,c!.reason).toBe(true);
});
it('still rejects actual overlap in a one-seat room and allows the shared boundary',()=>{
  const f=init(1),{sim,workers,clients}=f;
  const [w1,w2]=workers,[c1,c2]=clients;
  for(const id of [w1!,w2!,c1!,c2!])arrive(f,id);
  for(const id of [c1!,c2!])fund(f,id);
  const at=sim.world.time;
  expect(sim.bookService({workerId:w1!,customerId:c1!,scheduledAt:at+60}).ok).toBe(true);
  expect(sim.bookService({workerId:w2!,customerId:c2!,scheduledAt:at+75})).toMatchObject({ok:false,reason:'Service space is full'});
  expect(sim.bookService({workerId:w2!,customerId:c2!,scheduledAt:at+90}).ok).toBe(true);
});
it('does not pull forward a new activity decision at the exact same time as a cancelled service',()=>{
const f=init(),{sim,workers,clients,def,ent}=f;const w=workers[0]!,c=clients[0]!,now=sim.world.time;
arrive(f,w);arrive(f,c);expect(sim.spaces!.request([{actorId:c,entranceId:ent.id}])[0]).toMatchObject({ok:true});fund(f,c);
apply(sim,[{type:'citizen.update',citizenId:w,patch:{activity:{kind:'working',startedAt:now-60,until:now+5},nextDecisionAt:now+5}}],'shift');
const b=sim.bookService({workerId:w,customerId:c});expect(b.ok,b.reason).toBe(true);expect(sim.startService(b.bookingId!).ok).toBe(true);
const end=now+def.durationMinutes;const newer={kind:'sleeping' as const,startedAt:now,until:end};
apply(sim,[{type:'citizen.update',citizenId:w,patch:{activity:newer,nextDecisionAt:end}}],'new-act');
expect(sim.world.citizens[w]!.nextDecisionAt).toBe(end);expect(sim.cancelService(b.bookingId!,'customer').ok).toBe(true);
const v=sim.world.citizens[w]!;
expect(v.activity).toEqual(newer);expect(v.nextDecisionAt).toBe(end);
});});
