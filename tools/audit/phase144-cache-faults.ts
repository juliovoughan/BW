/**
 * Phase 14.4 — disposable action cache faults across a real checkpoint and a fresh process.
 *
 *   prepare: run phase13 to an in-progress paid journey with an admitted parent action, checkpoint,
 *            persist the resident action memos through BCCS/Node, then continue as the control.
 *   replay:  restore the checkpoint in a new process, apply one cache fault to a private copy of the
 *            persisted cache, optionally hydrate, and continue to the same target.
 *
 * Every replay must reproduce the restored and final capture byte for byte (portable save SHA-256,
 * RNG and scheduler digests, journey, single fee, single arrival, action states).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, open, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, ComputationalCacheSystem, serializeSave, type ActionIntent,
  type ComputationalCacheBudget, type ComputationalCacheFile, type ComputationalCacheStorage, type PersonJourney } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { cacheJson } from '../../packages/core/src/computational-cache/json';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../storage/cache-node';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

const seed = 'phase06-endurance-v1';
/** Reference policy of the 14.3 equivalence: behavioral depth 1, computational 3. */
const reference: ActionSequenceOptions = { behavioralDepth: 1, computationalDepth: 3, cacheMode: 'enabled' };
const identity = { worldId: `phase144:${seed}`, branchId: 'main', schemaVersion: 1, rulesVersion: 'action-cache-v1', configurationHash: 'phase13-b1-c3' };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const VARIANTS = ['warm', 'deleted', 'corrupted', 'incompatible', 'depth5', 'enospc', 'maintenance', 'disabled'] as const;
type Variant = typeof VARIANTS[number];

type RuntimeAction = Pick<ActionIntent, 'id' | 'actorId' | 'type' | 'source' | 'targetId' | 'purpose' | 'parentIntentId' |
  'state' | 'createdAt' | 'startedAt' | 'finishedAt'>;
type ActionRow = { at: number; intent: RuntimeAction };

function actionRow(intent: ActionIntent): RuntimeAction {
  const { id, actorId, type, source, targetId, purpose, parentIntentId, state, createdAt, startedAt, finishedAt } = intent;
  return { id, actorId, type, source, state, createdAt,
    ...(targetId === undefined ? {} : { targetId }), ...(purpose === undefined ? {} : { purpose }),
    ...(parentIntentId === undefined ? {} : { parentIntentId }), ...(startedAt === undefined ? {} : { startedAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }) };
}

function capture(sim: Simulation, actorId: string, journeyId: string) {
  assertWorldIntegrity(sim.world);
  assert.deepEqual(sim.bus.errors, []);
  const snapshot = sim.snapshot(), portable = serializeSave(snapshot);
  const citizen = snapshot.world.citizens[actorId]!;
  return { at: sim.world.time, bytes: Buffer.byteLength(portable), sha256: digest(portable),
    rngSha256: digest(JSON.stringify(snapshot.rng)), schedulerSha256: digest(JSON.stringify(snapshot.scheduler)),
    journey: snapshot.world.mobility!.journeys[actorId],
    actions: citizen.actionQueue?.intents.map(actionRow),
    fees: snapshot.world.transactions.filter(tx => tx.reason === `Regional travel: ${journeyId}`) };
}

type TravelBoundary = { actorId: string; active: ActionIntent; journey: PersonJourney; planned: ActionIntent[] };

/** First in-progress journey whose active travel serves a planned, admitted parent action. */
function findBoundary(sim: Simulation, minutes: number, requirePaid: boolean): TravelBoundary {
  let found: TravelBoundary | undefined;
  const actors = new Set<string>();
  const stop = sim.bus.on('world.changed', event => {
    if (event.commands.some(type => type === 'action.queue' || type === 'mobility.progress' || type === 'mobility.travel')) {
      for (const actorId of event.actorIds ?? []) actors.add(actorId);
    }
  });
  try {
    const result = sim.scheduler.advanceTo(sim.world.time + minutes, {
      onTime: at => { sim.world.time = at; },
      shouldInterrupt: () => {
        for (const actorId of actors) {
          const journey = sim.world.mobility!.journeys[actorId];
          if (!journey || journey.status !== 'in-transit' || journey.eta <= sim.world.time + 30
            || requirePaid && (journey.route.feeCents <= 0 || journey.progressMeters <= 0)) continue;
          const intents = sim.world.citizens[actorId]?.actionQueue?.intents ?? [];
          const active = intents.find(intent => intent.type === 'travel' && intent.state === 'active');
          const planned = intents.filter(intent => intent.state === 'planned');
          if (active && planned.some(intent => intent.id === active.parentIntentId)
            && sim.actionSequence?.inspect(actorId)?.steps.length) {
            found = structuredClone({ actorId, active, journey, planned });
            return 'in-progress travel with an admitted parent action';
          }
        }
        actors.clear();
        return undefined;
      },
    });
    assert.equal(result.reason, 'in-progress travel with an admitted parent action', 'No qualifying checkpoint boundary in the search window');
    assert(found);
    assert.equal(sim.bus.isDispatching, false);
    return found;
  } finally { stop(); }
}

async function continueJourney(sim: Simulation, boundary: TravelBoundary, target: number, middle?: () => Promise<unknown>) {
  const { actorId, journey, active } = boundary;
  const outcomes: { state: PersonJourney['status']; at: number }[] = [];
  const actions = new Map<string, ActionRow>();
  const observe = () => {
    for (const intent of sim.world.citizens[actorId]!.actionQueue?.intents ?? []) {
      const key = `${intent.id}:${intent.state}`;
      if (!actions.has(key)) actions.set(key, { at: sim.world.time, intent: actionRow(intent) });
    }
  };
  observe();
  const stop = sim.bus.on('world.changed', event => {
    if (!event.actorIds?.includes(actorId)) return;
    if (event.commands.includes('action.queue')) observe();
    if (event.commands.includes('mobility.arrive') || event.commands.includes('mobility.cancel')) {
      const current = sim.world.mobility!.journeys[actorId];
      if (current?.id === journey.id && current.status !== 'in-transit') outcomes.push({ state: current.status, at: event.at });
    }
  });
  try {
    // Maintenance runs at a completed event boundary, as a host would between advances.
    const mid = sim.world.time + Math.floor((target - sim.world.time) / 2);
    sim.advance(mid - sim.world.time, { interruptible: false });
    const middleEvidence = middle ? await middle() : undefined;
    sim.advance(target - sim.world.time, { interruptible: false });
    const final = capture(sim, actorId, journey.id);
    assert.equal(final.fees.length, journey.route.feeCents > 0 ? 1 : 0, 'One fee if the original route charges for travel');
    assert.equal(final.fees[0]?.amountCents ?? 0, journey.route.feeCents);
    assert.equal(outcomes.length, 1, 'Original journey has exactly one disposition');
    assert.equal(outcomes[0]?.state, 'arrived');
    const actionStates = [...actions.values()];
    const completed = actionStates.filter(row => row.intent.state === 'completed');
    const travel = completed.find(row => row.intent.id === active.id), parent = completed.find(row => row.intent.id === active.parentIntentId);
    assert(travel && parent && parent.at >= travel.at, 'The same travel and parent intentions complete in order');
    return { result: { final, outcomes, actionStates }, middleEvidence };
  } finally { stop(); }
}

/** Real Node adapter; armed writes leave a partial temporary file and fail with an ENOSPC errno error. */
class SpaceFaultStorage implements ComputationalCacheStorage {
  armed = false; failedWrites = 0;
  constructor(readonly inner: NodeComputationalCacheStorage) {}
  read(key: string, maxBytes: number, signal?: AbortSignal) { return this.inner.read(key, maxBytes, signal); }
  remove(key: string, signal?: AbortSignal) { return this.inner.remove(key, signal); }
  list(prefix: string, signal?: AbortSignal): AsyncIterable<ComputationalCacheFile> { return this.inner.list(prefix, signal); }
  async write(key: string, bytes: Uint8Array, signal?: AbortSignal) {
    if (!this.armed) return this.inner.write(key, bytes, signal);
    this.failedWrites++;
    const path = join(this.inner.directory, key);
    await mkdir(join(path, '..'), { recursive: true });
    const partial = await open(`${path}.00000000-0000-4000-8000-${String(this.failedWrites).padStart(12, '0')}.tmp`, 'w');
    await partial.writeFile(bytes.subarray(0, Math.floor(bytes.byteLength / 3)));
    await partial.close();
    throw Object.assign(new Error(`ENOSPC: no space left on device, write '${key}'`), { code: 'ENOSPC', errno: -28, syscall: 'write' });
  }
}

async function listing(directory: string) {
  const files: { path: string; bytes: number }[] = [];
  async function walk(path: string) {
    let entries;
    try { entries = await readdir(path, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else files.push({ path: relative(directory, child).replaceAll('\\', '/'), bytes: (await stat(child)).size });
    }
  }
  await walk(directory);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files: files.length, bytes: files.reduce((n, file) => n + file.bytes, 0), paths: files.map(file => file.path) };
}

function newCaches(root: string, options: { budget?: Partial<ComputationalCacheBudget>; rulesVersion?: string; storage?: ComputationalCacheStorage; maxEntries?: number } = {}) {
  const node = new NodeComputationalCacheStorage(root);
  const backend = new ComputationalCacheSystem(options.storage ?? node, { ...identity, ...(options.rulesVersion ? { rulesVersion: options.rulesVersion } : {}) },
    options.budget ?? {}, nodeCacheSha256);
  return { node, backend, store: new ActionCacheStore(backend), plans: new ActionPlanCache({ turnCache: backend, ...(options.maxEntries ? { maxEntries: options.maxEntries } : {}) }) };
}

type Manifest = { boundary: TravelBoundary; boundaryId: string; at: number; restored: ReturnType<typeof capture>; target: number;
  result: Awaited<ReturnType<typeof continueJourney>>['result']; persisted: unknown; cacheFiles: Awaited<ReturnType<typeof listing>>; requirePaid: boolean; population: number };

async function prepare(directory: string, population: number, requirePaid: boolean) {
  const checkpoint = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoint')), nodeSha256, { cacheBytes: 0 });
  const cacheRoot = join(directory, 'cache-pristine');
  const caches = newCaches(cacheRoot);
  const sim = Simulation.create({ workload: 'phase13', population, seed, actionSequence: reference, actionPlanCache: caches.plans });
  try {
    const boundary = findBoundary(sim, 2_880, requirePaid);
    const restored = capture(sim, boundary.actorId, boundary.journey.id);
    await sim.checkpoint(checkpoint, 'active-travel', { expectedCommit: null });
    const boundaryId = restored.sha256;
    const persisted = { transfer: await caches.store.persist(sim, boundaryId), metrics: caches.store.metrics(sim) };
    assert(persisted.transfer.durable && persisted.transfer.plans > 0 && persisted.transfer.sequences > 0, 'Persist resident action memos durably');
    const cacheFiles = await listing(cacheRoot);
    const at = sim.world.time, target = Math.max(at + 240, boundary.journey.eta + 120);
    const { result } = await continueJourney(sim, boundary, target);
    const manifest: Manifest = { boundary, boundaryId, at, restored, target, result, persisted, cacheFiles, requirePaid, population };
    await writeFile(join(directory, 'cache-faults.json'), JSON.stringify(manifest));
    return { action: 'prepare', ...manifest };
  } finally { sim.dispose(); }
}

async function corruptSegments(root: string) {
  const segments = (await listing(root)).paths.filter(path => path.endsWith('.json'));
  let truncated = 0, flipped = 0;
  for (const [index, path] of segments.entries()) {
    const file = join(root, path), bytes = await readFile(file);
    if (index % 2 === 0) { await writeFile(file, bytes.subarray(0, Math.floor(bytes.byteLength / 2))); truncated++; }
    else { const copy = Buffer.from(bytes); const at = copy.lastIndexOf('"digest":"') + 12; copy[at] = copy[at] === 0x30 ? 0x31 : 0x30; await writeFile(file, copy); flipped++; }
  }
  // An abandoned write from an earlier crash, older than the reclaim age.
  const stray = join(root, segments[0]!.replace(/\.json$/, '.json.11111111-2222-4333-8444-555555555555.tmp'));
  await writeFile(stray, '{"payload":');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(stray, old, old);
  return { segments: segments.length, truncated, flipped, stray: relative(root, stray).replaceAll('\\', '/') };
}

/** Same identity and a valid digest, but an envelope version this runtime does not read. */
async function futureFormatSegments(root: string) {
  const segments = (await listing(root)).paths.filter(path => path.endsWith('.json'));
  for (const path of segments) {
    const file = join(root, path), envelope = JSON.parse(await readFile(file, 'utf8')) as { payload: { version: number } };
    envelope.payload.version = 2;
    const payloadDigest = await nodeCacheSha256(new TextEncoder().encode(cacheJson(envelope.payload, 1 << 20)));
    await writeFile(file, JSON.stringify({ payload: envelope.payload, digest: payloadDigest }));
  }
  return { segments: segments.length };
}

async function replay(directory: string, variant: Variant) {
  const expected = JSON.parse(await readFile(join(directory, 'cache-faults.json'), 'utf8')) as Manifest;
  const checkpoint = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoint')), nodeSha256, { cacheBytes: 0 });
  const root = join(directory, `cache-${variant}`);
  await rm(root, { recursive: true, force: true });
  await cp(join(directory, 'cache-pristine'), root, { recursive: true });
  const cacheDirectory = join(root, 'blackwater-computational-cache-v1');
  let fault: unknown = null;
  if (variant === 'deleted') { await rm(root, { recursive: true, force: true }); fault = { deleted: true, exists: (await listing(root)).files }; }
  if (variant === 'corrupted') fault = await corruptSegments(cacheDirectory);
  if (variant === 'incompatible') fault = { futureFormat: await futureFormatSegments(cacheDirectory), rulesVersionProbe: 'action-cache-v2' };
  const policy: ActionSequenceOptions = variant === 'disabled' ? { ...reference, cacheMode: 'disabled' }
    : variant === 'depth5' ? { ...reference, computationalDepth: 5 } : reference;

  const node = new NodeComputationalCacheStorage(root);
  const faulty = variant === 'enospc' ? new SpaceFaultStorage(node) : undefined;
  const caches = newCaches(root, { storage: faulty,
    ...(variant === 'maintenance' ? { maxEntries: 4 } : {}) });
  let probe: unknown;
  if (variant === 'incompatible') {
    // A rules revision addresses another identity directory: nothing is found, nothing is removed.
    const other = newCaches(root, { rulesVersion: 'action-cache-v2' });
    const otherSim = await Simulation.fromCheckpoint(checkpoint, 'active-travel', { actionSequence: policy, actionPlanCache: other.plans });
    assert(otherSim);
    try { probe = { transfer: await other.store.hydrate(otherSim, expected.boundaryId), storage: other.backend.getCacheStats() }; }
    finally { otherSim.dispose(); }
  }
  const sim = await Simulation.fromCheckpoint(checkpoint, 'active-travel', { actionSequence: policy, actionPlanCache: caches.plans });
  assert(sim?.actionSequence);
  try {
    const { boundary } = expected;
    assert.equal(sim.actionSequence.metrics().residentPlans, 0, 'Derived plans are absent at checkpoint hydration');
    const recovered = variant === 'corrupted' ? await node.recoverIncompleteWrites(60 * 60 * 1000) : 0;
    const hydrated = variant === 'disabled' ? null : await caches.store.hydrate(sim, expected.boundaryId);
    const restored = capture(sim, boundary.actorId, boundary.journey.id);
    assert.deepEqual(restored, expected.restored, 'Hydration preserves exact state, RNG and scheduler');
    const afterHydration = { sequence: sim.actionSequence.metrics(), plans: sim.actionPlans!.metrics(), storage: caches.backend.getCacheStats() };

    const middle = async () => {
      if (variant === 'enospc') {
        faulty!.armed = true;
        const failed = await caches.store.persist(sim, `mid-${sim.world.time}`);
        const flushed = await sim.actionPlans!.flush();
        faulty!.armed = false;
        const temporaries = (await listing(cacheDirectory)).paths.filter(path => path.endsWith('.tmp'));
        const reclaimed = await node.recoverIncompleteWrites(0);
        const recovered = await caches.store.persist(sim, `mid-${sim.world.time}`);
        return { failed, flushedAfterFailure: flushed, failedWrites: faulty!.failedWrites, temporaries, reclaimed, recovered,
          storage: caches.backend.getCacheStats() };
      }
      if (variant === 'maintenance') {
        const resident = sim.actionSequence!.residentActors().length;
        const actor = await caches.store.invalidateActor(sim, boundary.actorId);
        // The input used by the most resident memos (a shared route target or offer when present).
        const planner = sim.actionSequence!, users = new Map<string, number>();
        for (const id of planner.residentActors()) {
          for (const used of new Set(planner.inspect(id)!.steps.flatMap(step => step.dependencies))) users.set(used, (users.get(used) ?? 0) + 1);
        }
        const shared = [...users].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
        const residentBeforeDependency = planner.residentActors().length;
        const offers = shared ? await caches.store.invalidateDependency(sim, dependency => dependency === shared)
          : { actors: [], validation: undefined };
        const dependency = { changed: shared ?? null, residentBefore: residentBeforeDependency, retired: offers.actors.length,
          residentAfter: planner.residentActors().length, validation: offers.validation };
        const persistedMid = await caches.store.persist(sim, `mid-${sim.world.time}`);
        const rotated = await caches.store.rotate({ beforeLogicalAt: sim.world.time });
        const filesAfterRotation = await listing(cacheDirectory);
        // Hard disk limit: the BCCS removes the oldest segments beyond the new budget.
        const evictedBefore = caches.backend.getCacheStats().evictedSegments;
        await caches.backend.configureCacheBudget({ turnDiskBytes: Math.max(1, Math.floor(filesAfterRotation.bytes / 2)) });
        const filesAfterBudget = await listing(cacheDirectory);
        const cleared = await caches.store.clear(sim);
        return { residentBeforeInvalidation: resident, actor, dependency,
          persistedMid, rotated, filesAfterRotation, diskBudget: { evictedSegments: caches.backend.getCacheStats().evictedSegments - evictedBefore,
            bytesBefore: filesAfterRotation.bytes, bytesAfter: filesAfterBudget.bytes, limit: caches.backend.getCacheBudget().turnDiskBytes },
          cleared, filesAfterClear: (await listing(cacheDirectory)).files,
          residentAfterClear: sim.actionSequence!.residentActors().length, storage: caches.backend.getCacheStats() };
      }
      return undefined;
    };
    const { result, middleEvidence } = await continueJourney(sim, boundary, expected.target, middle);
    assert.deepEqual(result, expected.result, 'Fresh process continuation preserves exact state, RNG, scheduler and effects');
    const evidence = { variant, processId: process.pid, policy, fault, probe, recoveredTemporaries: recovered, hydrated, afterHydration, middleEvidence,
      cache: { sequence: sim.actionSequence.metrics(), plans: sim.actionPlans!.metrics(), storage: caches.backend.getCacheStats(), files: await listing(cacheDirectory) } };
    checkVariant(variant, evidence);
    return { action: 'replay', status: 'PASSED', restored: { sha256: restored.sha256, rngSha256: restored.rngSha256, schedulerSha256: restored.schedulerSha256 },
      final: { at: result.final.at, sha256: result.final.sha256, rngSha256: result.final.rngSha256, schedulerSha256: result.final.schedulerSha256,
        fees: result.final.fees.length, arrivals: result.outcomes.length }, ...evidence };
  } finally { sim.dispose(); }
}

/** Each fault must have reached the path it names, otherwise the equality proves nothing. */
function checkVariant(variant: Variant, evidence: { hydrated: unknown; afterHydration: { sequence: { imports: number; approachReuses?: number }; plans: { hydratedEntries: number }; storage: { corruptSegments: number; diskHits: number } };
  middleEvidence: unknown; cache: { sequence: { approachReuses: number; decisionsReusing: number; stepsReused: number }; storage: { storageErrors: number; evictedSegments: number } }; probe: unknown; recoveredTemporaries: number }) {
  const hydrated = evidence.hydrated as { plans: number; sequences: number } | null;
  if (variant === 'warm') {
    assert(hydrated && hydrated.plans > 0 && hydrated.sequences > 0, 'Warm restore hydrates plans and sequences');
    assert(evidence.cache.sequence.stepsReused > 0, 'A hydrated memo is reused by a later decision');
  }
  if (variant === 'deleted' || variant === 'depth5') assert(hydrated && hydrated.sequences === 0, 'No sequence memo is available');
  if (variant === 'deleted') assert(hydrated!.plans === 0, 'No plan is available');
  if (variant === 'corrupted') {
    assert(evidence.afterHydration.storage.corruptSegments > 0 && hydrated!.sequences === 0 && hydrated!.plans === 0, 'Corrupt segments are rejected');
    assert.equal(evidence.recoveredTemporaries, 1, 'The abandoned temporary write is reclaimed');
  }
  if (variant === 'incompatible') {
    const probe = evidence.probe as { transfer: { plans: number; sequences: number }; storage: { diskHits: number } };
    assert(probe.transfer.plans === 0 && probe.transfer.sequences === 0 && probe.storage.diskHits === 0, 'Another rules identity finds nothing');
    assert(evidence.afterHydration.storage.corruptSegments > 0 && hydrated!.sequences === 0, 'A future envelope version is refused');
  }
  if (variant === 'enospc') {
    const mid = evidence.middleEvidence as { failed: { durable: boolean }; flushedAfterFailure: boolean; failedWrites: number; temporaries: string[]; reclaimed: number; recovered: { durable: boolean } };
    assert(!mid.failed.durable && mid.failedWrites > 0 && mid.temporaries.length > 0 && mid.reclaimed === mid.temporaries.length && mid.recovered.durable,
      'ENOSPC is reported as non-durable, leaves only reclaimable temporaries and recovers after space returns');
    assert(evidence.cache.storage.storageErrors > 0);
  }
  if (variant === 'maintenance') {
    const mid = evidence.middleEvidence as { residentBeforeInvalidation: number; actor: { removedEntries: number }; rotated: { removedEntries: number };
      diskBudget: { evictedSegments: number; bytesAfter: number; limit: number }; cleared: boolean; filesAfterClear: number; residentAfterClear: number };
    assert(mid.residentBeforeInvalidation > 0 && mid.actor.removedEntries > 0 && mid.rotated.removedEntries > 0, 'Selective invalidation and logical rotation reach stored memos');
    const dependency = (mid as unknown as { dependency: { retired: number; residentAfter: number; residentBefore: number } }).dependency;
    assert(dependency.retired > 0 && dependency.residentAfter > 0 && dependency.residentAfter === dependency.residentBefore - dependency.retired,
      `A changed input retires only the memos that depend on it: ${JSON.stringify(dependency)}`);
    assert(mid.diskBudget.evictedSegments > 0 && mid.diskBudget.bytesAfter <= mid.diskBudget.limit, 'The disk byte budget evicts down to its limit');
    assert(mid.cleared && mid.filesAfterClear === 0 && mid.residentAfterClear === 0, 'Clear removes resident and stored memos');
    assert((evidence.cache as unknown as { plans: { evictions: number } }).plans.evictions > 0, 'The RAM entry cap evicts plan memos');
  }
  if (variant === 'disabled') assert.equal(hydrated, null);
}

const args = argumentsMap(), action = args.get('action');
const directory = args.get('directory');
assert(directory && (action === 'prepare' || action === 'replay'), 'Use --action prepare|replay --directory PATH [--variant NAME] [--population 30] [--require-paid true]');
let output: unknown;
if (action === 'prepare') {
  const population = Number(args.get('population') ?? 30), paid = args.get('require-paid') ?? 'true';
  assert(Number.isSafeInteger(population) && population > 0 && (paid === 'true' || paid === 'false'));
  output = { status: 'PASSED', processId: process.pid, seed, policy: reference, ...await prepare(resolve(directory), population, paid === 'true') };
} else {
  const variant = args.get('variant') as Variant;
  assert(VARIANTS.includes(variant), `--variant must be one of ${VARIANTS.join(', ')}`);
  output = { seed, ...await replay(resolve(directory), variant) };
}
console.log(JSON.stringify(output, null, 2));
