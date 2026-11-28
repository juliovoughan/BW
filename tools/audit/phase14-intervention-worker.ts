import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  CheckpointStore, assertWorldIntegrity, findMobilityRoute, foodTripDestination, isUrbanResident,
  type ActionIntent, type ActionQueue, type Citizen, type CommandProposal, type Resolution,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { planFoodPurchase, type FoodPurchasePlan, type FoodPurchaseRequest } from '../../packages/simulation/src/actions/buy-food';
import { HouseholdBudgetPlanner } from '../../packages/simulation/src/food/budget';
import { pendingFoodTripStop } from '../../packages/simulation/src/food/trips';
import { assertConserved, conservedTotals, memorySample, sourceProvenance } from '../benchmark/phase05-common';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { Phase08Observer, type Phase08ObserverState } from './phase08-observer';
import { attachPhase14FoodTravel } from './phase14-food-travel';
import { attachPhase14Arp } from './phase14-arp';
import {
  assertOfficialPairPassed, availableBytes, CHECKOUT_MODULE, CHECKPOINT_PIN, INTERVENTION_VERSION,
  loadPrepared, readJson, sha256, type InterventionArm,
} from './phase14-intervention-common';

interface Boundary { index: number; time: number; slot: string; commitId: string; portableSha256: string; portableBytes: number }
interface Progress {
  version: typeof INTERVENTION_VERSION; arm: InterventionArm;
  status: 'INCOMPLETE' | 'PASSED' | 'FAILED_RUNTIME' | 'FAILED_INTEGRITY';
  preparedSha256: string; runtimeSha256: string; targetAt: number;
  initial: { sha256: string; bytes: number }; boundary: Boundary;
  initialTotals: ReturnType<typeof conservedTotals>; initialResidents: string[];
  observer: Phase08ObserverState; attemptId: string; updatedAt: string;
  chain: { boundary: Boundary; attemptId: string; hourlyBytes: number; eventBytes: number }[];
  prefixSha256: string; checkoutCounts: Record<string, number>;
}
type BuyPort = { buy(citizen: Citizen, queue: ActionQueue, intent: ActionIntent): void };

class ReadonlySourceStorage extends NodeCheckpointStorage {
  override async put(): Promise<boolean> { throw Error('The historical checkpoint source is read-only'); }
  override async commit(): Promise<boolean> { throw Error('The historical checkpoint source is read-only'); }
}

async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`, handle = await open(temporary, 'wx');
  try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); } finally { await handle.close(); }
  try { await rename(temporary, path); } finally { await rm(temporary, { force: true }); }
  const directory = await open(dirname(path), 'r'); try { await directory.sync(); } finally { await directory.close(); }
}
async function portable(sim: Simulation) {
  const hash = createHash('sha256'), started = performance.now();
  const result = await sim.exportSave({ write(chunk) { hash.update(chunk); } });
  return { sha256: hash.digest('hex'), bytes: result.bytes, wallMs: performance.now() - started };
}
function quoteSummary(plan: FoodPurchasePlan) {
  return plan.ok ? { ok: true, quantity: plan.quantity, goodId: plan.goodId, costCents: plan.costCents,
    commandsSha256: sha256(JSON.stringify(plan.commands)) } : plan;
}
async function optionalProgress(path: string): Promise<Progress | undefined> {
  try { return await readJson(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

const args = argumentsMap(), directory = resolve(args.get('directory') ?? ''), arm = args.get('arm') as InterventionArm;
assert.equal(args.get('go'), 'true', 'Intervention worker requires an explicit later GO');
assert(arm === 'control' || arm === 'forecast');
const prepared = await loadPrepared(directory), admittedOfficial = await assertOfficialPairPassed(prepared);
assert.equal(await import('node:fs/promises').then(fs => fs.realpath(process.cwd())), prepared.variants[arm].root,
  'Only run inside the isolated diagnostic source copy');
const source = await sourceProvenance();
assert.equal(source.runtimeSha256, prepared.variants[arm].runtimeSha256);
assert.equal(sha256(await readFile(CHECKOUT_MODULE)), prepared.variants[arm].moduleSha256);
const preparedSha256 = sha256(await readFile(join(directory, 'prepared.json')));
const armDirectory = join(directory, arm), progressPath = join(armDirectory, 'progress.json');
await mkdir(armDirectory, { recursive: true });
const previous = await optionalProgress(progressPath), resume = args.get('resume') === 'true';
assert.equal(!!previous, resume, 'Fresh and resumed runs must explicitly select their mode');
if (previous) {
  assert.equal(previous.version, INTERVENTION_VERSION); assert.equal(previous.arm, arm);
  assert.equal(previous.preparedSha256, preparedSha256); assert.equal(previous.runtimeSha256, source.runtimeSha256);
  assert.equal(previous.targetAt, prepared.targetAt); assert.notEqual(previous.status, 'PASSED');
}
assert(await availableBytes(armDirectory) >= 384 * 1024 ** 2, 'Checkpoint reserve unavailable');
const lock = await open(join(armDirectory, 'run.lock'), 'wx');
await lock.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); await lock.sync();
const outputStore = new CheckpointStore(new NodeCheckpointStorage(join(armDirectory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: CHECKPOINT_PIN.segmentBytes, cacheBytes: 0 });
const sourceStorage = previous ? outputStore.storage : new ReadonlySourceStorage(join(CHECKPOINT_PIN.directory, 'checkpoints'));
const loadBoundary = previous?.boundary ?? {
  index: 0, time: CHECKPOINT_PIN.time, slot: prepared.checkpoint.slot, commitId: prepared.checkpoint.commitId,
  portableSha256: CHECKPOINT_PIN.sha256, portableBytes: CHECKPOINT_PIN.bytes,
};
assert.equal(await sourceStorage.active(loadBoundary.slot), loadBoundary.commitId);
const sourceStore = previous ? outputStore : new CheckpointStore(sourceStorage, nodeSha256,
  { maxSegmentBytes: CHECKPOINT_PIN.segmentBytes, cacheBytes: 0 });
let simulation: Simulation | undefined, observer: Phase08Observer | undefined;
let foodTravel: ReturnType<typeof attachPhase14FoodTravel> | undefined, arp: ReturnType<typeof attachPhase14Arp> | undefined;
let hoursFile: FileHandle | undefined, eventsFile: FileHandle | undefined, restoreCheckout: (() => void) | undefined;
let restoreResolver: (() => void) | undefined;
const attemptId = randomUUID(), attemptDirectory = join(armDirectory, 'attempts', attemptId);
let progress = previous, rows: string[] = [], rowBytes = 0, rowSequence = 0;
let prefixSha256 = previous?.prefixSha256 ?? CHECKPOINT_PIN.sha256;
let checkoutCounts: Record<string, number> = { ...(previous?.checkoutCounts ?? {}) };
let failure: unknown;
const increment = (key: string) => { checkoutCounts[key] = (checkoutCounts[key] ?? 0) + 1; };
try {
  simulation = await Simulation.fromCheckpoint(sourceStore, loadBoundary.slot);
  const sim = simulation; assert(sim, 'Cannot restore the pinned diagnostic origin');
  assert.equal(sim.world.time, loadBoundary.time); assert.equal(sim.world.simulationConfig?.workload, 'phase12');
  assert.equal(sim.causal, undefined); assert.equal(sim.actionPlans, undefined); assert.equal(sim.recovery.enabled, true);
  const restored = await portable(sim);
  assert.equal(restored.sha256, loadBoundary.portableSha256); assert.equal(restored.bytes, loadBoundary.portableBytes);
  const initialTotals = previous?.initialTotals ?? conservedTotals(sim.world);
  assertWorldIntegrity(sim.world); assertConserved(sim.world, initialTotals); assert.deepEqual(sim.bus.errors, []);
  const initialResidents = previous?.initialResidents ?? Object.values(sim.world.citizens)
    .filter(c => c.alive && isUrbanResident(sim.world, c.id)).map(c => c.id).sort();
  const initial = previous?.initial ?? { sha256: restored.sha256, bytes: restored.bytes };
  observer = new Phase08Observer(sim, { sampleSize: 16, state: previous?.observer });
  const detailed = new Set(observer.snapshot().sampleIds);
  await mkdir(attemptDirectory, { recursive: true });
  hoursFile = await open(join(attemptDirectory, 'hourly.jsonl'), 'wx');
  eventsFile = await open(join(attemptDirectory, 'events.jsonl'), 'wx');
  const emit = (channel: string, row: object) => {
    const text = JSON.stringify({ channel, observedAt: sim.world.time, eventSequence: ++rowSequence, ...row }) + '\n';
    rowBytes += Buffer.byteLength(text); assert(rowBytes <= 32 * 1024 ** 2, 'Bounded hourly diagnostic buffer exhausted'); rows.push(text);
  };
  foodTravel = attachPhase14FoodTravel(sim, emit, detailed);
  arp = attachPhase14Arp(sim, emit, detailed);
  const originalResolve = sim.resolver.resolve;
  const wrappedResolve = (proposals: readonly CommandProposal[]): Resolution => {
    const result = originalResolve.call(sim.resolver, proposals);
    const accepted = new Set(result.accepted);
    for (const proposal of proposals) if (accepted.has(proposal.id)) prefixSha256 = sha256(prefixSha256 + '\0' + JSON.stringify({
      at: sim.world.time, id: proposal.id, source: proposal.source, commands: proposal.commands,
    }));
    return result;
  };
  sim.resolver.resolve = wrappedResolve;
  restoreResolver = () => { assert.equal(sim.resolver.resolve, wrappedResolve); sim.resolver.resolve = originalResolve; };

  // The shadow budget has its own rebuildable indices. No production metrics,
  // resolver calls, RNG draws or perceived facts are produced by these quotes.
  const shadowBudget = new HouseholdBudgetPlanner(sim.world, sim.bus), port = sim.actions as unknown as BuyPort;
  assert(port && typeof port.buy === 'function', 'Diagnostic checkout observation requires the existing erased-private method');
  const ownBuy = Object.getOwnPropertyDescriptor(port, 'buy'), originalBuy = port.buy;
  port.buy = function(citizen, queue, intent) {
    increment('checkoutCalls');
    if (intent.source === 'pns' && intent.quantity === undefined) {
      increment('eligibleQualitativePns');
      const world = sim.world, journey = world.mobility?.journeys[citizen.id];
      const stop = journey?.destinationId === intent.targetId ? pendingFoodTripStop(world, citizen) : undefined;
      const onward = stop && foodTripDestination(world, citizen, stop);
      const request: FoodPurchaseRequest = { goodId: intent.goodId, quantity: intent.quantity,
        ...(intent.priorityTier === 5 ? { needsMealNow: true } : {}),
        ...(onward ? { onwardFareCents: findMobilityRoute(world, citizen.position, onward.position, 'person')?.feeCents } : {}) };
      const revision = world.revision, at = world.time, rng = sha256(JSON.stringify(sim.rng.snapshot()));
      const normal = planFoodPurchase(world, citizen, intent.targetId!, shadowBudget, request);
      const forecast = planFoodPurchase(world, citizen, intent.targetId!, shadowBudget, { ...request, revalidateForecast: true });
      assert.equal(world.revision, revision); assert.equal(world.time, at); assert.equal(sha256(JSON.stringify(sim.rng.snapshot())), rng);
      const normalSummary = quoteSummary(normal), forecastSummary = quoteSummary(forecast);
      const differs = JSON.stringify(normalSummary) !== JSON.stringify(forecastSummary);
      increment(differs ? 'shadowQuotesDiffer' : 'shadowQuotesEqual');
      if ((checkoutCounts.eligibleQualitativePns ?? 0) === 1 || differs && (checkoutCounts.shadowQuotesDiffer ?? 0) <= 8 || detailed.has(citizen.id)) {
        emit('checkout-shadow', { at, actorId: citizen.id, intentId: intent.id, source: intent.source, marketId: intent.targetId,
          attempts: intent.attempts, normal: normalSummary, forecast: forecastSummary, differs, chosenRule: arm,
          witness: { revision, prefixSha256, rngSha256: rng, schedulerSha256: sha256(JSON.stringify(sim.scheduler.snapshot())) },
          actor: { position: citizen.position, needs: citizen.needs, householdFood: citizen.householdFood ?? null },
          sourceMeaning: 'Two read-only counterfactual quotes at one actual checkout; only originalBuy below may commit effects' });
      }
    } else increment('ineligibleCheckout');
    return originalBuy.call(this, citizen, queue, intent);
  };
  restoreCheckout = () => {
    if (ownBuy) Object.defineProperty(port, 'buy', ownBuy); else Reflect.deleteProperty(port, 'buy'); shadowBudget.dispose();
  };
  await atomicJson(join(attemptDirectory, 'started.json'), {
    version: INTERVENTION_VERSION, arm, command: process.argv, node: process.version, nodeOptions: process.env.NODE_OPTIONS ?? '',
    source, preparedSha256, admittedOfficial, loadBoundary, restored, initialTotals, detailedActors: [...detailed],
    methods: { shadowBudget: 'private derived planner; no production metrics', initialHourExcludedFromEndpoints: true,
      day4: { after: 4740, through: 6180 }, day5: { after: 6180, through: 7620 },
      limits: ['Diagnostics add CPU and memory overhead; this is not a production performance benchmark.',
        'A marginal checkpoint-conditional intervention, not attribution of every Phase12-to-13 change.',
        'Full read-only shadow purity is gated by a separate tiny fixture before running these arms.'] },
  });
  async function flushEvents() {
    if (rows.length) await eventsFile!.writeFile(rows.join(''));
    rows = []; rowBytes = 0;
  }
  async function hour(detail: object | null) {
    const row = observer!.sampleHour(), current = sim!;
    const fixedCritical = initialResidents.filter(id => {
      const c = current.world.citizens[id]; return c?.alive && isUrbanResident(current.world, id) && c.needs.hunger >= 90;
    }).length;
    const travel = foodTravel!.interval(); assert.deepEqual(travel.observerFaults, []);
    const recovery = arp!.interval();
    await flushEvents();
    await hoursFile!.writeFile(JSON.stringify({ ...row, arm, attemptId, detail, travelAndFood: travel, recovery,
      checkpointInitialCohort: { count: initialResidents.length, remainingResidentCritical: fixedCritical },
      checkoutCounts, canonicalCommandPrefixSha256: prefixSha256, memory: memorySample() }) + '\n');
  }
  async function checkpoint() {
    assertWorldIntegrity(sim!.world); assertConserved(sim!.world, initialTotals); assert.deepEqual(sim!.bus.errors, []);
    assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Diagnostic runtime changed during the intervention');
    assert(await availableBytes(armDirectory) >= 384 * 1024 ** 2, 'Stop before exhausting checkpoint reserve');
    const index = (progress?.boundary.index ?? 0) + 1, slot = `intervention-${arm}-${index}`;
    const saved = await sim!.checkpoint(outputStore, slot), hash = await portable(sim!);
    const boundary = { index, slot, time: sim!.world.time, commitId: saved.commitId, portableSha256: hash.sha256, portableBytes: hash.bytes };
    await flushEvents(); await hoursFile!.sync(); await eventsFile!.sync();
    const evidence = { boundary, attemptId, hourlyBytes: (await hoursFile!.stat()).size, eventBytes: (await eventsFile!.stat()).size };
    progress = { version: INTERVENTION_VERSION, arm, status: boundary.time === prepared.targetAt ? 'PASSED' : 'INCOMPLETE',
      preparedSha256, runtimeSha256: source.runtimeSha256, targetAt: prepared.targetAt, initial, boundary, initialTotals, initialResidents,
      observer: observer!.snapshot(), attemptId, updatedAt: new Date().toISOString(), chain: [...(progress?.chain ?? []), evidence],
      prefixSha256, checkoutCounts };
    await atomicJson(progressPath, progress);
    console.log(JSON.stringify({ status: 'CONFIRMED', arm, at: boundary.time, hash: hash.sha256, checkpointBytes: hash.bytes }));
  }
  if (!previous) { await hour(null); await checkpoint(); }
  while (sim.world.time < prepared.targetAt) {
    const cpuAt = process.cpuUsage(), started = performance.now(), advance = sim.advance(60, { interruptible: false });
    assert.equal(advance.to - advance.from, 60);
    const cpu = process.cpuUsage(cpuAt);
    await hour({ from: advance.from, to: advance.to, wallMs: performance.now() - started, cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000 });
    assert.deepEqual(sim.bus.errors, []);
    if ((sim.world.time - 420) % 1440 === 0 || sim.world.time === prepared.targetAt) await checkpoint();
  }
  assert.equal(progress?.status, 'PASSED');
} catch (error) {
  failure = error;
  await mkdir(attemptDirectory, { recursive: true });
  await atomicJson(join(attemptDirectory, 'failure.json'), { status: 'FAILED_RUNTIME', at: new Date().toISOString(),
    logicalAt: simulation?.world.time ?? null, confirmedAt: progress?.boundary.time ?? null,
    message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  try { restoreCheckout?.(); restoreResolver?.(); arp?.dispose(); foodTravel?.dispose(); observer?.dispose(); simulation?.dispose(); }
  finally {
    await Promise.all([hoursFile?.close(), eventsFile?.close()]); await lock.close(); await rm(join(armDirectory, 'run.lock'));
  }
}
if (failure) throw failure;
