import { describe, expect, it } from 'vitest';
import {
  ADULT_AGE_MINUTES, ageYears, assertWorldIntegrity, availableHousingCapacity, parseSave, serializeSave, validateSave,
  type SaveSnapshot, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const SEED = 'phase15-lifecycle';
const create = (population = 30) => Simulation.create({ workload: 'phase13', population, seed: SEED, recovery: false, lifeCycle: true });
const commit = (sim: Simulation, commands: WorldCommand[]) => sim.resolver.resolve([{ id: `test:${sim.world.revision}`, source: 'test', priority: 100, commands }]);
const money = (world: WorldState) => Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0);
/** Homes with real spare capacity and at least `adults` living adult residents, by ID. */
function familyHomes(world: WorldState, adults = 1) {
  return Object.values(world.buildings).filter(b => b.kind === 'home' && availableHousingCapacity(world, b.id) > 0
    && b.residents.filter(id => world.citizens[id]?.alive).length >= adults).map(b => b.id).sort();
}
function family(world: WorldState, adults = 1) {
  const homeId = familyHomes(world, adults)[0]; expect(homeId, 'fixture needs a home with spare capacity').toBeDefined();
  return { homeId: homeId!, adults: [...world.buildings[homeId!]!.residents].sort() };
}

describe('Phase 15.2 life cycle — opt-in, defaults and old saves', () => {
  it('stays absent unless enabled, restores old saves byte-identically and enables without touching the rest', () => {
    const plain = Simulation.create({ workload: 'phase13', population: 12, seed: SEED, recovery: false });
    expect(plain.world.lifeCycle).toBeUndefined(); expect(plain.lifeCycle).toBeUndefined();
    plain.advance(120, { interruptible: false });
    const text = serializeSave(plain.snapshot());
    const restored = Simulation.fromSave(parseSave(text));
    expect(restored.world.lifeCycle).toBeUndefined();
    expect(serializeSave(restored.snapshot())).toBe(text);
    const upgraded = Simulation.fromSave(parseSave(text), { lifeCycle: true });
    expect(upgraded.world.lifeCycle).toMatchObject({ version: 1, enabledAt: plain.world.time, births: {}, dependents: {} });
    expect({ ...upgraded.snapshot().world, lifeCycle: undefined }).toEqual({ ...plain.snapshot().world, lifeCycle: undefined });
    expect(() => Simulation.create({ workload: 'phase03', population: 5, seed: SEED, lifeCycle: true })).toThrow(/life cycle requires/);
  });
});

describe('Phase 15.2 life cycle — birth and household dependency', () => {
  it('reserves a real place, is born at the due minute as a dependent (not a citizen) and never repeats', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const free = availableHousingCapacity(world, homeId), total = money(world);
    expect(sim.lifeCycle!.scheduleBirth({ parentIds: [adults[0]!], homeId, dueAt: world.time + 30, name: 'Noa Test' })).toEqual({ ok: true, birthId: 'birth:1' });
    expect(availableHousingCapacity(world, homeId)).toBe(free - 1);
    expect(money(world)).toBe(total);
    // Not before it is due; forged early birth is rejected without effect.
    const revision = world.revision;
    expect(commit(sim, [{ type: 'lifecycle.birth', birthId: 'birth:1' }]).rejected[0]?.reason).toMatch(/before it is due/);
    expect(world.revision).toBe(revision);
    sim.advance(30, { interruptible: false });
    const state = world.lifeCycle!, child = state.births['birth:1']!.childId!;
    expect(state.births['birth:1']).toMatchObject({ status: 'born', resolvedAt: world.time - 0 });
    expect(state.dependents[child]).toMatchObject({ status: 'dependent', bornAt: state.births['birth:1']!.resolvedAt, homeId, guardianIds: [adults[0]], parentIds: [adults[0]], origin: 'birth' });
    expect(world.citizens[child]).toBeUndefined(); expect(world.accounts[`citizen:${child}`]).toBeUndefined();
    expect(availableHousingCapacity(world, homeId)).toBe(free - 1);
    expect(state.stats).toMatchObject({ scheduledBirths: 1, births: 1, cancelledBirths: 0 });
    // Replays of the same birth are refused; no second child.
    expect(commit(sim, [{ type: 'lifecycle.birth', birthId: 'birth:1' }]).rejected[0]?.reason).toMatch(/already resolved/);
    expect(Object.keys(world.lifeCycle!.dependents)).toEqual([child]);
    // Adult-only systems keep refusing the minor.
    expect(sim.employment.apply(child, Object.values(world.buildings).find(b => b.kind !== 'home')!.id).ok).toBe(false);
    expect(commit(sim, [{ type: 'demography.depart', actorIds: [child], consentIds: [child], destination: 'x', cause: 'x' }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
  });

  it('refuses births beyond household capacity and keeps other entrants out of reserved places', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const free = availableHousingCapacity(world, homeId);
    expect(sim.lifeCycle!.scheduleBirth({ parentIds: [adults[0]!], homeId, dueAt: world.time + 600 }).ok).toBe(true);
    for (let i = 1; i < free; i++) expect(sim.lifeCycle!.seedDependent({ name: `Fill ${i}`, bornAt: world.time - i * 525949, homeId, parentIds: [] }).ok).toBe(true);
    expect(availableHousingCapacity(world, homeId)).toBe(0);
    const other = Object.values(world.citizens).find(c => c.alive && c.homeId !== homeId)!;
    const before = serializeSave(sim.snapshot());
    // One more minor, another birth, or a resident moving in: all refused atomically.
    expect(sim.lifeCycle!.seedDependent({ name: 'Overflow', bornAt: world.time - 525949, homeId, parentIds: [] }).reason).toMatch(/capacity/);
    if (adults[1]) expect(sim.lifeCycle!.scheduleBirth({ parentIds: [adults[1]!], homeId, dueAt: world.time + 700 }).reason).toMatch(/capacity/);
    const move = commit(sim, [{ type: 'property.move', actorId: other.id, buildingId: homeId }]).rejected;
    expect(move).toHaveLength(1); expect(move[0]!.reason).toMatch(/capacity|housing/i);
    expect(serializeSave(sim.snapshot())).toBe(before);
    // Non-resident parents are refused; a cancellation frees the place.
    expect(sim.lifeCycle!.scheduleBirth({ parentIds: [other.id], homeId, dueAt: world.time + 700 }).ok).toBe(false);
    expect(sim.lifeCycle!.cancelBirth('birth:1', 'scenario change').ok).toBe(true);
    expect(availableHousingCapacity(world, homeId)).toBe(1);
    assertWorldIntegrity(world);
  });
});

describe('Phase 15.2 life cycle — adult transition around the boundary', () => {
  it('transitions exactly once at 18, identically when saved before or exactly at the boundary', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const t0 = world.time, due = t0 + 90;
    const seeded = sim.lifeCycle!.seedDependent({ name: 'Iris Test', bornAt: due - ADULT_AGE_MINUTES, homeId, parentIds: [adults[0]!] });
    expect(seeded.ok).toBe(true); const id = seeded.actorId!;
    sim.advance(60, { interruptible: false });
    expect(ageYears(world.lifeCycle!.dependents[id]!.bornAt, world.time)).toBe(17);
    expect(world.citizens[id]).toBeUndefined();
    const before = serializeSave(sim.snapshot());
    sim.advance(30, { interruptible: false }); // exactly at the boundary: the transition runs within this advance
    expect(world.time).toBe(due);
    const atBoundary = serializeSave(sim.snapshot());
    const adult = world.citizens[id]!;
    expect(adult).toMatchObject({ age: 18, alive: true, homeId, bornAt: due - ADULT_AGE_MINUTES, name: 'Iris Test' });
    expect(adult.workplaceId).toBeUndefined(); expect(world.life!.jobs[id]).toBeUndefined();
    expect(world.accounts[adult.accountId]).toMatchObject({ balanceCents: 0, ownerId: id });
    expect(world.transactions.some(t => t.from === adult.accountId || t.to === adult.accountId)).toBe(false);
    expect(world.buildings[homeId]!.residents).toContain(id);
    expect(adult.relationships[adults[0]!]).toBeDefined(); expect(world.citizens[adults[0]!]!.relationships[id]).toEqual(adult.relationships[adults[0]!]);
    expect(world.society!.actors[id]).toBeDefined(); expect(world.autonomy!.actors[id]).toBeDefined(); expect(world.life!.development!.actors[id]).toBeDefined();
    expect(world.lifeCycle!.dependents[id]).toMatchObject({ status: 'adult', becameAdultAt: due, guardianIds: [] });
    expect(world.lifeCycle!.stats.adultTransitions).toBe(1);
    // Replay is refused; the household place was converted, not duplicated.
    expect(commit(sim, [{ type: 'lifecycle.adult', actorId: id }]).rejected[0]?.reason).toMatch(/already happened/);
    sim.advance(120, { interruptible: false });
    const continuous = serializeSave(sim.snapshot());
    // Resume from both sides of the boundary: same bytes, a single transition.
    for (const text of [before, atBoundary]) {
      const resumed = Simulation.fromSave(parseSave(text));
      resumed.advance(due + 120 - resumed.world.time, { interruptible: false });
      expect(resumed.world.lifeCycle!.stats.adultTransitions).toBe(1);
      expect(serializeSave(resumed.snapshot())).toBe(continuous);
    }
    // The new adult runs ordinary routines afterwards (registered with the runtime engines).
    expect(world.citizens[id]!.lastUpdateAt).toBeGreaterThan(due);
    assertWorldIntegrity(world);
  });
});

describe('Phase 15.2 life cycle — responsibilities, death and corruption', () => {
  it('hands responsibility on through the existing death and archive, and keeps guardians from leaving', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world, 2);
    const [guardian, housemate] = adults as [string, string];
    const id = sim.lifeCycle!.seedDependent({ name: 'Rui Test', bornAt: world.time - 10 * 525949, homeId, parentIds: [guardian] }).actorId!;
    // A responsible adult cannot depart or move out alone: whole proposal refused, no fare charged.
    const total = money(world), balance = world.accounts[world.citizens[guardian]!.accountId]!.balanceCents;
    expect(commit(sim, [{ type: 'demography.depart', actorIds: [guardian], consentIds: [guardian], destination: 'Mainland', cause: 'test' }]).rejected[0]?.reason).toMatch(/cannot leave a dependent/);
    expect(world.accounts[world.citizens[guardian]!.accountId]!.balanceCents).toBe(balance); expect(money(world)).toBe(total);
    expect(commit(sim, [{ type: 'citizen.die', citizenId: guardian, cause: 'test death' }]).rejected).toEqual([]);
    expect(world.lifeCycle!.dependents[id]!.guardianIds).toEqual([housemate]);
    expect(world.archives[guardian]!.pendingConsequences.join(' ')).toContain(id);
    expect(world.lifeCycle!.stats).toMatchObject({ guardianLosses: 1, guardianReassignments: 1, unattended: 0 });
    // Forged guardian loss for a living adult is refused.
    expect(commit(sim, [{ type: 'lifecycle.guardian-lost', actorId: housemate }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
    // With no adult left the dependent is explicitly unattended (counted), never silently dropped.
    for (const other of world.buildings[homeId]!.residents.filter(r => r !== housemate)) commit(sim, [{ type: 'citizen.die', citizenId: other, cause: 'test' }]);
    expect(commit(sim, [{ type: 'citizen.die', citizenId: housemate, cause: 'test' }]).rejected).toEqual([]);
    expect(world.lifeCycle!.dependents[id]).toMatchObject({ guardianIds: [], unattendedSince: world.time });
    expect(world.lifeCycle!.stats.unattended).toBe(1);
    expect(sim.lifeCycle!.signals()).toMatchObject({ unattended: 1, invalidGuardians: 0, overdueTransitions: 0 });
    assertWorldIntegrity(world);
  });

  it('rejects corrupted life-cycle saves instead of repairing them', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world, 2);
    const id = sim.lifeCycle!.seedDependent({ name: 'Lia Test', bornAt: world.time - 5 * 525949, homeId, parentIds: [adults[0]!] }).actorId!;
    const good = sim.snapshot(); validateSave(good);
    const tamper = (edit: (s: SaveSnapshot) => void) => { const copy = structuredClone(good); edit(copy); return () => validateSave(copy); };
    expect(tamper(s => { s.world.lifeCycle!.dependents[id]!.guardianIds = [adults[1]!, 'nobody']; })).toThrow();
    expect(tamper(s => { s.world.lifeCycle!.stats.adultTransitions = 3; })).toThrow(/statistics/);
    expect(tamper(s => { s.world.lifeCycle!.dependents[id]!.adultAt += 1; })).toThrow(/age record/);
    expect(tamper(s => { s.world.buildings[homeId]!.capacity = s.world.buildings[homeId]!.residents.length; })).toThrow(/capacity/);
    expect(tamper(s => { delete s.world.lifeCycle!.dependents[id]; })).toThrow();
  });
});
