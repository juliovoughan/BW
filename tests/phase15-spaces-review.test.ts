import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, initializeSpaces, type Position, type WorldCommand, type WorldState } from '@blackwater/core';
import { Simulation, type SpaceLayoutOptions } from '@blackwater/simulation';

/** Directed regressions for the three review findings on the 15.0 candidate. */
const SEED = 'phase15-spaces';
const create = (spaces: true | SpaceLayoutOptions = true, population = 30) =>
  Simulation.create({ workload: 'phase13', population, seed: SEED, recovery: false, spaces });
function layout(world: WorldState) {
  const store = Object.values(world.spaces!.spaces).find(s => s.id.endsWith('#floor'))!.buildingId;
  return { store, floor: `${store}#floor`, storeroom: `${store}#storeroom`, door: `${store}>door`, inner: `${store}>storeroom` };
}
function doorstep(world: WorldState, buildingId: string): Position {
  const b = world.buildings[buildingId]!;
  return { x: b.position.x, y: b.position.y + b.height / 2 + 12, regionId: b.position.regionId };
}
const run = (sim: Simulation, commands: WorldCommand[], id = `test:${sim.world.revision}`) =>
  sim.resolver.resolve([{ id, source: 'test', priority: 100, commands }]);
function place(sim: Simulation, actorId: string, to: Position) {
  expect(run(sim, [{ type: 'entity.move', actorId, to: { ...to }, reason: 'test setup' }]).rejected).toEqual([]);
}
const visitors = (world: WorldState, building: string, n: number) => Object.values(world.citizens)
  .filter(c => c.alive && c.workplaceId !== building && c.homeId !== building && !world.life?.jobs[c.id]).map(c => c.id).sort().slice(0, n);
/** An idle employee of the store, standing on its sales floor. */
function workerOnFloor(sim: Simulation) {
  const { store, door, floor } = layout(sim.world);
  const worker = sim.world.buildings[store]!.employees.filter(id => sim.world.life!.jobs[id]?.workplaceId === store).sort()[0]!;
  expect(worker).toBeDefined();
  const now = sim.world.time;
  expect(run(sim, [{ type: 'citizen.update', citizenId: worker, patch: { activity: { kind: 'idle', startedAt: now, until: now } } }]).rejected).toEqual([]);
  place(sim, worker, sim.world.buildings[store]!.position);
  expect(sim.spaces!.request([{ actorId: worker, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: floor });
  return worker;
}
const comparable = (world: WorldState) => { const copy = structuredClone(world) as WorldState; copy.revision = 0; return copy; };

describe('15.0 review — worker access reads the transactional employment state', () => {
  it('refuses revoke-then-pass atomically, with no partial state change', () => {
    const sim = create();
    const { inner, floor } = layout(sim.world);
    const worker = workerOnFloor(sim), before = comparable(sim.world);
    const result = run(sim, [{ type: 'job.assign', actorId: worker, contract: null }, { type: 'space.pass', actorId: worker, entranceId: inner }]);
    expect(result.rejected[0]?.reason).toMatch(/access/);
    expect(comparable(sim.world)).toEqual(before);
    expect(sim.world.spaces!.occupants[worker]).toBe(floor);
    expect(sim.world.life!.jobs[worker]).toBeDefined();
    assertWorldIntegrity(sim.world);
  });

  it('refuses transfer-then-pass when the new contract is for another workplace', () => {
    const sim = create();
    const { store, inner } = layout(sim.world);
    const worker = workerOnFloor(sim), contract = sim.world.life!.jobs[worker]!;
    const other = Object.values(sim.world.buildings).filter(b => b.id !== store && b.kind !== 'home' && b.jobs > b.employees.length).map(b => b.id).sort()[0]!;
    expect(other).toBeDefined();
    const before = comparable(sim.world);
    const result = run(sim, [{ type: 'job.assign', actorId: worker, contract: { ...contract, workplaceId: other } }, { type: 'space.pass', actorId: worker, entranceId: inner }]);
    expect(result.rejected[0]?.reason).toMatch(/access/);
    expect(comparable(sim.world)).toEqual(before);
  });

  it('accepts assign-then-pass, and the same order rule holds through rollback', () => {
    const sim = create();
    const { inner, storeroom } = layout(sim.world);
    const worker = workerOnFloor(sim), contract = structuredClone(sim.world.life!.jobs[worker]!);
    expect(run(sim, [{ type: 'job.assign', actorId: worker, contract: null }]).rejected).toEqual([]);
    expect(sim.spaces!.request([{ actorId: worker, entranceId: inner }])[0]).toMatchObject({ ok: false, reason: 'access' });
    const result = run(sim, [{ type: 'job.assign', actorId: worker, contract }, { type: 'space.pass', actorId: worker, entranceId: inner }]);
    expect(result.rejected).toEqual([]);
    expect(sim.world.spaces!.occupants[worker]).toBe(storeroom);
    expect(sim.world.life!.jobs[worker]?.workplaceId).toBe(contract.workplaceId);
    assertWorldIntegrity(sim.world);
  });
});

describe('15.0 review — explicit egress from internal rooms', () => {
  it('lets a storeroom occupant leave through a closed inner door without occupying the floor', () => {
    const sim = create();
    const { door, inner, floor, storeroom } = layout(sim.world);
    const worker = workerOnFloor(sim);
    expect(sim.spaces!.request([{ actorId: worker, entranceId: inner }])[0]).toMatchObject({ ok: true, spaceId: storeroom });
    expect(sim.setSpaceDoor(inner, false).ok).toBe(true);
    expect(sim.setSpaceDoor(door, false).ok).toBe(true);
    // Ordinary movement keeps the interior rule: the closed inner door refuses.
    expect(sim.spaces!.request([{ actorId: worker, entranceId: inner }])[0]).toMatchObject({ ok: false, reason: 'closed', spaceId: storeroom });
    const exits = sim.world.spaces!.stats.exits, admissions = sim.world.spaces!.stats.admissions;
    expect(sim.spaces!.exit(worker)).toEqual({ ok: true, actorId: worker, route: [inner, door] });
    expect(sim.world.spaces!.occupants[worker]).toBeUndefined();
    expect(sim.spaces!.occupancy()).toMatchObject({ [floor]: 0, [storeroom]: 0 });
    expect(sim.world.spaces!.stats).toMatchObject({ exits: exits + 1, admissions });
    assertWorldIntegrity(sim.world);
  });

  it('lets a storeroom occupant leave past a full floor, never exceeding its capacity', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door, inner, floor, storeroom } = layout(sim.world);
    const worker = workerOnFloor(sim);
    expect(sim.spaces!.request([{ actorId: worker, entranceId: inner }])[0]!.ok).toBe(true);
    const [shopper, outsider] = visitors(sim.world, store, 2);
    for (const id of [shopper!, outsider!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: shopper!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: floor });
    expect(sim.spaces!.request([{ actorId: worker, entranceId: inner }])[0]).toMatchObject({ ok: false, reason: 'capacity', spaceId: storeroom });
    expect(sim.spaces!.exit(worker)).toEqual({ ok: true, actorId: worker, route: [inner, door] });
    expect(sim.spaces!.occupancy()).toMatchObject({ [floor]: 1, [storeroom]: 0 });
    // An exit never admits: the outsider cannot use it, and the floor stays full for ordinary ingress.
    const before = comparable(sim.world);
    expect(sim.spaces!.exit(outsider!)).toEqual({ ok: false, actorId: outsider!, reason: 'absent' });
    expect(comparable(sim.world)).toEqual(before);
    expect(sim.spaces!.request([{ actorId: outsider!, entranceId: door }])[0]).toMatchObject({ ok: false, reason: 'capacity', spaceId: null });
    expect(sim.spaces!.request([{ actorId: outsider!, entranceId: inner }])[0]).toMatchObject({ ok: false, reason: 'absent', spaceId: null });
    // Forged exits for absent actors are rejected by the resolver itself.
    expect(run(sim, [{ type: 'space.exit', actorId: outsider! }]).rejected[0]?.reason).toMatch(/absent/);
    assertWorldIntegrity(sim.world);
  });

  it('keeps the normal reverse-ingress rules and the direct exit, and leaves no phantom after save/restore', () => {
    const sim = create();
    const { store, door, inner, floor } = layout(sim.world);
    const [visitor] = visitors(sim.world, store, 1);
    place(sim, visitor!, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: visitor!, entranceId: door }])[0]!.ok).toBe(true);
    expect(sim.spaces!.request([{ actorId: visitor!, entranceId: inner }])[0]).toMatchObject({ ok: false, reason: 'access', spaceId: floor });
    // The player exits the floor directly through the closed exterior door, as before.
    expect(sim.movePlayer(doorstep(sim.world, store)).ok).toBe(true);
    expect(sim.passSpace(door)).toMatchObject({ ok: true, spaceId: floor });
    expect(sim.setSpaceDoor(door, false).ok).toBe(true);
    expect(sim.exitSpace()).toEqual({ ok: true, actorId: sim.world.player.id, route: [door] });
    expect(sim.passSpace(door)).toMatchObject({ ok: false, reason: 'closed', spaceId: null });
    expect(sim.spaces!.request([{ actorId: visitor!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: null });
    const restored = Simulation.fromSave(sim.snapshot());
    expect(restored.world.spaces!.occupants).toEqual({});
    expect(restored.spaces!.occupancy()[floor]).toBe(0);
    expect(JSON.stringify(restored.snapshot())).toBe(JSON.stringify(sim.snapshot()));
  });

  it('rejects new layouts where an interior space has no egress route to the exterior', () => {
    const sim = create();
    const { inner } = layout(sim.world);
    const world = structuredClone(sim.world) as WorldState, state = world.spaces!;
    delete world.spaces;
    const entrances = Object.values(state.entrances).filter(e => e.id !== inner);
    expect(() => initializeSpaces(world, { spaces: Object.values(state.spaces), entrances })).toThrow(/egress route/);
    expect(world.spaces).toBeUndefined();
    // Loading a historical v1 save with that same empty, unreachable room is covered in phase15-spaces-final.
  });
});

describe('15.0 review — refusal reasons are captured at the resolver decision', () => {
  it('counts the capacity refusal once when a later proposal in the same batch frees the place', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door, floor } = layout(sim.world);
    const [early, late] = visitors(sim.world, store, 2); // proposal order follows actor ID
    for (const id of [early!, late!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: late!, entranceId: door }])[0]!.ok).toBe(true);
    const results = sim.spaces!.request([{ actorId: late!, entranceId: door }, { actorId: early!, entranceId: door }]);
    expect(results).toEqual([
      { actorId: late!, entranceId: door, ok: true, spaceId: null },
      { actorId: early!, entranceId: door, ok: false, reason: 'capacity', spaceId: null },
    ]);
    expect(sim.spaces!.occupancy()[floor]).toBe(0);
    expect(sim.world.spaces!.stats).toEqual({ admissions: 1, exits: 1, doorChanges: 0,
      refusals: { unknown: 0, absent: 0, closed: 0, access: 0, capacity: 1 }, releases: { departure: 0, death: 0, residency: 0 } });
    assertWorldIntegrity(sim.world);
  });

  it('counts ordinary refusals once with the real reason, and successes not at all', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door, floor } = layout(sim.world);
    const [a, b] = visitors(sim.world, store, 2);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]).toEqual({ actorId: a!, entranceId: door, ok: false, reason: 'absent', spaceId: null });
    for (const id of [a!, b!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]).toEqual({ actorId: a!, entranceId: door, ok: true, spaceId: floor });
    expect(sim.spaces!.request([{ actorId: b!, entranceId: door }])[0]).toEqual({ actorId: b!, entranceId: door, ok: false, reason: 'capacity', spaceId: null });
    expect(sim.spaces!.request([{ actorId: b!, entranceId: `${store}>nowhere` }])[0]).toMatchObject({ ok: false, reason: 'unknown' });
    expect(sim.world.spaces!.stats).toMatchObject({ admissions: 1, exits: 0, refusals: { unknown: 1, absent: 1, closed: 0, access: 0, capacity: 1 } });
  });

  it('returns the committed refusal when requested from inside a bus listener (nested emits are deferred)', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door, floor } = layout(sim.world);
    const [a, b] = visitors(sim.world, store, 2);
    for (const id of [a!, b!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]!.ok).toBe(true);
    const capacity = sim.world.spaces!.stats.refusals.capacity, admissions = sim.world.spaces!.stats.admissions;
    // The same dispatch context as the engine's own `mobility.arrive` listener.
    const nested: unknown[] = [];
    const off = sim.bus.on('world.changed', event => {
      if (event.source === 'test-trigger') nested.push(...sim.spaces!.request([{ actorId: b!, entranceId: door }]));
    });
    try {
      expect(sim.resolver.resolve([{ id: 'trigger', source: 'test-trigger', priority: 100, commands: [{ type: 'flag.set', flag: 'trigger', value: true }] }]).accepted).toEqual(['trigger']);
    } finally { off(); }
    expect(nested).toEqual([{ actorId: b!, entranceId: door, ok: false, reason: 'capacity', spaceId: null }]);
    expect(sim.world.spaces!.occupants[b!]).toBeUndefined();
    expect(sim.spaces!.occupancy()[floor]).toBe(1);
    expect(sim.world.spaces!.stats).toMatchObject({ admissions, refusals: { capacity: capacity + 1 } });
  });

  it('reports refusal receipts per committed proposal in the resolver result, and none on rollback', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door } = layout(sim.world);
    const [a, b] = visitors(sim.world, store, 2);
    for (const id of [a!, b!]) place(sim, id, sim.world.buildings[store]!.position);
    const admitted = run(sim, [{ type: 'space.attempt', actorId: a!, entranceId: door }], 'admit');
    expect(admitted.accepted).toEqual(['admit']);
    expect(admitted.spaceRefusals).toBeUndefined();
    const refused = run(sim, [{ type: 'space.attempt', actorId: b!, entranceId: door }], 'refuse');
    expect(refused.spaceRefusals).toEqual({ refuse: { actorId: b!, entranceId: door, reason: 'capacity', at: sim.world.time } });
    const bundled = run(sim, [{ type: 'flag.set', flag: 'x', value: true }, { type: 'space.attempt', actorId: b!, entranceId: door }], 'bundled');
    expect(bundled.rejected).toHaveLength(1);
    expect(bundled.spaceRefusals).toBeUndefined();
  });

  it('rejects fabricated diagnostics and does not count refusals in rolled-back proposals', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door } = layout(sim.world);
    const [a, b] = visitors(sim.world, store, 2);
    for (const id of [a!, b!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]!.ok).toBe(true);
    const stats = structuredClone(sim.world.spaces!.stats);
    // A forged counter command is not part of the command set.
    const forged = { type: 'space.refuse', actorId: b!, entranceId: door, reason: 'capacity' } as unknown as WorldCommand;
    expect(run(sim, [forged]).rejected).toHaveLength(1);
    // An attempt bundled with other effects is rejected as a whole and counts nothing.
    const bundled = run(sim, [{ type: 'flag.set', flag: 'review', value: true }, { type: 'space.attempt', actorId: b!, entranceId: door }]);
    expect(bundled.rejected[0]?.reason).toMatch(/standalone/);
    expect(sim.world.narrative.flags.review).toBeUndefined();
    // A strict pass refused inside a proposal rolls back without touching the metric.
    expect(run(sim, [{ type: 'space.pass', actorId: b!, entranceId: door }]).rejected[0]?.reason).toMatch(/capacity/);
    expect(sim.world.spaces!.stats).toEqual(stats);
  });
});
