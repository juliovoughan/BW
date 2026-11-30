import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { argumentsMap } from '../../apps/tools/src/arguments';
import type { EnduranceBoundary } from '../benchmark/phase07-endurance';
import { mutableReportOutput } from '../report/mutable-output';
import phase142 from '../../artifacts/phases/phase-14/14.2-stabilization/matrix-status.json' with { type: 'json' };
import { confirmedPhase14Evidence } from './phase14-read';
import { reportEvents } from './phase142-report-events';
import { assertPhase143Arm, phase143Arms, phase143DayMinutes, phase143StartTime, type Phase143Arm, type Phase143Matrix } from './phase143-matrix';

type Counts = Record<string, number>;
interface CacheState {
  sequenceBytes: number;
  work: { entries: number; residentBytes: number; resets: number };
}
interface Hour {
  at: number;
  residents: number;
  needs: { storedHunger: { atLeast90: number } };
  regions: Record<string, { residents: number; hungerAtLeast90: number }>;
  turn: { wallMs: number; cpu: { totalMs: number } } | null;
  memory: { rss: number };
  recovery: { canonicalDelta: Counts; unattributedCanonicalFailures: number };
  phase143: {
    planningDelta: Counts;
    sequenceCacheBytes: number;
    work?: CacheState['work'];
    cleared?: { at: number; before: CacheState; after: CacheState };
    retentionDetector?: 'accepted-admission';
    retention?: { count: number; examples: readonly { actorId: string; resultId: string; at: number }[] };
  };
}
interface AttemptEnd {
  startedAt: string; endedAt: string; status: string; elapsedMs: number;
  processCpu: { totalMs: number }; processMaxRssBytes: number;
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const portable = (boundary: EnduranceBoundary) => ({
  time: boundary.time, revision: boundary.revision, sha256: boundary.portableSha256, bytes: boundary.portableBytes,
});
const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;

async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

async function archivedBoundaries(arm: Phase143Arm, archivalDirectory: string) {
  assert(arm.archivalReference);
  const root = join(archivalDirectory, arm.archivalReference);
  const evidence = await confirmedPhase14Evidence(root);
  const status = phase142.pairs.map(pair => pair.arms.candidate).find(candidate => candidate.config.seed === arm.seed
    && candidate.config.population === arm.population && candidate.config.durationMinutes === arm.days * phase143DayMinutes);
  assert(status, 'The 14.2 artefacts do not pin the requested control');
  const manifestText = await readFile(join(root, 'progress.json'), 'utf8');
  assert.equal(sha256(manifestText), status.manifestSha256, 'The archival manifest differs from the published control');
  assert.equal(evidence.manifest.status, 'PASSED');
  assert.deepEqual(evidence.manifest.source, status.source);
  assert.deepEqual(evidence.manifest.config, status.config);
  assert.equal(evidence.manifest.startTime, phase143StartTime);
  const times = new Set(evidence.boundaries.map(boundary => boundary.time));
  for (let day = 0; day <= arm.days; day++) {
    assert(times.has(phase143StartTime + day * phase143DayMinutes), `The archival run is missing day ${day}`);
  }
  return { boundaries: evidence.boundaries, runId: evidence.manifest.runId, manifestSha256: status.manifestSha256 };
}

async function observe(root: string, arm: Phase143Arm, matrix: Phase143Matrix) {
  const directory = join(root, arm.name);
  const manifestText = await readFile(join(directory, 'progress.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!manifestText) return undefined;
  const evidence = await confirmedPhase14Evidence(directory);
  const manifest = evidence.manifest;
  assertPhase143Arm(manifest, arm, matrix.source);
  const settings = await optionalJson<{ actionSequence: Phase143Arm['sequence']; clearCacheAt?: number;
    actionPlanningLimit: number; observe: boolean; node: string; nodeOptions: string }>(join(directory, 'diagnostics-config.json'));
  assert(settings);
  assert.deepEqual(settings.actionSequence, arm.sequence);
  assert.equal(settings.actionPlanningLimit, 3);
  assert.equal(settings.clearCacheAt, arm.clearCacheAt);
  assert.equal(settings.observe, true);
  assert.equal(settings.node, matrix.node);
  assert.equal(settings.nodeOptions, matrix.nodeOptions);
  const rows: Hour[] = [];
  const planning: Counts = {};
  const retentions: { actorId: string; resultId: string; at: number }[] = [];
  let admissions = 0;
  for await (const hour of evidence.rows<Hour>('hourly')) {
    assert.equal(hour.at, manifest.startTime + rows.length * 60, 'Hourly grid differs from the experiment design');
    assert(hour.phase143, 'Missing sequence instrumentation');
    for (const [metric, delta] of Object.entries(hour.phase143.planningDelta)) {
      assert(Number.isFinite(delta), 'Non-finite planning telemetry');
      planning[metric] = (planning[metric] ?? 0) + delta;
    }
    if (hour.phase143.retention) {
      admissions += hour.phase143.retention.count;
      for (const example of hour.phase143.retention.examples)
        if (retentions.length < 60 && !retentions.some(row => row.actorId === example.actorId && row.resultId === example.resultId && row.at === example.at))
          retentions.push(example);
    }
    rows.push(hour);
  }
  assert.equal(rows.at(-1)?.at, manifest.boundary.time, 'No selected hourly record at the last checkpoint');
  const selectedHours = rows.slice(1);
  const summing = (hours: Hour[]) => hours.reduce((out, row) => {
    out.hours++;
    out.residents += row.residents;
    out.critical += row.needs.storedHunger.atLeast90;
    out.arpFailures += row.recovery.canonicalDelta.failures ?? 0;
    out.arpRepeated += row.recovery.canonicalDelta.repeated ?? 0;
    out.unattributedArpFailures += row.recovery.unattributedCanonicalFailures;
    for (const [name, frame] of Object.entries(row.regions)) {
      const region = out.regions[name] ??= { residents: 0, critical: 0 };
      region.residents += frame.residents;
      region.critical += frame.hungerAtLeast90;
    }
    return out;
  }, { hours: 0, residents: 0, critical: 0, arpFailures: 0, arpRepeated: 0, unattributedArpFailures: 0,
    regions: {} as Record<string, { residents: number; critical: number }> });
  const daily = Array.from({ length: Math.ceil(selectedHours.length / 24) }, (_, index) => {
    const hours = selectedHours.slice(index * 24, (index + 1) * 24), terminal = hours.at(-1)!;
    return { day: index + 1, ...summing(hours), terminal: { critical: terminal.needs.storedHunger.atLeast90, residents: terminal.residents } };
  });
  const receipt = rows.flatMap(hour => hour.phase143.cleared ? [hour.phase143.cleared] : []);
  const peakBytes = Math.max(0, ...rows.map(hour => hour.phase143.sequenceCacheBytes));
  const legacyPeakEntries = Math.max(0, ...rows.map(hour => hour.phase143.work?.entries ?? 0));
  const cache = {
    checkedColdStart: rows[0]?.phase143.sequenceCacheBytes === 0 && rows[0]?.phase143.work?.entries === 0,
    peakBytes, legacyPeakEntries, receipt,
    requestedClearReached: arm.clearCacheAt !== undefined && manifest.boundary.time >= arm.clearCacheAt,
  };
  const attemptIds = [...new Set(evidence.boundaries.map(boundary => boundary.slot.replace(/^b\d+-/, '')))];
  const attempts = await Promise.all(attemptIds.map(async id => ({ id, end: await optionalJson<AttemptEnd>(join(directory, 'attempts', id, 'ended.json')) })));
  const splitBoundary = arm.restartAfterDays === undefined ? undefined : evidence.boundaries.find(boundary =>
    boundary.time === phase143StartTime + arm.restartAfterDays! * phase143DayMinutes);
  const splitSidecar = splitBoundary && await optionalJson<{ activeSequences?: unknown[] }>(
    join(directory, 'diagnostics', `observer-${splitBoundary.commitId}.json`));
  const durations = selectedHours.flatMap(hour => hour.turn ? [hour.turn.wallMs] : []).sort((a, b) => a - b);
  const totals = summing(selectedHours);
  const urbanEvents = arm.scenario === 'urban' && manifest.status === 'PASSED' ? await reportEvents(evidence) : undefined;
  if (urbanEvents) {
    assert.equal(urbanEvents.groups.full?.totals.arpFailures ?? 0, totals.arpFailures, 'ARP audit rows do not reconcile against canonical counters');
    assert.equal(urbanEvents.groups.full?.totals.arpRepeated ?? 0, totals.arpRepeated, 'ARP repeated audit rows do not reconcile against canonical counters');
  }
  return {
    arm, status: manifest.status, selectedAt: manifest.boundary.time, targetAt: manifest.targetTime, runId: manifest.runId,
    manifestSha256: sha256(manifestText), boundaries: evidence.boundaries, attempts, totals,
    ...(splitBoundary ? { restartBoundary: { boundary: splitBoundary, sampledActiveSequences: splitSidecar?.activeSequences ?? [] } } : {}),
    firstFiveDays: selectedHours.length >= 120 ? summing(selectedHours.slice(0, 120)) : undefined, daily,
    retention: {
      status: rows.every(hour => hour.phase143.retentionDetector === 'accepted-admission')
        ? admissions ? 'LOGGED_CASES' : 'NO_LOGGED_CASES' : 'DETECTOR_NOT_VERIFIED',
      admissions, examples: retentions,
    },
    planning, reusedDecisionsRate: ratio(planning.decisionsReusing ?? 0, planning.decisions ?? 0), cache,
    performances: {
      completeAttemptReceipts: attempts.every(attempt => attempt.end !== undefined),
      advanceCpuMs: selectedHours.reduce((total, hour) => total + (hour.turn?.cpu.totalMs ?? 0), 0),
      advanceWallMs: durations.reduce((total, ms) => total + ms, 0), p95TurnWallMs: durations[Math.ceil(durations.length * .95) - 1] ?? null,
      observedRssBytes: Math.max(0, ...rows.map(hour => hour.memory.rss)),
      fullProcessPeakRssBytes: attempts.every(attempt => attempt.end !== undefined)
        ? Math.max(...attempts.map(attempt => attempt.end!.processMaxRssBytes)) : null,
    },
    urbanEvents: urbanEvents?.groups,
  };
}

type Observation = NonNullable<Awaited<ReturnType<typeof observe>>>;
function comparePortable(actual: Observation, expected: readonly EnduranceBoundary[], control: unknown) {
  const byTime = new Map(expected.map(boundary => [boundary.time, boundary]));
  for (const boundary of actual.boundaries) {
    const match = byTime.get(boundary.time);
    if (!match) continue; // An interruption can contribute a partial-day recovery checkpoint.
    if (JSON.stringify(portable(boundary)) !== JSON.stringify(portable(match))) return {
      status: 'NEEDS_LOCALIZATION', control, firstDivergentSharedBoundary: { candidate: portable(boundary), control: portable(match) },
      retention: actual.retention, conclusion: 'No mismatch exception has been applied.',
    };
  }
  const compared = actual.boundaries.filter(boundary => byTime.has(boundary.time)).length;
  const coversRequired = actual.boundaries.at(0)?.time === expected.at(0)?.time
    && actual.boundaries.at(-1)?.time === expected.at(-1)?.time && compared >= actual.arm.days + 1;
  return { status: coversRequired ? 'PASSED' : 'INCOMPLETE_COVERAGE', control, comparedSharedBoundaries: compared };
}

function relativeChange(controlNumerator: number, candidateNumerator: number, controlDenominator: number, candidateDenominator: number) {
  const control = ratio(controlNumerator, controlDenominator), candidate = ratio(candidateNumerator, candidateDenominator);
  return { controlNumerator, candidateNumerator, controlDenominator, candidateDenominator, control, candidate,
    relativeChange: control && candidate !== null ? (candidate - control) / control : null };
}

function behaviorComparison(control: Observation, candidate: Observation) {
  const report = (scope: 'full' | 'first-five-days') => {
    const a = control.urbanEvents?.[scope]?.totals, b = candidate.urbanEvents?.[scope]?.totals;
    assert(a && b);
    const aArp = a.arpFailures ?? 0, bArp = b.arpFailures ?? 0;
    const aTrips = a.physicalPnsShopLegs ?? 0, bTrips = b.physicalPnsShopLegs ?? 0;
    const normalizeArp = relativeChange(a.arpFailuresLinkedToUniqueCheckout ?? 0, b.arpFailuresLinkedToUniqueCheckout ?? 0,
      a.checkoutCalls ?? 0, b.checkoutCalls ?? 0);
    const normalizeTrips = relativeChange(aTrips, bTrips, a.pnsShopExactLinkedPurchasedUnits ?? 0, b.pnsShopExactLinkedPurchasedUnits ?? 0);
    const review = bArp * 10 > aArp * 11 || bTrips * 10 > aTrips * 11 || (b.arpRepeated ?? 0) > (a.arpRepeated ?? 0);
    return { scope, status: review ? 'REVIEW_REQUIRED' : 'WITHIN_REVIEW_TRIGGERS',
      arp: { control: aArp, candidate: bArp, normalized: normalizeArp }, repeatedArp: { control: a.arpRepeated ?? 0, candidate: b.arpRepeated ?? 0 },
      physicalPnsShopLegs: { control: aTrips, candidate: bTrips, normalized: normalizeTrips },
      linkedLegs: { control: a.pnsShopLegsWithExactPurchaseLink ?? 0, candidate: b.pnsShopLegsWithExactPurchaseLink ?? 0 },
      physicalLegs: { control: a.physicalLegs ?? 0, candidate: b.physicalLegs ?? 0 },
      workArrivalsWithLinkedPayroll: { control: a.workArrivalsWithLinkedPayroll ?? 0, candidate: b.workArrivalsWithLinkedPayroll ?? 0 },
      hunger: scope === 'full' ? { control: control.totals, candidate: candidate.totals }
        : { control: control.firstFiveDays, candidate: candidate.firstFiveDays },
    };
  };
  return { depth: candidate.arm.sequence.behavioralDepth, full: report('full'), firstFiveDays: report('first-five-days') };
}

async function writeReport(directory: string, destination: string) {
  assert(directory && destination, 'Use --directory MATRIX_RUNS --output NEW_JSON');
  const root = resolve(directory);
  const matrix = await optionalJson<Phase143Matrix>(join(root, 'matrix-config.json'));
  assert(matrix && matrix.version === 1, 'Missing Phase 14.3 matrix metadata');
  const results = new Map<string, Observation>();
  for (const arm of matrix.arms) {
    const observation = await observe(root, arm, matrix);
    if (observation) results.set(arm.name, observation);
  }
  const arms = [];
  for (const arm of matrix.arms) {
    const actual = results.get(arm.name);
    if (actual?.status !== 'PASSED') {
      arms.push({ name: arm.name, status: actual?.status ?? 'NOT_RUN', observation: actual ?? null });
      continue;
    }
    const modeProof = actual.cache.checkedColdStart
      && (arm.sequence.cacheMode === 'disabled'
        ? actual.cache.peakBytes === 0 && actual.cache.legacyPeakEntries === 0
        : actual.cache.peakBytes > 0)
      && (arm.clearCacheAt === undefined || actual.cache.receipt.length === 1 && actual.cache.receipt[0]!.at === arm.clearCacheAt
        && actual.cache.receipt[0]!.after.sequenceBytes === 0 && actual.cache.receipt[0]!.after.work.entries === 0
        && (actual.cache.receipt[0]!.before.sequenceBytes > 0 || actual.cache.receipt[0]!.before.work.entries > 0));
    const reference = arm.continuousReference ? results.get(arm.continuousReference) : undefined;
    const archive = arm.archivalReference ? await archivedBoundaries(arm, matrix.archivalDirectory) : undefined;
    const equality = archive ? comparePortable(actual, archive.boundaries, { name: arm.archivalReference, runId: archive.runId, manifestSha256: archive.manifestSha256 })
      : reference?.status === 'PASSED' ? comparePortable(actual, reference.boundaries, { name: reference.arm.name, runId: reference.runId })
        : { status: arm.continuousReference ? 'NOT_VERIFIED_MISSING_REFERENCE' : 'NOT_APPLICABLE' };
    const splitBoundary = arm.restartAfterDays === undefined ? undefined
      : actual.boundaries.find(boundary => boundary.time === phase143StartTime + arm.restartAfterDays! * phase143DayMinutes);
    const restartProof = arm.restartAfterDays === undefined || !!splitBoundary
      && actual.attempts.length >= 2 && actual.attempts.some(attempt => attempt.end?.status === 'INCOMPLETE');
    arms.push({ name: arm.name, status: modeProof && restartProof && ['PASSED', 'NOT_APPLICABLE'].includes(equality.status)
      ? 'VERIFIED' : 'NEEDS_REVIEW', modeProof, restartProof, equality, observation: actual });
  }
  const urban = results.get('urban-b1');
  const behavior = urban?.status === 'PASSED'
    ? ['urban-b3', 'urban-b5'].map(name => results.get(name)).flatMap(candidate => candidate?.status === 'PASSED' ? [behaviorComparison(urban, candidate)] : [])
    : [];
  const output = await mutableReportOutput(destination);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ matrix, arms, behavior, limitations: [
    'Portable equality covers world, RNG and scheduler. A mismatch is reported at its first shared confirmed boundary and requires localization.',
    'Restart proof here verifies the process boundary and portable equivalence. Mid-sequence action continuity needs separate trace evidence.',
    'Behavioral depth is experimental. Review triggers do not authorize an exception or a change to the default.',
    'Compare CPU and RSS only after checking serial execution and compatible completed process receipts.',
  ] }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, arms: arms.map(({ name, status }) => ({ name, status })), behavior: behavior.map(item => ({ depth: item.depth,
    full: item.full.status, firstFiveDays: item.firstFiveDays.status })) }));
}

const args = argumentsMap();
if (args.get('preflight') === 'true') {
  const archivalDirectory = args.get('baseline');
  assert(archivalDirectory, 'Use --preflight true --baseline PHASE142_MATRIX');
  const results = new Map<string, Awaited<ReturnType<typeof archivedBoundaries>>>();
  for (const arm of phase143Arms) {
    if (arm.archivalReference && !results.has(arm.archivalReference)) {
      results.set(arm.archivalReference, await archivedBoundaries(arm, archivalDirectory));
    }
  }
  console.log(JSON.stringify(Object.fromEntries(results), null, 2));
} else {
  const directory = args.get('directory'), destination = args.get('output');
  assert(directory && destination, 'Use --directory MATRIX_RUNS --output NEW_JSON');
  await writeReport(directory, destination);
}
