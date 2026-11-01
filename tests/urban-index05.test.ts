import { it, expect } from 'vitest';
import { isUrbanResident, serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';

it('rebuilds the same macro/household projections after real moves, jobs, departures and deaths without changing canonical state', () => {
  const s=createSimulation({population:40,workload:'phase05',seed:'urban-index'});
  s.advance(120,{interruptible:false}); const id='npc-00003';expect(s.demography!.depart([id]).ok).toBe(true);
  s.resolver.resolve([{id:'incident',source:'scenario',priority:1,commands:[{type:'citizen.die',citizenId:'npc-00004',cause:'recorded incident'}]}]);
  const before=serializeSave(s.snapshot()), citizens=Object.values(s.world.citizens).filter(c=>c.alive&&isUrbanResident(s.world,c.id));
  expect(s.urban!.city().residents).toBe(citizens.length);expect(s.urban!.city().employed).toBe(citizens.filter(c=>s.world.life!.jobs[c.id]).length);
  for(const region of Object.keys(s.world.regions)){const local=citizens.filter(c=>c.position.regionId===region);const actual=s.urban!.region(region);expect(actual.residents).toBe(local.length);expect(actual.meanHunger).toBeCloseTo(local.reduce((n,c)=>n+c.needs.hunger,0)/Math.max(1,local.length),8);}
  const projections=Object.keys(s.world.regions).map(id=>s.urban!.region(id));s.urban!.rebuild();
  Object.keys(s.world.regions).forEach((id,i)=>{expect(s.urban!.region(id).residents).toBe(projections[i]!.residents);expect(s.urban!.region(id).meanHunger).toBeCloseTo(projections[i]!.meanHunger,8);});
  expect(serializeSave(s.snapshot())).toBe(before);s.dispose();
});
