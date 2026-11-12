import { describe, expect, it } from 'vitest';
import { EventBus, StateResolver, assertWorldIntegrity, type WorldCommand, type WorldEventMap } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';

function fixture() {
  const simulation = createSimulation({ population: 24, seed: 'property09-complete-validation', workload: 'phase06' });
  const world = simulation.world; simulation.dispose();
  const lease = Object.values(world.property!.leases).find(value => value.status === 'active' && !value.externalExpenseId)!;
  world.time = lease.nextDueAt;
  const resolver = new StateResolver(world, new EventBus<WorldEventMap>());
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: `property09:${world.revision}`, source: 'property09-test', priority: 50, commands }]);
  return { world, lease, resolve, collect: () => resolve([{ type: 'property.collect', leaseId: lease.id }]) };
}

describe('Phase09 complete property validation under public mutation', () => {
  it.each(['plot-position', 'plot-reference', 'project-workers', 'project-budget', 'record-key', 'lease-key'] as const)(
    'rejects untouched %s corruption and rolls back the rent transaction', corruption => {
      const h = fixture(), plot = Object.values(h.world.property!.plots).find(value => !value.projectId && !value.buildingId)!;
      expect(h.resolve([{ type: 'property.start', investorId: 'world', kind: 'housing', plotId: plot.id }]).rejected).toEqual([]);
      const state = h.world.property!, project = Object.values(state.projects)[0]!;
      if (corruption === 'plot-position') state.plots[plot.id]!.position.regionId = 'missing-region';
      if (corruption === 'plot-reference') state.plots[plot.id]!.projectId = 'missing-project';
      if (corruption === 'project-workers') project.workerIds = ['missing-worker'];
      if (corruption === 'project-budget') project.paidCents = project.budgetCents + 1;
      if (corruption === 'record-key') state.records['incompatible-record-key'] = { ...state.records[h.lease.buildingId]! };
      if (corruption === 'lease-key') state.leases['incompatible-lease-key'] = { ...h.lease };
      const before = JSON.stringify(h.world), originalProperty = h.world.property;
      const result = h.collect();
      expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
      expect(JSON.stringify(h.world)).toBe(before); expect(h.world.property).toBe(originalProperty);
    },
  );

  it('validates again after a successful operation when an unrelated lease is mutated in place', () => {
    const h = fixture();
    expect(h.collect().rejected).toEqual([]); assertWorldIntegrity(h.world);
    const other = Object.values(h.world.property!.leases).find(value => value.id !== h.lease.id && value.status === 'active' && !value.externalExpenseId)!;
    other.totalPaidCents = -1;
    h.world.time = h.world.property!.leases[h.lease.id]!.nextDueAt;
    const before = JSON.stringify(h.world), result = h.collect();
    expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
    expect(JSON.stringify(h.world)).toBe(before);
  });

  it('retains atomic resource conservation with several independent rent commands', () => {
    const h = fixture(), state = h.world.property!, before = JSON.stringify(state);
    const money = () => Object.values(h.world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
    const total = money(), leases = Object.values(state.leases).filter(value => value.status === 'active' && !value.externalExpenseId).slice(0, 4);
    const result = h.resolve(leases.map(lease => ({ type: 'property.collect' as const, leaseId: lease.id })));
    expect(result.rejected).toEqual([]); expect(result.accepted).toHaveLength(1);
    expect(JSON.stringify(state)).toBe(before); expect(money()).toBe(total);
    for (const lease of leases) expect(h.world.property!.leases[lease.id]!.nextDueAt).toBe(lease.nextDueAt + lease.periodMinutes);
    assertWorldIntegrity(h.world);
  });
});
