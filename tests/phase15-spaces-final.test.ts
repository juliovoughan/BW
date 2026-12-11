import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, initializeSpaces, validateSave, type Position, type SaveSnapshot, type SpaceRefusalEvent, type WorldCommand, type WorldState } from '@blackwater/core';
import { Simulation, type SpaceLayoutOptions } from '@blackwater/simulation';

/** Final review of 15.0: refusal-map keys, refusal-receipt isolation, historical v1 layouts. Synthetic fixtures only. */
const SEED = 'phase15-spaces';
const create = (spaces: true | SpaceLayoutOptions = true, population = 30) =>
  Simulation.create({ workload: 'phase13', population, seed: SEED, recovery: false, spaces });
function layout(world: WorldState) {
  const store = Object.values(world.spaces!.spaces).find(s => s.id.endsWith('#floor'))!.buildingId;
  return { store, floor: `${store}#floor`, storeroom: `${store}#storeroom`, door: `${store}>door`, inner: `${store}>storeroom` };
}
const run = (sim: Simulation, commands: WorldCommand[], id = `test:${sim.world.revision}`) =>
  sim.resolver.resolve([{ id, source: 'test', priority: 100, commands }]);
function place(sim: Simulation, actorId: string, to: Position) {
  expect(run(sim, [{ type: 'entity.move', actorId, to: { ...to }, reason: 'test setup' }]).rejected).toEqual([]);
}
const visitors = (world: WorldState, building: string, n: number) => Object.values(world.citizens)
  .filter(c => c.alive && c.workplaceId !== building && c.homeId !== building && !world.life?.jobs[c.id]).map(c => c.id).sort().slice(0, n);
/** Store at capacity 1 with `inside` admitted and the other visitors at the door. */
function fullStore(n: number) {
  const sim = create({ storeCapacity: 1 });
  const { store, door } = layout(sim.world);
  const ids = visitors(sim.world, store, n + 1);
  expect(ids).toHaveLength(n + 1);
  for (const id of ids) place(sim, id, sim.world.buildings[store]!.position);
  const [inside, ...outside] = ids;
  expect(sim.spaces!.request([{ actorId: inside!, entranceId: door }])[0]!.ok).toBe(true);
  return { sim, door, inside: inside!, outside };
}

describe('15.0 final — refusal map keyed by proposal ID', () => {
  it('stores every refused proposal ID as an own key, serializes all of them, and never answers inherited names', () => {
    const { sim, door, inside, outside } = fullStore(5);
    const refusedIds = ['__proto__', 'constructor', 'hasOwnProperty', 'toString', 'attempt:ordinary'];
    const proposals = refusedIds.map((id, i) => ({ id, source: 'test', priority: 40, commands: [{ type: 'space.attempt', actorId: outside[i]!, entranceId: door }] as WorldCommand[] }));
    // `valueOf` sorts last, so the occupant leaves only after every refusal was decided; it is accepted with no receipt.
    proposals.push({ id: 'valueOf', source: 'test', priority: 40, commands: [{ type: 'space.attempt', actorId: inside, entranceId: door }] });
    const before = sim.world.spaces!.stats.refusals.capacity;
    const resolution = sim.resolver.resolve(proposals);
    expect(resolution.rejected).toEqual([]);
    expect([...resolution.accepted].sort()).toEqual([...refusedIds, 'valueOf'].sort());
    const map = resolution.spaceRefusals!;
    expect(Object.getPrototypeOf(map)).toBeNull();
    expect(Object.keys(map).sort()).toEqual([...refusedIds].sort());
    refusedIds.forEach((id, i) => {
      expect(Object.hasOwn(map, id)).toBe(true);
      expect(Object.getOwnPropertyDescriptor(map, id)).toMatchObject({ enumerable: true, writable: true, configurable: true });
      expect(map[id]).toEqual({ actorId: outside[i], entranceId: door, reason: 'capacity', at: sim.world.time });
    });
    // An accepted, admitted proposal has no receipt, even under an inherited-member name.
    expect(Object.hasOwn(map, 'valueOf')).toBe(false);
    expect(map.valueOf).toBeUndefined();
    expect(sim.world.spaces!.stats.refusals.capacity).toBe(before + refusedIds.length);
    expect(sim.world.spaces!.occupants[inside]).toBeUndefined();
    // Same JSON shape as a plain record; every entry survives the round trip.
    const json = JSON.stringify(resolution);
    const parsed = JSON.parse(json) as typeof resolution;
    expect(Object.keys(parsed.spaceRefusals!).sort()).toEqual([...refusedIds].sort());
    for (const id of refusedIds) expect(Object.hasOwn(parsed.spaceRefusals!, id) && parsed.spaceRefusals![id]).toEqual(map[id]);
    expect(JSON.stringify(parsed)).toBe(json);
    expect(Object.keys(structuredClone(map)).sort()).toEqual([...refusedIds].sort());
    assertWorldIntegrity(sim.world);
  });

  it('keeps the existing shape for ordinary IDs and stays absent when nothing is refused', () => {
    const { sim, door, outside } = fullStore(1);
    const refused = run(sim, [{ type: 'space.attempt', actorId: outside[0]!, entranceId: door }], 'refuse');
    expect(refused.spaceRefusals).toEqual({ refuse: { actorId: outside[0], entranceId: door, reason: 'capacity', at: sim.world.time } });
    expect(JSON.parse(JSON.stringify(refused))).toEqual({ accepted: ['refuse'], rejected: [], spaceRefusals: { refuse: { actorId: outside[0], entranceId: door, reason: 'capacity', at: sim.world.time } } });
    expect(run(sim, [{ type: 'flag.set', flag: 'x', value: true }], 'plain').spaceRefusals).toBeUndefined();
  });
});

describe('15.0 final — the canonical refusal reason cannot be edited by a notification consumer', () => {
  it('returns and counts the decided reason through SpaceEngine even when a space.refused listener rewrites its copy', () => {
    const { sim, door, outside } = fullStore(1);
    const stats = structuredClone(sim.world.spaces!.stats), seen: string[] = [], order: string[] = [];
    const offs = [
      sim.bus.on('space.refused', payload => { seen.push(payload.reason); order.push('space.refused'); (payload as { reason: string }).reason = 'closed'; (payload as { actorId: string }).actorId = 'forged'; }),
      sim.bus.on('world.changed', event => { if (event.source === 'spaces') order.push('world.changed'); }),
    ];
    try {
      expect(sim.spaces!.request([{ actorId: outside[0]!, entranceId: door }])).toEqual([{ actorId: outside[0], entranceId: door, ok: false, reason: 'capacity', spaceId: null }]);
    } finally { for (const off of offs) off(); }
    expect(seen).toEqual(['capacity']);
    expect(order).toEqual(['space.refused', 'world.changed']);
    expect(sim.world.spaces!.stats).toEqual({ ...stats, refusals: { ...stats.refusals, capacity: stats.refusals.capacity + 1 } });
    assertWorldIntegrity(sim.world);
  });

  it('keeps the resolution receipt separate from the published payload after commit', () => {
    const { sim, door, outside } = fullStore(1);
    const published: SpaceRefusalEvent[] = [];
    const off = sim.bus.on('space.refused', payload => { published.push(payload); (payload as { reason: string }).reason = 'access'; });
    let resolution;
    try { resolution = run(sim, [{ type: 'space.attempt', actorId: outside[0]!, entranceId: door }], 'attempt'); } finally { off(); }
    const receipt = resolution.spaceRefusals!.attempt!;
    expect(published).toHaveLength(1);
    expect(receipt).not.toBe(published[0]);
    expect(receipt).toEqual({ actorId: outside[0], entranceId: door, reason: 'capacity', at: sim.world.time });
    expect(published[0]!.reason).toBe('access');
    expect(sim.world.spaces!.stats.refusals.access).toBe(0);
  });

  it('isolates reentrant refusals issued from a mutating space.refused listener, and nested ones under dispatch', () => {
    const { sim, door, outside } = fullStore(3);
    const [b, c, d] = outside, reentrant: unknown[] = [], nested: unknown[] = [];
    const before = sim.world.spaces!.stats.refusals.capacity;
    const offs = [
      sim.bus.on('space.refused', payload => {
        const reason = payload.reason; (payload as { reason: string }).reason = 'unknown';
        if (payload.actorId === b && reason === 'capacity') reentrant.push(...sim.spaces!.request([{ actorId: c!, entranceId: door }]));
      }),
      sim.bus.on('world.changed', event => { if (event.source === 'test-trigger') nested.push(...sim.spaces!.request([{ actorId: d!, entranceId: door }])); }),
    ];
    try {
      expect(sim.spaces!.request([{ actorId: b!, entranceId: door }])[0]).toMatchObject({ ok: false, reason: 'capacity' });
      expect(sim.resolver.resolve([{ id: 'trigger', source: 'test-trigger', priority: 100, commands: [{ type: 'flag.set', flag: 'trigger', value: true }] }]).accepted).toEqual(['trigger']);
    } finally { for (const off of offs) off(); }
    expect(reentrant).toEqual([{ actorId: c, entranceId: door, ok: false, reason: 'capacity', spaceId: null }]);
    expect(nested).toEqual([{ actorId: d, entranceId: door, ok: false, reason: 'capacity', spaceId: null }]);
    expect(sim.world.spaces!.stats.refusals).toMatchObject({ capacity: before + 3, unknown: 0 });
    expect(sim.bus.errors).toEqual([]);
  });

  it('admits without any refusal event and publishes neither event nor receipt on rollback', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door } = layout(sim.world);
    const [a, b] = visitors(sim.world, store, 2);
    for (const id of [a!, b!]) place(sim, id, sim.world.buildings[store]!.position);
    const events: unknown[] = [];
    const off = sim.bus.on('space.refused', payload => events.push(payload));
    try {
      expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]).toMatchObject({ ok: true });
      const stats = structuredClone(sim.world.spaces!.stats);
      const bundled = run(sim, [{ type: 'flag.set', flag: 'x', value: true }, { type: 'space.attempt', actorId: b!, entranceId: door }], 'bundled');
      expect(bundled.rejected).toHaveLength(1);
      expect(bundled.spaceRefusals).toBeUndefined();
      expect(sim.world.spaces!.stats).toEqual(stats);
    } finally { off(); }
    expect(events).toEqual([]);
  });
});

describe('15.0 final — historical version-1 layouts with an empty unreachable room', () => {
  /** Synthetic save shaped like the first 15.0 candidate allowed: extra rooms with no route to the exterior. */
  function legacySave() {
    const sim = create({ storeCapacity: 3 });
    const { store, floor } = layout(sim.world);
    const save = structuredClone(sim.snapshot()) as SaveSnapshot, state = save.world.spaces!;
    state.spaces[`${store}#office`] = { id: `${store}#office`, buildingId: store, name: 'Escritório', capacity: 2, access: ['worker'] };
    // A small disconnected component: two rooms joined to each other but not to the exterior.
    state.spaces[`${store}#vault`] = { id: `${store}#vault`, buildingId: store, name: 'Cofre', capacity: 1, access: ['worker'] };
    state.spaces[`${store}#annex`] = { id: `${store}#annex`, buildingId: store, name: 'Anexo', capacity: 1, access: ['worker'] };
    state.entrances[`${store}>vault-annex`] = { id: `${store}>vault-annex`, buildingId: store, from: `${store}#vault`, to: `${store}#annex`, open: true };
    return { save, store, floor, door: `${store}>door`, office: `${store}#office` };
  }

  it('loads, runs and re-saves it canonically without inventing a route', () => {
    const { save, store, floor, door, office } = legacySave();
    expect(() => validateSave(structuredClone(save))).not.toThrow();
    const sim = Simulation.fromSave(save);
    expect(JSON.stringify(sim.snapshot())).toBe(JSON.stringify(save));
    expect(sim.world.spaces).toEqual(save.world.spaces);
    expect(Object.keys(sim.world.spaces!.entrances).sort()).toEqual(Object.keys(save.world.spaces!.entrances).sort());
    expect(sim.spaces!.occupancy()[office]).toBe(0);
    // The unchanged admission rules still work in the connected part; no entrance reaches the office.
    const [a] = visitors(sim.world, store, 1);
    place(sim, a!, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: floor });
    expect(sim.spaces!.request([{ actorId: a!, entranceId: `${store}>vault-annex` }])[0]).toMatchObject({ ok: false, reason: 'absent' });
    expect(sim.spaces!.request([{ actorId: a!, entranceId: `${store}>office` }])[0]).toMatchObject({ ok: false, reason: 'unknown' });
    // Egress cannot throw in a state the loader accepts.
    const resaved = Simulation.fromSave(sim.snapshot());
    expect(resaved.spaces!.exit(a!)).toEqual({ ok: true, actorId: a, route: [door] });
    expect(resaved.spaces!.exit(a!)).toMatchObject({ ok: false, reason: 'absent' });
    const again = Simulation.fromSave(resaved.snapshot());
    expect(JSON.stringify(again.snapshot())).toBe(JSON.stringify(resaved.snapshot()));
    expect(again.world.spaces!.spaces[office]).toEqual(save.world.spaces!.spaces[office]);
    assertWorldIntegrity(again.world);
  });

  it('rejects legacy occupancy in an unreachable room, and still rejects the other invalid layouts', () => {
    const { save, store, floor, door, office } = legacySave();
    const sim = Simulation.fromSave(save);
    const [a] = visitors(sim.world, store, 1);
    place(sim, a!, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: a!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: floor });
    const occupied = sim.snapshot();
    expect(() => validateSave(structuredClone(occupied))).not.toThrow();
    const stranded = structuredClone(occupied) as SaveSnapshot;
    stranded.world.spaces!.occupants[a!] = office;
    expect(() => validateSave(stranded)).toThrow(/no egress route/);
    expect(() => Simulation.fromSave(stranded)).toThrow(/no egress route/);
    const noExterior = structuredClone(save) as SaveSnapshot;
    delete noExterior.world.spaces!.entrances[door];
    expect(() => validateSave(noExterior)).toThrow(/no exterior entrance/);
    const crossBuilding = structuredClone(save) as SaveSnapshot;
    crossBuilding.world.spaces!.spaces[office]!.buildingId = Object.keys(save.world.buildings).find(id => id !== store && !Object.values(save.world.spaces!.spaces).some(s => s.buildingId === id))!;
    expect(() => validateSave(crossBuilding)).toThrow(/no exterior entrance/);
    const badCapacity = structuredClone(save) as SaveSnapshot;
    badCapacity.world.spaces!.spaces[office]!.capacity = -1;
    expect(() => validateSave(badCapacity)).toThrow(/Invalid capacity/);
  });

  it('rejects the same topology when initializing a new layout', () => {
    const { save } = legacySave();
    const world = structuredClone(save.world) as WorldState, state = world.spaces!;
    delete world.spaces;
    expect(() => initializeSpaces(world, { spaces: Object.values(state.spaces), entrances: Object.values(state.entrances) })).toThrow(/no egress route to the exterior/);
    expect(world.spaces).toBeUndefined();
  });
});
