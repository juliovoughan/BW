import { describe, expect, it } from 'vitest';
import { availableHousingCapacity, parseSave, serializeSave, validateSave, type WorldEventMap, type WorldState } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

/** Neutral synthetic source: an opaque external event with a stable ID. */
const SEED = 'phase15-lifecycle-bridge';
const create = () => Simulation.create({ workload: 'phase13', population: 30, seed: SEED, recovery: false, lifeCycle: true });
function family(world: WorldState) {
  const homeId = Object.values(world.buildings).filter(b => b.kind === 'home' && availableHousingCapacity(world, b.id) > 0 && b.residents.length > 0).map(b => b.id).sort()[0]!;
  return { homeId, adults: [...world.buildings[homeId]!.residents].sort() };
}

describe('Phase 15.2 life cycle — confirmed-birth bridge', () => {
  it('applies a confirmed external birth once, through the canonical schedule + birth path, at the current minute', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const seen: WorldEventMap['world.changed'][] = []; sim.bus.on('world.changed', e => { if (e.source === 'lifecycle') seen.push(e); });
    const event = { eventId: 'external-birth:0001', parentIds: [adults[0]!], homeId, name: 'Ari Neutral' };
    const free = availableHousingCapacity(world, homeId);
    const first = sim.lifeCycle!.confirmBirth(event);
    expect(first).toMatchObject({ ok: true, birthId: 'birth:1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.commands).toEqual(['lifecycle.schedule-birth', 'lifecycle.birth']);
    const birth = world.lifeCycle!.births['birth:1']!;
    expect(birth).toMatchObject({ status: 'born', sourceEventId: event.eventId, scheduledAt: world.time, dueAt: world.time, resolvedAt: world.time, childId: first.childId });
    expect(world.lifeCycle!.dependents[first.childId!]).toMatchObject({ bornAt: world.time, homeId, guardianIds: [adults[0]], parentIds: [adults[0]], origin: 'birth', status: 'dependent' });
    expect(world.citizens[first.childId!]).toBeUndefined();
    expect(availableHousingCapacity(world, homeId)).toBe(free - 1);
    expect(world.lifeCycle!.stats).toMatchObject({ scheduledBirths: 1, births: 1 });
    validateSave(sim.snapshot());
  });

  it('never duplicates a re-delivered event, before or after save/load, and the resolver refuses forged repeats', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const event = { eventId: 'external-birth:0002', parentIds: [adults[0]!], homeId, name: 'Bea Neutral' };
    const first = sim.lifeCycle!.confirmBirth(event);
    const afterFirst = serializeSave(sim.snapshot());
    expect(sim.lifeCycle!.confirmBirth(event)).toEqual({ ok: true, duplicate: true, birthId: first.birthId, childId: first.childId });
    expect(serializeSave(sim.snapshot())).toBe(afterFirst);
    // A forged direct resolver delivery of the same ID is refused atomically.
    const forged = sim.resolver.resolve([{ id: 'forged', source: 'test', priority: 100, commands: [
      { type: 'lifecycle.schedule-birth', eventId: event.eventId, parentIds: event.parentIds, homeId, dueAt: world.time, name: 'x' },
      { type: 'lifecycle.birth', birthId: 'birth:2' }] }]);
    expect(forged.rejected[0]?.reason).toMatch(/already applied/);
    expect(serializeSave(sim.snapshot())).toBe(afterFirst);
    sim.advance(90, { interruptible: false });
    const saved = serializeSave(sim.snapshot());
    const restored = Simulation.fromSave(parseSave(saved));
    expect(restored.lifeCycle!.confirmBirth(event)).toMatchObject({ ok: true, duplicate: true, childId: first.childId });
    expect(serializeSave(restored.snapshot())).toBe(saved);
    // Same ID with different data is refused, not merged.
    expect(restored.lifeCycle!.confirmBirth({ ...event, name: 'Other' }).ok).toBe(false);
    sim.advance(120, { interruptible: false }); restored.advance(120, { interruptible: false });
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
    expect(Object.keys(restored.world.lifeCycle!.dependents)).toEqual([first.childId]);
  });

  it('rejects invalid events without partial state and leaves the event ID unconsumed', () => {
    const sim = create(), world = sim.world, { homeId, adults } = family(world);
    const outsider = Object.values(world.citizens).find(c => c.alive && c.homeId !== homeId)!.id;
    const before = serializeSave(sim.snapshot());
    const invalid = [
      { eventId: 'external-birth:0003', parentIds: [outsider], homeId },              // responsible adult not in the household
      { eventId: 'external-birth:0003', parentIds: [adults[0]!], homeId: 'no-such-home' },
      { eventId: 'external-birth:0003', parentIds: [], homeId },
      { eventId: 'external-birth:0003', parentIds: ['player'], homeId },              // the player is out of scope
      { eventId: '', parentIds: [adults[0]!], homeId },
      { eventId: 'x'.repeat(129), parentIds: [adults[0]!], homeId },
    ];
    for (const event of invalid) expect(sim.lifeCycle!.confirmBirth(event).ok).toBe(false);
    // A schedule-birth carrying an event ID alone (no birth in the same proposal) is refused as non-atomic.
    expect(sim.resolver.resolve([{ id: 'partial', source: 'test', priority: 100, commands: [
      { type: 'lifecycle.schedule-birth', eventId: 'external-birth:0003', parentIds: [adults[0]!], homeId, dueAt: world.time, name: 'x' }] }]).rejected[0]?.reason).toMatch(/atomically/);
    expect(serializeSave(sim.snapshot())).toBe(before);
    expect(sim.lifeCycle!.confirmBirth({ eventId: 'external-birth:0003', parentIds: [adults[0]!], homeId }).ok).toBe(true);
    // A full household refuses the next event the same way.
    while (availableHousingCapacity(world, homeId) > 0) sim.lifeCycle!.seedDependent({ name: 'Fill', bornAt: world.time - 525949, homeId, parentIds: [] });
    const full = serializeSave(sim.snapshot());
    expect(sim.lifeCycle!.confirmBirth({ eventId: 'external-birth:0004', parentIds: [adults[0]!], homeId }).reason).toMatch(/capacity/);
    expect(serializeSave(sim.snapshot())).toBe(full);
  });

  it('is opt-in: worlds without the life cycle refuse the bridge and keep their saves unchanged', () => {
    const plain = Simulation.create({ workload: 'phase13', population: 12, seed: SEED, recovery: false });
    const text = serializeSave(plain.snapshot());
    expect(plain.lifeCycle).toBeUndefined();
    expect(Simulation.fromSave(parseSave(text)).world.lifeCycle).toBeUndefined();
    const upgraded = Simulation.fromSave(parseSave(text), { lifeCycle: true });
    expect(upgraded.world.lifeCycle!.births).toEqual({});
  });
});
