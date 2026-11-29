import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import type { Phase08HourObservation } from './phase08-observer';
import type { EnduranceBoundary, EnduranceStatus } from '../benchmark/phase07-endurance';
import { confirmedPhase14Evidence } from './phase14-read';
import { add, reportEvents, type Counts } from './phase142-report-events';
import type { Phase142RegionObservation } from './phase142-report-observation';

export const HISTORICAL_SEED = 'phase06-endurance-v1';
export const HISTORICAL_GATES = { day4City: [16077, 72000], day5City: [18813, 72000], day4OutsideWetland: [2655, 57720] } as const;
const historicalFirstFive = { arpTotal: 32723, arpRepeated: 23287, pnsPhysicalShopLegs: 18512 };
type CountRate = { critical: number; residents: number; rate: number | null };
type HungerSample = Pick<CountRate, 'critical' | 'residents'> & { at: number };
type RegionSample = CountRate & {
  flood: number | null; marketCount: number | null; openMarketCount: number | null; physicalStockUnits: number | null;
  freshStockUnits: number | null; openFreshStockUnits: number | null; checkoutEligibleMarketCount: number | null;
  households: Phase142RegionObservation['households'][string] | null; waste: { units: number; valueCents: number } | null;
};
type Hour = Phase08HourObservation & {
  elapsed: number; phase142?: Phase142RegionObservation; travelAndFood: { counters: Counts; observerFaults: unknown[] };
  recovery: { canonicalDelta: Counts; counters: Counts; reasons: Counts; unattributedCanonicalFailures: number };
  turn: { wallMs: number; cpu: { totalMs: number; userMs: number; systemMs: number } } | null;
  memory: { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number };
};

export interface PairInput {
  id: string;
  control: string;
  candidate: string;
  seed?: string;
  population?: number;
  days?: number;
  controlRuntimeSha256?: string;
  sameCanonicalPolicy?: boolean;
}
type GateStatus = 'PASS' | 'FAILED' | 'REVIEW_REQUIRED' | 'NOT_VERIFIED';
type Gate = { id: string; status: GateStatus; control: unknown; candidate: unknown; detail?: unknown };
const ratio = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator : null;
const rate = (critical: number, residents: number): CountRate => ({ critical, residents, rate: ratio(critical, residents) });
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function recoveryWindow(samples: readonly HungerSample[]) {
  const timed = samples.filter(sample => sample.residents > 0);
  const peak = timed.reduce<HungerSample | undefined>((best, sample) => !best
    || sample.critical * best.residents > best.critical * sample.residents ? sample : best, undefined);
  if (!peak || !peak.critical) return { status: timed.length ? 'NO_CRITICAL_SAMPLE' : 'NOT_VERIFIED', peak: null };
  const after = samples.filter(sample => sample.at > peak.at);
  for (let i = 0; i + 24 <= after.length; i++) {
    const window = after.slice(i, i + 24), first = window[0]!, last = window[23]!;
    if (window.some((sample, index) => !sample.residents || sample.at !== first.at + index * 60)) continue;
    const { critical, residents } = aggregate(window);
    if (critical * 10 < residents) return { status: 'RECOVERED', peak: { ...peak, ...rate(peak.critical, peak.residents) },
      fromHourEndpoint: first.at, toHourEndpoint: last.at, hoursFromPeakToWindowEnd: (last.at - peak.at) / 60, ...rate(critical, residents) };
  }
  return { status: 'NOT_REACHED', peak: { ...peak, ...rate(peak.critical, peak.residents) }, eligibleSamplesAfterPeak: after.length };
}

function aggregate(rows: readonly Pick<CountRate, 'critical' | 'residents'>[]): CountRate {
  return rate(rows.reduce((sum, r) => sum + r.critical, 0), rows.reduce((sum, r) => sum + r.residents, 0));
}

function hourPoint(hour: Hour) {
  const regionIds = new Set([...Object.keys(hour.regions), ...hour.weather.map(weather => weather.id)]);
  const markets = hour.phase142?.markets;
  const regions: Record<string, RegionSample> = {};
  for (const id of regionIds) {
    const observed = hour.regions[id], stock = markets?.filter(market => market.regionId === id);
    const open = stock?.filter(market => market.open), active = stock?.filter(market => !market.businessClosed);
    const units = (items: typeof stock, field: 'freshUnits' | 'physicalUnits') => items?.reduce((sum, market) =>
      sum + market.goods.reduce((total, good) => total + good[field], 0), 0) ?? null;
    regions[id] = { ...rate(observed?.hungerAtLeast90 ?? 0, observed?.residents ?? 0),
      flood: hour.weather.find(weather => weather.id === id)?.flood ?? null,
      marketCount: stock?.length ?? null, openMarketCount: open?.length ?? null, physicalStockUnits: units(stock, 'physicalUnits'),
      freshStockUnits: units(active, 'freshUnits'), openFreshStockUnits: units(open, 'freshUnits'),
      checkoutEligibleMarketCount: open?.filter(market => market.goods.some(good => good.currentCheckoutFefoHeadUsable)).length ?? null,
      households: hour.phase142?.households[id] ?? null,
      waste: hour.phase142 ? hour.phase142.wasteByRegion[id] ?? { units: 0, valueCents: 0 } : null };
  }
  const city = rate(hour.needs.storedHunger.atLeast90, hour.residents);
  assert.deepEqual(aggregate(Object.values(regions)), city, 'Regional census differs from total city census');
  const outsideWetland = aggregate(Object.entries(regions).filter(([id]) => id !== 'wetland').map(([, data]) => data));
  return { at: hour.at, city, outsideWetland, regions, interval: hour.interval, work: hour.activity.working ?? 0,
    conflicts: hour.conflicts, arp: hour.recovery.canonicalDelta, arpObserved: hour.recovery.counters,
    arpReasons: hour.recovery.reasons, missingArpRows: hour.recovery.unattributedCanonicalFailures,
    travel: hour.travelAndFood.counters, stages: { turn: hour.turn, memory: hour.memory },
    recurringArrearsCents: hour.phase142?.recurringArrearsCents ?? null, property: hour.phase142?.property ?? null };
}
type Point = ReturnType<typeof hourPoint>;

function combinedCounts(rows: readonly Counts[]): Counts {
  const totals: Counts = {};
  for (const row of rows) for (const [key, value] of Object.entries(row)) add(totals, key, value);
  return totals;
}

function performance(rows: readonly Point[]) {
  const turns = rows.flatMap(row => row.stages.turn ? [row.stages.turn] : []);
  const wall = turns.map(turn => turn.wallMs).sort((a, b) => a - b);
  const quantile = (q: number) => wall.length ? wall[Math.ceil(q * wall.length) - 1]! : null;
  const memory = (['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers'] as const).map(key =>
    [key, rows.length ? Math.max(...rows.map(row => row.stages.memory[key])) : null] as const);
  return { measuredTurns: turns.length, wallMs: turns.reduce((sum, turn) => sum + turn.wallMs, 0),
    cpuMs: turns.reduce((sum, turn) => sum + turn.cpu.totalMs, 0),
    userCpuMs: turns.reduce((sum, turn) => sum + turn.cpu.userMs, 0), systemCpuMs: turns.reduce((sum, turn) => sum + turn.cpu.systemMs, 0),
    medianTurnWallMs: quantile(.5), p95TurnWallMs: quantile(.95), maxTurnWallMs: quantile(1), observedPeakMemoryBytes: Object.fromEntries(memory) };
}

function summarizeHours(hours: Point[], opening?: Point) {
  const final = hours.at(-1)!;
  const first = hours[0]!;
  return {
    from: first.at - 60, to: final.at, hours: hours.length,
    city: { ...aggregate(hours.map(point => point.city)), terminal: final.city },
    outsideWetland: { ...aggregate(hours.map(point => point.outsideWetland)), terminal: final.outsideWetland },
    regions: Object.fromEntries(Object.keys(final.regions).map(id => {
      const observed = hours.map(hour => hour.regions[id]!).filter(Boolean), terminal = final.regions[id]!;
      const freshKnown = observed.filter(row => row.freshStockUnits !== null);
      const openKnown = observed.filter(row => row.openMarketCount !== null && row.openMarketCount > 0);
      const startWaste = opening?.regions[id]?.waste;
      return [id, { ...aggregate(observed), terminal, environmental: { floodedEndpoints: observed.filter(row => (row.flood ?? 0) >= .6).length },
        retail: freshKnown.length ? { observedEndpoints: freshKnown.length, endpointsWithoutValidStock: freshKnown.filter(row => row.freshStockUnits === 0).length,
          endpointsWithOpenMarket: openKnown.length, openEndpointsWithoutValidStock: openKnown.filter(row => row.openFreshStockUnits === 0).length,
          openEndpointsWithoutEligibleFEFOHead: openKnown.filter(row => row.checkoutEligibleMarketCount === 0).length } : null,
        confirmedWasteDuringWindow: startWaste && terminal.waste ? { units: terminal.waste.units - startWaste.units, valueCents: terminal.waste.valueCents - startWaste.valueCents } : null }];
    })),
    arp: combinedCounts(hours.map(row => row.arp)), arpObserved: combinedCounts(hours.map(row => row.arpObserved)),
    arpReasons: combinedCounts(hours.map(row => row.arpReasons)), missingArpRows: hours.reduce((sum, row) => sum + row.missingArpRows, 0),
    travel: combinedCounts(hours.map(row => row.travel)), food: combinedCounts(hours.map(row => row.interval)),
    activityWorkingEndpoints: hours.reduce((sum, row) => sum + row.work, 0), performance: performance(hours),
    terminalObligations: { recurringArrearsCents: final.recurringArrearsCents, property: final.property },
  };
}

async function readAttemptPerformance(directory: string, boundaries: readonly EnduranceBoundary[]) {
  const root = resolve(directory, 'attempts');
  const ids = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const contributing = new Set(boundaries.map(boundary => boundary.slot.replace(/^b\d+-/, '')));
  interface AttemptEnd {
    elapsedMs: number; status: EnduranceStatus; startedAt: string; endedAt: string; processMaxRssBytes: number;
    processCpu: { totalMs: number; userMs: number; systemMs: number }; stages: Counts;
    gc: { count: number; durationMs: number; maxPauseMs: number }; blocksConfirmedThisAttempt: number; stopReason: string;
  }
  const attempts = [];
  for (const id of ids) {
    const path = resolve(root, id, 'ended.json');
    let end: AttemptEnd | null;
    try { end = JSON.parse(await readFile(path, 'utf8')) as AttemptEnd; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; end = null; }
    attempts.push({ id, contributesConfirmedBoundary: contributing.has(id), end });
  }
  const endedContributors = attempts.flatMap(row => row.contributesConfirmedBoundary && row.end ? [row.end] : []);
  const observed = endedContributors.length ? {
    summedAttemptWallMs: endedContributors.reduce((sum, row) => sum + row.elapsedMs, 0),
    cpu: combinedCounts(endedContributors.map(row => row.processCpu)),
    stageMs: combinedCounts(endedContributors.map(row => row.stages)),
    processPeakRssBytes: Math.max(...endedContributors.map(row => row.processMaxRssBytes)),
    gc: { count: endedContributors.reduce((sum, row) => sum + row.gc.count, 0),
      durationMs: endedContributors.reduce((sum, row) => sum + row.gc.durationMs, 0),
      maximumPauseMs: Math.max(...endedContributors.map(row => row.gc.maxPauseMs)) },
  } : null;
  return { attemptIdsInConfirmedBoundaryChain: [...contributing],
    completeAttemptEndRecords: endedContributors.length, coverage: endedContributors.length === contributing.size ? 'COMPLETE' : 'PARTIAL',
    observed, attempts };
}

async function readRun(directory: string) {
  let manifestBytes: Buffer;
  try { manifestBytes = await readFile(resolve(directory, 'progress.json')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const evidence = await confirmedPhase14Evidence(directory), { manifest, boundaries } = evidence;
  const diagnosticsFile = await readFile(resolve(directory, 'diagnostics-config.json'));
  const diagnostics = JSON.parse(diagnosticsFile.toString('utf8')) as { observe: boolean; sampleSize: number; node: string; nodeOptions: string;
    recovery: boolean; cts: boolean; actionPlanningLimit: number; instrumentation: Record<string, string> };
  const series: Point[] = [];
  for await (const hour of evidence.rows<Hour>('hourly')) {
    assert.equal(hour.at, manifest.startTime + series.length * 60, 'Observed hour grid has a gap or a repeated boundary');
    assert.equal(hour.travelAndFood.observerFaults.length, 0, 'At least one observer hook failed');
    series.push(hourPoint(hour));
  }
  const { boundary, startTime, targetTime } = manifest;
  assert(!diagnostics.observe || series.at(-1)?.at === boundary.time, 'Missing hour at selected checkpoint');
  const opening = series[0], hours = series.slice(1), final = hours.at(-1);
  const days = [];
  for (let offset = 0; offset < hours.length; offset += 24) days.push(summarizeHours(hours.slice(offset, offset + 24), series[offset]));
  const full = hours.length ? summarizeHours(hours, opening) : null;
  const firstFive = hours.length >= 120 ? summarizeHours(hours.slice(0, 120), opening) : null;
  const events = await reportEvents(evidence), process = await readAttemptPerformance(directory, boundaries);
  const tally = events.groups.full?.totals ?? {};
  const cityArpMatches = full ? (full.arp.failures ?? 0) === (tally.arpFailures ?? 0) && (full.arp.repeated ?? 0) === (tally.arpRepeated ?? 0) : null;
  const travelMatches = full ? (full.travel.legsFirstPositiveProgress ?? 0) === ((tally.physicalLegs ?? 0)
    + Object.entries(events.unresolvedTravel).filter(([key]) => key.startsWith('first-positive-progress:')).reduce((sum, [, count]) => sum + count, 0)) : null;
  const recovery = (region?: string) => recoveryWindow(hours.map(hour => ({ at: hour.at, ...(region ? hour.regions[region]! : hour.city) })));
  return { directory, status: manifest.status, reachedTarget: boundary.time === targetTime, config: manifest.config, source: manifest.source,
    runId: manifest.runId, manifestSha256: digest(manifestBytes), diagnostics, diagnosticsSha256: digest(diagnosticsFile),
    initialSha256: manifest.initialSha256, startTime, targetTime, boundary, boundaries,
    observedHours: hours.length, cityArpMatches, travelMatches, full, firstFive, days,
    recovery: { city: recovery(), regions: Object.fromEntries(Object.keys(final?.regions ?? {}).map(id => [id, recovery(id)])) },
    events, process, series,
  };
}

type Run = NonNullable<Awaited<ReturnType<typeof readRun>>>;

export function ceilingGate(id: string, candidate: CountRate | null | undefined, numerator: number, denominator: number): Gate {
  return { id, control: rate(numerator, denominator), candidate: candidate ?? null,
    status: !candidate?.residents || denominator <= 0 ? 'NOT_VERIFIED' : candidate.critical * denominator <= numerator * candidate.residents ? 'PASS' : 'FAILED' };
}

function regressionGate(id: string, control: CountRate | undefined, candidate: CountRate | undefined, breach: GateStatus): Gate {
  if (!control?.residents || !candidate?.residents) return { id, control: control ?? null, candidate: candidate ?? null, status: 'NOT_VERIFIED' };
  const gate = ceilingGate(id, candidate, control.critical, control.residents);
  if (gate.status === 'FAILED') gate.status = breach;
  return gate;
}

function ratioReview(id: string, control: Counts, candidate: Counts, count: string, normalizedNumerator: string, normalizedDenominator: string): Gate {
  const marker = (totals: Counts) => ({ count: totals[count] ?? 0, normalizedNumerator: totals[normalizedNumerator] ?? 0,
    normalizedDenominator: totals[normalizedDenominator] ?? 0, normalized: ratio(totals[normalizedNumerator] ?? 0, totals[normalizedDenominator] ?? 0) });
  const a = marker(control), b = marker(candidate);
  const aboveTen = b.count * 10 > a.count * 11;
  const delta = a.count ? (b.count - a.count) / a.count : null;
  const normalizedDelta = a.normalized && b.normalized !== null ? (b.normalized - a.normalized) / a.normalized : null;
  return { id, control: a, candidate: b, status: aboveTen ? 'REVIEW_REQUIRED' : 'PASS',
    detail: { rawRelativeDelta: delta, normalizedRelativeDelta: normalizedDelta,
      normalizedAtMostFivePercentHigher: normalizedDelta === null ? null : normalizedDelta <= .05,
      exemptionApproval: aboveTen ? 'REQUIRES_USER_REVIEW' : null } };
}

function compareComplete(input: PairInput, control: Run, candidate: Run): Gate[] {
  for (const field of ['seed', 'population', 'durationMinutes', 'turnMinutes', 'blockMinutes', 'workload', 'recovery'] as const) {
    assert.equal(control.config[field], candidate.config[field], `Comparison has different ${field}`);
  }
  if (input.seed) assert.equal(control.config.seed, input.seed);
  if (input.population) assert.equal(control.config.population, input.population);
  if (input.days) assert.equal(control.config.durationMinutes, input.days * 1440);
  if (input.controlRuntimeSha256) assert.equal(control.source.runtimeSha256, input.controlRuntimeSha256, 'Control runtime fingerprint is not frozen reference');
  assert.equal(control.startTime, candidate.startTime, 'Initial logical minute differs');
  assert.equal(control.initialSha256, candidate.initialSha256, 'Initial canonical hash differs');
  for (const field of ['observe', 'sampleSize', 'node', 'nodeOptions', 'recovery', 'cts', 'actionPlanningLimit'] as const) {
    assert.equal(control.diagnostics[field], candidate.diagnostics[field], `Comparison has different diagnostic ${field}`);
  }
  assert.deepEqual(control.diagnostics.instrumentation, candidate.diagnostics.instrumentation, 'Diagnostics source fingerprint differs');
  const gates: Gate[] = [];
  const check = (id: string, a: boolean | null, b: boolean | null) => gates.push({ id, control: a, candidate: b,
    status: a === null || b === null ? 'NOT_VERIFIED' : a && b ? 'PASS' : 'FAILED' });
  check('arp-diary-reconciliation', control.cityArpMatches, candidate.cityArpMatches);
  check('physical-travel-reconciliation', control.travelMatches, candidate.travelMatches);
  check('confirmed-hourly-coverage', control.observedHours === control.config.durationMinutes / 60, candidate.observedHours === candidate.config.durationMinutes / 60);
  if (input.days) {
    const stockObserved = (run: Run) => run.series.length > 0 && run.series.every(row => Object.values(row.regions).every(region => region.freshStockUnits !== null));
    check('required-regional-stock-observation', stockObserved(control) || null, stockObserved(candidate) || null);
  }
  if (input.sameCanonicalPolicy) {
    const a = control.boundaries.map(({ time, portableBytes, portableSha256 }) => ({ time, portableBytes, portableSha256 }));
    const b = candidate.boundaries.map(({ time, portableBytes, portableSha256 }) => ({ time, portableBytes, portableSha256 }));
    gates.push({ id: 'same-policy-canonical-equivalence', control: a, candidate: b, status: JSON.stringify(a) === JSON.stringify(b) ? 'PASS' : 'FAILED' });
  }
  if (control.config.population === 300 && control.config.durationMinutes === 6 * 1440) {
    gates.push(regressionGate('small-seed-full-window-critical-hunger', control.full?.city, candidate.full?.city, 'REVIEW_REQUIRED'));
  }
  if (control.config.population === 3000 && control.config.seed === HISTORICAL_SEED) {
    gates.push(ceilingGate('historical-day4-critical-hunger-city', candidate.days[3]?.city, ...HISTORICAL_GATES.day4City));
    gates.push(ceilingGate('historical-day5-critical-hunger-city', candidate.days[4]?.city, ...HISTORICAL_GATES.day5City));
    gates.push(ceilingGate('historical-day4-critical-hunger-outside-wetland', candidate.days[3]?.outsideWetland, ...HISTORICAL_GATES.day4OutsideWetland));
    // Reconfirm that the current control reproduces the approved thresholds.
    for (const [id, observed, expected] of [
      ['day4', control.days[3]?.city, HISTORICAL_GATES.day4City], ['day5', control.days[4]?.city, HISTORICAL_GATES.day5City],
      ['day4-outside-wetland', control.days[3]?.outsideWetland, HISTORICAL_GATES.day4OutsideWetland],
    ] as const) {
      const exact = !!observed && observed.critical === expected[0] && observed.residents === expected[1];
      gates.push({ id: `control-fidelity-${id}`, control: rate(expected[0], expected[1]), candidate: observed ?? null, status: exact ? 'PASS' : 'FAILED' });
    }
    if (control.firstFive) {
      const observed = { arpTotal: control.firstFive.arp.failures ?? 0, arpRepeated: control.firstFive.arp.repeated ?? 0,
        pnsPhysicalShopLegs: control.events.groups['first-five-days']?.totals.physicalPnsShopLegs ?? 0 };
      gates.push({ id: 'control-fidelity-first-five-days', control: historicalFirstFive, candidate: observed,
        status: JSON.stringify(historicalFirstFive) === JSON.stringify(observed) ? 'PASS' : 'FAILED' });
    }
  }
  for (let index = 0; index < Math.min(control.days.length, candidate.days.length); index++) {
    const a = control.days[index]!, b = candidate.days[index]!;
    gates.push(regressionGate(`terminal-critical-hunger-day-${index + 1}`, a.city.terminal, b.city.terminal, 'REVIEW_REQUIRED'));
  }
  const compareScope = (id: 'full' | 'first-five-days', a: Run['full'], b: Run['full']) => {
    if (!a || !b) return;
    const aEvents = control.events.groups[id]?.totals ?? {}, bEvents = candidate.events.groups[id]?.totals ?? {};
    const aArp = { ...aEvents, canonicalFailures: a.arp.failures ?? 0 }, bArp = { ...bEvents, canonicalFailures: b.arp.failures ?? 0 };
    gates.push(ratioReview(`${id}-arp-total`, aArp, bArp, 'canonicalFailures', 'arpFailuresLinkedToUniqueCheckout', 'checkoutCalls'));
    const repeatedA = a.arp.repeated ?? 0, repeatedB = b.arp.repeated ?? 0;
    gates.push({ id: `${id}-arp-repeated`, control: repeatedA, candidate: repeatedB, status: repeatedB <= repeatedA ? 'PASS' : 'REVIEW_REQUIRED' });
    gates.push(ratioReview(`${id}-pns-physical-shop-legs`, aEvents, bEvents, 'physicalPnsShopLegs', 'physicalPnsShopLegs', 'pnsShopExactLinkedPurchasedUnits'));
    if (a.city.rate === null || b.city.rate === null) gates.push({ id: `${id}-hunger-review-input`, control: a.city, candidate: b.city, status: 'NOT_VERIFIED' });
  };
  compareScope('full', control.full, candidate.full);
  compareScope('first-five-days', control.firstFive, candidate.firstFive);
  return gates;
}

export async function comparePair(input: PairInput) {
  const control = await readRun(resolve(input.control)), candidate = await readRun(resolve(input.candidate));
  const complete = control?.status === 'PASSED' && control.reachedTarget && candidate?.status === 'PASSED' && candidate.reachedTarget;
  const gates = complete ? compareComplete(input, control, candidate) : [];
  const status = !complete ? control || candidate ? 'INCOMPLETE' : 'NOT_RUN'
    : gates.some(gate => gate.status === 'FAILED') ? 'FAILED'
      : gates.some(gate => gate.status !== 'PASS') ? 'REVIEW_REQUIRED' : 'NUMERIC_GATES_PASSED';
  return { id: input.id, specification: input, status, gates, control, candidate };
}

type Pair = Awaited<ReturnType<typeof comparePair>>;
type ApprovedScenario = { id: string; population: number; days: number; seeds: string[] };

function reportSmallSeeds(pairs: Pair[]) {
  const seeds = pairs.filter(pair => pair.specification.population === 300 && pair.specification.days === 6
      || pair.control?.config.population === 300 && pair.control.config.durationMinutes === 6 * 1440)
    .map(({ id, status, specification, control, candidate }) => {
      const a = control?.full?.city ?? null, b = candidate?.full?.city ?? null;
      return { id, status, seed: control?.config.seed ?? specification.seed, baseline: a, candidate: b,
        measuredDifference: control?.status === 'PASSED' && candidate?.status === 'PASSED'
          && a?.rate != null && b?.rate != null ? b.rate - a.rate : null,
        controlSensitiveToCriticalHunger: a ? a.critical > 0 : null };
    });
  const ordered = seeds.flatMap(seed => seed.measuredDifference === null ? [] : [{ id: seed.id, difference: seed.measuredDifference }])
    .sort((a, b) => a.difference - b.difference || a.id.localeCompare(b.id));
  const n = ordered.length;
  const median = n ? (ordered[Math.floor((n - 1) / 2)]!.difference + ordered[Math.floor(n / 2)]!.difference) / 2 : null;
  const worst = ordered.at(-1) ?? null;
  return { seeds, measuredPairs: n, medianRateDifference: median, range: n ? [ordered[0]!.difference, worst!.difference] : null, worst };
}

const method = [
  'Only runner-selected checkpoint evidence is counted. Opening samples are excluded from resident-hours. Each day is the next 24 endpoints after the prior day boundary. Stored hunger ≥90 is weighted by observed alive urban residents; terminal checks compare only the last endpoint.',
  'Historical numeric gates use the exact reference fractions. Added legs count first positive mobility progress if linked to an admission, excluding route estimates. PNS shopping attribution uses parent source, then intent source, then proposal source.',
  'A primary shopping outcome requires same actor, market and intent/parent ID after arrival and before the next leg or 120 minutes. A unique temporal-only link is counted separately. A checkout unit acquired in the travel chain is evidence of successful trade; consumption cannot be attributed to an individual purchase without a durable matching transfer/reservation ID.',
  'Region for hunger, ARP and consumption is actual actor position at the observation. Region for purchases, checkout and work payment is facility region. Travel is grouped by its destination region. Missing region and missing edibility are distinct unknown fields.',
  'Buyer concentration is the share of observed edible units acquired by the top ceil(N × 10%) of unique alive urban-resident buyers with positive completed purchases in the scope and retailer region. Ties sort by deterministic ascending actor ID. A window with no observed buyers has an undefined share.',
  'Endpoints without valid retail stock use fresh edible quantities in businesses not closed permanently, irrespective of opening schedule. Open-stock/checkout-head counters distinguish opening, freshness and minimum meal timing. They do not imply accessibility or individual knowledge. These are hourly endpoint counts, not uninterrupted outage durations.',
  'Recovery uses the earliest highest observed critical-rate endpoint and the first contiguous 24 wholly post-peak endpoints with aggregate rate strictly below 10%. Every endpoint must have a nonzero denominator. No measurement and NOT_REACHED are distinct. The measure is descriptive and uses the full observed window.',
  'Repeated ARP means the canonical repetition count; same stored condition signature is separately observed and does not prove that physical conditions were identical. Normalized ARP is exact actor+intent+minute link to one buy checkout over observed checkout calls, not total failures per all attempts. Unobserved denominators are not inferred.',
  'The travel and ARP +10% review comparisons cannot approve their own exceptions. Normalization is displayed for review, but approval also requires hunger and other invariant checks plus user decision. A passed numeric gate set is not an approval for the phase.',
  'Measured turn CPU and wall time exclude observer, checkpoint and interturn overhead. Hourly RSS can miss peaks. Runner attempt receipts additionally expose full process CPU, stage time, wall time, GC and peak RSS for contributing processes. Attempt wall times are summed, excluding gaps between processes. A selected attempt interrupted without a closing receipt has partial process coverage. Working endpoints, payment records and observed consolidated-arrival deadlines do not prove every scheduled shift was fulfilled.',
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsMap(), output = args.get('output'), matrix = args.get('matrix');
  const directory = args.get('directory'), hourlyOutput = args.get('hourly-output');
  const control = args.get('control'), candidate = args.get('candidate');
  const sameCanonicalPolicy = args.get('same-policy') === 'true';
  assert(output && (matrix || control && candidate), 'Use --matrix JSON [--directory ROOT] --output JSON or --control RUN --candidate RUN --output JSON');
  const approved = matrix ? JSON.parse(await readFile(matrix, 'utf8')) as { cases?: PairInput[]; scenarios?: ApprovedScenario[]; referenceRuntimeSha256?: string } : undefined;
  assert(!approved?.scenarios || directory, 'A runner directory is required with the approved scenarios');
  const inputs: PairInput[] = approved?.cases ?? approved?.scenarios?.flatMap(scenario => scenario.seeds.map(seed => {
    const id = `${scenario.id}-${seed}`;
    return { id, seed, population: scenario.population, days: scenario.days, sameCanonicalPolicy, controlRuntimeSha256: approved.referenceRuntimeSha256,
      control: resolve(directory!, `${id}-control`), candidate: resolve(directory!, `${id}-candidate`) };
  })) ?? [{ id: 'direct-pair', control: control!, candidate: candidate!, sameCanonicalPolicy }];
  assert(inputs.length > 0 && new Set(inputs.map(input => input.id)).size === inputs.length, 'Matrix requires non-empty unique case IDs');
  const pairs: Pair[] = [];
  const hourly = hourlyOutput ? await mutableReportOutput(hourlyOutput) : undefined;
  if (hourly) await mkdir(dirname(hourly), { recursive: true });
  for (const item of inputs) {
    const pair = await comparePair(item);
    if (hourly) {
      const row = { id: pair.id, control: pair.control?.series ?? null, candidate: pair.candidate?.series ?? null };
      await writeFile(hourly, JSON.stringify(row) + '\n', { flag: pairs.length ? 'a' : 'wx' });
    }
    if (pair.control) pair.control.series = [];
    if (pair.candidate) pair.candidate.series = [];
    pairs.push(pair);
  }
  const out = await mutableReportOutput(output);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ format: 'blackwater-phase142-population-report-v1', generatedAt: new Date().toISOString(), command: process.argv,
    method, hourlyFile: hourly ?? null, plannedPairs: inputs.length, smallSeeds: reportSmallSeeds(pairs), pairs }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output: out, pairs: pairs.map(({ id, status, gates }) => ({ id, status, attention: gates.filter(row => row.status !== 'PASS').map(row => row.id) })) }));
}
