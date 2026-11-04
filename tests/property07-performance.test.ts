import { describe, expect, it } from 'vitest';
import { EventBus, StateResolver, assertWorldIntegrity, type WorldEventMap, type WorldState, type WorldCommand } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';

function fixture() {
  const simulation = createSimulation({ seed: 'property07-transaction-invariants', population: 16, workload: 'phase06' });
  const save = simulation.snapshot(); simulation.dispose();
  const world = save.world, state = world.property!;
  const lease = Object.values(state.leases).find(value => !value.externalExpenseId && value.status === 'active')!;
  world.time = lease.nextDueAt;
  const bus = new EventBus<WorldEventMap>(), resolver = new StateResolver(world, bus);
  const resolve = (commands: WorldCommand[]) => resolver.resolve([{ id: 'property07:atomic', source: 'test', priority: 50, commands }]);
  return { world, state, lease, resolve, bus };
}
const money = (world: WorldState) => Object.values(world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);

describe('Phase07 property allocation and validation invariants', () => {
  it('collects rent without copying unrelated dictionaries or changing the previous lease view', () => {
    const h = fixture(), before = JSON.stringify(h.state), totalMoney = money(h.world);
    const result = h.resolve([{ type: 'property.collect', leaseId: h.lease.id }]);
    expect(result.rejected).toEqual([]);
    expect(JSON.stringify(h.state)).toBe(before);
    const next = h.world.property!;
    expect(next.leases).not.toBe(h.state.leases);
    expect(next.stats).not.toBe(h.state.stats);
    expect(next.records).toBe(h.state.records);
    expect(next.plots).toBe(h.state.plots);
    expect(next.projects).toBe(h.state.projects);
    expect(next.leases[h.lease.id]!.nextDueAt).toBe(h.lease.nextDueAt + h.lease.periodMinutes);
    expect(next.leases[h.lease.id]!.totalPaidCents).toBeGreaterThanOrEqual(h.lease.totalPaidCents);
    expect(money(h.world)).toBe(totalMoney);
    assertWorldIntegrity(h.world); expect(h.bus.errors).toEqual([]);
  });

  it('rolls back all property dictionaries, receipts and balances if a later command fails', () => {
    const h = fixture(), before = JSON.stringify(h.world), state = h.world.property;
    const result = h.resolve([{ type: 'property.collect', leaseId: h.lease.id }, { type: 'property.tick', projectId: 'absent-project' }]);
    expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
    expect(JSON.stringify(h.world)).toBe(before); expect(h.world.property).toBe(state);
    expect(h.world.property!.leases[h.lease.id]).toBe(h.lease);
  });

  it('retains full validation of corrupted untouched records and aggregate ledgers', () => {
    for (const corrupt of ['lease', 'property', 'stats'] as const) {
      const h = fixture();
      if (corrupt === 'lease') {
        const other = Object.values(h.state.leases).find(value => value.id !== h.lease.id)!;
        other.totalPaidCents = -1;
      } else if (corrupt === 'property') {
        Object.values(h.state.records).find(value => value.buildingId !== h.lease.buildingId)!.ownerAccountId = 'missing-owner-account';
      } else h.state.stats.rentPaidCents++;
      const before = JSON.stringify(h.world), state = h.world.property;
      const result = h.resolve([{ type: 'property.collect', leaseId: h.lease.id }]);
      expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
      expect(JSON.stringify(h.world)).toBe(before); expect(h.world.property).toBe(state);
    }
  });

  it('keeps updates to the same dictionary within one atomic proposal', () => {
    const h = fixture(), before = JSON.stringify(h.state);
    const leases = Object.values(h.state.leases).filter(value => !value.externalExpenseId && value.status === 'active').slice(0, 2);
    expect(leases).toHaveLength(2);
    expect(h.resolve(leases.map(lease => ({ type: 'property.collect' as const, leaseId: lease.id }))).rejected).toEqual([]);
    expect(JSON.stringify(h.state)).toBe(before);
    for (const lease of leases) expect(h.world.property!.leases[lease.id]!.nextDueAt).toBe(lease.nextDueAt + lease.periodMinutes);
    assertWorldIntegrity(h.world);
  });

  it('rejects every inconsistent construction ledger even when collecting an unrelated lease', () => {
    for (const key of ['projectsStarted', 'projectsCompleted', 'projectsFailed', 'constructionPaidCents', 'laborMinutes', 'materialsConsumed'] as const) {
      const h = fixture(), plot = Object.values(h.state.plots).find(value => !value.projectId && !value.buildingId)!;
      expect(h.resolve([{ type: 'property.start', investorId: 'world', kind: 'housing', plotId: plot.id }]).rejected).toEqual([]);
      h.world.property!.stats[key]++;
      const before = JSON.stringify(h.world);
      const result = h.resolve([{ type: 'property.collect', leaseId: h.lease.id }]);
      expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
      expect(JSON.stringify(h.world)).toBe(before);
    }
  });
});
