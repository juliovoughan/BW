// Phase 15.7 scale verification. Usage: tsx tools/audit/phase157-beliefs.ts [population=3000] [days=7]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, isPlaceOpen, parseSave, serializeSave, type PlaceBelief, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const started = performance.now();
const seed = 'phase157-beliefs-3000';
const population = Number(process.argv[2] ?? 3000), days = Number(process.argv[3] ?? 7);
assert.ok(Number.isSafeInteger(population) && population >= 100 && Number.isSafeInteger(days) && days >= 2 && days <= 30, 'population >= 100 and 2..30 days');
const main = Simulation.create({ workload: 'phase13', seed, population, beliefRevision: true });
const start = main.world.time;
const bytes = (s: Simulation) => serializeSave(s.snapshot());
const hash = (s: Simulation) => createHash('sha256').update(bytes(s)).digest('hex');
const places = Object.keys(main.world.life!.markets).sort();

// Independent ledger of the real state of each shop at every hourly boundary and each observed instant.
const truthAt = (placeId: string, at: number) => {
  const market = main.world.life!.markets[placeId]!, closedAt = main.world.economics!.businesses[placeId]?.closedAt, minute = at % 1440;
  if (closedAt !== undefined && at >= closedAt) return false;
  return market.opensAt < market.closesAt ? minute >= market.opensAt && minute < market.closesAt : minute >= market.opensAt || minute < market.closesAt;
};

type Example = { actorId: string; placeId: string; before: PlaceBelief; after: PlaceBelief };
const seen = new Map<string, PlaceBelief>();
const changes = { firstLearned: 0, closedToOpenDirect: 0, closedToOpenReport: 0, openToClosedDirect: 0, openToClosedReport: 0, confirmedDirect: 0, confirmedReport: 0 };
let reopened: Example | undefined, reported: Example | undefined;
/** Hourly sampled transitions; also enforces ordering and truthfulness of every stored belief. */
function sample(): void {
  for (const actorId of Object.keys(main.world.society!.actors)) {
    for (const belief of Object.values(main.world.society!.actors[actorId]!.placeBeliefs ?? {})) {
      const key = `${actorId}|${belief.placeId}`, previous = seen.get(key);
      if (previous && previous.observedAt === belief.observedAt && previous.receivedAt === belief.receivedAt && previous.sourceId === belief.sourceId) continue;
      assert.equal(belief.open, truthAt(belief.placeId, belief.observedAt), `Belief not true at its event time: ${key}`);
      assert.ok(belief.observedAt <= belief.receivedAt && belief.receivedAt <= main.world.time);
      if (!previous) changes.firstLearned++;
      else {
        assert.ok(belief.observedAt >= previous.observedAt, `Belief regressed to an older event: ${key}`);
        const basis = belief.hops ? 'Report' as const : 'Direct' as const;
        if (previous.open === belief.open) changes[`confirmed${basis}`]++;
        else {
          changes[belief.open ? `closedToOpen${basis}` as const : `openToClosed${basis}` as const]++;
          const example = { actorId, placeId: belief.placeId, before: previous, after: structuredClone(belief) };
          if (belief.open && !belief.hops && !previous.hops) reopened ??= example;
          if (belief.hops) reported ??= example;
        }
      }
      seen.set(key, structuredClone(belief));
    }
  }
}

function census() {
  const actors = Object.values(main.world.society!.actors);
  let holders = 0, beliefs = 0, direct = 0, reports = 0, stale = 0;
  for (const actor of actors) {
    const held = Object.values(actor.placeBeliefs ?? {});
    if (held.length) holders++;
    for (const belief of held) {
      beliefs++; if (belief.hops) reports++; else direct++;
      if (belief.open !== isPlaceOpen(main.world, belief.placeId)) stale++;
    }
  }
  return { actors: actors.length, holders, withoutAnyBelief: actors.length - holders, beliefs, direct, reports, differingFromNow: stale,
    shopsOpenNow: places.filter(id => isPlaceOpen(main.world, id)).length };
}

/** Forbidden inputs against the live world: every one must be rejected and leave identical bytes. */
function probes(s: Simulation) {
  const before = bytes(s), world = s.world, placeId = places[0]!, shop = world.buildings[placeId]!.position;
  const citizens = Object.keys(world.citizens).sort();
  const remote = citizens.find(id => world.citizens[id]!.alive && world.citizens[id]!.position.regionId !== shop.regionId)!;
  assert.ok(remote);
  const apart = citizens.find(id => world.citizens[id]!.alive && world.citizens[id]!.age >= 18 && world.citizens[id]!.position.regionId === shop.regionId)!;
  const attempts: WorldCommand[] = [
    { type: 'social.observe-place', placeId, witnessIds: [remote] },
    { type: 'social.observe-place', placeId, witnessIds: ['npc-unknown'] },
    { type: 'social.observe-place', placeId: 'work-unknown', witnessIds: [remote] },
    { type: 'social.encounter', sequence: world.society!.nextEncounterSequence, a: apart, b: remote, kind: 'conversation', reason: 'Probe: not together', transmissions: [] },
    { type: 'social.encounter', sequence: 1, a: apart, b: remote, kind: 'conversation', reason: 'Probe: replayed sequence', transmissions: [] },
  ];
  attempts.forEach((command, i) => assert.equal(s.resolver.resolve([{ id: `phase157-probe:${i}`, source: 'criterion', priority: 50, commands: [command] }]).rejected.length, 1, `probe ${i} accepted`));
  assert.equal(bytes(s), before);
  return attempts.length;
}

let resumed: Simulation | undefined, checkpointAt = 0, checkpointSha256 = '', rejectedProbes = 0;
const checkpointHour = Math.floor(days / 2) * 24 + 15;
const daily: Array<Record<string, unknown>> = [];
try {
  for (let hour = 1; hour <= days * 24; hour++) {
    main.advance(60, { interruptible: false });
    resumed?.advance(60, { interruptible: false });
    sample();
    if (hour === checkpointHour) {
      const checkpoint = bytes(main);
      checkpointAt = main.world.time; checkpointSha256 = createHash('sha256').update(checkpoint).digest('hex');
      resumed = Simulation.fromSave(parseSave(checkpoint));
      assert.equal(bytes(resumed), checkpoint);
    }
    if (hour % 24 === 0) {
      assertWorldIntegrity(main.world); assert.deepEqual(main.bus.errors, []);
      rejectedProbes += probes(main);
      const continuousSha256 = hash(main);
      if (resumed) {
        assertWorldIntegrity(resumed.world); assert.deepEqual(resumed.bus.errors, []);
        assert.equal(hash(resumed), continuousSha256, `Divergence on day ${hour / 24}`);
      }
      daily.push({ day: hour / 24, time: main.world.time, sha256: continuousSha256, resumedMatches: !!resumed, ...census(), totals: { ...main.world.society!.beliefRevision } });
      console.error('day', hour / 24, JSON.stringify(daily.at(-1)), `${Math.round((performance.now() - started) / 1000)}s`);
    }
  }
  assert.ok(resumed, 'No checkpoint was taken');
  assert.equal(main.world.time - start, days * 1440);
  assert.equal(hash(main), hash(resumed));
  assert.ok(reopened, 'No resident saw a closed shop reopen');
  assert.ok(reported, 'No report corrected a belief');
  assert.ok(changes.openToClosedDirect + changes.openToClosedReport > 0, 'No closure was learned');
  console.log(JSON.stringify({ seed, population, days, workload: 'phase13', minutes: main.world.time - start,
    elapsedSeconds: Math.round((performance.now() - started) / 1000), shops: places.length, checkpointAt, checkpointSha256,
    sampledHourly: changes, examples: { directReopening: reopened, correctedByReport: reported },
    rejectedProbes, societyStats: main.world.society!.stats, beliefRevision: main.world.society!.beliefRevision, daily,
    busErrors: 0, continuousSha256: hash(main), resumedSha256: hash(resumed) }, null, 2));
} finally { main.dispose(); resumed?.dispose(); }
