import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, CheckpointStore, MemoryCheckpointStorage, isInTransit, parseSave, serializeSave, type OrganizationCommand, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const sessions: Simulation[] = [];
function keep(sim: Simulation): Simulation {
  sessions.push(sim);
  return sim;
}
afterEach(() => {
  for (const sim of sessions.splice(0)) sim.dispose();
});

const create = () => keep(Simulation.create({ seed: 'phase153-organizations', population: 30, workload: 'phase13', organizations: true }));
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const stock = (sim: Simulation, id: string) => sim.world.life!.inventories[id]?.flour ?? 0;
const totalMoney = (sim: Simulation) => Object.values(sim.world.accounts).reduce((total, account) => total + account.balanceCents, 0);
const proposal = (sim: Simulation, commands: WorldCommand[]) => sim.resolver.resolve([{ id: 'fixture', source: 'fixture', priority: 100, commands }]);
const apply = (sim: Simulation, command: OrganizationCommand) => {
  const result = sim.organization(command);
  expect(result.ok, result.reason).toBe(true);
  return result;
};

function cooperative(sim: Simulation) {
  const actorId = sim.world.player.id;
  const { organizationId } = apply(sim, { type: 'organization.create', actorId, name: 'Cooperativa do Cais' });
  expect(organizationId).toBeDefined();
  const memberId = 'npc-00001';
  apply(sim, { type: 'organization.add-member', organizationId: organizationId!, actorId, memberId });
  return { organizationId: organizationId!, actorId, memberId };
}

function moveFixtureFlour(sim: Simulation, actorId: string) {
  expect(proposal(sim, [
    { type: 'goods.adjust', ownerId: 'world', goodId: 'flour', delta: -3, reason: 'Move existing fixture stock' },
    { type: 'goods.adjust', ownerId: actorId, goodId: 'flour', delta: 3, reason: 'Move existing fixture stock' },
  ]).rejected).toEqual([]);
}

describe('15.3 organizations through the headless runtime', () => {
  it('preserves old saves and defaults, and enables the extension only on explicit create or restore', () => {
    const legacy = keep(Simulation.create({ population: 8, seed: 'phase153-organizations' }));
    const old = bytes(legacy);
    expect(legacy.world.simulationConfig?.workload).toBe('phase04');
    expect(legacy.world.organizations).toBeUndefined();
    expect(legacy.organization({ type: 'organization.create', actorId: legacy.world.player.id, name: 'Disabled' })).toMatchObject({ ok: false });
    expect(bytes(legacy)).toBe(old);
    expect(bytes(keep(Simulation.fromSave(parseSave(old))))).toBe(old);
    const source = parseSave(old);
    const enabled = keep(Simulation.fromSave(source, { organizations: true }));
    expect(serializeSave(source)).toBe(old);
    expect(enabled.world.organizations).toEqual({ version: 1, groups: {} });
    const { organizations, ...rest } = enabled.world;
    expect(rest).toEqual(legacy.world);
    expect(bytes(keep(Simulation.fromSave(parseSave(bytes(enabled)))))).toBe(bytes(enabled));
  });

  it('transfers organizational authority without touching its cash, inventory or expense; settles from its treasury', () => {
    const sim = create();
    const { organizationId, actorId, memberId } = cooperative(sim);
    const group = () => sim.world.organizations!.groups[organizationId]!;
    const accountId = group().accountId;
    expect(sim.world.accounts[accountId]).toMatchObject({ ownerId: organizationId, balanceCents: 0 });
    const money = totalMoney(sim), founderAccount = sim.world.player.accountId, founderBalance = sim.world.accounts[founderAccount]!.balanceCents;
    apply(sim, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 500 });
    expect(sim.world.accounts[founderAccount]!.balanceCents).toBe(founderBalance - 500);
    expect(totalMoney(sim)).toBe(money);
    moveFixtureFlour(sim, actorId);
    apply(sim, { type: 'organization.store', organizationId, actorId, goodId: 'flour', quantity: 2 });
    expect(stock(sim, actorId)).toBe(1);
    expect(stock(sim, organizationId)).toBe(2);
    const payeeAccountId = Object.values(sim.world.buildings)[0]!.accountId;
    const due = sim.world.time + 30;
    const { expenseId } = apply(sim, { type: 'organization.register-expense', organizationId, actorId, payeeAccountId, amountCents: 200, periodMinutes: 1440, nextDueAt: due });
    const obligation = structuredClone(sim.world.life!.expenses[expenseId!]!);
    const transactionCount = sim.world.transactions.length;
    apply(sim, { type: 'organization.transfer-authority', organizationId, actorId, memberId });
    expect(group()).toMatchObject({ id: organizationId, accountId, stewardId: memberId, memberIds: expect.arrayContaining([actorId, memberId]) });
    expect(stock(sim, organizationId)).toBe(2);
    expect(sim.world.accounts[accountId]!.balanceCents).toBe(500);
    expect(sim.world.life!.expenses[expenseId!]!).toEqual(obligation);
    expect(sim.world.transactions).toHaveLength(transactionCount);
    const checkpoint = bytes(sim), saved = keep(Simulation.fromSave(parseSave(checkpoint)));
    expect(bytes(saved)).toBe(checkpoint);
    for (const run of [sim, saved]) {
      expect(run.scheduler.hasTask(`expense:${expenseId}`)).toBe(false);
      expect(run.organization({ type: 'organization.withdraw', organizationId, actorId, goodId: 'flour', quantity: 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/authority/i) });
      expect(bytes(run)).toBe(checkpoint);
      run.advance(due - run.world.time, { interruptible: false });
      const payeeBefore = run.world.accounts[payeeAccountId]!.balanceCents;
      const actorAccount = run.world.citizens[memberId]!.accountId, actorBefore = run.world.accounts[actorAccount]!.balanceCents;
      apply(run, { type: 'organization.settle-expense', organizationId, actorId: memberId, expenseId: expenseId! });
      expect(run.world.accounts[accountId]!.balanceCents).toBe(300);
      expect(run.world.accounts[payeeAccountId]!.balanceCents).toBe(payeeBefore + 200);
      expect(run.world.accounts[actorAccount]!.balanceCents).toBe(actorBefore);
      expect(run.world.life!.expenses[expenseId!]!.nextDueAt).toBe(due + 1440);
      expect(run.world.transactions.at(-1)).toMatchObject({ from: accountId, to: payeeAccountId, amountCents: 200 });
      apply(run, { type: 'organization.withdraw', organizationId, actorId: memberId, goodId: 'flour', quantity: 1 });
      expect(stock(run, organizationId)).toBe(1);
      expect(stock(run, memberId)).toBe(1);
      expect(run.bus.errors).toEqual([]);
      assertWorldIntegrity(run.world);
    }
    expect(bytes(saved) === bytes(sim)).toBe(true);
  });

  it('rejects nonmembers, invalid stock, bypassing ledger commands and a mixed proposal atomically', () => {
    const sim = create();
    const { organizationId, actorId, memberId } = cooperative(sim);
    const accountId = sim.world.organizations!.groups[organizationId]!.accountId;
    apply(sim, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 500 });
    const checkpoint = bytes(sim);
    const withdraw = { type: 'organization.withdraw', organizationId, actorId: memberId, goodId: 'flour', quantity: 1 } as const;
    expect(sim.organization(withdraw).ok).toBe(false);
    expect(sim.organization({ ...withdraw, actorId: 'npc-00002' }).ok).toBe(false);
    expect(sim.organization({ type: 'organization.store', organizationId, actorId, goodId: 'bread', quantity: 1 }).ok).toBe(false);
    expect(proposal(sim, [{ type: 'money.transfer', from: accountId, to: sim.world.player.accountId, amountCents: 100, reason: 'Unauthorized withdrawal' }]).rejected).toHaveLength(1);
    expect(proposal(sim, [{ type: 'goods.adjust', ownerId: organizationId, goodId: 'flour', delta: 1, reason: 'Unauthorized stock' }]).rejected).toHaveLength(1);
    expect(proposal(sim, [
      { type: 'organization.transfer-authority', organizationId, actorId, memberId },
      { type: 'organization.store', organizationId, actorId, goodId: 'flour', quantity: 1 },
    ]).rejected).toHaveLength(1);
    expect(bytes(sim) === checkpoint).toBe(true);
    expect(proposal(sim, [
      { type: 'organization.create', actorId, name: 'Rolled back' },
      { type: 'organization.withdraw', organizationId, actorId, goodId: 'flour', quantity: 1 },
    ]).rejected).toHaveLength(1);
    expect(bytes(sim) === checkpoint).toBe(true);
  });

  it('retains an unpaid obligation in a segmented checkpoint and rejects unaffordable settlement atomically', async () => {
    const sim = create();
    const { organizationId, actorId } = cooperative(sim);
    const account = sim.world.organizations!.groups[organizationId]!.accountId;
    apply(sim, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 100 });
    const receipt = apply(sim, { type: 'organization.register-expense', organizationId, actorId,
      payeeAccountId: Object.values(sim.world.buildings)[0]!.accountId, amountCents: 200,
      periodMinutes: 1440, nextDueAt: sim.world.time + 1 });
    const expenseId = receipt.expenseId!;
    sim.advance(1, { interruptible: false });
    const checkpoint = bytes(sim);
    const store = new CheckpointStore(new MemoryCheckpointStorage(), async data => createHash('sha256').update(data).digest('hex'));
    await sim.checkpoint(store, 'cooperative');
    const restored = keep((await Simulation.fromCheckpoint(store, 'cooperative'))!);
    expect(bytes(restored) === checkpoint).toBe(true);
    const expense = restored.world.life!.expenses[expenseId]!;
    expect(proposal(restored, [{ type: 'expense.update', expense: { ...expense, amountCents: 1 } }]).rejected).toHaveLength(1);
    expect(restored.organization({ type: 'organization.settle-expense', organizationId, actorId, expenseId })).toMatchObject({
      ok: false, reason: expect.stringMatching(/insufficient funds/i),
    });
    expect(restored.world.accounts[account]!.balanceCents).toBe(100);
    expect(bytes(restored) === checkpoint).toBe(true);
  });

  it.each(['leave', 'death', 'departure'] as const)('vacates the steward on %s without transferring its assets', method => {
    const sim = create();
    const { organizationId, actorId, memberId } = cooperative(sim);
    const group = () => sim.world.organizations!.groups[organizationId]!;
    const accountId = group().accountId;
    apply(sim, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 500 });
    apply(sim, { type: 'organization.transfer-authority', organizationId, actorId, memberId });
    if (method === 'leave') apply(sim, { type: 'organization.leave', organizationId, actorId: memberId });
    if (method === 'death') expect(proposal(sim, [{ type: 'citizen.die', citizenId: memberId, cause: 'Lifecycle fixture' }]).rejected).toEqual([]);
    if (method === 'departure') {
      const result = sim.demography!.depart([memberId]);
      expect(result.ok, result.reason).toBe(true);
    }
    expect(group().stewardId).toBeNull();
    expect(group().memberIds).toEqual([actorId]);
    expect(sim.world.accounts[accountId]!.balanceCents).toBe(500);
    expect(sim.organization({ type: 'organization.withdraw', organizationId, actorId, goodId: 'flour', quantity: 1 }).ok).toBe(false);
    assertWorldIntegrity(sim.world);
    apply(sim, { type: 'organization.assume-authority', organizationId, actorId });
    expect(group().stewardId).toBe(actorId);
  });

  it('suspends acting authority during an actual local journey without replacing the member', () => {
    const sim = create();
    const { organizationId, actorId, memberId } = cooperative(sim);
    const group = () => sim.world.organizations!.groups[organizationId]!;
    apply(sim, { type: 'organization.transfer-authority', organizationId, actorId, memberId });
    const current = sim.world.citizens[memberId]!.position;
    const trip = sim.mobility!.travel(memberId, { ...current, x: current.x + 140 });
    expect(trip.ok, trip.reason).toBe(true);
    expect(isInTransit(sim.world, memberId)).toBe(true);
    const checkpoint = bytes(sim);
    expect(sim.organization({ type: 'organization.transfer-authority', organizationId, actorId: memberId, memberId: actorId })).toMatchObject({ ok: false, reason: expect.stringMatching(/travelling/i) });
    expect(sim.organization({ type: 'organization.assume-authority', organizationId, actorId })).toMatchObject({ ok: false });
    expect(bytes(sim) === checkpoint).toBe(true);
    expect(group().stewardId).toBe(memberId);
    sim.advance(trip.durationMinutes!, { interruptible: false });
    expect(isInTransit(sim.world, memberId)).toBe(false);
    apply(sim, { type: 'organization.transfer-authority', organizationId, actorId: memberId, memberId: actorId });
    expect(group().stewardId).toBe(actorId);
  });
});
