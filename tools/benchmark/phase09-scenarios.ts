import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { assertWorldIntegrity, serializeSave, type WorldCommand } from '@blackwater/core';
import { FoodSupplyChainDiagnostics, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { assertConserved, conservedTotals, memorySample, socioeconomicMetrics } from './phase05-common';

export type RecoveryScenarioId = 'cash-zero' | 'no-vacancy' | 'owned-food';
export interface RecoveryScenarioOptions { seed?: string; population?: number; recovery?: boolean; scenario?: RecoveryScenarioId }

function commit(simulation: Simulation, commands: WorldCommand[]): void {
  const result = simulation.resolver.resolve([{ id: `recovery09-fixture:${simulation.world.revision}`, source: 'phase09-initial-conditions', priority: 100, commands }]);
  assert.deepEqual(result.rejected, []);
}

/** Explicit initial conditions shared by A/B runs. The scenario redistributes
 * existing cash and edible goods; subsequent decisions, hiring, trips, wages
 * and meals run through the complete, unchanged urban runtime.
 */
export function createRecoveryScenario(options: RecoveryScenarioOptions = {}) {
  const scenario = options.scenario ?? 'cash-zero', population = options.population ?? 10;
  const seed = options.seed ?? `phase09-recovery-${scenario}-v1`;
  const original = Simulation.create({ seed, population, workload: 'phase06' });
  // Let the existing global industry staffing review run before defining the
  // focal initial conditions. Otherwise it can hire the unemployed test actor
  // before the first meal, disguising whether failure recovery did anything.
  // This identical hundred-minute canonical prelude belongs to fixture setup,
  // outside the reported A/B measurement interval.
  original.advance(100, { interruptible: false });
  const { world } = original;
  const focal = Object.values(world.citizens).find(citizen => citizen.origin === 'procedural' && citizen.age < 65
    && world.mobility!.journeys[citizen.id]?.status !== 'in-transit' && !world.life!.activeActions[citizen.id])!;
  assert.ok(focal, 'The scenario requires an adult procedural citizen.');
  const marketId = Object.keys(world.life!.markets).sort().find(id => world.buildings[id]!.position.regionId === focal.position.regionId)!;
  assert.ok(marketId, 'A genuine initial retailer must exist in the focal region.');
  const vacancy = Object.values(world.buildings).find(building => building.kind !== 'home'
    && !world.economics!.businesses[building.id] && building.jobs > building.employees.length
    && building.position.regionId !== world.buildings[marketId]!.position.regionId)!;
  assert.ok(vacancy, 'A real non-retail job in another region is required; this fixture never creates a job.');
  const before = conservedTotals(world), setup: string[] = [];
  if (world.life!.jobs[focal.id]) assert.equal(original.employment.quit(focal.id).ok, true);
  // Establish a legitimate information source before choosing the initial
  // location. These are scenario placements, never simulated zero-time trips.
  commit(original, [{ type: 'entity.move', actorId: focal.id, to: vacancy.position, reason: 'Initial scenario placement at an existing employment notice' }]);
  assert.equal(original.social!.discoverJob(focal.id, vacancy.id).ok, true);
  commit(original, [{ type: 'entity.move', actorId: focal.id, to: world.buildings[marketId]!.position, reason: 'Initial scenario location at the known public retailer' }]);
  const commands: WorldCommand[] = [];
  const funds = world.accounts[focal.accountId]!.balanceCents;
  if (funds) commands.push({ type: 'money.transfer', from: focal.accountId, to: 'treasury', amountCents: funds, reason: 'Initial scenario: existing creditor holds the focal citizen savings' });
  if (scenario !== 'owned-food') for (const [goodId, quantity] of Object.entries(world.life!.inventories[focal.id]!)) {
    if (quantity > 0 && world.life!.goods[goodId]!.nutrition >= 10) commands.push(
      { type: 'goods.adjust', ownerId: focal.id, goodId, delta: -quantity, reason: 'Initial food allocation is held by the represented exterior' },
      { type: 'goods.adjust', ownerId: 'world', goodId, delta: quantity, reason: 'Initial food allocation is retained, not destroyed' },
    );
  }
  commands.push({ type: 'citizen.update', citizenId: focal.id, patch: {
    needs: { ...focal.needs, hunger: 95, energy: 100 },
    activity: { kind: 'eating', startedAt: world.time, until: world.time + 20 },
    nextDecisionAt: world.time + 20, lastUpdateAt: world.time,
  } });
  commit(original, commands);
  setup.push('Focal adult is unemployed, has cash zero through an accounted transfer, hunger 95 and a scheduled twenty-minute meal attempt.');
  setup.push('Both A/B modes share an identical hundred-minute phase06 prelude before fixture setup; the prelude is outside the reported simulation interval.');
  setup.push('The initial location is a visible open real retailer; an existing out-of-region job notice was read through SocialEngine.discoverJob.');
  setup.push(scenario === 'owned-food' ? 'The citizen retains their finite initial owned food.' : 'Existing owned edible goods are reallocated to the represented exterior, without changing global totals.');
  const save = original.snapshot(); original.dispose();
  if (scenario === 'no-vacancy') {
    // A constrained initial city, rather than a runtime veto on legitimate
    // future hiring. New vacancies may still emerge under the existing rules.
    for (const building of Object.values(save.world.buildings)) if (building.kind !== 'home') building.jobs = building.employees.length;
    save.world.economics!.settings.enableEntry = false;
    setup.push('Initial workplaces have no vacant capacity; business entry is disabled explicitly for this constrained scenario. Existing contracts remain valid.');
  }
  const simulation = Simulation.fromSave(save, options.recovery === false ? {} : { recovery: true });
  assertConserved(simulation.world, before); assertWorldIntegrity(simulation.world);
  assert.ok((simulation.world.life!.inventories[marketId]?.bread ?? 0) > 0, 'This is a cash-access scenario with real retail food.');
  return { simulation, focalId: focal.id, marketId, vacancyId: vacancy.id, setup, initialTotals: conservedTotals(simulation.world) };
}

/** Bounded operational observation. It never calls the scheduler, resolver or
 * RNG, and records a completed routine once, including consecutive failed meals.
 */
export function observeRecoveryCitizen(simulation: Simulation, actorId: string) {
  const citizen = () => simulation.world.citizens[actorId]!;
  let previous = { activity: { ...citizen().activity }, needs: { ...citizen().needs }, lastUpdateAt: citizen().lastUpdateAt };
  let receipt = '', firstFailureAt: number | undefined, firstEmploymentAt: number | undefined;
  const counters = { completedMealAttempts: 0, successfulMeals: 0, failedMealAttempts: 0, interruptedMeals: 0 };
  const off = simulation.bus.on('world.changed', event => {
    if (!event.actorIds?.includes(actorId)) return;
    const actor = citizen(), now = simulation.world.time, old = previous;
    if (old.activity.kind === 'eating' && old.activity.until <= now && actor.lastUpdateAt > old.lastUpdateAt) {
      const key = `${old.activity.startedAt}:${old.activity.until}`;
      if (receipt !== key) {
        receipt = key; counters.completedMealAttempts++;
        if (actor.needs.hunger < old.needs.hunger) counters.successfulMeals++;
        else { counters.failedMealAttempts++; firstFailureAt ??= now; }
      }
    } else if (old.activity.kind === 'eating' && old.activity.until > now && actor.activity.kind !== 'eating') counters.interruptedMeals++;
    if (simulation.world.life!.jobs[actorId]) firstEmploymentAt ??= now;
    previous = { activity: { ...actor.activity }, needs: { ...actor.needs }, lastUpdateAt: actor.lastUpdateAt };
  });
  return { dispose: off, read: () => ({ ...counters, firstFailureAt: firstFailureAt ?? null, firstEmploymentAt: firstEmploymentAt ?? null }) };
}

export async function runRecoveryScenario(options: RecoveryScenarioOptions & { minutes?: number; sampleMinutes?: number } = {}) {
  const fixture = createRecoveryScenario(options), { simulation, focalId, initialTotals } = fixture;
  const minutes = options.minutes ?? 360, sampleMinutes = options.sampleMinutes ?? 60;
  assert.ok(Number.isSafeInteger(minutes) && minutes > 0);
  assert.ok(Number.isSafeInteger(sampleMinutes) && sampleMinutes > 0);
  const observer = observeRecoveryCitizen(simulation, focalId), food = new FoodSupplyChainDiagnostics(simulation.world, simulation.bus);
  const initialFocal = structuredClone(simulation.world.citizens[focalId]!), initialMemory = memorySample(), start = performance.now(), cpuStart = process.cpuUsage();
  let peakMemory = initialMemory;
  const samples = [];
  try {
    for (let elapsed = 0; elapsed < minutes;) {
      const step = Math.min(sampleMinutes, minutes - elapsed), before = performance.now(), cpu = process.cpuUsage();
      simulation.advance(step, { interruptible: false }); elapsed += step;
      assertConserved(simulation.world, initialTotals); assertWorldIntegrity(simulation.world); assert.deepEqual(simulation.bus.errors, []);
      const actor = simulation.world.citizens[focalId]!, memory = memorySample();
      if (memory.rss > peakMemory.rss) peakMemory = memory;
      samples.push({ elapsedMinutes: elapsed, at: simulation.world.time, wallMs: performance.now() - before, cpu: process.cpuUsage(cpu),
        memory, focal: { hunger: actor.needs.hunger, cashCents: simulation.world.accounts[actor.accountId]!.balanceCents,
          brain: actor.brain, activity: actor.activity.kind, workplaceId: actor.workplaceId ?? null,
          nextDecisionAt: actor.nextDecisionAt, ...observer.read() }, queue: simulation.scheduler.pending.length });
      await setImmediate();
    }
    const simulationWallMs = performance.now() - start, simulationCpu = process.cpuUsage(cpuStart), saveStart = performance.now();
    const serialized = serializeSave(simulation.snapshot()), serializationMs = performance.now() - saveStart;
    const actor = simulation.world.citizens[focalId]!;
    return { at: new Date().toISOString(), scenario: options.scenario ?? 'cash-zero', seed: simulation.world.seed,
      population: options.population ?? 10, baseWorkload: 'phase06', recoveryEnabled: options.recovery ?? true,
      minutes, sampleMinutes, setup: fixture.setup, status: 'PASSED', simulationWallMs, simulationCpu,
      initialMemory, observedPeakMemory: peakMemory, finalMemory: memorySample(),
      save: { bytes: Buffer.byteLength(serialized), serializationMs, sha256: createHash('sha256').update(serialized).digest('hex') },
      initialTotals, finalTotals: conservedTotals(simulation.world), initialFocal,
      focal: { id: focalId, hunger: actor.needs.hunger, cashCents: simulation.world.accounts[actor.accountId]!.balanceCents,
        workplaceId: actor.workplaceId ?? null, activity: actor.activity.kind, ...observer.read(), recovery: simulation.world.recovery?.actors[focalId] ?? null },
      recovery: simulation.world.recovery?.stats ?? null, food: food.counters(),
      city: socioeconomicMetrics(simulation.world), scheduler: { pending: simulation.scheduler.pending.length, metrics: simulation.scheduler.metrics }, samples,
      assertions: ['Full world integrity and accounted money/goods conservation at every observation', 'No event bus errors', 'Only initial allocations differ from the generated urban scenario'],
      limitations: ['Behavioral A/B toggles the recovery extension intentionally; resulting worlds are not expected to have equal hashes.',
        'Failure and meal counters are operational observations, not canonical save data.',
        'RSS is sampled at hourly boundaries and can miss short synchronous peaks.',
        'The no-vacancy scenario constrains initial capacity only; a later genuine vacancy is not suppressed.'] };
  } finally { observer.dispose(); food.dispose(); simulation.dispose(); }
}

if (process.argv[1]?.endsWith('phase09-scenarios.ts')) {
  const args = argumentsMap(), populations = (args.get('populations') ?? '10,100,300').split(',').map(Number);
  const scenarios = (args.get('scenarios') ?? 'cash-zero,no-vacancy,owned-food').split(',') as RecoveryScenarioId[];
  const modes = (args.get('modes') ?? 'conventional,recovery').split(',');
  if (populations.some(population => !Number.isSafeInteger(population) || population < 10)) throw new Error('Each population must be an integer of at least ten.');
  if (scenarios.some(scenario => !['cash-zero', 'no-vacancy', 'owned-food'].includes(scenario))) throw new Error('Unknown recovery scenario.');
  if (modes.some(mode => mode !== 'conventional' && mode !== 'recovery')) throw new Error('Modes are conventional,recovery.');
  const output = await mutableReportOutput(args.get('output') ?? `artifacts/runs/phase09-scenarios-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const minutes = integerArgument(args, 'minutes', 360), repetitions = integerArgument(args, 'repetitions', 1), results = [];
  if (minutes < 1 || repetitions < 1) throw new Error('Minutes and repetitions must be positive.');
  await mkdir(dirname(output), { recursive: true });
  for (const population of populations) for (const scenario of scenarios) for (const mode of modes) for (let repetition = 0; repetition < repetitions; repetition++) {
    const report = await runRecoveryScenario({ population, scenario, recovery: mode === 'recovery', minutes,
      ...(args.has('seed') ? { seed: args.get('seed') } : {}) });
    results.push({ repetition, ...report });
    await writeFile(output, JSON.stringify({ workloadVersion: 'phase09-controlled-recovery-v1', node: process.version,
      parameters: { populations, scenarios, modes, minutes, repetitions }, results }, null, 2) + '\n');
    console.log(JSON.stringify({ population, scenario, mode, repetition, wallMs: report.simulationWallMs,
      focal: report.focal, recovery: report.recovery }));
  }
}
