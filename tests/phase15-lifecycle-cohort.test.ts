import { describe, expect, it } from 'vitest';
import { ADULT_AGE_MINUTES, availableHousingCapacity, immigrantId, parseSave, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'funded-new-adult-admission';
const dueAt = 430;
const workplaceId = 'incoming-service';

function fundedFixture(lifeCycle = true) {
  const generated = Simulation.create({ workload: 'phase05', population: 127, seed, ...(lifeCycle ? { lifeCycle: true } : {}), recovery: false });
  const snapshot = generated.snapshot();
  generated.dispose();
  const world = snapshot.world;
  const home = Object.values(world.buildings).find(b => b.kind === 'home' && b.residents.length && availableHousingCapacity(world, b.id) > 0)!;
  home.capacity = home.residents.length + 2;
  const template = Object.values(world.buildings).find(b => b.kind !== 'home')!;
  const accountId = 'business:incoming-service';
  world.buildings[workplaceId] = { ...structuredClone(template), id: workplaceId, kind: 'workplace', name: 'Adult training services', accountId, employees: [], residents: [], jobs: 1 };
  world.accounts[accountId] = { id: accountId, ownerId: workplaceId, balanceCents: 0 };
  world.life!.inventories[workplaceId] = {};
  const sim = Simulation.fromSave(snapshot);
  expect(sim.resolver.resolve([{ id: 'fund-vacancy', source: 'test', priority: 1, commands: [
    { type: 'money.transfer', from: template.accountId, to: accountId, amountCents: 200000, reason: 'Existing investment for a vacancy' },
    { type: 'money.transfer', from: template.accountId, to: world.demography!.outsideAccountId, amountCents: 100000, reason: 'Existing exterior settlement capital' },
  ] }]).rejected).toEqual([]);
  expect(availableHousingCapacity(sim.world, home.id)).toBe(2);
  return { sim, home };
}

describe('Phase 15.2 same-minute admission and adulthood across population cohorts', () => {
  it.each([
    { direction: 'admission first', priority: 1100, adultFirst: false },
    { direction: 'adulthood first', priority: 900, adultFirst: true },
  ])('keeps the live cohort order on restore with $direction', ({ priority, adultFirst }) => {
    const { sim, home } = fundedFixture();
    const child = sim.lifeCycle!.seedDependent({ name: 'Synthetic adult', bornAt: dueAt - ADULT_AGE_MINUTES, homeId: home.id, parentIds: [home.residents[0]!] });
    expect(child.ok).toBe(true);
    const adult = child.actorId!, immigrant = immigrantId(1);
    const observed: string[] = [];
    sim.bus.on('world.changed', event => {
      for (const command of event.commands) if (command === 'demography.admit' || command === 'lifecycle.adult') observed.push(command);
    });
    sim.scheduler.register('test.admission', () => {
      const result = sim.demography!.admit(home.id, workplaceId);
      expect(result, result.reason).toMatchObject({ ok: true });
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

    const checkpoint = serializeSave(sim.snapshot());
    if (adultFirst) {
      const legacy = sim.snapshot();
      delete legacy.world.demography!.admissions![immigrant]!.memberRevision;
      delete legacy.world.lifeCycle!.dependents[adult]!.memberRevision;
      const legacyBytes = serializeSave(legacy);
      expect(serializeSave(Simulation.fromSave(parseSave(legacyBytes)).snapshot()) === legacyBytes).toBe(true);
    }
    const resumed = Simulation.fromSave(parseSave(checkpoint));
    expect(serializeSave(resumed.snapshot())).toBe(checkpoint);
    for (const now of [490, 610, 850, 1570]) {
      for (const run of [sim, resumed]) run.advance(now - run.world.time, { interruptible: false });
    }
    expect(serializeSave(resumed.snapshot()) === serializeSave(sim.snapshot()), 'canonical save at minute 1570').toBe(true);
    expect(sim.bus.errors).toEqual([]);
    expect(resumed.bus.errors).toEqual([]);
  });

  it('keeps opt-out admissions and their restores in the old save shape', () => {
    const { sim, home } = fundedFixture(false);
    expect(sim.demography!.admit(home.id, workplaceId).ok).toBe(true);
    expect(sim.world.lifeCycle).toBeUndefined();
    expect(sim.world.demography!.admissions![immigrantId(1)]).not.toHaveProperty('memberRevision');
    const snapshot = serializeSave(sim.snapshot());
    expect(serializeSave(Simulation.fromSave(parseSave(snapshot)).snapshot()) === snapshot).toBe(true);
  });
});
