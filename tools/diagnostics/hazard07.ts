import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, type BrainTier, type WorldEventMap } from '@blackwater/core';
import { PopulationEngine, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';

const args = argumentsMap(), output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-07/hazard-consumption.json');
const initialEnergy = integerArgument(args, 'initial-energy', 80);
if (initialEnergy < 0 || initialEnergy > 100) throw new Error('Initial energy must be in0..100');
const source = await sourceProvenance(), seed = 'phase07-hazard-owned-meal-v1';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cases: { tier: BrainTier; manual: boolean }[] = [{ tier: 'individual', manual: true }, { tier: 'individual', manual: false }, { tier: 'batch', manual: false }, { tier: 'simple', manual: false }];
const results = [];
for (const kind of cases) {
  const pair = [];
  for (const hazard of [false, true]) {
    // One adult, one live experimental world. All bread is the finite original
    // scenario endowment; this test never adds goods, money or need relief.
    const original = Simulation.create({ seed, population: 1, workload: 'phase06' });
    const saved = original.snapshot(); original.dispose(); const world = saved.world;
    const citizen = Object.values(world.citizens)[0]!, home = world.buildings[citizen.homeId]!, actorId = citizen.id;
    const contract = world.life!.jobs[actorId];
    if (contract) world.buildings[contract.workplaceId]!.employees = world.buildings[contract.workplaceId]!.employees.filter(id => id !== actorId);
    delete world.life!.jobs[actorId]; delete citizen.workplaceId; citizen.occupation = 'unemployed'; citizen.goals = citizen.goals.filter(goal => goal.kind !== 'work');
    citizen.origin = kind.manual ? 'manual' : 'procedural'; citizen.brain = kind.tier;
    citizen.position = { ...home.position }; citizen.needs = { hunger: 95, energy: initialEnergy, social: 75, safety: 90 };
    citizen.activity = { kind: 'idle', startedAt: world.time, until: world.time }; citizen.lastUpdateAt = world.time; citizen.nextDecisionAt = world.time;
    world.player.position = { ...home.position, x: home.position.x + (kind.tier === 'individual' ? 100 : kind.tier === 'batch' ? 1000 : 3000) };
    const region = world.regions[home.position.regionId]!; region.flood = 0; region.fire = 0;
    region.weather.condition = hazard ? 'storm' : 'clear';
    assert.ok((world.life!.inventories[actorId]?.bread ?? 0) >= 2, 'The original finite pantry must contain sufficient bread');
    assertWorldIntegrity(world);
    const initialTotals = conservedTotals(world), initialRng = saved.rng;
    const normalized = { ...world, regions: { ...world.regions, [region.id]: { ...region, weather: { ...region.weather, condition: 'clear' } } } };
    const normalizedInitialHash = hash({ world: normalized, rng: initialRng });
    const bus = new EventBus<WorldEventMap>(), rng = RandomStreams.fromSnapshot(initialRng), scheduler = new WorldScheduler(world.time), resolver = new StateResolver(world, bus);
    const engine = new PopulationEngine({ world, bus, rng, scheduler, resolver }); engine.install();
    const sample = () => { const actor = world.citizens[actorId]!; return { at: world.time, hunger: actor.needs.hunger, energy: actor.needs.energy,
      bread: world.life!.inventories[actorId]!.bread ?? 0, consumed: world.life!.stats.consumed, activity: { ...actor.activity },
      brain: actor.brain, position: { ...actor.position }, nextDecisionAt: actor.nextDecisionAt, atHome: Math.hypot(actor.position.x - home.position.x, actor.position.y - home.position.y) < .001 }; };
    const samples = [sample()];
    for (let elapsed = 0; elapsed < 120; elapsed += 20) {
      scheduler.advanceTo(world.time + 20, { onTime: at => { world.time = at; } });
      assertConserved(world, initialTotals); assertWorldIntegrity(world); assert.deepEqual(bus.errors, []); samples.push(sample());
    }
    pair.push({ hazard, normalizedInitialHash, originalBread: samples[0]!.bread, finalBread: samples.at(-1)!.bread,
      actualConsumedUnits: samples.at(-1)!.consumed - samples[0]!.consumed, initialHunger: samples[0]!.hunger, finalHunger: samples.at(-1)!.hunger,
      initialEnergy: samples[0]!.energy, finalEnergy: samples.at(-1)!.energy, samples, canonicalRngUnchanged: hash(rng.snapshot()) === hash(initialRng),
      finalCanonicalHash: hash({ world, rng: rng.snapshot(), scheduler: scheduler.snapshot() }), invariantChecks: samples.length - 1 });
    engine.dispose();
  }
  assert.equal(pair[0]!.normalizedInitialHash, pair[1]!.normalizedInitialHash, 'A second initial-state constraint changed');
  results.push({ ...kind, clear: pair[0], storm: pair[1], confirmsBlockedOwnedFood: pair[0]!.actualConsumedUnits > 0 && pair[1]!.actualConsumedUnits === 0 && pair[1]!.finalBread >= 2 });
}
const endedSource = await sourceProvenance();
assert.equal(endedSource.runtimeSha256, source.runtimeSha256, 'Runtime source changed during this controlled experiment');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({ status: 'PASSED', at: new Date().toISOString(), source, seed,
  command: [process.execPath, ...process.argv.slice(1)], experiment: 'Same adult at home with existing owned bread; only the regional weather condition changes clear/storm within each pair.',
  durationMinutes: 120, stepMinutes: 20, initialEnergy, results,
  limitations: ['This isolates the real PopulationEngine with the real resolver, scheduler, RNG and versioned world; other autonomous engines are intentionally not installed.',
    'The weather condition remains fixed for the experiment. No stochastic environment engine, markets, jobs or transport confound this one-constraint comparison.',
    'A reproduction of this local defect does not prove that it caused the large city day10 hunger snapshot. That requires separate observation.',
    'Initial needs, employment and player distance are explicit scenario fixtures. There is no runtime replenishment or artificial hunger correction.'] }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, results: results.map(result => ({ tier: result.tier, manual: result.manual, clearConsumed: result.clear!.actualConsumedUnits,
  stormConsumed: result.storm!.actualConsumedUnits, stormBread: result.storm!.finalBread, clearHunger: result.clear!.finalHunger, stormHunger: result.storm!.finalHunger, confirmed: result.confirmsBlockedOwnedFood })) }));
