import { it, expect } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

it('preserves future state when saved immediately after an autonomous staff decision',()=>{
  const continuous=createSimulation({population:40,workload:'phase05',seed:'staff-decision-boundary'});
  continuous.advance(1,{interruptible:false});
  expect(continuous.world.economics!.stats.dismissals).toBeGreaterThan(0);
  const restored=Simulation.fromSave(continuous.snapshot());
  continuous.advance(180,{interruptible:false});restored.advance(180,{interruptible:false});
  expect(serializeSave(restored.snapshot())).toBe(serializeSave(continuous.snapshot()));
  continuous.dispose();restored.dispose();
});

it('preserves future state immediately after a funded hire replaces a real vacant worker slot',()=>{
  const continuous=createSimulation({population:40,workload:'phase05',seed:'hiring-decision-boundary'});continuous.advance(1,{interruptible:false});
  const company=Object.values(continuous.world.economics!.businesses).find(b=>continuous.world.buildings[b.id]!.employees.length>0)!;
  const workers=[...continuous.world.buildings[company.id]!.employees];for(const id of workers)expect(continuous.employment.quit(id).ok).toBe(true);
  const result=continuous.economy.business({type:'economic.hire',businessId:company.id,actorId:workers[0]!});expect(result.ok).toBe(true);
  const restored=Simulation.fromSave(continuous.snapshot());continuous.advance(180,{interruptible:false});restored.advance(180,{interruptible:false});
  expect(serializeSave(restored.snapshot())).toBe(serializeSave(continuous.snapshot()));continuous.dispose();restored.dispose();
});
