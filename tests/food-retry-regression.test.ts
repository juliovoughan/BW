import { expect, it } from 'vitest';
import { Simulation } from '@blackwater/simulation';
import { assertWorldIntegrity } from '@blackwater/core';
import { planMeal } from '../packages/simulation/src/economy/planning';
import { assertConserved, conservedTotals } from '../tools/benchmark/phase05-common';
import { observeRecoveryCitizen } from '../tools/benchmark/phase09-scenarios';

it('allows a funded citizen with an unexplained meal failure to obtain food through the ordinary regional service', () => {
  const original = Simulation.create({ population: 40, seed: 'unknown-retry-open', workload: 'phase09' });
  const save = original.snapshot(); original.dispose();
  const world = save.world, life = world.life!;
  const citizen = Object.values(world.citizens).find(c => {
    const home = world.buildings[c.homeId]!;
    const market = Object.values(world.buildings).find(b => life.markets[b.id] && b.position.regionId === home.position.regionId);
    return c.origin === 'procedural' && market && Math.hypot(home.position.x-market.position.x,home.position.y-market.position.y)>200;
  })!;
  const home = world.buildings[citizen.homeId]!, region = world.regions[home.position.regionId]!;
  const market = Object.values(world.buildings).find(b => life.markets[b.id] && b.position.regionId === home.position.regionId)!;
  const store = life.markets[market.id]!, at = world.time;
  // Controlled initial conditions: a stocked retailer opens four minutes after
  // the actual attempted meal. The citizen cannot observe the outlet from home.
  store.opensAt = (at+5)%1440;
  citizen.position = {...home.position};
  citizen.needs = {hunger:98,energy:95,social:95,safety:100};
  region.weather.condition = 'clear'; region.flood = 0; region.fire = 0;
  citizen.lastUpdateAt = at; citizen.nextDecisionAt = at+1;
  citizen.activity = {kind:'eating',startedAt:at-19,until:at+1,targetId:home.id};
  for (const [good,qty] of Object.entries(life.inventories[citizen.id]!)) {
    if (qty <= 0 || life.goods[good]!.nutrition<10) continue;
    life.inventories[citizen.id]![good] = 0;
    life.inventories[market.id]![good] = (life.inventories[market.id]![good]??0)+qty;
  }
  const sim=Simulation.fromSave(save), obs=observeRecoveryCitizen(sim,citizen.id), initial=conservedTotals(sim.world);
  try {
    sim.advance(4,{interruptible:false});
    const memory=sim.recovery.actor(citizen.id)?.failures.at(-1);
    expect(memory?.reason).toBe('UNKNOWN_FAILURE');
    expect(memory?.targetId).toBeUndefined();
    sim.advance(2,{interruptible:false});
    expect(planMeal(sim.world,citizen.id,[market.id]).fed).toBe(true);
    sim.advance(16,{interruptible:false});
    expect(obs.read().successfulMeals).toBe(1);
    assertWorldIntegrity(sim.world); assertConserved(sim.world,initial);
  } finally { obs.dispose(); sim.dispose(); }
});
