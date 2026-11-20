import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, assertWorldIntegrity, type CommandProposal, type PersonJourney, type Position, type TaskHandler } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { assertConserved, sourceProvenance } from '../benchmark/phase05-common';
import { attachPhase11Observer } from './phase11-observer';
import { mutableReportOutput } from '../report/mutable-output';

interface Boundary { time: number; revision: number; slot: string; commitId: string; portableSha256: string; portableBytes: number }
interface TripRecord {
  id: string; actorId: string; source: string; purpose: string; destinationId: string | null; origin: Position; destination: Position;
  startedAt: number; etaAtAdmission: number; plannedMeters: number; plannedMinutes: number; carryIn: boolean; consolidated: boolean;
  firstCallbackAt: number | null; firstPositiveMovementAt: number | null; positiveMoveEvents: number; zeroMoveEvents: number;
  materializedMeters: number; progressCommands: number; delayCommands: number; admittedResumeAt: number; lastResumeAt: number;
  terminal: string | null; terminalAt: number | null;
}
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) { const key = process.argv[i], value = process.argv[i + 1]; if (!key?.startsWith('--') || !value) throw Error('Expected --option value'); args.set(key.slice(2), value); }
const directory = resolve(args.get('directory') ?? '/workspace/blackwater11-runs/guarded-phase11-100');
const prefixDay = Number(args.get('prefix-day') ?? 2), days = Number(args.get('days') ?? 1), outputArg = args.get('output');
assert(Number.isSafeInteger(prefixDay) && prefixDay >= 1 && Number.isSafeInteger(days) && days >= 1 && days <= 3);
const started = new Date().toISOString(), source = await sourceProvenance(), ownSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
assert.equal(manifest.config.population, 100, 'This controlled sample owns the whole real100-person world');
assert.equal(source.runtimeSha256, manifest.source.runtimeSha256, 'Use the same operational runtime as the selected guarded sample');
assert(manifest.completedDays >= prefixDay + days);
async function boundaryAt(day: number): Promise<Boundary> {
  const found: Boundary[] = [];
  for (const attempt of await readdir(join(directory, 'attempts'))) {
    try { const row = JSON.parse(await readFile(join(directory, 'attempts', attempt, `block-${String(day).padStart(7, '0')}.json`), 'utf8')); if (row.boundary.time === manifest.startTime + day * 1440) found.push(row.boundary); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  assert(found.length > 0); assert.equal(new Set(found.map(x => x.portableSha256)).size, 1); return found[0]!;
}
const origin = await boundaryAt(prefixDay), expected = await boundaryAt(prefixDay + days);
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256, { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(origin.slot), origin.commitId);
const sim = await Simulation.fromCheckpoint(store, origin.slot); assert(sim);
const hash = async () => { const h = createHash('sha256'); const bytes = await sim.exportSave({ write(chunk) { h.update(chunk); } }); return { sha256: h.digest('hex'), bytes: bytes.bytes }; };
const initialHash = await hash(); assert.equal(initialHash.sha256, origin.portableSha256); assert.equal(initialHash.bytes, origin.portableBytes);
assertWorldIntegrity(sim.world); assertConserved(sim.world, manifest.initialTotals);
const initialStats = { ...sim.world.mobility!.stats }, records = new Map<string, TripRecord>();
const timelines = new Map<string, Record<string, unknown>[]>(), movesByActor = new Map<string, number>();
const trace = (actorId: string, type: string, fields: Record<string, unknown> = {}) => { const rows = timelines.get(actorId) ?? []; rows.push({ at: sim.world.time, type, ...fields }); timelines.set(actorId, rows); };
const saveTrip = (j: PersonJourney, carryIn: boolean, sourceName: string) => {
  const record: TripRecord = { id: j.id, actorId: j.actorId, source: sourceName, purpose: j.purpose, destinationId: j.destinationId ?? null,
    origin: { ...j.origin }, destination: { ...j.destination }, startedAt: j.startedAt, etaAtAdmission: j.eta,
    plannedMeters: j.route.distanceMeters, plannedMinutes: j.route.durationMinutes, carryIn, consolidated: !!j.foodStop,
    firstCallbackAt: null, firstPositiveMovementAt: null, positiveMoveEvents: 0, zeroMoveEvents: 0, materializedMeters: 0,
    progressCommands: 0, delayCommands: 0, admittedResumeAt: j.resumeAt, lastResumeAt: j.resumeAt, terminal: null, terminalAt: null };
  records.set(j.id, record); trace(j.actorId, carryIn ? 'carry-in-active-journey' : 'accepted-journey-start', { ...record });
};
for (const j of Object.values(sim.world.mobility!.journeys)) if (j.status === 'in-transit') saveTrip(j, true, 'pre-observation');
const accepted = { starts: 0, arrivals: 0, cancellations: 0, progress: 0, delays: 0 }, attempts = { travelCommands: 0, rejectedTravelCommands: 0, rejectedReasons: {} as Record<string, number> };
const scheduler = { callbacks: 0, lateCallbacks: 0, maximumLatenessMinutes: 0, outcomes: {} as Record<string, number> };
let activeTask: { kind: string; id: string; actorId: string; dueAt: number } | undefined;
let otherMoveEvents = 0, otherPositiveMoveEvents = 0;
const offMove = sim.bus.on('entity.moved', event => {
  const current = sim.world.mobility?.journeys[event.actorId], record = current ? records.get(current.id) : undefined;
  const distance = Math.hypot(event.to.x - event.from.x, event.to.y - event.from.y);
  const task = activeTask;
  if (!record || !task || current?.actorId !== task.actorId || task.kind !== 'mobility.person') {
    otherMoveEvents++; if (distance > 1e-9 || event.from.regionId !== event.to.regionId) otherPositiveMoveEvents++;
    trace(event.actorId, 'other-entity-move', { from: { ...event.from }, to: { ...event.to }, distance, schedulerTask: activeTask ?? null }); return;
  }
  if (distance > 1e-9 || event.from.regionId !== event.to.regionId) {
    record.positiveMoveEvents++; record.firstPositiveMovementAt ??= event.at; record.materializedMeters += distance;
    movesByActor.set(event.actorId, (movesByActor.get(event.actorId) ?? 0) + distance);
    trace(event.actorId, 'positive-materialized-movement', { journeyId: record.id, from: { ...event.from }, to: { ...event.to }, metres: distance, taskDueAt: task.dueAt });
  } else { record.zeroMoveEvents++; trace(event.actorId, 'zero-position-update', { journeyId: record.id, position: { ...event.to }, taskDueAt: task.dueAt }); }
});
const oldResolve = sim.resolver.resolve;
sim.resolver.resolve = function(proposals: readonly CommandProposal[]) {
  const captured = proposals.map(proposal => ({ proposal, prior: new Map(proposal.commands.flatMap(command => {
    const actorId = command.type === 'mobility.cancel' || command.type === 'mobility.progress' ? command.actorId
      : command.type === 'mobility.arrive' && command.kind === 'person' || command.type === 'mobility.delay' && command.kind === 'person' ? command.id : undefined;
    return actorId && sim.world.mobility?.journeys[actorId] ? [[actorId, { ...sim.world.mobility.journeys[actorId]! }] as const] : [];
  })) }));
  for (const proposal of proposals) for (const command of proposal.commands) if (command.type === 'mobility.travel') {
    const journey = command.journey;
    trace(journey.actorId, 'selected-route-submitted', { proposalId: proposal.id, source: proposal.source, journeyId: journey.id, purpose: journey.purpose,
      destinationId: journey.destinationId ?? null, origin: { ...journey.origin }, destination: { ...journey.destination }, eta: journey.eta,
      plannedMeters: journey.route.distanceMeters, plannedMinutes: journey.route.durationMinutes, linkIds: [...journey.route.linkIds], foodStop: journey.foodStop ?? null });
  }
  const result = oldResolve.call(this, proposals), admitted = new Set(result.accepted);
  for (const { proposal, prior } of captured) for (const command of proposal.commands) {
    if (command.type === 'mobility.travel') {
      attempts.travelCommands++;
      if (admitted.has(proposal.id)) { accepted.starts++; saveTrip(command.journey, false, proposal.source); }
      else { attempts.rejectedTravelCommands++; const reason = result.rejected.find(x => x.id === proposal.id)?.reason ?? 'unknown'; attempts.rejectedReasons[reason] = (attempts.rejectedReasons[reason] ?? 0) + 1; }
    } else if (admitted.has(proposal.id) && (command.type === 'mobility.cancel' || command.type === 'mobility.progress' || command.type === 'mobility.arrive' && command.kind === 'person' || command.type === 'mobility.delay' && command.kind === 'person')) {
      const id = command.type === 'mobility.cancel' || command.type === 'mobility.progress' ? command.actorId : command.id;
      const before = prior.get(id), record = before ? records.get(before.id) : undefined;
      if (command.type === 'mobility.progress') { accepted.progress++; if (record) record.progressCommands++; }
      else if (command.type === 'mobility.delay') { accepted.delays++; if (record) { record.delayCommands++; record.lastResumeAt = sim.world.mobility!.journeys[id]!.resumeAt; } trace(id, 'accepted-person-delay', { journeyId: before?.id, until: command.until, resumeAt: sim.world.mobility!.journeys[id]!.resumeAt }); }
      else {
        const status = command.type === 'mobility.cancel' ? 'cancelled' : 'arrived';
        if (status === 'arrived') accepted.arrivals++; else accepted.cancellations++;
        if (record) { record.terminal = status; record.terminalAt = command.at; }
        trace(id, `accepted-${status}`, { journeyId: before?.id, position: sim.world.citizens[id] ? { ...sim.world.citizens[id]!.position } : null });
      }
    }
  }
  return result;
};
const handlers = Reflect.get(sim.scheduler, 'handlers') as Map<string, TaskHandler>, oldHandler = handlers.get('mobility.person'); assert(oldHandler);
sim.scheduler.register('mobility.person', task => {
  const actorId = String(task.payload), previousTask = activeTask, before = sim.world.mobility!.journeys[actorId];
  activeTask = { kind: 'mobility.person', id: task.id, actorId, dueAt: task.dueAt }; scheduler.callbacks++;
  const lateness = sim.world.time - task.dueAt; if (lateness > 0) scheduler.lateCallbacks++; scheduler.maximumLatenessMinutes = Math.max(scheduler.maximumLatenessMinutes, lateness);
  const record = before ? records.get(before.id) : undefined; if (record) record.firstCallbackAt ??= sim.world.time;
  trace(actorId, 'person-scheduler-callback', { taskId: task.id, dueAt: task.dueAt, journeyId: before?.id, eta: before?.eta, resumeAt: before?.resumeAt, status: before?.status });
  try {
    const result = oldHandler(task), after = sim.world.mobility!.journeys[actorId];
    const outcome = !before ? 'no-journey' : after?.id !== before.id ? 'replaced-journey' : after.status !== 'in-transit' ? after.status : after.eta > before.eta ? 'delayed' : after.progressMeters > before.progressMeters ? 'progressed' : 'no-position-progress';
    scheduler.outcomes[outcome] = (scheduler.outcomes[outcome] ?? 0) + 1;
    trace(actorId, 'person-scheduler-result', { journeyId: before?.id, outcome, nextAt: result?.nextAt ?? null, status: after?.status, lastProgressAt: after?.lastProgressAt }); return result;
  } finally { activeTask = previousTask; }
});
const reported = attachPhase11Observer(sim);
let stopCoverage: (() => Promise<Record<string, number>>) | undefined, coverageStatus = 'NOT_REQUESTED';
if (args.get('coverage') === 'true') {
  const module = await import(new URL('./phase11-travel-coverage.mts', import.meta.url).href); stopCoverage = await module.startTravelCoverage(); coverageStatus = 'STARTED';
}
const hourly = [];
try {
  for (let i = 0; i < days * 24; i++) {
    sim.advance(60, { interruptible: false });
    hourly.push({ at: sim.world.time, canonical: { ...sim.world.mobility!.stats }, reported: reported.interval(), activeJourneys: Object.values(sim.world.mobility!.journeys).filter(j => j.status === 'in-transit').length });
  }
  const coverage = stopCoverage ? await stopCoverage() : null; coverageStatus = stopCoverage ? 'MEASURED' : coverageStatus; stopCoverage = undefined;
  assertWorldIntegrity(sim.world); assertConserved(sim.world, manifest.initialTotals); assert.deepEqual(sim.bus.errors, []);
  const finalHash = await hash(); assert.equal(finalHash.sha256, expected.portableSha256); assert.equal(finalHash.bytes, expected.portableBytes);
  const finalStats = sim.world.mobility!.stats, delta = { starts: finalStats.journeysStarted - initialStats.journeysStarted, arrivals: finalStats.journeysArrived - initialStats.journeysArrived, cancellations: finalStats.journeysCancelled - initialStats.journeysCancelled };
  assert.equal(delta.starts, accepted.starts); assert.equal(delta.arrivals, accepted.arrivals); assert.equal(delta.cancellations, accepted.cancellations);
  const newTrips = [...records.values()].filter(record => !record.carryIn), carried = [...records.values()].filter(record => record.carryIn);
  const byPurpose = Object.fromEntries([...new Set(newTrips.map(r => r.purpose))].map(purpose => { const rows = newTrips.filter(r => r.purpose === purpose); return [purpose, { acceptedStarts: rows.length, positivePlannedDistance: rows.filter(r => r.plannedMeters > 1e-9).length,
    positiveMaterializedMovement: rows.filter(r => r.positiveMoveEvents > 0).length, zeroPlannedDistance: rows.filter(r => r.plannedMeters <= 1e-9).length, arrived: rows.filter(r => r.terminal === 'arrived').length,
    cancelled: rows.filter(r => r.terminal === 'cancelled').length, unclosedAtEnd: rows.filter(r => r.terminal === null).length, plannedMeters: rows.reduce((s, r) => s + r.plannedMeters, 0), materializedEuclideanMeters: rows.reduce((s, r) => s + r.materializedMeters, 0) }]; }));
  const busiest = Object.values(sim.world.citizens).map(actor => { const trips = newTrips.filter(r => r.actorId === actor.id); return { actorId: actor.id, acceptedStarts: trips.length, positiveMaterializedTrips: trips.filter(r => r.positiveMoveEvents > 0).length,
    plannedMeters: trips.reduce((s, r) => s + r.plannedMeters, 0), materializedEuclideanMeters: movesByActor.get(actor.id) ?? 0, homeId: actor.homeId, workplaceId: actor.workplaceId ?? null,
    finalActivity: { ...actor.activity }, finalPosition: { ...actor.position }, trips, timeline: timelines.get(actor.id) ?? [] }; }).sort((a, b) => b.acceptedStarts - a.acceptedStarts || b.materializedEuclideanMeters - a.materializedEuclideanMeters || a.actorId.localeCompare(b.actorId)).slice(0, 5);
  const recordsById = new Map(records);
  const output = { status: 'PASSED', startedAt: started, endedAt: new Date().toISOString(), source, driverSha256: ownSha256, directory,
    workload: manifest.config.workload, seed: manifest.config.seed, population: manifest.config.population, prefixDay, days,
    origin, expected, initialHash, finalHash, goldenCanonicalReplayExact: true, acceptedCommandCounts: accepted, attemptedCommandCounts: attempts, canonicalCounterDelta: delta,
    scheduler, byPurpose, movement: { newAdmittedJourneyIds: newTrips.length, positiveMaterializedNewJourneys: newTrips.filter(r => r.positiveMoveEvents > 0).length,
      zeroPlannedNewJourneys: newTrips.filter(r => r.plannedMeters <= 1e-9).length, newJourneysCancelledBeforePositiveMove: newTrips.filter(r => r.terminal === 'cancelled' && !r.positiveMoveEvents).length,
      newJourneysStillUnclosedWithoutPositiveMove: newTrips.filter(r => r.terminal === null && !r.positiveMoveEvents).length,
      carryInJourneys: carried.length, carryInArrivals: carried.filter(r => r.terminal === 'arrived').length, carryInPositiveMovement: carried.filter(r => r.positiveMoveEvents > 0).length,
      otherMoveEvents, otherPositiveMoveEvents, materializedMoveEvents: [...recordsById.values()].reduce((s, r) => s + r.positiveMoveEvents, 0),
      delayedNewJourneys: newTrips.filter(r => r.delayCommands > 0).length, firstMaterializedDelayMinutes: newTrips.filter(r => r.firstPositiveMovementAt !== null).map(r => r.firstPositiveMovementAt! - r.startedAt) },
    coverageStatus, coverage, hourly, topFiveActors: busiest, journeys: [...records.values()],
    limits: [
      'One real100-citizen world loaded from a non-initial confirmed checkpoint, then advanced24 logical hours. This is a targeted counter sample, not a whole3000-person travel census.',
      'Accepted starts come directly from actual accepted resolver proposal command objects, not from repeated attempts, options, pathfinding calls or scheduler wakes.',
      'Position changes come independently from entity.moved within the real mobility.person callback. First materialized movement can occur only at arrival; it is not a measured animation departure time.',
      'Positive Euclidean coordinate deltas undercount curved/multiregion route length if an update spans multiple segments. Planned route metres and materialized coordinate deltas are separate.',
      'Carry-in active journeys were admitted before the window and are excluded from new-start displacement ratios; their arrivals remain part of canonical interval arrival counts.',
      'Open journeys at the end may not yet have a position update. Accepted zero-distance or same-tick-cancelled journeys would be reported separately instead of called physical travel.',
      'V8 precise coverage, when enabled, counts function/candidate execution including resolver route revalidation and cargo calls. It adds host overhead; no performance speedup is inferred.',
      'Instrumented end state must exactly match the independent previously confirmed canonical checkpoint, including RNG and scheduler. No behavior or production source is changed.',
    ] };
  if (outputArg) { const path = await mutableReportOutput(resolve(outputArg)); await writeFile(path, JSON.stringify(output, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ status: output.status, output: path, workload: output.workload, delta, movement: output.movement, scheduler })); }
  else console.log(JSON.stringify(output, null, 2));
} finally {
  if (stopCoverage) await stopCoverage(); reported.dispose(); offMove(); sim.resolver.resolve = oldResolve; sim.scheduler.register('mobility.person', oldHandler); sim.dispose();
}
