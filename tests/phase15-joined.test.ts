import { afterEach, describe, expect, it } from 'vitest';
import {
  ADULT_AGE_MINUTES, assertWorldIntegrity, availableHousingCapacity,
  householdPantryId, immigrantId, parseSave, serializeSave,
  type HouseholdCommand, type OrganizationCommand, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const flags = { households: true, lifeCycle: true, organizations: true } as const;
const sessions: Simulation[] = [];
function keep(sim: Simulation) {
  sessions.push(sim);
  return sim;
}
afterEach(() => {
  for (const sim of sessions.splice(0)) sim.dispose();
});

const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
function reload(sim: Simulation) {
  const checkpoint = bytes(sim);
  const restored = keep(Simulation.fromSave(parseSave(checkpoint)));
  expect(bytes(restored) === checkpoint, 'canonical save after restore').toBe(true);
  assertWorldIntegrity(restored.world);
  return restored;
}
function stage(sim: Simulation, ...commands: WorldCommand[]) {
  const result = sim.resolver.resolve([{
    id: `joined:${sim.world.revision}`, source: 'fixture', priority: 100, commands,
  }]);
  expect(result.rejected).toEqual([]);
}
function household(sim: Simulation, command: HouseholdCommand) {
  const result = sim.household(command);
  expect(result.ok, result.reason).toBe(true);
}
function organization(sim: Simulation, command: OrganizationCommand) {
  const result = sim.organization(command);
  expect(result.ok, result.reason).toBe(true);
  return result;
}
function totals(sim: Simulation) {
  const inventories = Object.values(sim.world.life!.inventories);
  return {
    cents: Object.values(sim.world.accounts).reduce((n, a) => n + a.balanceCents, 0),
    bread: inventories.reduce((n, inv) => n + (inv.bread ?? 0), 0),
    flour: inventories.reduce((n, inv) => n + (inv.flour ?? 0), 0),
  };
}
function seedChild(sim: Simulation, homeId: string, parentId: string, dueAt: number) {
  const result = sim.lifeCycle!.seedDependent({
    name: 'Lia', bornAt: dueAt - ADULT_AGE_MINUTES, homeId, parentIds: [parentId],
  });
  expect(result.ok, result.reason).toBe(true);
  expect(result.actorId).toBeDefined();
  return result.actorId!;
}
function expectUnaffiliated(sim: Simulation, id: string) {
  expect(sim.world.citizens[id]).toBeDefined();
  expect(sim.world.households!.membership[id]).toBeUndefined();
  for (const group of Object.values(sim.world.organizations!.groups)) {
    expect(group.memberIds).not.toContain(id);
    expect(group.stewardId).not.toBe(id);
  }
}

const workplaceId = 'incoming-service';
const dueAt = 430;
function fundedFixture() {
  const generated = Simulation.create({
    workload: 'phase13', population: 127, seed: 'funded-new-adult-admission',
    ...flags, recovery: false,
  });
  const snapshot = generated.snapshot();
  generated.dispose();
  const world = snapshot.world;
  const home = Object.values(world.buildings).find(b =>
    b.kind === 'home' && b.residents.length && availableHousingCapacity(world, b.id) > 0)!;
  home.capacity = home.residents.length + 2;
  const template = Object.values(world.buildings).find(b => b.kind !== 'home')!;
  const accountId = 'business:incoming-service';
  world.buildings[workplaceId] = {
    ...structuredClone(template), id: workplaceId, kind: 'workplace',
    name: 'Adult training services', accountId, employees: [], residents: [], jobs: 1,
  };
  world.accounts[accountId] = { id: accountId, ownerId: workplaceId, balanceCents: 0 };
  world.life!.inventories[workplaceId] = {};
  const sim = keep(Simulation.fromSave(snapshot));
  stage(sim,
    { type: 'money.transfer', from: template.accountId, to: accountId,
      amountCents: 200000, reason: 'Existing investment for a vacancy' },
    { type: 'money.transfer', from: template.accountId, to: world.demography!.outsideAccountId,
      amountCents: 100000, reason: 'Existing exterior settlement capital' },
  );
  expect(availableHousingCapacity(sim.world, home.id)).toBe(2);
  return { sim, home };
}

describe('Joined 15.1-15.3 lifecycle and membership reconciliation', () => {
  it('refuses guardian departure atomically, then vacates both memberships after adulthood', () => {
    const guardian = 'npc-00001', resident = 'npc-00002';
    const generated = Simulation.create({
      seed: 'phase151-households', population: 30, workload: 'phase13', ...flags,
    });
    const snapshot = generated.snapshot();
    generated.dispose();
    const homeId = snapshot.world.citizens[guardian]!.homeId;
    const home = snapshot.world.buildings[homeId]!;
    expect(snapshot.world.citizens[resident]!.homeId).toBe(homeId);
    home.capacity = Math.max(home.capacity, home.residents.length + 1);
    const sim = keep(Simulation.fromSave(snapshot));
    expect(availableHousingCapacity(sim.world, homeId)).toBeGreaterThan(0);
    const transition = sim.world.time + 1;
    const child = seedChild(sim, homeId, guardian, transition);
    expect(sim.world.lifeCycle!.dependents[child]).toMatchObject({
      status: 'dependent', guardianIds: [guardian], parentIds: [guardian],
    });
    const beforeSetup = totals(sim);
    household(sim, { type: 'household.create', actorId: guardian });
    const householdId = sim.world.households!.membership[guardian]!;
    const pantry = householdPantryId(householdId);
    household(sim, { type: 'household.invite', actorId: guardian, guestId: resident });
    household(sim, { type: 'household.join', actorId: resident, householdId });
    stage(sim, { type: 'entity.move', actorId: guardian, to: home.position, reason: 'Return home' });
    household(sim, { type: 'household.store', actorId: guardian, goodId: 'bread', quantity: 1 });
    const actorId = sim.world.player.id;
    const organizationId = organization(sim, {
      type: 'organization.create', actorId, name: 'Cooperativa do Cais',
    }).organizationId!;
    organization(sim, { type: 'organization.add-member', organizationId, actorId, memberId: guardian });
    organization(sim, { type: 'organization.contribute-money', organizationId, actorId, amountCents: 500 });
    stage(sim,
      { type: 'goods.adjust', ownerId: 'world', goodId: 'flour', delta: -3, reason: 'Move existing stock' },
      { type: 'goods.adjust', ownerId: actorId, goodId: 'flour', delta: 3, reason: 'Move existing stock' },
    );
    organization(sim, { type: 'organization.store', organizationId, actorId, goodId: 'flour', quantity: 2 });
    const expenseId = organization(sim, {
      type: 'organization.register-expense', organizationId, actorId,
      payeeAccountId: Object.values(sim.world.buildings)[0]!.accountId,
      amountCents: 200, periodMinutes: 1440, nextDueAt: sim.world.time + 30,
    }).expenseId!;
    organization(sim, { type: 'organization.transfer-authority', organizationId, actorId, memberId: guardian });
    const group = () => sim.world.organizations!.groups[organizationId]!;
    const accountId = group().accountId;
    const obligation = structuredClone(sim.world.life!.expenses[expenseId]!);
    const lots = structuredClone(sim.world.life!.foodShelfLife!.lots[pantry]!.bread!);
    expect(obligation).toBeDefined();
    expect(lots).toHaveLength(1);
    expect(totals(sim)).toEqual(beforeSetup);
    function expectAssets(run: Simulation) {
      expect(run.world.households!.groups[householdId]!.homeId).toBe(homeId);
      expect(run.world.households!.membership[resident]).toBe(householdId);
      expect(run.world.life!.inventories[pantry]?.bread).toBe(1);
      expect(run.world.life!.foodShelfLife!.lots[pantry]?.bread).toEqual(lots);
      expect(run.world.organizations!.groups[organizationId]!.accountId).toBe(accountId);
      expect(run.world.accounts[accountId]).toMatchObject({ ownerId: organizationId, balanceCents: 500 });
      expect(run.world.life!.inventories[organizationId]?.flour).toBe(2);
      expect(run.world.life!.expenses[expenseId]).toEqual(obligation);
    }
    expectAssets(sim);
    expect(group().stewardId).toBe(guardian);
    expect(group().memberIds).toContain(guardian);
    assertWorldIntegrity(sim.world);
    const changes: { commands: string[]; household: string | undefined; member: boolean; steward: string | null }[] = [];
    sim.bus.on('world.changed', event => {
      changes.push({ commands: [...event.commands], household: sim.world.households!.membership[guardian],
        member: group().memberIds.includes(guardian), steward: group().stewardId });
    });
    const refused = bytes(sim);
    expect(sim.demography!.depart([guardian]).ok).toBe(false);
    expect(changes).toEqual([]);
    expect(bytes(sim) === refused, 'rejected departure leaves the whole save untouched').toBe(true);
    assertWorldIntegrity(sim.world);
    sim.advance(transition - sim.world.time, { interruptible: false });
    expect(sim.world.lifeCycle!.dependents[child]).toMatchObject({
      status: 'adult', becameAdultAt: transition, parentIds: [guardian],
    });
    expectUnaffiliated(sim, child);
    expectAssets(sim);
    expect(sim.world.households!.membership[guardian]).toBe(householdId);
    expect(group().stewardId).toBe(guardian);
    const beforeDeparture = totals(sim);
    changes.length = 0;
    const departure = sim.demography!.depart([guardian]);
    expect(departure.ok, departure.reason).toBe(true);
    const departureEvents = changes.filter(change => change.commands.includes('demography.depart'));
    expect(departureEvents).toHaveLength(1);
    expect(departureEvents[0]).toMatchObject({ household: undefined, member: false, steward: null });
    // Downstream notifications are allowed, but none may observe partial reconciliation.
    for (const change of changes) expect(change).toMatchObject({ household: undefined, member: false, steward: null });
    expect(group().memberIds).toEqual([actorId]);
    expect(sim.world.households!.membership[guardian]).toBeUndefined();
    expect(totals(sim)).toEqual(beforeDeparture);
    expectAssets(sim);
    expectUnaffiliated(sim, child);
    expect(sim.bus.errors).toEqual([]);
    assertWorldIntegrity(sim.world);
    const restored = reload(sim);
    expectAssets(restored);
    expectUnaffiliated(restored, child);
    expect(totals(restored)).toEqual(beforeDeparture);
  });

  it.each([
    { direction: 'admission first', priority: 1100, adultFirst: false },
    { direction: 'adulthood first', priority: 900, adultFirst: true },
  ])('replays the cohort boundary with $direction', ({ priority, adultFirst }) => {
    const { sim, home } = fundedFixture();
    const parent = home.residents[0]!;
    household(sim, { type: 'household.create', actorId: parent });
    const actorId = sim.world.player.id;
    const organizationId = organization(sim, { type: 'organization.create', actorId, name: 'Cooperativa do Cais' }).organizationId!;
    organization(sim, { type: 'organization.add-member', actorId, organizationId, memberId: parent });
    const adult = seedChild(sim, home.id, parent, dueAt), immigrant = immigrantId(1);
    const observed: string[] = [];
    sim.bus.on('world.changed', event => {
      for (const c of event.commands) if (c === 'demography.admit' || c === 'lifecycle.adult') observed.push(c);
    });
    sim.scheduler.register('test.admission', () => {
      const result = sim.demography!.admit(home.id, workplaceId);
      expect(result.ok, result.reason).toBe(true);
    });
    sim.scheduler.schedule({ id: 'test.admission', kind: 'test.admission', dueAt, priority });
    sim.advance(dueAt - sim.world.time, { interruptible: false });
    expect(observed).toEqual(adultFirst ? ['lifecycle.adult', 'demography.admit'] : ['demography.admit', 'lifecycle.adult']);
    expect(sim.world.lifeCycle!.dependents[adult]!.becameAdultAt).toBe(dueAt);
    expect(sim.world.demography!.admissions![immigrant]!.admittedAt).toBe(dueAt);
    const first = adultFirst ? adult : immigrant, second = adultFirst ? immigrant : adult;
    expect(sim.scheduler.getTask('population:00000')?.payload).toContain(first);
    expect(sim.scheduler.getTask('population:00000')?.payload).not.toContain(second);
    if (!adultFirst) expect(sim.scheduler.getTask('population:00001')?.payload).toEqual([second]);
    expectUnaffiliated(sim, adult);
    const resumed = reload(sim);
    expectUnaffiliated(resumed, adult);
    for (const now of [490, 610, 850, 1570]) {
      for (const run of [sim, resumed]) run.advance(now - run.world.time, { interruptible: false });
    }
    expect(bytes(resumed) === bytes(sim), 'canonical save at minute 1570').toBe(true);
    for (const run of [sim, resumed]) {
      expectUnaffiliated(run, adult);
      expect(run.bus.errors).toEqual([]);
      assertWorldIntegrity(run.world);
    }
  });
});
