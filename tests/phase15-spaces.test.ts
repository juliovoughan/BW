import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, validateSave, type Position, type SaveSnapshot, type WorldCommand, type WorldState } from '@blackwater/core';
import { Simulation, type SpaceLayoutOptions } from '@blackwater/simulation';

const SEED = 'phase15-spaces';

function create(spaces: true | SpaceLayoutOptions = true, population = 30) {
  return Simulation.create({ workload: 'phase13', population, seed: SEED, recovery: false, spaces });
}
function layout(world: WorldState) {
  const state = world.spaces!;
  const store = Object.values(state.spaces).find(s => s.id.endsWith('#floor'))!.buildingId;
  const home = Object.values(state.spaces).find(s => s.id.endsWith('#living'))!.buildingId;
  return { store, home, floor: `${store}#floor`, storeroom: `${store}#storeroom`, living: `${home}#living`,
    door: `${store}>door`, inner: `${store}>storeroom`, homeDoor: `${home}>door` };
}
/** A walkable point just outside the footprint, within the entrance presence radius. */
function doorstep(world: WorldState, buildingId: string): Position {
  const b = world.buildings[buildingId]!;
  return { x: b.position.x, y: b.position.y + b.height / 2 + 12, regionId: b.position.regionId };
}
/** Test setup only: place an idle actor at a position through the ordinary resolver. */
function place(sim: Simulation, actorId: string, to: Position) {
  const id = `setup:${sim.world.revision}:${actorId}`;
  const result = sim.resolver.resolve([{ id, source: 'test', priority: 100, commands: [{ type: 'entity.move', actorId, to: { ...to }, reason: 'test setup' }] }]);
  expect(result.rejected).toEqual([]);
}
function commit(sim: Simulation, commands: WorldCommand[]) {
  return sim.resolver.resolve([{ id: `test:${sim.world.revision}`, source: 'test', priority: 100, commands }]);
}
/** Everything except the refusal counter and the logical revision it advances. */
function withoutRefusalCounter(world: WorldState) {
  const copy = structuredClone(world) as WorldState & { revision: number };
  copy.revision = 0; copy.spaces!.stats.refusals = { unknown: 0, absent: 0, closed: 0, access: 0, capacity: 0 };
  return copy;
}
const visitors = (world: WorldState, building: string, n: number) => Object.values(world.citizens)
  .filter(c => c.alive && c.workplaceId !== building && c.homeId !== building).map(c => c.id).sort().slice(0, n);

describe('Phase 15.0 logical spaces — opt-in and defaults', () => {
  it('keeps phase04 as the default and leaves worlds without spaces unless explicitly enabled', () => {
    const plain = Simulation.create({ population: 8, seed: SEED });
    expect(plain.world.simulationConfig?.workload).toBe('phase04');
    expect(plain.world.spaces).toBeUndefined();
    expect(plain.spaces).toBeUndefined();
    expect(() => Simulation.create({ population: 8, seed: SEED, spaces: true })).toThrow(/persistent mobility/);
    const phase13 = Simulation.create({ workload: 'phase13', population: 10, seed: SEED, recovery: false });
    expect(phase13.world.spaces).toBeUndefined();
    // A historical save without spaces restores without them and without behaviour change.
    const restored = Simulation.fromSave(phase13.snapshot());
    expect(restored.world.spaces).toBeUndefined();
    expect(JSON.stringify(restored.snapshot())).toBe(JSON.stringify(phase13.snapshot()));
  });

  it('adds spaces to an existing save only on explicit request, starting with nobody inside', () => {
    const base = Simulation.create({ workload: 'phase13', population: 10, seed: SEED, recovery: false });
    base.advance(120, { interruptible: false });
    const upgraded = Simulation.fromSave(base.snapshot(), { spaces: true });
    expect(Object.keys(upgraded.world.spaces!.spaces)).toHaveLength(3);
    expect(upgraded.world.spaces!.occupants).toEqual({});
    // Positions and the rest of the world are untouched by enabling.
    const before = base.snapshot().world, after = upgraded.snapshot().world;
    expect({ ...after, spaces: undefined }).toEqual({ ...before, spaces: undefined });
    assertWorldIntegrity(upgraded.world);
  });
});

describe('Phase 15.0 logical spaces — admission and refusal at real entrances', () => {
  it('admits the player only once physically at the building, and a refusal leaves no side effect', () => {
    const sim = create({ storeCapacity: 4 });
    const { store, door, floor } = layout(sim.world);
    const playerId = sim.world.player.id, start = { ...sim.world.player.position };
    // Far away: refused, counted, no movement.
    const before = withoutRefusalCounter(sim.world);
    const far = sim.passSpace(door);
    expect(far).toMatchObject({ ok: false, reason: 'absent', spaceId: null });
    expect(sim.world.player.position).toEqual(start);
    expect(withoutRefusalCounter(sim.world)).toEqual(before);
    expect(sim.world.spaces!.stats.refusals.absent).toBe(1);
    // Real engine travel, then entry through the real door.
    expect(sim.movePlayer(doorstep(sim.world, store)).ok).toBe(true);
    const entry = sim.passSpace(door);
    expect(entry).toMatchObject({ ok: true, spaceId: floor });
    expect(sim.world.spaces!.occupants[playerId]).toBe(floor);
    expect(sim.spaces!.occupancy()[floor]).toBeGreaterThanOrEqual(1);
    // A second pass through the same door is an exit (egress), freeing the place.
    expect(sim.passSpace(door)).toMatchObject({ ok: true, spaceId: null });
    expect(sim.world.spaces!.occupants[playerId]).toBeUndefined();
    assertWorldIntegrity(sim.world);
  });

  it('applies public/resident/worker rules from existing home and employment links', () => {
    const sim = create({ storeCapacity: 6 });
    const { store, home, door, inner, homeDoor, storeroom, living } = layout(sim.world);
    const residents = sim.world.buildings[home]!.residents.slice().sort();
    const worker = sim.world.buildings[store]!.employees.filter(id => !residents.includes(id)).sort()[0]!;
    const resident = residents.find(id => sim.world.citizens[id]!.workplaceId !== store) ?? residents[0]!;
    const [visitor] = visitors(sim.world, store, 30).filter(id => sim.world.citizens[id]!.homeId !== home && id !== resident);
    expect(new Set([worker, resident, visitor]).size).toBe(3);
    for (const id of [worker, visitor!]) place(sim, id, sim.world.buildings[store]!.position);
    place(sim, resident, sim.world.buildings[home]!.position);
    expect(sim.spaces!.request([{ actorId: worker, entranceId: door }, { actorId: visitor!, entranceId: door }]).every(r => r.ok)).toBe(true);
    const before = withoutRefusalCounter(sim.world);
    const [workerIn, visitorIn] = sim.spaces!.request([{ actorId: worker, entranceId: inner }, { actorId: visitor!, entranceId: inner }]);
    expect(workerIn).toMatchObject({ ok: true, spaceId: storeroom });
    expect(visitorIn).toMatchObject({ ok: false, reason: 'access' });
    // The only change besides the worker's admission is the refusal counter.
    expect(sim.world.spaces!.occupants[visitor!]).toBe(`${store}#floor`);
    expect(before.spaces!.occupants[worker]).toBe(`${store}#floor`);
    // Resident-only home.
    expect(sim.spaces!.request([{ actorId: resident, entranceId: homeDoor }])[0]).toMatchObject({ ok: true, spaceId: living });
    place(sim, sim.world.player.id, sim.world.buildings[home]!.position);
    expect(sim.passSpace(homeDoor)).toMatchObject({ ok: false, reason: 'access', spaceId: null });
    expect(sim.world.spaces!.stats.refusals.access).toBe(2);
    assertWorldIntegrity(sim.world);
  });

  it('refuses a closed door without occupying, while egress stays possible', () => {
    const sim = create({ storeCapacity: 4 });
    const { store, door, floor } = layout(sim.world);
    const [inside, outside] = visitors(sim.world, store, 2);
    for (const id of [inside!, outside!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: inside!, entranceId: door }])[0]!.ok).toBe(true);
    expect(sim.setSpaceDoor(door, false)).toEqual({ ok: true });
    expect(sim.setSpaceDoor(door, false).ok).toBe(false); // unchanged door is not a new event
    const before = withoutRefusalCounter(sim.world);
    expect(sim.spaces!.request([{ actorId: outside!, entranceId: door }])[0]).toMatchObject({ ok: false, reason: 'closed', spaceId: null });
    expect(withoutRefusalCounter(sim.world)).toEqual(before);
    expect(sim.world.spaces!.stats.refusals.closed).toBe(1);
    expect(sim.spaces!.request([{ actorId: inside!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: null });
    expect(sim.spaces!.occupancy()[floor]).toBe(0);
  });

  it('enforces real capacity; leaving frees the place for the next actor', () => {
    const sim = create({ storeCapacity: 1 });
    const { store, door, floor } = layout(sim.world);
    const [first, second] = visitors(sim.world, store, 2);
    for (const id of [first!, second!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: first!, entranceId: door }])[0]!.ok).toBe(true);
    const before = withoutRefusalCounter(sim.world);
    expect(sim.spaces!.request([{ actorId: second!, entranceId: door }])[0]).toMatchObject({ ok: false, reason: 'capacity' });
    expect(withoutRefusalCounter(sim.world)).toEqual(before);
    expect(sim.spaces!.request([{ actorId: first!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: null });
    expect(sim.spaces!.request([{ actorId: second!, entranceId: door }])[0]).toMatchObject({ ok: true, spaceId: floor });
    expect(sim.spaces!.occupancy()[floor]).toBe(1);
    // The resolver itself rejects a forged admission past capacity.
    place(sim, first!, sim.world.buildings[store]!.position);
    const forged = commit(sim, [{ type: 'space.pass', actorId: first!, entranceId: door }]);
    expect(forged.rejected[0]?.reason).toMatch(/capacity/);
  });

  it('resolves two requests for the last place deterministically, independent of request order', () => {
    const winners: string[] = [];
    for (const reverse of [false, true]) {
      const sim = create({ storeCapacity: 1 });
      const { store, door, floor } = layout(sim.world);
      const pair = visitors(sim.world, store, 2);
      for (const id of pair) place(sim, id, sim.world.buildings[store]!.position);
      const requests = pair.map(actorId => ({ actorId, entranceId: door }));
      const results = sim.spaces!.request(reverse ? requests.reverse() : requests);
      expect(results.filter(r => r.ok)).toHaveLength(1);
      expect(results.find(r => !r.ok)).toMatchObject({ reason: 'capacity', spaceId: null });
      expect(sim.spaces!.occupancy()[floor]).toBe(1);
      expect(sim.world.spaces!.stats).toMatchObject({ admissions: 1, refusals: { capacity: 1 } });
      winners.push(results.find(r => r.ok)!.actorId);
      assertWorldIntegrity(sim.world);
    }
    expect(winners[0]).toBe(winners[1]);
  });

  it('rejects forged refusals and releases that disagree with the canonical rule', () => {
    const sim = create();
    const { store, door } = layout(sim.world);
    const [actor] = visitors(sim.world, store, 1);
    place(sim, actor!, sim.world.buildings[store]!.position);
    expect(commit(sim, [{ type: 'space.refuse', actorId: actor!, entranceId: door, reason: 'capacity' } as unknown as WorldCommand]).rejected).toHaveLength(1);
    expect(sim.spaces!.request([{ actorId: actor!, entranceId: door }])[0]!.ok).toBe(true);
    expect(commit(sim, [{ type: 'space.release', actorId: actor!, reason: 'departure' }]).rejected).toHaveLength(1);
    expect(sim.world.spaces!.stats.refusals.capacity).toBe(0);
  });
});

describe('Phase 15.0 logical spaces — no ghost occupancy', () => {
  it('releases on journey departure, player walking away and death', () => {
    const sim = create({ storeCapacity: 6 });
    const { store, door, floor } = layout(sim.world);
    const [traveller, mortal] = visitors(sim.world, store, 2);
    for (const id of [traveller!, mortal!]) place(sim, id, sim.world.buildings[store]!.position);
    expect(sim.spaces!.request([{ actorId: traveller!, entranceId: door }, { actorId: mortal!, entranceId: door }]).every(r => r.ok)).toBe(true);
    const home = sim.world.buildings[sim.world.citizens[traveller!]!.homeId]!;
    const trip = sim.mobility!.travel(traveller!, home.position, 'home', home.id);
    expect(trip.ok).toBe(true);
    expect(sim.world.spaces!.occupants[traveller!]).toBeUndefined();
    expect(sim.world.spaces!.stats.releases.departure).toBe(1);
    expect(commit(sim, [{ type: 'citizen.die', citizenId: mortal!, cause: 'test' }]).rejected).toEqual([]);
    expect(sim.world.spaces!.occupants[mortal!]).toBeUndefined();
    expect(sim.world.spaces!.stats.releases.death).toBe(1);
    expect(sim.movePlayer(doorstep(sim.world, store)).ok).toBe(true);
    expect(sim.passSpace(door).ok).toBe(true);
    expect(sim.world.spaces!.occupants[sim.world.player.id]).toBe(floor);
    expect(sim.movePlayer(doorstep(sim.world, layout(sim.world).home)).ok).toBe(true);
    expect(sim.world.spaces!.occupants[sim.world.player.id]).toBeUndefined();
    expect(sim.spaces!.occupancy()[floor]).toBe(0);
    assertWorldIntegrity(sim.world);
  });

  it('round-trips occupancy through save/load, and refuses saves with ghost or excess occupancy', () => {
    const sim = create({ storeCapacity: 2 });
    const { store, door, floor } = layout(sim.world);
    const [a, b, c] = visitors(sim.world, store, 3);
    for (const id of [a!, b!, c!]) place(sim, id, sim.world.buildings[store]!.position);
    sim.spaces!.request([{ actorId: a!, entranceId: door }, { actorId: b!, entranceId: door }, { actorId: c!, entranceId: door }]);
    const save = sim.snapshot();
    const restored = Simulation.fromSave(save);
    expect(restored.world.spaces).toEqual(sim.world.spaces);
    expect(restored.spaces!.occupancy()).toEqual(sim.spaces!.occupancy());
    expect(JSON.stringify(restored.snapshot())).toBe(JSON.stringify(save));
    // The restored engine keeps enforcing the same capacity.
    expect(restored.spaces!.request([{ actorId: c!, entranceId: door }])[0]).toMatchObject({ ok: false, reason: 'capacity' });
    // Exit then save: no ghost after restore.
    const inside = Object.keys(restored.world.spaces!.occupants).sort();
    restored.spaces!.request(inside.map(actorId => ({ actorId, entranceId: door })));
    const empty = Simulation.fromSave(restored.snapshot());
    expect(empty.world.spaces!.occupants).toEqual({});
    expect(empty.spaces!.occupancy()[floor]).toBe(0);

    const ghost = structuredClone(save) as SaveSnapshot;
    const far = Object.values(ghost.world.citizens).find(x => x.alive && !ghost.world.spaces!.occupants[x.id] && Math.hypot(x.position.x - ghost.world.buildings[store]!.position.x, x.position.y - ghost.world.buildings[store]!.position.y) > 200)!;
    ghost.world.spaces!.occupants = { [far.id]: floor };
    expect(() => validateSave(ghost)).toThrow(/Ghost occupancy/);
    const excess = structuredClone(save) as SaveSnapshot;
    excess.world.spaces!.occupants[c!] = floor;
    expect(() => validateSave(excess)).toThrow(/capacity/);
  });

  it('admits NPCs on real journey arrivals and keeps integrity through a simulated day and a restore', () => {
    const sim = create({ storeCapacity: 3 }, 40);
    for (let hour = 0; hour < 24; hour++) {
      sim.advance(60, { interruptible: false });
      assertWorldIntegrity(sim.world);
    }
    const stats = sim.world.spaces!.stats;
    expect(stats.admissions).toBeGreaterThan(0);
    expect(stats.releases.departure + stats.exits).toBeGreaterThan(0);
    const restored = Simulation.fromSave(sim.snapshot());
    restored.advance(240, { interruptible: false });
    sim.advance(240, { interruptible: false });
    expect(JSON.stringify(restored.snapshot())).toBe(JSON.stringify(sim.snapshot()));
  });
});
