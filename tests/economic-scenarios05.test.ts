import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { createEconomicScenario, economicScenarios, runEconomicScenario } from '../tools/benchmark/phase05-scenarios';
import { conservedTotals, residentIds } from '../tools/benchmark/phase05-common';

describe('reusable economic scenarios in the complete runtime', () => {
  it('establishes severe constraints without deleting cash or goods and lets the real economy respond', async () => {
    const report = await runEconomicScenario(economicScenarios.B, { population: 60, days: 5 });
    expect(report.finalTotals).toEqual(report.initialTotals);
    expect(report.observations.closures).toBeGreaterThan(0);
    expect(report.observations.dismissals).toBeGreaterThan(0);
    expect(report.samples.at(-1)!.needs.meanHunger).toBeGreaterThan(report.samples[0]!.needs.meanHunger);
  }, 30000);

  it('paid departure of real productive workers changes regional labor, urban demand and housing without removing identities', () => {
    const { simulation: sim, initialTotals, focalBusinessId } = createEconomicScenario(economicScenarios.D, { population: 100 });
    const allIds = Object.keys(sim.world.citizens), outside = Object.values(sim.world.demography!.residency).filter(r => r.status === 'travelling');
    expect(outside.length).toBeGreaterThan(0);
    expect(residentIds(sim.world).length).toBe(allIds.length - outside.length);
    for (const record of outside) {
      expect(sim.world.life!.jobs[record.actorId]).toBeUndefined();
      expect(sim.world.buildings[record.lastHomeId]!.residents).not.toContain(record.actorId);
      expect(sim.world.citizens[record.actorId]!.alive).toBe(true);
      expect(sim.world.buildings[focalBusinessId]!.employees).not.toContain(record.actorId);
    }
    sim.advance(1440, { interruptible: false });
    expect(Object.keys(sim.world.citizens)).toEqual(allIds);
    expect(conservedTotals(sim.world)).toEqual(initialTotals); assertWorldIntegrity(sim.world); sim.dispose();
  });

  it('preserves real paid cargo, market decisions and migration when an interrupted route passes through JSON save/load', () => {
    const { simulation: direct } = createEconomicScenario(economicScenarios.E, { population: 40 });
    const totals = conservedTotals(direct.world);
    direct.advance(1440, { interruptible: false });
    const pending = Object.values(direct.world.transport!.orders).filter(order => order.status === 'in-transit');
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.some(order => order.delayMinutes > 0)).toBe(true);
    const resumed = Simulation.fromSave(parseSave(serializeSave(direct.snapshot())));
    direct.advance(3 * 1440, { interruptible: false }); resumed.advance(3 * 1440, { interruptible: false });
    expect(resumed.snapshot()).toEqual(direct.snapshot());
    expect(direct.world.transport!.stats.ordersDelivered).toBeGreaterThan(0);
    expect(conservedTotals(direct.world)).toEqual(totals); expect(conservedTotals(resumed.world)).toEqual(totals);
    direct.dispose(); resumed.dispose();
  }, 30000);
});
