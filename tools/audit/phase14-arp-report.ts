import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecoveryStats } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { confirmedPhase14Evidence } from './phase14-read';

type Counts = Record<string, number>;
type Evidence = Awaited<ReturnType<typeof confirmedPhase14Evidence>>;
type Hour = { at: number; recovery: { canonicalDelta: Counts; counters: Counts; reasons: Counts; unattributedCanonicalFailures: number } };
type Point = { day: number; from: number; to: number; canonical: Counts; observed: Counts; reasonCounts: Counts; hours: number };
type Dependency = { kind: string; targetId: string; goodId?: string };
type Event = {
  channel: string; observedAt: number; at?: number; eventSequence: number; actorId?: string; intentId?: string | null; failureId?: string;
  condition?: string; proposalId?: string; proposalSource?: string; reason?: string; targetId?: string; marketId?: string | null;
  source?: string; action?: string; kind?: string; stage?: string; before?: string; after?: string; classification?: string;
  retryAt?: number; arpRetryAt?: number; intentRetryAt?: number; attempts?: number; intentAttempts?: number; prevAttempts?: number;
  repetitions?: number; count?: number; nextAtBefore?: number; nextAtAfter?: number; beforeRetryAt?: boolean;
  identifiedPerceivedReason?: boolean; intentDependencies?: Dependency[]; dependencies?: Dependency[];
  trigger?: { kind: string; actorId: string; marketId?: string }; triggerProposalId?: string; quote?: string;
  operationId?: string; purpose?: string; parentIntentId?: string | null; evidence?: CheckoutEvidence;
  actualBudgetResult?: { cashCents?: number; disposableCents?: number; committedCents?: number; essentialCents?: number; anticipatedFoodDeficit?: boolean };
  purchaseTransfers?: { goodId: string; quantity: number }[]; consumed?: { goodId: string; pantry: boolean }[];
};
type CheckoutEvidence = {
  distanceMetres?: number | null; privateCashCents?: number | null;
  market?: { opensAt: number; closesAt: number; goods: { goodId: string; physicalUnits: number; freshUnits: number }[] } | null;
  planningEvidence?: { knownMarket: boolean | null; locallyObservedOffers: { observation: { open: boolean } }[]; receivedMarketReports: { factId: string }[] };
};
type Context = ReturnType<typeof checkoutContext>;
type Failure = { event: Event; context?: Context; linked: Event[] };
type ReasonIndex = { actors: Set<string>; intents: Set<string>; sources: Counts; targets: Counts; classifications: Counts; conditions: Set<string>; counts: Counts; examples: unknown[] };

const dayMinutes = 1440;
const add = (counts: Counts, key: string, n = 1): void => { counts[key] = (counts[key] ?? 0) + n; };
const total = (counts: Counts, inputs: Counts): void => { for (const [key, value] of Object.entries(inputs)) add(counts, key, value); };
const dayFromMinute = (at: number, start: number) => Math.max(0, Math.ceil((at - start) / dayMinutes));
const fingerprint = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const keyOf = (actorId: string, id: string) => `${actorId}\u0000${id}`;
const delta = (reference: Counts, candidate: Counts): Counts => Object.fromEntries([...new Set([...Object.keys(reference), ...Object.keys(candidate)])]
  .map(key => [key, (candidate[key] ?? 0) - (reference[key] ?? 0)]));

function pointFor(points: Map<number, Point>, at: number, start: number): Point {
  const day = dayFromMinute(at, start);
  const existing = points.get(day);
  if (existing) return existing;
  const point = { day, from: start + Math.max(0, day - 1) * dayMinutes, to: start + day * dayMinutes,
    canonical: {}, observed: {}, reasonCounts: {}, hours: 0 };
  points.set(day, point);
  return point;
}

function checkoutContext(checkout: Event, budgets: readonly Event[]) {
  const evidence = checkout.evidence, market = evidence?.market, planning = evidence?.planningEvidence;
  const budget = budgets.filter(row => row.operationId === checkout.operationId).at(-1)?.actualBudgetResult;
  return { foodOperationId: checkout.operationId, source: 'OBSERVED_CHECKOUT_BOUNDARY_AND_SAME_OPERATION_BUDGET',
    distanceMetres: evidence?.distanceMetres ?? null, cashCents: evidence?.privateCashCents ?? null, budget: budget ?? null,
    opensAt: market?.opensAt ?? null, closesAt: market?.closesAt ?? null, goods: market?.goods ?? null,
    knownMarket: planning?.knownMarket ?? null, locallyObservedOffers: planning?.locallyObservedOffers.length ?? null,
    locallyObservedOpenOffers: planning?.locallyObservedOffers.filter(offer => offer.observation.open).length ?? null,
    receivedMarketReportIds: planning?.receivedMarketReports.map(report => report.factId) ?? null };
}

function compactLink(link: Event) {
  return { kind: link.kind, at: link.observedAt, intentId: link.intentId, proposalId: link.proposalId,
    fromState: link.before, toState: link.after, attempts: link.attempts, retryAt: link.retryAt, beforeRetryAt: link.beforeRetryAt,
    nextAtBefore: link.nextAtBefore, nextAtAfter: link.nextAtAfter, trigger: link.trigger,
    triggerProposalId: link.triggerProposalId, purchaseTransfers: link.purchaseTransfers, consumed: link.consumed };
}

async function summarize(evidence: Evidence, directory: string) {
  const { manifest } = evidence;
  assert.equal(manifest.status, 'PASSED');
  assert.equal(manifest.boundary.time, manifest.targetTime);
  const start = manifest.startTime, end = manifest.boundary.time;
  const intervalTotals: Counts = {}, canonical: Counts = {}, rawReasons: Counts = {}, eventKinds: Counts = {};
  const points = new Map<number, Point>(), hours = new Map<number, Hour>();
  for await (const hour of evidence.rows<Hour>('hourly')) {
    assert.equal(hour.at, start + hours.size * 60, 'Hour series is missing a sample or duplicates a boundary');
    hours.set(hour.at, hour);
    const point = pointFor(points, hour.at, start);
    point.hours++;
    total(point.canonical, hour.recovery.canonicalDelta); total(point.observed, hour.recovery.counters);
    total(point.reasonCounts, hour.recovery.reasons);
    total(canonical, hour.recovery.canonicalDelta); total(intervalTotals, hour.recovery.counters); total(rawReasons, hour.recovery.reasons);
  }
  assert.equal(start + (hours.size - 1) * 60, end, 'Incomplete observed hourly series');

  const failures = new Map<string, Failure>(), links = new Map<string, Event[]>();
  const reasons = new Map<string, ReasonIndex>();
  const intentOutcomes: Counts = {}, triggerCounts: Counts = {}, deadlines: Counts = {}, hourlyDiary = new Map<number, Counts>();
  const contextMatches: Counts = {}, quoteRows: Counts = {};
  let at = start;
  let window: Event[] = [];
  function flushMinute(): void {
    const budgets = window.filter(row => row.channel === 'food-budget');
    const beforeCheckout = window.filter(row => row.channel === 'food-checkout' && row.stage === 'before');
    for (const event of window) {
      const { actorId, failureId, intentId, channel, kind } = event;
      if (!channel.startsWith('arp-')) continue;
      add(eventKinds, `${channel}:${kind ?? 'record'}`);
      if (channel === 'arp-failure') {
        assert(actorId && failureId && event.reason && event.classification);
        const key = keyOf(actorId, failureId);
        assert(!failures.has(key), `Repeated accepted failure ID in report input ${key}`);
        const checkout = intentId ? beforeCheckout.filter(row => row.actorId === actorId && row.intentId === intentId
          && (!event.targetId || row.marketId === event.targetId)) : [];
        const context = checkout.length === 1 ? checkoutContext(checkout[0]!, budgets) : undefined;
        add(contextMatches, !intentId ? 'no-intent-id' : checkout.length === 1 ? 'unique-focal-match' : checkout.length ? 'ambiguous-focal-match' : 'no-focal-match');
        failures.set(key, { event, context, linked: [] });
        const endOfHour = start + Math.ceil((event.observedAt - start) / 60) * 60;
        let counts = hourlyDiary.get(endOfHour);
        if (!counts) { counts = {}; hourlyDiary.set(endOfHour, counts); }
        add(counts, event.reason);
      } else if (channel === 'arp-wake' || channel === 'arp-outcome') {
        if (actorId && failureId) {
          const key = keyOf(actorId, failureId);
          let linked = links.get(key);
          if (!linked) { linked = []; links.set(key, linked); }
          linked.push(event);
        }
        if (kind === 'intent-resumed') {
          const timing = event.beforeRetryAt === true ? 'before-deadline' : event.beforeRetryAt === false ? 'at-or-after-deadline' : 'deadline-unknown';
          add(deadlines, `resume:${timing}`);
          add(triggerCounts, `${event.trigger?.kind ?? 'no-dependency-trigger-recorded'}:${timing}`);
          if ((event.attempts ?? 0) > (event.prevAttempts ?? 0)) add(deadlines, `resume-with-accepted-attempt:${timing}`);
        }
        if (kind === 'arp-fingerprint-reactivated' || kind === 'arp-advanced-clock-without-reactivated') {
          add(deadlines, `${kind}:${event.arpRetryAt === undefined ? 'deadline-unknown' : event.observedAt < event.arpRetryAt ? 'before-deadline' : 'at-or-after-deadline'}`);
        }
        if (kind === 'intent-terminal') {
          add(intentOutcomes, `${event.action ?? 'unknown'}:${event.after ?? 'unknown'}`);
          if (event.after === 'completed' && event.action === 'buy-food') {
            add(intentOutcomes, event.purchaseTransfers?.length ? 'buy-food:with-transfer' : 'buy-food:without-transfer');
          }
          if (event.retryAt !== undefined && (event.attempts ?? 0) > (event.prevAttempts ?? 0)) {
            add(deadlines, event.observedAt < event.retryAt ? 'terminal-with-accepted-attempt:before-deadline' : 'terminal-with-accepted-attempt:at-or-after-deadline');
          }
        }
      } else if (kind === 'failure-quote') add(quoteRows, event.quote ?? 'unknown');
    }
    window = [];
  }
  for await (const row of evidence.rows<Event>('events')) {
    if (!row.channel.startsWith('arp-') && row.channel !== 'food-checkout' && row.channel !== 'food-budget') continue;
    if (row.observedAt !== at) { flushMinute(); at = row.observedAt; }
    window.push(row);
  }
  flushMinute();

  const unmatchedHours: { at: number; diary: Counts; canonical: number; surfacedByObserver: Counts; missing: number }[] = [];
  for (const [time, hour] of hours) {
    const diary = hourlyDiary.get(time) ?? {};
    const observed = Object.values(diary).reduce((sum, count) => sum + count, 0);
    const actual = hour.recovery.canonicalDelta.failures ?? 0;
    try { assert.deepEqual(diary, hour.recovery.reasons); assert.equal(actual - observed, hour.recovery.unattributedCanonicalFailures); }
    catch { unmatchedHours.push({ at: time, diary, canonical: actual, surfacedByObserver: hour.recovery.reasons, missing: actual - observed }); }
  }
  const exactLinkCoverage: Counts = {};
  for (const [key, failure] of failures) {
    const row = failure.event, reason = row.reason!;
    const index = reasons.get(reason) ?? { actors: new Set(), intents: new Set(), sources: {}, targets: {}, classifications: {}, conditions: new Set(), counts: {}, examples: [] };
    reasons.set(reason, index);
    index.actors.add(row.actorId!);
    if (row.intentId) index.intents.add(row.intentId);
    if (row.condition) index.conditions.add(keyOf(row.actorId!, row.condition));
    add(index.sources, row.proposalSource ?? 'unknown'); add(index.targets, row.targetId ?? 'not-recorded');
    add(index.classifications, row.classification!); add(index.counts, 'acceptedFailures');
    if (row.intentId) add(index.counts, 'withExactIntentId');
    if (row.identifiedPerceivedReason === false) add(index.counts, 'unknownPerceivedReason');
    if ((row.repetitions ?? 0) > 1) add(index.counts, 'repeated');
    if (row.arpRetryAt !== undefined) add(index.counts, row.arpRetryAt > end ? 'arpRetryAfterEnd' : 'arpRetryWithinWindow');
    if (row.intentRetryAt !== undefined && row.arpRetryAt !== undefined) add(index.counts, row.intentRetryAt === row.arpRetryAt ? 'equalArpAndIntentDeadlines' : 'differentArpAndIntentDeadlines');
    if (failure.context) add(index.counts, 'withFocalCheckoutContext');
    const associated = (links.get(key) ?? []).filter(link => link.observedAt >= row.observedAt);
    if (associated.length) add(exactLinkCoverage, 'failureWithDirectIdLinks');
    const later = associated.filter(link => link.kind !== 'intent-suspended');
    if (later.length) add(exactLinkCoverage, 'failureWithLaterWakeOrTerminal');
    failure.linked = later;
    if (associated.some(link => link.kind === 'intent-resumed' && link.beforeRetryAt)) add(index.counts, 'withIntentResumeBeforeDeadline');
    if (associated.some(link => link.kind === 'intent-resumed' && link.beforeRetryAt === false)) add(index.counts, 'withIntentResumeAtOrAfterDeadline');
    if (associated.some(link => link.kind === 'intent-terminal')) add(index.counts, 'withIntentTerminal');
    if (associated.some(link => link.kind === 'intent-terminal' && link.purchaseTransfers?.length)) add(index.counts, 'withLinkedPurchase');
    if (associated.some(link => link.kind === 'arp-completed')) add(index.counts, 'withLinkedArpCompletion');
  }
  for (const [key, entries] of links) if (!failures.has(key)) add(exactLinkCoverage, 'linksWithoutFailureRowInWindow', entries.length);
  // Prefer a short exact chain that also has contextual observations. Never fill
  // in a missing association from the nearest event of the same actor.
  for (const reason of reasons.keys()) {
    const index = reasons.get(reason)!;
    const candidates = [...failures.values()].filter(entry => entry.event.reason === reason).sort((a, b) =>
      Number(!!b.context) - Number(!!a.context) || Number(b.linked.length > 0) - Number(a.linked.length > 0) || a.event.observedAt - b.event.observedAt);
    index.examples = candidates.slice(0, 3).map(entry => ({ failure: entry.event, checkoutContext: entry.context ?? null, linked: entry.linked.map(compactLink) }));
  }
  const config = await readFile(join(directory, 'diagnostics-config.json'));
  const firstBoundary = evidence.boundaries[0]!;
  const sidecar = JSON.parse(await readFile(join(directory, 'diagnostics', `observer-${firstBoundary.commitId}.json`), 'utf8')) as { attemptId: string };
  const started = JSON.parse(await readFile(join(directory, 'diagnostics', sidecar.attemptId, 'started.json'), 'utf8')) as { normalizedInitialSha256: string; detailedActors: string[] };
  assert(started.normalizedInitialSha256);
  const coverage = { canonical: canonical.failures ?? 0, diary: failures.size, missing: (canonical.failures ?? 0) - failures.size,
    fraction: canonical.failures ? failures.size / canonical.failures : null, unmatchedHours,
    repeatedCanonical: canonical.repeated ?? 0, repeatedInDiary: [...failures.values()].filter(({ event }) => (event.repetitions ?? 0) > 1).length };
  return { directory, status: manifest.status, manifestSha256: fingerprint(await readFile(join(directory, 'progress.json'))),
    runId: manifest.runId, workload: manifest.config.workload, start, end, seed: manifest.config.seed, population: manifest.config.population,
    durationMinutes: manifest.config.durationMinutes, turnMinutes: manifest.config.turnMinutes, runtimeSha256: manifest.source.runtimeSha256,
    diagnosticConfigSha256: fingerprint(config), instrumentation: (JSON.parse(config.toString('utf8')) as { instrumentation: Record<string, string> }).instrumentation,
    normalizedInitialSha256: started.normalizedInitialSha256, finalSaveSha256: manifest.boundary.portableSha256,
    focalActors: started.detailedActors.length, actorsWithAcceptedFailures: new Set([...failures.values()].map(entry => entry.event.actorId)).size,
    canonical, coverage, intervals: intervalTotals, rawReasons, eventKinds, contextMatches, exactLinkCoverage, deadlines, triggerCounts, quoteRows,
    intentOutcomes, daily: [...points.values()], byReason: Object.fromEntries([...reasons].map(([reason, { actors, intents, conditions, ...info }]) =>
      [reason, { ...info, affectedActors: actors.size, affectedExactIntents: intents.size, distinctActorConditionPairs: conditions.size }])) };
}

const historicalReader = `
import sys, json
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from phase09 import collect
data = collect(Path(sys.argv[2]))
m, hours = data['manifest'], data['hours']
assert m['status'] == 'PASSED'
start, end = m['startTime'], m['boundary']['time']
keys = ('failures', 'repeated', 'plans', 'reactivated', 'completed', 'preventedRetries')
def diff(a, b):
    return {key: hours[b]['recovery']['canonical'][key] - hours[a]['recovery']['canonical'][key] for key in keys}
stop = min(end, start + int(sys.argv[3]))
points = [start] + list(range(start + 1440, stop, 1440)) + [stop]
result = dict(workload=m['config']['workload'], seed=m['config']['seed'], population=m['config']['population'],
    start=start, end=stop, runId=m['runId'], manifestSha256=data['manifestSha256'], runtimeSha256=m['source']['runtimeSha256'],
    fullRunEnd=end, fullRunCanonical=diff(start, end), periodCanonical=diff(start, stop),
    daily=[dict(day=i+1, fromMinute=a, toMinute=b, canonical=diff(a,b)) for i,(a,b) in enumerate(zip(points,points[1:]))])
print(json.dumps(result))
`;

type Archive = { workload: string; seed: string; population: number; start: number; end: number; runId: string; manifestSha256: string;
  runtimeSha256: string; fullRunEnd: number; fullRunCanonical: Partial<RecoveryStats>; periodCanonical: Counts;
  daily: { day: number; fromMinute: number; toMinute: number; canonical: Counts }[] };
function historical(path: string | undefined, duration: number): Archive | null {
  if (!path) return null;
  return JSON.parse(execFileSync('python3', ['-B', '-c', historicalReader,
    fileURLToPath(new URL('../report/', import.meta.url)), resolve(path), String(duration)], { encoding: 'utf8' })) as Archive;
}

const args = argumentsMap(), a = args.get('phase12'), b = args.get('phase13'), out = args.get('output');
assert(a && b && out, 'Usage: --phase12 RUN --phase13 RUN --output FILE [--historical-phase11 RUN --historical-phase12 RUN]');
const first = await summarize(await confirmedPhase14Evidence(resolve(a)), resolve(a));
const second = await summarize(await confirmedPhase14Evidence(resolve(b)), resolve(b));
assert.equal(first.workload, 'phase12'); assert.equal(second.workload, 'phase13');
for (const metric of ['seed', 'population', 'durationMinutes', 'turnMinutes', 'runtimeSha256', 'normalizedInitialSha256', 'start', 'end'] as const) {
  assert.equal(first[metric], second[metric], `Workload pair is not comparable in ${metric}`);
}
assert.deepEqual(first.instrumentation, second.instrumentation, 'Instrumentation hashes differ between arms');
const retainedFile = resolve(args.get('historical-retained') ?? fileURLToPath(new URL('../../artifacts/phases/phase-13/arp-failure-breakdown.json', import.meta.url)));
const retained = await readFile(retainedFile);
const baseline11 = historical(args.get('historical-phase11'), first.durationMinutes);
const baseline12 = historical(args.get('historical-phase12'), first.durationMinutes);
const compareWithArchive = (archive: Archive | null) => archive ? {
  ...archive, sameSeedPopulationAndWindow: archive.seed === first.seed && archive.population === first.population && archive.start === first.start && archive.end === first.end,
} : null;
const reconciled = [first, second].every(run => !run.coverage.unmatchedHours.length && run.coverage.missing >= 0
  && run.coverage.repeatedInDiary <= run.coverage.repeatedCanonical);
const output = await mutableReportOutput(out);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({ format: 'blackwater-phase14-arp-report-v1', generatedAt: new Date().toISOString(),
  command: process.argv, reportToolSha256: fingerprint(await readFile(fileURLToPath(import.meta.url))),
  status: reconciled ? 'RECONCILED' : 'INCONSISTENT_DIARY',
  scope: first.population === 3000 && first.durationMinutes === 7200 ? 'OFFICIAL_3000_5D_PAIR' : 'OTHER_COMPLETED_PAIR',
  phase12: first, phase13: second,
  change: { canonical: delta(first.canonical, second.canonical), acceptedReasons: delta(first.rawReasons, second.rawReasons),
    deadlines: delta(first.deadlines, second.deadlines), intentOutcomes: delta(first.intentOutcomes, second.intentOutcomes) },
  historical: { retainedSource: retainedFile, retainedSha256: fingerprint(retained), retainedThirtyDayLowerBounds: JSON.parse(retained.toString('utf8')),
    phase11: compareWithArchive(baseline11), phase12: compareWithArchive(baseline12) },
  method: [
    'Only complete runs and byte ranges confirmed by the selected checkpoint chain enter this report. Daily intervals exclude the opening minute and include the closing minute. Day 0 holds the initial sample.',
    'Committed failure IDs are compared with the observed hourly canonical counter and per-reason counter. An unknown perceived reason is a recorded category. A missing diary row is counted separately.',
    'A repeated failure has repetitions above one. Equality of the stored condition hash is a comparison of the same actor/action/reason/target streak; it does not prove identical physical stock or route conditions.',
    'The unique intent, receipt and actor keys are read from the diary. Wake and outcomes join on failure ID only. No link is inferred from actor identity or time alone. A no-link can reflect cutoff, older trimmed state or an uninstrumented path.',
    'An accepted attempt is indicated by the known queue attempts increment. Intent completion is separate from food purchase or consumption. Quote rows are focal. Hourly quote counters include all calls to the observed public prepareFailure method, not internal direct recovery route quotes.',
    'A stock, schedule, budget, distance or knowledge context is reported only for a unique focal actor+intent+target+minute checkout match. Offer and inventory fields are read-only evidence at the checkout boundary. Route and untargeted knowledge causes without a matching observation remain unverified.',
    'An evidence check leaving a suspension in place does not establish the event was irrelevant to all subsequent behavior. An early wake does not establish that a purchase succeeded. A retry timestamp is a reconsideration boundary.',
    'Historical reason rows are observed lower bounds from retained checkpoint state and are not equivalent to complete diary coverage. The supplied historical hourly data compare exact windows only when population, seed and times match. Runtime versions differ throughout comparisons with history.',
  ],
}, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: reconciled ? 'RECONCILED' : 'INCONSISTENT_DIARY', output,
  phase12: first.coverage, phase13: second.coverage }));
if (!reconciled) process.exitCode = 1;
