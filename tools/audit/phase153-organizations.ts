import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, isInTransit, isUrbanResident, parseSave, serializeSave, type OrganizationCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const started = performance.now();
const seed = 'phase153-cooperative-300';
const population = 300;
const days = 15;
const continuous = Simulation.create({ workload: 'phase13', population, seed, organizations: true });
const start = continuous.world.time;
const actorId = continuous.world.player.id;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const apply = (sim: Simulation, command: OrganizationCommand) => {
  const receipt = sim.organization(command);
  assert.ok(receipt.ok, receipt.reason);
  return receipt;
};

const { organizationId } = apply(continuous, { type: 'organization.create', actorId, name: 'Cooperativa do Cais' });
assert.ok(organizationId);
apply(continuous, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 1000 });
assert.deepEqual(continuous.resolver.resolve([{ id: 'move-fixture-flour', source: 'criterion', priority: 50, commands: [
  { type: 'goods.adjust', ownerId: 'world', goodId: 'flour', delta: -3, reason: 'Transfer existing scenario stock' },
  { type: 'goods.adjust', ownerId: actorId, goodId: 'flour', delta: 3, reason: 'Transfer existing scenario stock' },
] }]).rejected, []);
apply(continuous, { type: 'organization.store', organizationId, actorId, goodId: 'flour', quantity: 3 });

const payeeAccountId = Object.values(continuous.world.buildings)[0]!.accountId;
const { expenseId } = apply(continuous, { type: 'organization.register-expense', organizationId, actorId, payeeAccountId,
  amountCents: 175, periodMinutes: 1440, nextDueAt: start + 5 * 1440 });
assert.ok(expenseId);
const assets = (sim: Simulation) => {
  const organization = sim.world.organizations!.groups[organizationId]!;
  return {
    id: organization.id, treasury: sim.world.accounts[organization.accountId]!,
    stock: sim.world.life!.inventories[organization.id]!,
    expense: sim.world.life!.expenses[expenseId]!,
  };
};
const before = structuredClone(assets(continuous));
assert.equal(before.treasury.balanceCents, 1000);
assert.deepEqual(before.stock, { flour: 3 });
assert.equal(before.expense.actorId, organizationId);

let branch: Simulation | undefined;
let successor: string | undefined;
let preTransferSha256: string | undefined;
let postTransferSha256: string | undefined;
let day4Sha256: string | undefined;
let resumedDay4Sha256: string | undefined;
let refusalChecked = false;

try {
  for (let day = 1; day <= days; day++) {
    for (let hour = 1; hour <= 24; hour++) {
      continuous.advance(60, { interruptible: false });
      branch?.advance(60, { interruptible: false });
    }
    assertWorldIntegrity(continuous.world);
    assert.deepEqual(continuous.bus.errors, []);
    assert.deepEqual(assets(continuous), before);
    assert.equal(continuous.scheduler.hasTask(`expense:${expenseId}`), false);
    if (day === 3) {
      successor = Object.keys(continuous.world.citizens).sort().find(id => {
        const actor = continuous.world.citizens[id]!;
        return actor.alive && isUrbanResident(continuous.world, id) && !isInTransit(continuous.world, id)
          && (actor.activity.kind !== 'walking' || actor.activity.until <= continuous.world.time);
      });
      assert.ok(successor);
      apply(continuous, { type: 'organization.add-member', organizationId, actorId, memberId: successor });
      const checkpoint = bytes(continuous);
      preTransferSha256 = sha256(checkpoint);
      branch = Simulation.fromSave(parseSave(checkpoint));
      assert.equal(bytes(branch), checkpoint);
      for (const sim of [continuous, branch]) {
        apply(sim, { type: 'organization.transfer-authority', organizationId, actorId, memberId: successor });
        assert.deepEqual(assets(sim), before);
        assert.equal(sim.world.organizations!.groups[organizationId]!.stewardId, successor);
        const after = bytes(sim);
        assert.equal(sim.organization({ type: 'organization.withdraw', organizationId, actorId, goodId: 'flour', quantity: 1 }).ok, false);
        assert.equal(bytes(sim), after);
      }
      refusalChecked = true;
      const postTransfer = bytes(continuous);
      assert.equal(bytes(branch), postTransfer);
      postTransferSha256 = sha256(postTransfer);
      branch.dispose();
      branch = Simulation.fromSave(parseSave(postTransfer));
      assert.equal(bytes(branch), postTransfer);
    } else if (day === 4) {
      assert.ok(branch);
      const uninterrupted = bytes(continuous);
      const resumed = bytes(branch);
      day4Sha256 = sha256(uninterrupted);
      resumedDay4Sha256 = sha256(resumed);
      assert.equal(day4Sha256, resumedDay4Sha256);
      assert.deepEqual(assets(branch), before);
      assert.equal(branch.world.organizations!.groups[organizationId]!.stewardId, successor);
      assertWorldIntegrity(branch.world);
      assert.deepEqual(branch.bus.errors, []);
      branch.dispose();
      branch = undefined;
    }
  }
  assert.equal(continuous.world.time - start, 21600);
  assert.equal(continuous.world.organizations!.groups[organizationId]!.stewardId, successor);
  const final = bytes(continuous);
  branch = Simulation.fromSave(parseSave(final));
  assert.equal(bytes(branch), final);
  const finalSha256 = sha256(final);
  console.log(JSON.stringify({
    workload: 'phase13', seed, population, days, minutes: 21600, elapsedSeconds: Math.round((performance.now() - started) / 100) / 10,
    organizations: Object.keys(continuous.world.organizations!.groups).length, integrityChecks: days, busErrors: 0,
    transfer: { day: 3, from: actorId, to: successor, oldAuthorityRefusedAtomically: refusalChecked },
    assets: { balanceCents: before.treasury.balanceCents, stock: before.stock, expense: before.expense, preserved: true },
    preTransferSha256, postTransferSha256, day4Sha256, resumedDay4Sha256, finalSha256, finalRestoreSha256: sha256(bytes(branch)),
  }, null, 2));
} finally {
  branch?.dispose();
  continuous.dispose();
}
