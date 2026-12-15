import { afterEach, describe, expect, it, vi } from 'vitest';
import { isUrbanResident, parseSave, serializeSave, type SaveSnapshot, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

/** 16.3: the market engine retains each actor's production inputs until one of them changes. */
interface Inputs {
  alive: boolean; resident: boolean; workplaceId: string | undefined;
  activity: string; startedAt: number; until: number; regionId: string;
}
interface Market { inputs: Map<string, Inputs | null>; workerBusiness: Map<string, string>; refresh(id: string): boolean }

const sessions: Simulation[] = [];
const keep = (sim: Simulation) => { sessions.push(sim); return sim; };
afterEach(() => { for (const sim of sessions.splice(0)) sim.dispose(); });

const create = () => keep(Simulation.create({ workload: 'phase13', population: 60, seed: 'phase151-households' }));
const market = (sim: Simulation) => (sim.economy as unknown as { live: Market }).live;
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());

function commit(sim: Simulation, ...commands: WorldCommand[]) {
  const result = sim.resolver.resolve([{ id: `t163:${sim.world.revision}`, source: 'fixture', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}
/** A real committed change to the actor that no production rule depends on. */
function touch(sim: Simulation, id: string) {
  const { needs } = sim.world.citizens[id]!;
  commit(sim, { type: 'citizen.update', citizenId: id, patch: { needs: { ...needs, social: needs.social > 50 ? needs.social - 1 : needs.social + 1 } } });
}
/** The operating business with the most employees, so that several actors can be exercised. */
function company(sim: Simulation) {
  const { world } = sim;
  const business = Object.values(world.economics!.businesses).filter(b => b.status === 'operating')
    .sort((a, b) => world.buildings[b.id]!.employees.length - world.buildings[a.id]!.employees.length || (a.id < b.id ? -1 : 1))[0]!;
  return { id: business.id, workers: [...world.buildings[business.id]!.employees].sort() };
}
function otherRegion(sim: Simulation, id: string) {
  const region = sim.world.citizens[id]!.position.regionId;
  return { ...Object.values(sim.world.buildings).find(b => b.position.regionId !== region)!.position };
}
/** Every tick issued by the market engine, in delivery order. */
function ticks(sim: Simulation) {
  const log: string[] = [];
  sim.bus.on('world.changed', event => {
    if (event.source === 'economy-live' && event.commands.includes('economic.tick')) log.push(`${event.at}:${event.revision}`);
  });
  return log;
}
/** The pre-16.3 rule, verbatim: build the whole text and compare it. */
function useTextSignatures(sim: Simulation) {
  const engine = market(sim), previous = new Map<string, string>();
  for (const [id, r] of engine.inputs) previous.set(id, r ? `${r.alive}:${r.resident}:${r.workplaceId}:${r.activity}:${r.startedAt}:${r.until}:${r.regionId}` : '');
  engine.refresh = id => {
    const { world } = sim, c = world.citizens[id], job = world.life!.jobs[id];
    const signature = c ? `${c.alive}:${isUrbanResident(world, id)}:${job?.workplaceId}:${c.activity.kind}:${c.activity.startedAt}:${c.activity.until}:${c.position.regionId}` : '';
    if (signature === previous.get(id)) return false;
    previous.set(id, signature);
    return true;
  };
}

/** The 16.0 text for a living resident, used to check that a fixture really is a text collision. */
function text(sim: Simulation, id: string) {
  const c = sim.world.citizens[id]!;
  return `${c.alive}:${isUrbanResident(sim.world, id)}:${sim.world.life!.jobs[id]?.workplaceId}:${c.activity.kind}:${c.activity.startedAt}:${c.activity.until}:${c.position.regionId}`;
}
/**
 * A valid save in which operating businesses carry the requested literal IDs and one
 * employee of the first is idle from 420 to 420 in the coast. Loaded through parseSave/fromSave.
 */
function renamedWorld(ids: string[]) {
  const source = keep(Simulation.create({ workload: 'phase05', population: 60, seed: 'phase151-households' }));
  const { world } = source;
  const businesses = Object.values(world.economics!.businesses).filter(b => b.status === 'operating')
    .sort((a, b) => world.buildings[b.id]!.employees.length - world.buildings[a.id]!.employees.length || (a.id < b.id ? -1 : 1));
  expect(businesses.length).toBeGreaterThanOrEqual(ids.length);
  const actorId = [...world.buildings[businesses[0]!.id]!.employees].sort()[0]!;
  expect(actorId).toBeDefined();
  let raw = serializeSave(source.snapshot());
  ids.forEach((id, index) => { raw = raw.split(businesses[index]!.id).join(id); });
  const save = JSON.parse(raw) as SaveSnapshot, actor = save.world.citizens[actorId]!;
  actor.activity = { kind: 'idle', startedAt: 420, until: 420 };
  actor.position.regionId = 'coast';
  return { save, actorId };
}
function load(save: SaveSnapshot) {
  return keep(Simulation.fromSave(parseSave(serializeSave(save))));
}
function compareAfterReload(sim: Simulation, actorId: string) {
  const serialized = bytes(sim);
  const resumed = keep(Simulation.fromSave(parseSave(serialized)));
  const resumedTicks = ticks(resumed);
  expect(bytes(resumed)).toBe(serialized);
  const update: WorldCommand = { type: 'citizen.update', citizenId: actorId,
    patch: { activity: { kind: 'idle', startedAt: 420, until: 427 } } };
  const continuousTicks = ticks(sim);
  commit(sim, update);
  commit(resumed, update);
  expect(continuousTicks).toEqual(resumedTicks);
  expect(bytes(sim)).toBe(bytes(resumed));
  expect(resumed.bus.errors).toEqual([]);
  return continuousTicks.length;
}
const ledgers = (sim: Simulation) => JSON.stringify([sim.world.economics!.businesses, sim.world.economics!.stats]);

describe('16.3 retained production inputs', () => {
  it('does not tick when quitting a workplace whose literal ID is "undefined"', () => {
    const { save, actorId } = renamedWorld(['undefined']);
    const sim = load(save), engine = market(sim), log = ticks(sim);
    expect(sim.world.life!.jobs[actorId]?.workplaceId).toBe('undefined');
    const before = text(sim, actorId), books = ledgers(sim), revision = sim.world.revision;

    expect(sim.employment.quit(actorId).ok).toBe(true);
    expect(sim.world.life!.jobs[actorId]).toBeUndefined();
    expect(text(sim, actorId)).toBe(before);
    expect(log).toEqual([]);
    expect(sim.world.revision).toBe(revision + 1);
    expect(ledgers(sim)).toBe(books);
    expect(engine.workerBusiness.has(actorId)).toBe(false);
    expect(engine.inputs.get(actorId)!.workplaceId).toBeUndefined();

    expect(compareAfterReload(sim, actorId)).toBe(0);
    expect(sim.bus.errors).toEqual([]);
  });

  it('does not tick when a job and region change spell the same text', () => {
    const oldId = 'b:idle:420:420', newId = 'b', region = 'idle:420:420:coast';
    const { save, actorId } = renamedWorld([oldId, newId]);
    const { world } = save, coast = world.regions.coast!;
    world.regions[region] = { ...structuredClone(coast), id: region, center: { ...coast.center, regionId: region } };
    world.ecology!.populations[region] = structuredClone(world.ecology!.populations.coast!);
    world.ecology!.tiers[region] = world.ecology!.tiers.coast!;
    world.buildings[newId]!.jobs = world.buildings[newId]!.employees.length + 2;

    const sim = load(save), engine = market(sim), log = ticks(sim);
    expect(sim.world.life!.jobs[actorId]?.workplaceId).toBe(oldId);
    const before = text(sim, actorId), books = ledgers(sim), revision = sim.world.revision;
    const to = { ...sim.world.citizens[actorId]!.position, regionId: region };

    commit(sim,
      { type: 'job.assign', actorId, contract: { actorId, workplaceId: newId, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 } },
      { type: 'entity.move', actorId, to, reason: 'walking' });
    expect(sim.world.life!.jobs[actorId]?.workplaceId).toBe(newId);
    expect(sim.world.citizens[actorId]!.position.regionId).toBe(region);
    expect(text(sim, actorId)).toBe(before);
    expect(log).toEqual([]);
    expect(sim.world.revision).toBe(revision + 1);
    expect(ledgers(sim)).toBe(books);
    expect(engine.workerBusiness.get(actorId)).toBe(newId);
    expect(engine.inputs.get(actorId)).toMatchObject({ workplaceId: newId, regionId: region });

    expect(compareAfterReload(sim, actorId)).toBe(1);
    expect(engine.workerBusiness.get(actorId)).toBe(newId);
    expect(sim.bus.errors).toEqual([]);
  });

  it('reuses the record through unrelated changes and ticks again only for a relevant one', () => {
    const sim = create(), engine = market(sim), { workers } = company(sim), worker = workers[0]!, player = sim.world.player.id;
    expect(workers.length).toBeGreaterThan(0);
    const still = { type: 'entity.move' as const, actorId: player, to: { ...sim.world.player.position }, reason: 'walking' };
    touch(sim, worker); commit(sim, still);
    const record = engine.inputs.get(worker), writes = vi.spyOn(engine.inputs, 'set'), log = ticks(sim);

    for (let i = 0; i < 5; i++) { touch(sim, worker); commit(sim, still); }
    expect(writes).not.toHaveBeenCalled();
    expect(engine.inputs.get(worker)).toBe(record);
    expect(engine.inputs.get(player)).toBeNull();
    expect(log).toEqual([]);

    const { time } = sim.world;
    commit(sim, { type: 'citizen.update', citizenId: worker, patch: { activity: { kind: 'idle', startedAt: time, until: time + 7 } } });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(engine.inputs.get(worker)).toMatchObject({ activity: 'idle', startedAt: time, until: time + 7 });
    expect(log.length).toBeGreaterThan(0);
    expect(sim.bus.errors).toEqual([]);
  });

  it('follows region crossing, quitting, rehiring, death and departure', () => {
    const sim = create(), engine = market(sim), log = ticks(sim);
    const ticked = (change: () => void) => { const before = log.length; change(); expect(log.length).toBeGreaterThan(before); };

    // Cross a region and come back before anyone starts a journey.
    const traveller = company(sim).workers[0]!, home = { ...sim.world.citizens[traveller]!.position };
    for (const to of [otherRegion(sim, traveller), home]) {
      ticked(() => commit(sim, { type: 'entity.move', actorId: traveller, to, reason: 'walking' }));
      expect(engine.inputs.get(traveller)!.regionId).toBe(to.regionId);
    }

    // Hiring needs the demand figures of a first business review.
    sim.advance(1, { interruptible: false });
    const { id: businessId, workers } = company(sim);
    expect(workers.length).toBeGreaterThanOrEqual(3);
    const [first, second, third] = workers as [string, string, string];

    ticked(() => { for (const id of workers) expect(sim.employment.quit(id).ok).toBe(true); });
    expect(engine.inputs.get(first)!.workplaceId).toBeUndefined();
    // The economy's own hire updates the record; its tick is issued by the command itself.
    let hired = '';
    ticked(() => { hired = workers.find(actorId => sim.economy.business({ type: 'economic.hire', businessId, actorId }).ok) ?? ''; });
    expect(engine.inputs.get(hired)!.workplaceId).toBe(businessId);
    ticked(() => expect(sim.employment.quit(hired).ok).toBe(true));
    expect(engine.inputs.get(hired)!.workplaceId).toBeUndefined();

    commit(sim, { type: 'citizen.die', citizenId: second, cause: 'test' });
    expect(engine.inputs.get(second)).toMatchObject({ alive: false, workplaceId: undefined });
    expect(sim.demography!.depart([third]).ok).toBe(true);
    expect(engine.inputs.get(third)).toMatchObject({ resident: false, workplaceId: undefined });
    expect(sim.bus.errors).toEqual([]);
  });

  it('matches the text signature in ticks and saved state, before and after restore', () => {
    const current = create(), previous = create();
    useTextSignatures(previous);
    const engine = market(current), refresh = engine.refresh.bind(engine);
    let reused = 0, changed = 0;
    engine.refresh = id => { const result = refresh(id); if (result) changed++; else reused++; return result; };

    const run = (pair: Simulation[]) => {
      const logs = pair.map(ticks);
      for (const sim of pair) {
        sim.advance(1440, { interruptible: false });
        // After reload and another review, no individual firm is guaranteed two employees.
        const eligible = Object.keys(sim.world.life!.jobs).filter(id =>
          sim.world.citizens[id]?.alive && isUrbanResident(sim.world, id)).sort();
        expect(eligible.length).toBeGreaterThanOrEqual(2);
        const first = eligible[0]!, second = eligible[1]!;
        if (!sim.world.life!.activeActions[first]) expect(sim.employment.quit(first).ok).toBe(true);
        commit(sim, { type: 'citizen.die', citizenId: second, cause: 'test' });
        sim.advance(1440, { interruptible: false });
        expect(sim.bus.errors).toEqual([]);
      }
      expect(logs[0]!.length).toBeGreaterThan(0);
      expect(logs[0]).toEqual(logs[1]);
      expect(bytes(pair[0]!)).toBe(bytes(pair[1]!));
    };
    run([current, previous]);
    expect(changed).toBeGreaterThan(0);
    expect(reused).toBeGreaterThan(0);

    const save = bytes(current);
    const restored = keep(Simulation.fromSave(parseSave(save))), control = keep(Simulation.fromSave(parseSave(save)));
    for (const [id, job] of Object.entries(restored.world.life!.jobs)) {
      expect(market(restored).inputs.get(id)?.workplaceId ?? (id === restored.world.player.id ? job.workplaceId : undefined)).toBe(job.workplaceId);
    }
    useTextSignatures(control);
    run([restored, control]);
  });
});
