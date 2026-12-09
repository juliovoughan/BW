import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, ComputationalCacheSystem, JournalStore, serializeSave, type ActionIntent, type ActionRequest,
  type PersonJourney } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { NodeComputationalCacheStorage } from '../storage/cache-node';

const seed = 'phase06-endurance-v1';
const policy: ActionSequenceOptions = { behavioralDepth: 3, computationalDepth: 3, cacheMode: 'enabled' };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
type Planner = NonNullable<Simulation['actionSequence']>;
type Plan = NonNullable<ReturnType<Planner['inspect']>>;
type Step = Plan['steps'][number];
type RuntimeAction = Pick<ActionIntent, 'id' | 'actorId' | 'type' | 'source' | 'targetId' | 'purpose' | 'parentIntentId' |
  'state' | 'createdAt' | 'startedAt' | 'finishedAt'>;
type ActionRow = { at: number; intent: RuntimeAction };
type RecordedSubmission = { submitted: ActionRequest; id: string; outcome: 'created' | 'deduplicated' };
type Decision = Plan & { submissions?: RecordedSubmission[] };
type Approach = { at: number; parentId: string; reuse?: { stepId: string; preparedAt: number }; request: ActionRequest };
type ActorTrace = { decisions: Decision[]; actions: ActionRow[]; approaches: Approach[] };

function actionRow(intent: ActionIntent): RuntimeAction {
  const { id, actorId, type, source, targetId, purpose, parentIntentId, state, createdAt, startedAt, finishedAt } = intent;
  return { id, actorId, type, source, state, createdAt,
    ...(targetId === undefined ? {} : { targetId }), ...(purpose === undefined ? {} : { purpose }),
    ...(parentIntentId === undefined ? {} : { parentIntentId }), ...(startedAt === undefined ? {} : { startedAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }) };
}

type RequestIdentity = Pick<ActionRequest, 'type' | 'source' | 'targetId' | 'purpose'>;
function sameRequest(step: RequestIdentity, intent: RequestIdentity): boolean {
  return step.type === intent.type && step.source === intent.source
    && step.targetId === intent.targetId && step.purpose === intent.purpose;
}

function traceSequence(sim: Simulation, minutes: number) {
  assert(sim.actionSequence && sim.actions);
  const { actionSequence: planner, actions } = sim;
  const traces = new Map<string, ActorTrace>(), seen = new Set<string>();
  const submissions = new WeakMap<readonly ActionRequest[], Decision>();
  function trace(actorId: string): ActorTrace {
    let row = traces.get(actorId);
    if (!row) {
      row = { decisions: [], actions: [], approaches: [] };
      traces.set(actorId, row);
    }
    return row;
  }
  const prepare = planner.prepare.bind(planner), approach = planner.approach.bind(planner);
  const requestMany = actions.requestMany.bind(actions);
  planner.prepare = (...args) => {
    const emitted = prepare(...args), record = planner.inspect(args[1].id);
    if (record) {
      trace(args[1].id).decisions.push(record);
      submissions.set(emitted, record);
    }
    return emitted;
  };
  actions.requestMany = (actorId, requests) => {
    const outcomes = requestMany(actorId, requests), decision = submissions.get(requests);
    if (decision) decision.submissions = outcomes.flatMap(({ outcome, intentId }, index) => intentId
      && (outcome === 'created' || outcome === 'deduplicated')
      ? [{ submitted: structuredClone(requests[index]!), id: intentId, outcome }] : []);
    return outcomes;
  };
  planner.approach = (...args) => {
    const before = planner.metrics().approachReuses;
    const request = approach(...args);
    const plan = planner.metrics().approachReuses > before ? planner.inspect(args[0].id) : undefined;
    const used = plan?.steps.find(step => step.id === plan.lastApproachReuse?.stepId);
    trace(args[0].id).approaches.push({ at: sim.world.time, parentId: args[1].id, request: structuredClone(request),
      ...(used ? { reuse: { stepId: used.id, preparedAt: used.preparedAt } } : {}) });
    return request;
  };
  const stop = sim.bus.on('world.changed', event => {
    if (!event.commands.includes('action.queue')) return;
    for (const actorId of event.actorIds ?? []) {
      for (const intent of sim.world.citizens[actorId]?.actionQueue?.intents ?? []) {
        const key = `${intent.id}:${intent.state}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const recorded = trace(actorId);
        recorded.actions.push({ at: event.at, intent: actionRow(intent) });
      }
    }
  });
  const from = sim.world.time;
  try { sim.advance(minutes, { interruptible: false }); } finally {
    stop();
    planner.prepare = prepare;
    planner.approach = approach;
    actions.requestMany = requestMany;
  }
  assert.deepEqual(sim.bus.errors, []);
  const candidates = [];
  for (const [actorId, actor] of traces) {
    for (const decision of actor.decisions) {
      if (new Set(decision.steps.map(step => step.kind)).size < 3) continue;
      const steps = decision.steps.flatMap(step => {
        const admission = step.kind !== 'travel' ? decision.submissions?.find(row => row.outcome === 'created'
          && sameRequest(step.request, row.submitted)) : undefined;
        const approach = step.kind === 'travel' ? actor.approaches.find(row => row.reuse?.stepId === step.id
          && row.at >= decision.lastDecisionAt && decision.submissions?.some(parent => parent.outcome === 'created'
            && parent.id === row.parentId)) : undefined;
        const planned = approach && actor.actions.find(row => row.at === approach.at && row.intent.state === 'planned'
          && row.intent.parentIntentId === approach.parentId && sameRequest(approach.request, row.intent));
        const id = admission?.id ?? planned?.intent.id;
        if (!id) return [];
        const evidence = actor.actions.filter(row => row.intent.id === id);
        if (!evidence.some(row => row.intent.state === 'active') || !evidence.some(row => row.intent.state === 'completed')) return [];
        return [{ step, evidence, approach: approach ?? null }];
      });
      const verifiedTypes = new Set(steps.map(row => row.step.kind));
      const stepIds = new Set(steps.map(row => row.step.id));
      const laterDecisions = actor.decisions.filter(later => later.lastDecisionAt > decision.lastDecisionAt
        && later.steps.some(step => stepIds.has(step.id) && later.reusedStepIds.includes(step.id)
          && step.preparedAt <= decision.lastDecisionAt));
      candidates.push({ actorId, decision, laterDecisions: laterDecisions.slice(0, 3), steps, verifiedTypes: [...verifiedTypes] });
    }
  }
  candidates.sort((a, b) => b.verifiedTypes.length - a.verifiedTypes.length
    || b.laterDecisions.length - a.laterDecisions.length || b.steps.length - a.steps.length);
  const metrics = planner.metrics();
  return { from, to: sim.world.time, metrics, reuse: { numerator: metrics.decisionsReusing, denominator: metrics.decisions,
    nonWorkNumerator: metrics.nonWorkReusingDecisions, ratio: metrics.decisionsReusing / metrics.decisions,
    nonWorkRatio: metrics.nonWorkReusingDecisions / metrics.decisions }, autonomousChains: candidates.slice(0, 3),
    actorsWithDecisions: [...traces.values()].filter(row => row.decisions.length).length,
    actorsWithChangedDependencies: [...traces.values()].filter(row => row.decisions.some(record => record.changedStepIds.length)).length };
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

type TravelBoundary = { actorId: string; active: ActionIntent; journey: PersonJourney; planned: ActionIntent[]; derived: Step[] };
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
          if (!journey || journey.status !== 'in-transit' || journey.eta <= sim.world.time
            || requirePaid && (journey.route.feeCents <= 0 || journey.progressMeters <= 0)) continue;
          const intents = sim.world.citizens[actorId]?.actionQueue?.intents ?? [];
          const active = intents.find(intent => intent.type === 'travel' && intent.state === 'active');
          const planned = intents.filter(intent => intent.state === 'planned');
          const derived = sim.actionSequence?.inspect(actorId)?.steps ?? [];
          if (active && planned.some(intent => intent.id === active.parentIntentId && intent.type === 'work')
            && derived.some(step => step.kind === 'work')) {
            found = structuredClone({ actorId, active, journey, planned, derived });
            return 'in-progress travel with a future action';
          }
        }
        actors.clear();
        return undefined;
      },
    });
    assert.equal(result.reason, 'in-progress travel with a future action',
      'No qualifying autonomous checkpoint boundary in the search window');
    assert(found);
    assert.equal(sim.bus.isDispatching, false);
    return found;
  } finally { stop(); }
}

function continueJourney(sim: Simulation, boundary: TravelBoundary, target: number) {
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
  try { sim.advance(target - sim.world.time, { interruptible: false }); } finally { stop(); }
  const final = capture(sim, actorId, journey.id);
  assert.equal(final.fees.length, journey.route.feeCents > 0 ? 1 : 0, 'One fee if the original route charges for travel');
  assert.equal(final.fees[0]?.amountCents ?? 0, journey.route.feeCents);
  assert.equal(outcomes.length, 1, 'Original journey has exactly one disposition');
  assert.equal(outcomes[0]?.state, 'arrived');
  const actionStates = [...actions.values()];
  const completed = actionStates.filter(row => row.intent.state === 'completed');
  const travel = completed.find(row => row.intent.id === active.id), work = completed.find(row => row.intent.id === active.parentIntentId);
  assert(travel && work && work.at >= travel.at, 'The same travel and parent work intentions complete in order');
  return { final, outcomes, actionStates };
}

type CheckpointEvidence = { boundary: TravelBoundary; at: number; restored: ReturnType<typeof capture>;
  target: number; result: ReturnType<typeof continueJourney>; requirePaid: boolean };

async function runCheckpoint(directory: string, action: string, population: number, requirePaid: boolean) {
  const checkpoint = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoint')), nodeSha256, { cacheBytes: 0 });
  const manifest = join(directory, 'sequence-continuity.json');
  if (action === 'prepare') {
    const sim = Simulation.create({ workload: 'phase13', population, seed, actionSequence: policy });
    try {
      const boundary = findBoundary(sim, 2_880, requirePaid);
      const restored = capture(sim, boundary.actorId, boundary.journey.id);
      assert.equal(restored.fees.length, boundary.journey.route.feeCents > 0 ? 1 : 0, 'Any travel fee is committed before the checkpoint');
      const at = sim.world.time;
      await sim.checkpoint(checkpoint, 'active-travel', { expectedCommit: null });
      const target = Math.max(at + 120, boundary.journey.eta + 100);
      const evidence: CheckpointEvidence = { boundary, at, restored, target, result: continueJourney(sim, boundary, target), requirePaid };
      await writeFile(manifest, JSON.stringify(evidence));
      return evidence;
    } finally { sim.dispose(); }
  }
  assert.equal(action, 'replay');
  const expected = JSON.parse(await readFile(manifest, 'utf8')) as CheckpointEvidence;
  assert.equal(expected.requirePaid, requirePaid);
  const sim = await Simulation.fromCheckpoint(checkpoint, 'active-travel', { actionSequence: policy });
  assert(sim?.actionSequence);
  try {
    const { boundary } = expected, restored = capture(sim, boundary.actorId, boundary.journey.id);
    assert.equal(sim.actionSequence.metrics().residentPlans, 0, 'Derived plans are absent at hydration');
    assert.deepEqual(restored, expected.restored, 'Checkpoint hydration preserves exact state, RNG and scheduler');
    const result = continueJourney(sim, boundary, expected.target);
    assert.deepEqual(result, expected.result, 'Fresh process continuation preserves exact state, RNG, scheduler and effects');
    return { ...expected, result };
  } finally { sim.dispose(); }
}

async function runJournal(directory: string, action: string, population: number) {
  const checkpoint = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'journal')), nodeSha256, { cacheBytes: 0 });
  const journal = new JournalStore(checkpoint, nodeSha256, { checkpointEvery: 64 });
  const transactionId = 'paid-journey-in-progress', slot = 'paid-travel';
  const manifest = join(directory, 'journal-continuity.json');
  const backend = new ComputationalCacheSystem(new NodeComputationalCacheStorage(directory), {
    worldId: 'phase144-journal', branchId: 'paid-travel', schemaVersion: 1, rulesVersion: 'phase144', configurationHash: `phase13-${population}`,
  });
  const options = { actionSequence: policy, actionPlanCache: new ActionPlanCache({ turnCache: backend }) };
  if (action === 'journal-prepare') {
    const sim = Simulation.create({ ...options, workload: 'phase13', population, seed });
    try {
      await sim.initializeJournal(journal, slot);
      const boundary = findBoundary(sim, 2_880, true);
      const restored = capture(sim, boundary.actorId, boundary.journey.id);
      assert.equal(restored.fees.length, 1);
      const committed = await sim.commitJournal(journal, slot, transactionId);
      const head = await journal.inspect(slot);
      assert.equal(committed.checkpointed, false);
      assert(committed.recordId && head?.replayRecords === 1);
      assert.equal(await checkpoint.storage.active(slot), undefined, 'The fixture must have no manual recovery slot');
      const cache = await new ActionCacheStore(backend).persist(sim, restored.sha256);
      assert(cache.durable && cache.sequences > 0);
      assert(backend.getCacheStats().diskBytes.turn > 0);
      const target = Math.max(sim.world.time + 120, boundary.journey.eta + 100);
      const evidence = { boundary, restored, committed, cache, head, target, result: continueJourney(sim, boundary, target) };
      await writeFile(manifest, JSON.stringify(evidence), { flag: 'wx' });
      return evidence;
    } finally { sim.dispose(); await backend.close(); }
  }
  assert.equal(action, 'journal-replay');
  try {
    const expected = JSON.parse(await readFile(manifest, 'utf8')) as CheckpointEvidence & {
      committed: Awaited<ReturnType<JournalStore['append']>>; head: Awaited<ReturnType<JournalStore['inspect']>>;
    };
    await backend.validateCache();
    const before = backend.getCacheStats().diskBytes.turn;
    assert(before > 0, 'Reopened process must see the stored cache before clearing');
    await backend.clearAllComputationalCaches();
    assert.equal(backend.getCacheStats().diskBytes.turn, 0);
    assert.equal(await checkpoint.storage.active(slot), undefined);
    assert.deepEqual(await journal.inspect(slot), expected.head);
    const sim = await Simulation.fromJournal(journal, slot, options);
    assert(sim?.actionSequence);
    try {
      const { boundary } = expected, restored = capture(sim, boundary.actorId, boundary.journey.id);
      assert.equal(sim.actionSequence.metrics().residentPlans, 0);
      assert.deepEqual(restored, expected.restored);
      const duplicate = await sim.commitJournal(journal, slot, transactionId);
      assert(duplicate.duplicate);
      assert.equal(duplicate.headId, expected.committed.headId);
      assert.deepEqual(await journal.inspect(slot), expected.head);
      assert.deepEqual(capture(sim, boundary.actorId, boundary.journey.id), restored);
      const result = continueJourney(sim, boundary, expected.target);
      assert.deepEqual(result, expected.result);
      return { ...expected, cacheBytesBeforeClear: before, duplicate, result };
    } finally { sim.dispose(); }
  } finally { await backend.close(); }
}

const args = argumentsMap(), action = args.get('action') ?? 'trace';
const population = Number(args.get('population') ?? (action === 'trace' ? 30 : 300));
assert(Number.isSafeInteger(population) && population > 0);
if (action === 'trace') {
  const minutes = Number(args.get('minutes') ?? 2_880);
  assert(Number.isSafeInteger(minutes) && minutes > 0);
  const sim = Simulation.create({ workload: 'phase13', population, seed, actionSequence: policy });
  try {
    const report = traceSequence(sim, minutes);
    const best = report.autonomousChains[0];
    assert(best && best.verifiedTypes.length >= 3, 'Three action kinds from one prepared decision need runtime evidence');
    assert(best.laterDecisions.length, 'At least one executed step must survive to a subsequent decision for the same actor');
    assert(report.reuse.nonWorkNumerator > 0, 'Measure reuse of eligible non-work steps');
    console.log(JSON.stringify({ status: 'PASSED', action, processId: process.pid, seed, population, policy, ...report }, null, 2));
  } finally { sim.dispose(); }
} else {
  const output = args.get('directory');
  assert(output, 'Use --action prepare|replay|journal-prepare|journal-replay --directory PATH [--population 300] [--require-paid false]');
  const paid = args.get('require-paid') ?? 'true';
  assert(paid === 'true' || paid === 'false');
  const evidence = action === 'journal-prepare' || action === 'journal-replay'
    ? await runJournal(resolve(output), action, population)
    : await runCheckpoint(resolve(output), action, population, paid === 'true');
  console.log(JSON.stringify({ status: 'PASSED', action, processId: process.pid, seed, population, policy, ...evidence }, null, 2));
}
