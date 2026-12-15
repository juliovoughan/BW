import { afterEach, describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, isPlaceOpen, parseSave, serializeSave, supersedesPlaceBelief,
  type PlaceBelief, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { isMarketOpen } from '../packages/simulation/src/economy/planning';

const shop = 'work-coast-0001';
const ids = ['npc-00001', 'npc-00002', 'npc-00003', 'npc-00004', 'npc-00005', 'npc-00006', 'npc-00007', 'npc-00008'] as const;
const [ana, ben, caio, dora, eva, far] = ids;
const options = { workload: 'phase11', seed: 'belief-revision', population: 20 } as const;

const sims: Simulation[] = [];
function track(sim: Simulation): Simulation { sims.push(sim); return sim; }
/** Controlled fixtures cancel the scheduled region scans, so only the test meets or observes. */
function quiet(sim: Simulation): Simulation {
  for (const id of Object.keys(sim.world.regions)) sim.scheduler.cancel(`society:${id}`);
  return sim;
}
/** Their social pacing limits are also relaxed, to allow chains of meetings. */
function create(): Simulation {
  const sim = quiet(track(Simulation.create({ ...options, beliefRevision: true })));
  Object.assign(sim.world.society!.settings, { minimumEncounterInterval: 1, maxEncountersPerDay: 12 });
  return sim;
}
afterEach(() => {
  for (const sim of sims.splice(0)) { assertWorldIntegrity(sim.world); expect(sim.bus.errors).toEqual([]); sim.dispose(); }
});

const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
function resolve(sim: Simulation, ...commands: WorldCommand[]) {
  return sim.resolver.resolve([{ id: `beliefs:${sim.world.revision}`, source: 'criterion', priority: 100, commands }]);
}
function commit(sim: Simulation, ...commands: WorldCommand[]) { expect(resolve(sim, ...commands).rejected).toEqual([]); }
/** Awake, idle and at a chosen distance from the shop. */
function place(sim: Simulation, id: string, offset = 0) {
  const to = sim.world.buildings[shop]!.position;
  commit(sim, { type: 'entity.move', actorId: id, to: { ...to, x: to.x + offset }, reason: 'Controlled belief fixture' },
    { type: 'citizen.update', citizenId: id, patch: { activity: { kind: 'idle', startedAt: sim.world.time, until: sim.world.time } } });
}
/** Changes the real opening hours, so the shop's real state changes now. */
function setOpen(sim: Simulation, open: boolean) {
  const market = sim.world.life!.markets[shop]!, minute = sim.world.time % 1440;
  [market.opensAt, market.closesAt] = open ? [0, 1440] : [minute + 600, minute + 660];
  expect(isPlaceOpen(sim.world, shop)).toBe(open);
}
const observe = (sim: Simulation, ...witnessIds: string[]) => commit(sim, { type: 'social.observe-place', placeId: shop, witnessIds });
const belief = (sim: Simulation, id: string) => sim.social!.placeBelief(id, shop);
function talk(sim: Simulation, a: string, b: string) {
  tick(sim);
  place(sim, a, 300); place(sim, b, 300);
  commit(sim, { type: 'social.encounter', sequence: sim.world.society!.nextEncounterSequence, a, b, kind: 'conversation', reason: 'Controlled meeting', transmissions: [] });
}
function tick(sim: Simulation, minutes = 1) { sim.advance(minutes, { interruptible: false }); }

const held = (patch: Partial<PlaceBelief> = {}): PlaceBelief => ({ placeId: shop, open: false, observedAt: 100, receivedAt: 100, witnessId: 'npc-00002', sourceId: 'npc-00002', hops: 1, confidence: 0.7, ...patch });
const own = (patch: Partial<PlaceBelief> = {}): PlaceBelief => held({ witnessId: ana, sourceId: ana, hops: 0, confidence: 1, ...patch });

describe('15.7: evidence ordering', () => {
  it('ranks event time over delivery time, and never lets an older event win', () => {
    expect(supersedesPlaceBelief(held({ open: true, observedAt: 99, receivedAt: 5000, hops: 1, confidence: 1 }), held({ confidence: 0.1 }))).toBe(false);
    expect(supersedesPlaceBelief(held({ open: true, observedAt: 101 }), own())).toBe(true);
    expect(supersedesPlaceBelief(held({ open: true }), undefined)).toBe(true);
  });
  it('keeps stronger evidence against weak, same-instant and duplicate reports', () => {
    expect(supersedesPlaceBelief(held({ open: true, observedAt: 200, confidence: 0.49 }), own())).toBe(false);
    expect(supersedesPlaceBelief(held({ open: true, observedAt: 200, confidence: 0.5 }), own())).toBe(true);
    expect(supersedesPlaceBelief(held({ open: true, observedAt: 200, confidence: 0.3 }), held({ confidence: 0.3 }))).toBe(true);
    expect(supersedesPlaceBelief(held({ open: true, confidence: 1 }), own())).toBe(false);
    expect(supersedesPlaceBelief(held(), held())).toBe(false);
    expect(supersedesPlaceBelief(own(), own())).toBe(false);
  });
  it('breaks equal-time ties deterministically and antisymmetrically', () => {
    const ladder = [own({ observedAt: 100 }), held({ confidence: 0.6 }), held({ confidence: 0.5 }), held({ witnessId: 'npc-00003', confidence: 0.5 }),
      held({ witnessId: 'npc-00003', sourceId: 'npc-00004', confidence: 0.5 }), held({ hops: 2, confidence: 0.9 })];
    ladder.forEach((better, i) => ladder.slice(i + 1).forEach(worse => {
      expect(supersedesPlaceBelief(better, worse)).toBe(true);
      expect(supersedesPlaceBelief(worse, better)).toBe(false);
    }));
  });
  it('lets later direct evidence replace earlier direct evidence, including within one minute', () => {
    expect(supersedesPlaceBelief(own({ open: true, observedAt: 101 }), own())).toBe(true);
    expect(supersedesPlaceBelief(own({ observedAt: 101 }), own())).toBe(true);
    expect(supersedesPlaceBelief(own({ open: true }), own())).toBe(true);
  });
});

describe('15.7: direct observation', () => {
  it('updates only people who actually see the shop close and reopen', () => {
    const sim = create();
    for (const id of [ana, ben]) place(sim, id);
    place(sim, far, 300);
    setOpen(sim, false); observe(sim, ana, ben);
    expect(belief(sim, ana)).toEqual({ placeId: shop, open: false, observedAt: sim.world.time, receivedAt: sim.world.time, witnessId: ana, sourceId: ana, hops: 0, confidence: 1 });
    expect(belief(sim, far)).toBeUndefined();
    place(sim, ben, 300);
    tick(sim); place(sim, ana); setOpen(sim, true); observe(sim, ana);
    expect(belief(sim, ana)!.open).toBe(true);
    expect(belief(sim, ben)!.open).toBe(false);
    expect(belief(sim, far)).toBeUndefined();
    expect(sim.world.society!.beliefRevision!.corrections).toBeGreaterThanOrEqual(1);
  });

  it('takes the status from the world, and agrees with the runtime market hours and closure', () => {
    const sim = create();
    place(sim, ana);
    for (const open of [false, true]) { setOpen(sim, open); expect(isMarketOpen(sim.world, shop)).toBe(open); }
    commit(sim, { type: 'economic.close', businessId: shop, reason: 'Controlled real closure' });
    expect(isMarketOpen(sim.world, shop)).toBe(false);
    observe(sim, ana);
    expect(belief(sim, ana)!.open).toBe(false);
  });

  it('rejects the whole command for any illegitimate witness, leaving no trace', () => {
    const sim = create();
    place(sim, ana); place(sim, far, 300); place(sim, ben);
    commit(sim, { type: 'citizen.update', citizenId: ben, patch: { activity: { kind: 'sleeping', startedAt: sim.world.time, until: sim.world.time + 60 } } });
    const before = bytes(sim);
    const bad: [string, string[]][] = [[shop, [ana, far]], [shop, [ana, ben]], [shop, [ana, 'npc-99999']], [shop, [ana, ana]], [shop, []],
      ['work-coast-9999', [ana]], [sim.world.citizens[ana]!.homeId, [ana]]];
    for (const [placeId, witnessIds] of bad) expect(resolve(sim, { type: 'social.observe-place', placeId, witnessIds }).rejected).toHaveLength(1);
    expect(bytes(sim)).toBe(before);
  });
});

describe('15.7: conversation reports', () => {
  it('delivers a newer observation to the listener with stable provenance, and to nobody else', () => {
    const sim = create();
    setOpen(sim, false); place(sim, ana); place(sim, ben); observe(sim, ana, ben);
    tick(sim); setOpen(sim, true); place(sim, ana); observe(sim, ana);
    const seenAt = sim.world.time;
    tick(sim, 30); setOpen(sim, false);
    talk(sim, ana, ben);
    expect(belief(sim, ben)).toMatchObject({ open: true, observedAt: seenAt, receivedAt: sim.world.time, witnessId: ana, sourceId: ana, hops: 1 });
    expect(belief(sim, ben)!.confidence).toBeLessThan(1);
    expect(belief(sim, ana)).toMatchObject({ open: true, hops: 0, observedAt: seenAt });
    expect(belief(sim, caio)).toBeUndefined();
  });

  it('cannot use a stale report to erase a newer direct observation, however late it arrives', () => {
    const sim = create();
    setOpen(sim, false); place(sim, ana); observe(sim, ana);
    tick(sim, 200); setOpen(sim, true); place(sim, ben); observe(sim, ben);
    const current = belief(sim, ben);
    tick(sim, 30);
    talk(sim, ana, ben);
    expect(belief(sim, ben)).toEqual(current);
    // The same meeting corrects the stale side instead.
    expect(belief(sim, ana)).toMatchObject({ open: true, witnessId: ben, hops: 1 });
  });

  it('ignores a replayed report and a replayed encounter command', () => {
    const sim = create();
    place(sim, ana); observe(sim, ana);
    talk(sim, ana, ben);
    const first = belief(sim, ben)!, reports = sim.world.society!.beliefRevision!.reports;
    tick(sim, 200);
    const replay = resolve(sim, { type: 'social.encounter', sequence: 1, a: ana, b: ben, kind: 'conversation', reason: 'Replay', transmissions: [] });
    expect(replay.rejected).toHaveLength(1);
    talk(sim, ana, ben);
    expect(belief(sim, ben)).toEqual(first);
    expect(sim.world.society!.beliefRevision!.reports).toBe(reports);
  });

  it('stops at the rumor hop limit and keeps the original witness along the chain', () => {
    const sim = create();
    place(sim, ana); observe(sim, ana);
    const seenAt = belief(sim, ana)!.observedAt;
    talk(sim, ana, ben); talk(sim, ben, caio); talk(sim, caio, dora); talk(sim, dora, eva);
    expect([ben, caio, dora].map(id => belief(sim, id)!.hops)).toEqual([1, 2, 3]);
    expect([ben, caio, dora].map(id => belief(sim, id)!.witnessId)).toEqual([ana, ana, ana]);
    expect(belief(sim, dora)).toMatchObject({ sourceId: caio, observedAt: seenAt });
    expect(belief(sim, dora)!.confidence).toBeLessThan(belief(sim, caio)!.confidence);
    expect(belief(sim, eva)).toBeUndefined();
  });

  it('does not let a newer low-confidence hearsay overturn a direct observation', () => {
    const sim = create();
    setOpen(sim, false); place(sim, dora); observe(sim, dora);
    const mine = belief(sim, dora);
    tick(sim); setOpen(sim, true); place(sim, ana); observe(sim, ana);
    talk(sim, ana, ben); talk(sim, ben, caio);
    commit(sim, { type: 'social.relationship', a: caio, b: dora, affinity: 0, trust: -200 });
    talk(sim, caio, dora);
    expect(belief(sim, caio)).toMatchObject({ open: true, hops: 2 });
    expect(belief(sim, dora)).toEqual(mine);
    // The same newer event from a direct witness is strong enough.
    talk(sim, ana, dora);
    expect(belief(sim, dora)).toMatchObject({ open: true, hops: 1, witnessId: ana });
  });

  it('refuses a meeting between people who are apart without moving any belief', () => {
    const sim = create();
    place(sim, ana); observe(sim, ana); place(sim, ana, 300); place(sim, ben, 900);
    const before = bytes(sim);
    expect(resolve(sim, { type: 'social.encounter', sequence: 1, a: ana, b: ben, kind: 'conversation', reason: 'Too far', transmissions: [] }).rejected).toHaveLength(1);
    expect(bytes(sim)).toBe(before);
  });
});

describe('15.7: persistence and compatibility', () => {
  it('round-trips, keeps ordering after reload and rejects forged saved beliefs', () => {
    const sim = create();
    setOpen(sim, false); place(sim, ana); observe(sim, ana);
    talk(sim, ana, ben);
    const save = bytes(sim), restored = track(Simulation.fromSave(parseSave(save)));
    expect(restored.world).toEqual(parseSave(save).world);
    quiet(restored);
    for (const s of [sim, restored]) { tick(s, 5); setOpen(s, true); place(s, ben); observe(s, ben); talk(s, ben, caio); }
    expect(restored.world.society).toEqual(sim.world.society);
    expect(belief(restored, caio)!.open).toBe(true);
    const forge: ((b: PlaceBelief) => void)[] = [
      b => { b.observedAt = sim.world.time + 1; b.receivedAt = sim.world.time + 1; }, b => { b.confidence = 2; },
      b => { b.hops = 0; }, b => { b.witnessId = 'npc-99999'; }, b => { b.hops = 99; }, b => { b.placeId = 'work-coast-9999'; }];
    for (const change of forge) {
      const snapshot = structuredClone(sim.snapshot());
      change(snapshot.world.society!.actors[caio]!.placeBeliefs![shop]!);
      expect(() => Simulation.fromSave(snapshot)).toThrow();
    }
    const stripped = structuredClone(sim.snapshot()); delete stripped.world.society!.beliefRevision;
    expect(() => Simulation.fromSave(stripped)).toThrow();
  });

  it('stays absent unless requested, can be added to a legacy save, and is then kept', () => {
    const legacy = track(Simulation.create(options));
    place(legacy, ana);
    expect(resolve(legacy, { type: 'social.observe-place', placeId: shop, witnessIds: [ana] }).rejected).toHaveLength(1);
    expect(legacy.social!.observePlace(shop, [ana]).ok).toBe(false);
    tick(legacy, 120);
    const save = bytes(legacy);
    expect(save).not.toContain('placeBeliefs'); expect(save).not.toContain('beliefRevision');
    expect(bytes(track(Simulation.fromSave(parseSave(save))))).toBe(save);
    const upgraded = track(Simulation.fromSave(parseSave(save), { beliefRevision: true }));
    expect(upgraded.world.society!.beliefRevision).toEqual({ version: 1, observations: 0, reports: 0, corrections: 0 });
    expect(upgraded.rng.snapshot()).toEqual(legacy.rng.snapshot());
    expect(track(Simulation.fromSave(parseSave(bytes(upgraded)))).world.society!.beliefRevision).toBeDefined();
    expect(() => Simulation.create({ workload: 'phase03', population: 10, beliefRevision: true })).toThrow();
  });

  it('changes nothing but beliefs in a natural two-day run, and resumes identically', () => {
    const run = { workload: 'phase11', seed: 'belief-natural', population: 120 } as const;
    const plain = track(Simulation.create(run)), revised = track(Simulation.create({ ...run, beliefRevision: true }));
    let resumed: Simulation | undefined;
    const latest = new Map<string, number>(), wrong: string[] = [], regressed: string[] = [];
    for (let hour = 1; hour <= 48; hour++) {
      for (const sim of [plain, revised, resumed]) sim?.advance(60, { interruptible: false });
      if (hour === 17) resumed = track(Simulation.fromSave(parseSave(bytes(revised))));
      for (const actor of Object.values(revised.world.society!.actors)) {
        for (const next of Object.values(actor.placeBeliefs ?? {})) {
          const key = `${actor.actorId}|${next.placeId}`;
          // No closures happen in this run, so opening hours give the real state at the event time.
          const market = revised.world.life!.markets[next.placeId]!, minute = next.observedAt % 1440;
          if (next.open !== (minute >= market.opensAt && minute < market.closesAt)) wrong.push(key);
          if (next.observedAt < (latest.get(key) ?? 0)) regressed.push(key);
          latest.set(key, next.observedAt);
        }
      }
    }
    expect(wrong).toEqual([]); expect(regressed).toEqual([]);
    expect(bytes(resumed!)).toBe(bytes(revised));
    const stats = revised.world.society!.beliefRevision!;
    expect(stats.observations).toBeGreaterThan(0); expect(stats.reports).toBeGreaterThan(0); expect(stats.corrections).toBeGreaterThan(0);
    expect(revised.rng.snapshot()).toEqual(plain.rng.snapshot());
    const without = structuredClone(revised.snapshot()), baseline = structuredClone(plain.snapshot());
    delete without.world.society!.beliefRevision;
    for (const actor of Object.values(without.world.society!.actors)) delete actor.placeBeliefs;
    // Observation commits advance the revision counter; nothing else may differ.
    baseline.world.revision = without.world.revision = 0;
    const x = serializeSave(without), y = serializeSave(baseline);
    // Report only the first differing region, not two whole saves.
    if (x !== y) { let i = 0; while (x[i] === y[i]) i++; expect(x.slice(i - 200, i + 100)).toBe(y.slice(i - 200, i + 100)); }
    expect(x === y).toBe(true);
  });
});
